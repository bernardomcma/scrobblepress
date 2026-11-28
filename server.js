import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openDatabase,
  autoImportWorkspaceCSV,
  importCSV,
  loadOverrides,
  applyOverrides,
  getNonMusicSummary,
  setArtistRule,
  deleteArtistRule,
} from './src/db.js';
import { normalizeText, formatCSV } from './src/csv.js';
import { createSyncManager } from './src/lastfm.js';
import {
  getMeta,
  getOverview,
  getRankings,
  getTimeline,
  getHabits,
  getInsights,
  getEntityDetail,
  getScrobbles,
  getExportRows,
  getReplayCardData,
} from './src/analytics.js';
import {
  resolveArtwork,
  resolveArtworkBatch,
  proxyArtworkImage,
  toProxyUrl,
} from './src/artwork.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_PATH = path.join(__dirname, 'data', 'lastfm.db');
const ENV_PATH = path.join(__dirname, '.env');
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const MAX_BODY_BYTES = 50 * 1024 * 1024;

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const rawVal = trimmed.slice(eq + 1).trim();
    const val = rawVal.replace(/^['"]|['"]$/g, '');
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(ENV_PATH);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const db = openDatabase(DB_PATH);
const bootImport = autoImportWorkspaceCSV(db, __dirname);
const syncManager = createSyncManager(db, __dirname);

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(payload);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Payload excede o limite de 50 MB.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function extractFilters(searchParams) {
  return {
    q: searchParams.get('q') || '',
    from: searchParams.get('from') || '',
    to: searchParams.get('to') || '',
    year: searchParams.get('year') || '',
    month: searchParams.get('month') || '',
    artist: searchParams.get('artist') || '',
    album: searchParams.get('album') || '',
    track: searchParams.get('track') || '',
    hour: searchParams.get('hour') || '',
    dow: searchParams.get('dow') || '',
    musicOnly: searchParams.get('musicOnly') ?? '1',
  };
}

function serveStatic(reqPath, res) {
  const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    sendError(res, 403, 'Acesso negado.');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        sendError(res, 404, 'Arquivo não encontrado.');
      } else {
        sendError(res, 500, 'Erro ao ler arquivo estático.');
      }
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const params = url.searchParams;

    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'Método não permitido.');
        return;
      }
      serveStatic(pathname, res);
      return;
    }

    const filters = extractFilters(params);

    if (req.method === 'GET' && pathname === '/api/meta') {
      sendJson(res, 200, getMeta(db));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      sendJson(res, 200, getOverview(db, filters));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/rankings') {
      const limit = params.get('limit') || '10';
      sendJson(res, 200, getRankings(db, filters, limit));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/replay-card') {
      const card = getReplayCardData(db, filters);
      const refresh = params.get('refresh') === '1';
      const topArtist = card.artists[0];
      const topTrack = card.tracks[0];
      const topAlbum = card.albums[0];

      const [artistRes, trackRes, albumRes] = await Promise.allSettled([
        topArtist
          ? resolveArtwork(db, { type: 'artist', artist: topArtist.name, refresh })
          : Promise.resolve({ url: '', source: 'none' }),
        topTrack
          ? resolveArtwork(db, {
              type: 'track',
              artist: topTrack.artist,
              track: topTrack.name,
              album: topTrack.album,
              refresh,
            })
          : Promise.resolve({ url: '', source: 'none' }),
        topAlbum
          ? resolveArtwork(db, {
              type: 'album',
              artist: topAlbum.artist,
              album: topAlbum.name,
              refresh,
            })
          : Promise.resolve({ url: '', source: 'none' }),
      ]);

      sendJson(res, 200, {
        ...card,
        artwork: {
          artist:
            artistRes.status === 'fulfilled' ? toProxyUrl(artistRes.value?.url) : '',
          track:
            trackRes.status === 'fulfilled' ? toProxyUrl(trackRes.value?.url) : '',
          album:
            albumRes.status === 'fulfilled' ? toProxyUrl(albumRes.value?.url) : '',
        },
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/artwork') {
      const type = params.get('type') || '';
      const artist = params.get('artist') || '';
      const album = params.get('album') || '';
      const track = params.get('track') || '';
      const refresh = params.get('refresh') === '1';
      if (!['artist', 'album', 'track'].includes(type)) {
        sendError(res, 400, 'Informe "type" (artist|album|track).');
        return;
      }
      const result = await resolveArtwork(db, { type, artist, album, track, refresh });
      sendJson(res, 200, {
        url: toProxyUrl(result.url),
        source: result.source,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/artwork/batch') {
      const rawBody = await readBody(req, 1024 * 1024);
      const body = JSON.parse(rawBody || '{}');
      const results = await resolveArtworkBatch(db, body.items);
      sendJson(res, 200, { results });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/image-proxy') {
      const rawUrl = params.get('url') || '';
      const { buffer, contentType } = await proxyArtworkImage(rawUrl);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(buffer);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/timeline') {
      const granularity = params.get('granularity') || 'auto';
      sendJson(res, 200, getTimeline(db, filters, granularity));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/habits') {
      const year = params.get('heatmapYear') || '';
      sendJson(res, 200, getHabits(db, filters, year));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/insights') {
      sendJson(res, 200, getInsights(db, filters));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/entity') {
      const type = params.get('type') || '';
      const name = params.get('name') || '';
      if (!['artist', 'album', 'track'].includes(type) || !name) {
        sendError(res, 400, 'Informe "type" (artist|album|track) e "name".');
        return;
      }
      sendJson(res, 200, getEntityDetail(db, filters, { type, name }));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/scrobbles') {
      sendJson(
        res,
        200,
        getScrobbles(db, filters, {
          page: params.get('page') || 1,
          size: params.get('size') || 50,
          sort: params.get('sort') || 'uts',
          dir: params.get('dir') || 'desc',
        })
      );
      return;
    }

    if (req.method === 'GET' && pathname === '/api/export') {
      const format = (params.get('format') || 'csv').toLowerCase();
      const rows = getExportRows(db, filters);
      if (format === 'json') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="lastfm-filtrado.json"',
        });
        res.end(JSON.stringify(rows, null, 2));
        return;
      }

      const csv = formatCSV(rows, ['uts', 'utc_time', 'day', 'artist', 'track', 'album', 'album_inferred']);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="lastfm-filtrado.csv"',
      });
      res.end(csv);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/upload') {
      const contentType = req.headers['content-type'] || '';
      const rawBody = await readBody(req);
      let filename = 'upload.csv';
      let content = rawBody;

      if (contentType.includes('application/json')) {
        const parsed = JSON.parse(rawBody);
        filename = path.basename(parsed.filename || 'upload.csv');
        content = parsed.content || '';
      } else {
        const headerName = req.headers['x-filename'];
        if (typeof headerName === 'string' && headerName.trim()) {
          filename = path.basename(decodeURIComponent(headerName.trim()));
        }
      }

      if (!content.trim()) {
        sendError(res, 400, 'Arquivo CSV vazio.');
        return;
      }

      const summary = importCSV(db, {
        filename,
        content,
        fileSize: Buffer.byteLength(content, 'utf8'),
        fileMtime: Date.now(),
      });
      sendJson(res, 200, { ok: true, ...summary });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/overrides') {
      sendJson(res, 200, { overrides: loadOverrides(db) });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/music-filter') {
      sendJson(res, 200, getNonMusicSummary(db));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/music-filter/rule') {
      const rawBody = await readBody(req, 1024 * 1024);
      const body = JSON.parse(rawBody || '{}');
      const summary = setArtistRule(db, {
        artist: body.artist,
        action: body.action,
      });
      sendJson(res, 200, { ok: true, ...summary });
      return;
    }

    const musicRuleMatch = pathname.match(/^\/api\/music-filter\/rule\/(.+)$/);
    if (req.method === 'DELETE' && musicRuleMatch) {
      const artistNorm = decodeURIComponent(musicRuleMatch[1]);
      const summary = deleteArtistRule(db, artistNorm);
      sendJson(res, 200, { ok: true, ...summary });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/lastfm/status') {
      sendJson(res, 200, syncManager.getStatus());
      return;
    }

    if (req.method === 'POST' && pathname === '/api/lastfm/sync') {
      const rawBody = await readBody(req, 1024 * 1024);
      const body = JSON.parse(rawBody || '{}');
      const status = await syncManager.startSync({
        username: body.username,
        apiKey: body.apiKey,
        mode: body.mode,
      });
      sendJson(res, 202, { ok: true, ...status });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/lastfm/cancel') {
      sendJson(res, 200, { ok: true, ...syncManager.cancelSync() });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/lastfm/nowplaying') {
      const np = await syncManager.getLiveNowPlaying();
      sendJson(res, 200, np);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/overrides') {
      const rawBody = await readBody(req, 1024 * 1024);
      const body = JSON.parse(rawBody || '{}');
      const needle = String(body.needle || '').trim();
      const albumName = String(body.albumName || '').trim();
      const needleNorm = normalizeText(needle);

      if (!needleNorm || !albumName) {
        sendError(res, 400, 'Preencha o trecho da faixa e o nome do álbum.');
        return;
      }

      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO album_overrides (needle, needle_norm, album_name, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(needle_norm) DO UPDATE SET
          needle = excluded.needle,
          album_name = excluded.album_name
      `).run(needle, needleNorm, albumName, now);

      const inferredCount = applyOverrides(db);
      sendJson(res, 201, {
        ok: true,
        inferredCount,
        overrides: loadOverrides(db),
      });
      return;
    }

    const overrideMatch = pathname.match(/^\/api\/overrides\/(\d+)$/);
    if (req.method === 'DELETE' && overrideMatch) {
      const id = Number.parseInt(overrideMatch[1], 10);
      const info = db.prepare('DELETE FROM album_overrides WHERE id = ?').run(id);
      if (info.changes === 0) {
        sendError(res, 404, 'Regra não encontrada.');
        return;
      }
      const inferredCount = applyOverrides(db);
      sendJson(res, 200, {
        ok: true,
        inferredCount,
        overrides: loadOverrides(db),
      });
      return;
    }

    sendError(res, 404, 'Rota da API não encontrada.');
  } catch (err) {
    const status = err.statusCode || 500;
    console.error('[API Error]', err);
    sendError(res, status, err.message || 'Erro interno no servidor.');
  }
});

server.listen(PORT, () => {
  console.log(`\nScrobblePress rodando em http://localhost:${PORT}`);
  if (bootImport) {
    const mode = bootImport.cached ? 'cache SQLite' : 'importação CSV';
    console.log(
      `Dataset ativo (${mode}): ${bootImport.filename} — ${bootImport.totalRows.toLocaleString('pt-BR')} audições (${bootImport.inferredAlbums.toLocaleString('pt-BR')} álbuns identificados)`
    );
  } else {
    console.log('Nenhum CSV encontrado na pasta; use a interface para importar um arquivo.');
  }
});
