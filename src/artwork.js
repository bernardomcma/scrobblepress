import { normalizeText } from './csv.js';
import { getArtworkCache, setArtworkCache, getSetting } from './db.js';

const API_TIMEOUT_MS = 6000;
const IMAGE_TIMEOUT_MS = 8000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const EMPTY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const BATCH_CONCURRENCY = 6;
const LASTFM_PLACEHOLDER_HASH = '2a96cbd8b46e442fc41c2b86b821562f';

const ALLOWED_IMAGE_DOMAINS = [
  'mzstatic.com',
  'dzcdn.net',
  'deezer.com',
  'lastfm.freetls.fastly.net',
  'coverartarchive.org',
  'archive.org',
];

function isAllowedImageHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return ALLOWED_IMAGE_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

function isAllowedHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return parsed.protocol === 'https:' && isAllowedImageHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function toProxyUrl(url) {
  return url ? `/api/image-proxy?url=${encodeURIComponent(url)}` : '';
}

function upscaleItunesArtwork(url) {
  if (!url) return '';
  return String(url).replace(/\/\d+x\d+bb(\.[a-z]+)$/i, '/1000x1000bb$1');
}

function upscaleMzStaticArtist(url) {
  if (!url) return '';
  return String(url).replace(/\/\d+x\d+[a-z]*\.(png|jpe?g|webp)$/i, '/1000x1000cc.jpg');
}

async function fetchJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    headers: {
      'User-Agent': 'ScrobblePress/2.0',
      Accept: 'application/json',
    },
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

function buildCacheKey({ type, artist, album, track }) {
  const normArtist = normalizeText(artist);
  if (type === 'artist') {
    return `artist_v2::${normArtist}`;
  }
  if (type === 'album') {
    return `album::${normArtist}::${normalizeText(album)}`;
  }
  return `track::${normArtist}::${normalizeText(track)}`;
}

function pickBestArtist(list, artist, nameField = 'name') {
  if (!Array.isArray(list) || list.length === 0) return null;
  const targetLower = String(artist || '').trim().toLowerCase();
  const targetNorm = normalizeText(artist);
  return (
    list.find((item) => String(item?.[nameField] || '').trim().toLowerCase() === targetLower) ||
    list.find((item) => normalizeText(item?.[nameField]) === targetNorm) ||
    list[0]
  );
}

function pickBestItunesMatch(results, artist, title, titleField) {
  if (!Array.isArray(results) || results.length === 0) return null;
  const normArtist = normalizeText(artist);
  const normTitle = normalizeText(title);

  const exactBoth = results.find(
    (r) =>
      normalizeText(r.artistName) === normArtist &&
      normalizeText(r[titleField]) === normTitle
  );
  if (exactBoth) return exactBoth;

  const partialBoth = results.find((r) => {
    const a = normalizeText(r.artistName);
    const t = normalizeText(r[titleField]);
    const artistOk = !normArtist || a.includes(normArtist) || normArtist.includes(a);
    const titleOk = !normTitle || t.includes(normTitle) || normTitle.includes(t);
    return artistOk && titleOk;
  });
  if (partialBoth) return partialBoth;

  const artistOnly = results.find((r) => {
    const a = normalizeText(r.artistName);
    return normArtist && (a.includes(normArtist) || normArtist.includes(a));
  });
  return artistOnly || results[0];
}

function pickBestDeezerMatch(list, artist, title) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const normArtist = normalizeText(artist);
  const normTitle = normalizeText(title);

  return (
    list.find(
      (item) =>
        normalizeText(item?.artist?.name) === normArtist &&
        normalizeText(item?.title) === normTitle
    ) ||
    list.find((item) => {
      const a = normalizeText(item?.artist?.name);
      const t = normalizeText(item?.title);
      return (
        (!normArtist || a.includes(normArtist) || normArtist.includes(a)) &&
        (!normTitle || t.includes(normTitle) || normTitle.includes(t))
      );
    }) ||
    list[0]
  );
}

function getLastfmApiKey(db) {
  return (
    getSetting(db, 'lastfm_api_key', '').trim() ||
    String(process.env.LASTFM_API_KEY || '').trim()
  );
}

function pickLastfmImage(images) {
  if (!Array.isArray(images)) return '';
  const ordered = ['mega', 'extralarge', 'large', 'medium'];
  for (const size of ordered) {
    const candidate = images.find((img) => img?.size === size)?.['#text'] || '';
    if (
      candidate &&
      !candidate.includes(LASTFM_PLACEHOLDER_HASH) &&
      isAllowedHttpsUrl(candidate)
    ) {
      return candidate;
    }
  }
  return '';
}

async function lookupAppleMusicArtistPortrait(artist) {
  try {
    const it = await fetchJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=musicArtist&limit=5`
    );
    const match = pickBestArtist(it?.results, artist, 'artistName');
    const linkUrl = match?.artistLinkUrl || '';
    if (!linkUrl || !linkUrl.startsWith('https://music.apple.com/')) {
      return '';
    }

    const pageRes = await fetch(linkUrl, {
      signal: AbortSignal.timeout(5000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html',
      },
    });
    if (!pageRes.ok) return '';

    const html = await pageRes.text();
    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const rawOg = ogMatch?.[1] || '';
    if (!rawOg || !rawOg.includes('mzstatic.com/image/thumb/')) {
      return '';
    }
    const upscaled = upscaleMzStaticArtist(rawOg);
    return isAllowedHttpsUrl(upscaled) ? upscaled : '';
  } catch {
    return '';
  }
}

async function lookupArtistArtwork(artist) {
  if (!artist) return { url: '', source: 'none' };

  const applePortrait = await lookupAppleMusicArtistPortrait(artist);
  if (applePortrait) {
    return { url: applePortrait, source: 'apple-music' };
  }

  try {
    const dz = await fetchJson(
      `https://api.deezer.com/search/artist?q=${encodeURIComponent(artist)}&limit=5`
    );
    const match = pickBestArtist(dz?.data, artist, 'name');
    const dzUrl = match?.picture_xl || match?.picture_big || match?.picture_medium || '';
    if (dzUrl && isAllowedHttpsUrl(dzUrl)) {
      return { url: dzUrl, source: 'deezer' };
    }
  } catch {
    // Fall through to iTunes album art fallback
  }

  try {
    const it = await fetchJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=album&limit=3`
    );
    const match = pickBestItunesMatch(it?.results, artist, '', 'collectionName');
    const url = upscaleItunesArtwork(match?.artworkUrl100 || '');
    if (url && isAllowedHttpsUrl(url)) return { url, source: 'itunes' };
  } catch {
    // Ignore
  }

  return { url: '', source: 'none' };
}

async function lookupLastfmAlbum(db, artist, album) {
  const apiKey = getLastfmApiKey(db);
  if (!apiKey || !artist || !album) return '';
  try {
    const params = new URLSearchParams({
      method: 'album.getinfo',
      artist,
      album,
      autocorrect: '1',
      api_key: apiKey,
      format: 'json',
    });
    const data = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${params.toString()}`);
    return pickLastfmImage(data?.album?.image);
  } catch {
    return '';
  }
}

async function lookupLastfmTrack(db, artist, track) {
  const apiKey = getLastfmApiKey(db);
  if (!apiKey || !artist || !track) return '';
  try {
    const params = new URLSearchParams({
      method: 'track.getinfo',
      artist,
      track,
      autocorrect: '1',
      api_key: apiKey,
      format: 'json',
    });
    const data = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${params.toString()}`);
    return pickLastfmImage(data?.track?.album?.image);
  } catch {
    return '';
  }
}

async function lookupAlbumArtwork(db, artist, album) {
  if (!album) return { url: '', source: 'none' };
  const query = [artist, album].filter(Boolean).join(' ');

  try {
    const it = await fetchJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=5`
    );
    const match = pickBestItunesMatch(it?.results, artist, album, 'collectionName');
    const url = upscaleItunesArtwork(match?.artworkUrl100 || '');
    if (url && isAllowedHttpsUrl(url)) return { url, source: 'itunes' };
  } catch {
    // Fall through to Deezer
  }

  try {
    const dz = await fetchJson(
      `https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=5`
    );
    const match = pickBestDeezerMatch(dz?.data, artist, album);
    const url = match?.cover_xl || match?.cover_big || '';
    if (url && isAllowedHttpsUrl(url)) {
      return { url, source: 'deezer' };
    }
  } catch {
    // Fall through to Last.fm
  }

  const lfmUrl = await lookupLastfmAlbum(db, artist, album);
  if (lfmUrl) {
    return { url: lfmUrl, source: 'lastfm' };
  }

  return { url: '', source: 'none' };
}

async function lookupTrackArtwork(db, artist, track, album) {
  if (!track) return { url: '', source: 'none' };
  const query = [artist, track].filter(Boolean).join(' ');

  try {
    const it = await fetchJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=5`
    );
    const match = pickBestItunesMatch(it?.results, artist, track, 'trackName');
    const url = upscaleItunesArtwork(match?.artworkUrl100 || '');
    if (url && isAllowedHttpsUrl(url)) return { url, source: 'itunes' };
  } catch {
    // Fall through to Deezer
  }

  try {
    const dz = await fetchJson(
      `https://api.deezer.com/search/track?q=${encodeURIComponent(query)}&limit=5`
    );
    const match = pickBestDeezerMatch(dz?.data, artist, track);
    const url = match?.album?.cover_xl || match?.album?.cover_big || '';
    if (url && isAllowedHttpsUrl(url)) {
      return { url, source: 'deezer' };
    }
  } catch {
    // Fall through to Last.fm / album lookup
  }

  const lfmUrl = await lookupLastfmTrack(db, artist, track);
  if (lfmUrl) {
    return { url: lfmUrl, source: 'lastfm' };
  }

  if (album) {
    return lookupAlbumArtwork(db, artist, album);
  }

  return { url: '', source: 'none' };
}

/**
 * Resolves artist, album, or track artwork URL with persistent SQLite caching.
 */
export async function resolveArtwork(
  db,
  { type, artist = '', album = '', track = '', refresh = false }
) {
  if (!['artist', 'album', 'track'].includes(type)) {
    return { url: '', source: 'none' };
  }

  const cacheKey = buildCacheKey({ type, artist, album, track });
  if (!refresh) {
    const cached = getArtworkCache(db, cacheKey);
    if (cached) {
      if (cached.image_url) {
        return { url: cached.image_url, source: cached.source };
      }
      const ageMs = Date.now() - Date.parse(cached.updated_at || '');
      if (Number.isFinite(ageMs) && ageMs < EMPTY_CACHE_TTL_MS) {
        return { url: '', source: cached.source || 'none' };
      }
    }
  }

  let result = { url: '', source: 'none' };
  if (type === 'artist') {
    result = await lookupArtistArtwork(artist);
  } else if (type === 'album') {
    result = await lookupAlbumArtwork(db, artist, album);
  } else {
    result = await lookupTrackArtwork(db, artist, track, album);
  }

  setArtworkCache(db, cacheKey, result.url, result.source);
  return result;
}

/**
 * Resolves up to 60 artwork requests with bounded concurrency and returns proxied URLs keyed by item.key.
 */
export async function resolveArtworkBatch(db, items) {
  const list = Array.isArray(items) ? items.slice(0, 60) : [];
  const results = {};
  let cursor = 0;

  async function worker() {
    while (cursor < list.length) {
      const idx = cursor++;
      const item = list[idx];
      if (!item || !item.key) continue;
      try {
        const res = await resolveArtwork(db, {
          type: item.type,
          artist: item.artist || '',
          album: item.album || '',
          track: item.track || '',
        });
        results[item.key] = toProxyUrl(res.url);
      } catch {
        results[item.key] = '';
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(BATCH_CONCURRENCY, list.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

/**
 * Safely fetches an external artwork image from an allowlisted music CDN.
 */
export async function proxyArtworkImage(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    const err = new Error('URL de imagem inválida.');
    err.statusCode = 400;
    throw err;
  }

  if (parsed.protocol !== 'https:') {
    const err = new Error('Apenas URLs HTTPS são permitidas.');
    err.statusCode = 400;
    throw err;
  }

  if (!isAllowedImageHost(parsed.hostname)) {
    const err = new Error('Domínio de imagem não permitido.');
    err.statusCode = 403;
    throw err;
  }

  const res = await fetch(parsed.toString(), {
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    headers: {
      'User-Agent': 'ScrobblePress/2.0',
      Accept: 'image/*',
    },
  });

  if (!res.ok) {
    const err = new Error(`Falha ao buscar imagem (${res.status}).`);
    err.statusCode = 502;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.toLowerCase().startsWith('image/')) {
    const err = new Error('O recurso retornado não é uma imagem válida.');
    err.statusCode = 502;
    throw err;
  }

  const contentLength = Number.parseInt(res.headers.get('content-length') || '0', 10);
  if (contentLength > MAX_IMAGE_BYTES) {
    const err = new Error('Imagem excede o limite de 10 MB.');
    err.statusCode = 413;
    throw err;
  }

  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
    const err = new Error('Imagem excede o limite de 10 MB.');
    err.statusCode = 413;
    throw err;
  }

  return {
    buffer: Buffer.from(arrayBuffer),
    contentType,
  };
}
