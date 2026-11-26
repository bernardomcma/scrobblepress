import fs from 'node:fs';
import { getSetting, setSetting, insertApiScrobbles } from './db.js';

const LASTFM_API_BASE = 'https://ws.audioscrobbler.com/2.0/';
const PAGE_LIMIT = 200;
const REQUEST_DELAY_MS = 220;
const BATCH_PAGES = 5;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function mapLastfmError(code, fallback) {
  const messages = {
    6: 'Usuário não encontrado no Last.fm.',
    10: 'API Key do Last.fm inválida. Verifique a chave informada.',
    17: 'O histórico recente deste usuário está privado nas configurações do Last.fm.',
    29: 'Limite de requisições da API do Last.fm atingido. Tente novamente em instantes.',
  };
  return messages[Number(code)] || fallback || 'Erro ao comunicar com a API do Last.fm.';
}

async function callLastfm(params, apiKey, retries = 3) {
  const query = new URLSearchParams({
    ...params,
    api_key: apiKey,
    format: 'json',
  });
  const url = `${LASTFM_API_BASE}?${query.toString()}`;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'LastfmReplayLocal/2.0',
          Accept: 'application/json',
        },
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 429 || res.status >= 500 || Number(data.error) === 29) {
        if (attempt < retries) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
      }

      if (data.error) {
        const err = new Error(mapLastfmError(data.error, data.message));
        err.lastfmCode = Number(data.error);
        err.statusCode = [6, 10, 17].includes(Number(data.error)) ? 400 : 502;
        throw err;
      }

      if (!res.ok) {
        const err = new Error(`Last.fm respondeu com HTTP ${res.status}.`);
        err.statusCode = 502;
        throw err;
      }

      return data;
    } catch (err) {
      if (err.lastfmCode || attempt >= retries) {
        throw err;
      }
      await sleep(1000 * 2 ** attempt);
    }
  }
}

export async function fetchUserInfo(username, apiKey) {
  const data = await callLastfm(
    { method: 'user.getinfo', user: username },
    apiKey
  );
  const user = data.user;
  if (!user) {
    const err = new Error('Resposta inesperada da API do Last.fm ao buscar usuário.');
    err.statusCode = 502;
    throw err;
  }

  const images = Array.isArray(user.image) ? user.image : [];
  const avatar =
    images.find((img) => img.size === 'large' || img.size === 'extralarge')?.['#text'] ||
    images.at(-1)?.['#text'] ||
    '';

  return {
    username: user.name || username,
    realname: user.realname || '',
    playcount: Number.parseInt(user.playcount, 10) || 0,
    url: user.url || `https://www.last.fm/user/${encodeURIComponent(username)}`,
    avatar,
    registeredUts: Number.parseInt(user.registered?.unixtime, 10) || 0,
  };
}

function normalizeRecentTracksPayload(data) {
  const raw = data?.recenttracks?.track;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  let nowPlaying = null;
  const scrobbles = [];

  for (const item of list) {
    const isNowPlaying = item?.['@attr']?.nowplaying === 'true';
    const artist = item?.artist?.['#text'] || item?.artist?.name || '';
    const album = item?.album?.['#text'] || '';
    const track = item?.name || '';
    const images = Array.isArray(item?.image) ? item.image : [];
    const image =
      images.find((img) => img.size === 'medium' || img.size === 'large')?.['#text'] || '';

    if (isNowPlaying) {
      nowPlaying = {
        artist,
        track,
        album,
        image,
        url: item?.url || '',
      };
      continue;
    }

    const uts = Number.parseInt(item?.date?.uts, 10);
    if (!Number.isFinite(uts) || uts <= 0) continue;

    scrobbles.push({
      uts,
      utcTime: item?.date?.['#text'] || '',
      artist,
      album,
      track,
      artistMbid: item?.artist?.mbid || '',
      albumMbid: item?.album?.mbid || '',
      trackMbid: item?.mbid || '',
    });
  }

  const attr = data?.recenttracks?.['@attr'] || {};
  return {
    nowPlaying,
    scrobbles,
    totalPages: Number.parseInt(attr.totalPages, 10) || 0,
    total: Number.parseInt(attr.total, 10) || 0,
  };
}

export async function fetchNowPlaying(username, apiKey) {
  const data = await callLastfm(
    { method: 'user.getrecenttracks', user: username, limit: '1' },
    apiKey
  );
  const { nowPlaying } = normalizeRecentTracksPayload(data);
  return nowPlaying;
}

function detectUsernameFromWorkspace(workspaceDir) {
  try {
    const files = fs.readdirSync(workspaceDir);
    const match = files
      .map((f) => f.match(/^recenttracks-(.+?)-\d+\.csv$/i))
      .find(Boolean);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

export function createSyncManager(db, workspaceDir = process.cwd()) {
  let cancelRequested = false;

  const job = {
    status: 'idle',
    username: '',
    mode: 'incremental',
    pagesFetched: 0,
    totalPages: 0,
    tracksFetched: 0,
    tracksInserted: 0,
    tracksSkipped: 0,
    nowPlaying: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  };

  function resolveApiKey(submittedKey = '') {
    const clean = String(submittedKey || '').trim();
    if (clean) return { apiKey: clean, source: 'input' };
    const stored = getSetting(db, 'lastfm_api_key', '').trim();
    if (stored) return { apiKey: stored, source: 'database' };
    const envKey = String(process.env.LASTFM_API_KEY || '').trim();
    if (envKey) return { apiKey: envKey, source: 'env' };
    return { apiKey: '', source: 'none' };
  }

  function getConfig() {
    const savedUsername = getSetting(db, 'lastfm_username', '');
    const detectedUsername = detectUsernameFromWorkspace(workspaceDir);
    const { apiKey, source } = resolveApiKey();
    const lastSyncAt = getSetting(db, 'lastfm_last_sync', '');
    let profile = null;
    try {
      const rawProfile = getSetting(db, 'lastfm_profile', '');
      if (rawProfile) profile = JSON.parse(rawProfile);
    } catch {
      profile = null;
    }

    return {
      username: savedUsername || detectedUsername || '',
      savedUsername,
      detectedUsername,
      hasApiKey: Boolean(apiKey),
      apiKeySource: source,
      lastSyncAt: lastSyncAt || null,
      profile,
    };
  }

  function getStatus() {
    return {
      job: { ...job },
      config: getConfig(),
    };
  }

  async function runSyncLoop({ username, apiKey, mode, fromUts, replaceOnFirstBatch }) {
    let buffer = [];
    let firstFlush = true;

    try {
      const baseParams = {
        method: 'user.getrecenttracks',
        user: username,
        limit: String(PAGE_LIMIT),
      };
      if (fromUts > 0) {
        baseParams.from = String(fromUts);
      }

      const firstPayload = normalizeRecentTracksPayload(
        await callLastfm({ ...baseParams, page: '1' }, apiKey)
      );

      job.nowPlaying = firstPayload.nowPlaying;
      job.totalPages = firstPayload.totalPages || (firstPayload.scrobbles.length ? 1 : 0);
      job.pagesFetched = firstPayload.totalPages > 0 || firstPayload.scrobbles.length > 0 ? 1 : 0;
      job.tracksFetched += firstPayload.scrobbles.length;
      buffer.push(...firstPayload.scrobbles);

      if (job.totalPages <= 1 || cancelRequested) {
        if (buffer.length > 0 || (replaceOnFirstBatch && firstFlush)) {
          const res = insertApiScrobbles(db, buffer, {
            replaceAll: replaceOnFirstBatch && firstFlush,
            username,
          });
          job.tracksInserted += res.inserted;
          job.tracksSkipped += res.skipped;
          firstFlush = false;
          buffer = [];
        }
      } else {
        for (let page = 2; page <= job.totalPages; page++) {
          if (cancelRequested) break;
          await sleep(REQUEST_DELAY_MS);
          if (cancelRequested) break;

          const payload = normalizeRecentTracksPayload(
            await callLastfm({ ...baseParams, page: String(page) }, apiKey)
          );

          job.pagesFetched = page;
          job.tracksFetched += payload.scrobbles.length;
          buffer.push(...payload.scrobbles);

          if (page % BATCH_PAGES === 0 || page === job.totalPages) {
            const res = insertApiScrobbles(db, buffer, {
              replaceAll: replaceOnFirstBatch && firstFlush,
              username,
            });
            job.tracksInserted += res.inserted;
            job.tracksSkipped += res.skipped;
            firstFlush = false;
            buffer = [];
          }
        }
      }

      if (buffer.length > 0) {
        const res = insertApiScrobbles(db, buffer, {
          replaceAll: replaceOnFirstBatch && firstFlush,
          username,
        });
        job.tracksInserted += res.inserted;
        job.tracksSkipped += res.skipped;
      }

      if (cancelRequested) {
        job.status = 'cancelled';
      } else {
        job.status = 'completed';
        setSetting(db, 'lastfm_last_sync', new Date().toISOString());
      }
    } catch (err) {
      job.status = 'error';
      job.error = err.message || 'Falha durante a sincronização com o Last.fm.';
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  }

  async function startSync({ username, apiKey, mode = 'incremental' } = {}) {
    if (job.status === 'running') {
      const err = new Error('Já existe uma sincronização em andamento.');
      err.statusCode = 409;
      throw err;
    }

    const cleanUser = String(username || '').trim();
    if (!cleanUser) {
      const err = new Error('Informe seu nome de usuário do Last.fm.');
      err.statusCode = 400;
      throw err;
    }

    const { apiKey: effectiveKey } = resolveApiKey(apiKey);
    if (!effectiveKey) {
      const err = new Error(
        'Informe uma API Key do Last.fm (gratuita em last.fm/api/account/create).'
      );
      err.statusCode = 400;
      throw err;
    }

    const profile = await fetchUserInfo(cleanUser, effectiveKey);

    const prevUser = getSetting(db, 'lastfm_username', '').trim().toLowerCase();
    const sameUser = !prevUser || prevUser === profile.username.toLowerCase();

    setSetting(db, 'lastfm_username', profile.username);
    if (String(apiKey || '').trim()) {
      setSetting(db, 'lastfm_api_key', String(apiKey).trim());
    }
    setSetting(db, 'lastfm_profile', JSON.stringify(profile));

    const maxRow = db.prepare('SELECT MAX(uts) AS maxUts, COUNT(*) AS total FROM scrobbles').get();
    const hasExisting = (maxRow?.total || 0) > 0 && (maxRow?.maxUts || 0) > 0;

    const effectiveMode = mode === 'full' || !sameUser || !hasExisting ? 'full' : 'incremental';
    const fromUts = effectiveMode === 'incremental' ? Number(maxRow.maxUts) + 1 : 0;
    const replaceOnFirstBatch = effectiveMode === 'full';

    cancelRequested = false;
    Object.assign(job, {
      status: 'running',
      username: profile.username,
      mode: effectiveMode,
      pagesFetched: 0,
      totalPages: 0,
      tracksFetched: 0,
      tracksInserted: 0,
      tracksSkipped: 0,
      nowPlaying: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    });

    runSyncLoop({
      username: profile.username,
      apiKey: effectiveKey,
      mode: effectiveMode,
      fromUts,
      replaceOnFirstBatch,
    });

    return getStatus();
  }

  function cancelSync() {
    if (job.status === 'running') {
      cancelRequested = true;
    }
    return getStatus();
  }

  async function getLiveNowPlaying() {
    const cfg = getConfig();
    const { apiKey } = resolveApiKey();
    if (!cfg.username || !apiKey) {
      return { nowPlaying: null, configured: false };
    }
    const nowPlaying = await fetchNowPlaying(cfg.username, apiKey);
    return { nowPlaying, configured: true, username: cfg.username };
  }

  return {
    getStatus,
    startSync,
    cancelSync,
    getLiveNowPlaying,
  };
}
