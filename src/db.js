import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ALBUM_OVERRIDES,
  normalizeText,
  parseCSV,
  parseScrobbleTimestamp,
} from './csv.js';

export function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS datasets (
      id INTEGER PRIMARY KEY,
      filename TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      file_mtime REAL NOT NULL,
      imported_at TEXT NOT NULL,
      total_rows INTEGER NOT NULL,
      inferred_albums INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS album_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      needle TEXT NOT NULL,
      needle_norm TEXT NOT NULL UNIQUE,
      album_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scrobbles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uts INTEGER NOT NULL,
      utc_time TEXT,
      year INTEGER,
      month TEXT,
      day TEXT,
      hour INTEGER,
      dow INTEGER,
      artist TEXT,
      artist_norm TEXT,
      album_raw TEXT,
      album TEXT,
      album_norm TEXT,
      album_inferred INTEGER DEFAULT 0,
      track TEXT,
      track_norm TEXT,
      artist_mbid TEXT,
      album_mbid TEXT,
      track_mbid TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS artwork_cache (
      cache_key TEXT PRIMARY KEY,
      image_url TEXT NOT NULL,
      source TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS artist_rules (
      artist_norm TEXT PRIMARY KEY,
      artist TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('block', 'allow')),
      reason TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scrobbles_uts ON scrobbles(uts);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_day ON scrobbles(day);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_month ON scrobbles(month);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_year ON scrobbles(year);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_hour ON scrobbles(hour);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_dow ON scrobbles(dow);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_artist ON scrobbles(artist);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_album ON scrobbles(album);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_track ON scrobbles(track);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_artist_norm ON scrobbles(artist_norm);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_album_norm ON scrobbles(album_norm);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_track_norm ON scrobbles(track_norm);
    CREATE INDEX IF NOT EXISTS idx_scrobbles_dedupe ON scrobbles(uts, artist_norm, track_norm);
  `);

  const cols = db.prepare('PRAGMA table_info(scrobbles)').all().map((c) => c.name);
  if (!cols.includes('is_non_music')) {
    db.exec('ALTER TABLE scrobbles ADD COLUMN is_non_music INTEGER DEFAULT 0;');
  }
  if (!cols.includes('non_music_reason')) {
    db.exec("ALTER TABLE scrobbles ADD COLUMN non_music_reason TEXT DEFAULT '';");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_scrobbles_non_music ON scrobbles(is_non_music);');

  seedOverrides(db);

  const rulesVersion = getSetting(db, 'non_music_rules_version', '');
  if (rulesVersion !== NON_MUSIC_RULES_VERSION) {
    recomputeNonMusicFlags(db);
    setSetting(db, 'non_music_rules_version', NON_MUSIC_RULES_VERSION);
  }

  return db;
}

const NON_MUSIC_RULES_VERSION = '1';
const AD_RE = /\b(advertisement|sponsored|anuncio)\b/i;
const YT_KW_RE =
  /\b(podcast|cortes|react|reaction|gameplay|hardware|investidor|financas|vlog|tutorial|unboxing|review|entrevista|ao vivo|gamer|ciencia|noticias|talk flow|flow)\b/i;
const YT_FORMAT_RE = /\[oficial\]|\(oficial\)|\|| l |\?/i;
const MUSIC_COLLAB_RE = /\b(feat\.?|ft\.?|vs\.?|x)\b|,|&| - topic$| - tema$|vevo$/i;

function classifyAutoNonMusic(row) {
  const artist = String(row.artist || '').trim();
  const artistNorm = String(row.artist_norm || '');
  const total = Number(row.total || 0);
  if (!artist || !artistNorm || total <= 0) return '';

  if (AD_RE.test(artistNorm)) return 'anuncio';

  const noAlbumRatio = Number(row.no_album || 0) / total;
  const withMbid = Number(row.with_mbid || 0);
  if (withMbid > 0 || noAlbumRatio < 0.85) return '';

  const uniqRatio = Number(row.uniq_tracks || 0) / total;
  const words = artist.split(/\s+/).length;

  if (YT_KW_RE.test(artistNorm)) return 'canal-youtube';
  if (YT_FORMAT_RE.test(artist)) return 'formato-youtube';
  if (words >= 5 && artist.length >= 32 && !MUSIC_COLLAB_RE.test(artist)) {
    return 'titulo-video';
  }
  if (total >= 8 && uniqRatio >= 0.65 && !MUSIC_COLLAB_RE.test(artist)) {
    return 'padrao-videos';
  }
  return '';
}

export function recomputeNonMusicFlags(db) {
  const manualRules = new Map(
    db
      .prepare('SELECT artist_norm, action FROM artist_rules')
      .all()
      .map((r) => [r.artist_norm, r.action])
  );

  const stats = db
    .prepare(`
      SELECT
        artist_norm,
        MAX(artist) AS artist,
        COUNT(*) AS total,
        SUM(CASE WHEN album = '' THEN 1 ELSE 0 END) AS no_album,
        SUM(CASE WHEN artist_mbid != '' OR album_mbid != '' OR track_mbid != '' THEN 1 ELSE 0 END) AS with_mbid,
        COUNT(DISTINCT track_norm) AS uniq_tracks
      FROM scrobbles
      WHERE artist_norm != ''
      GROUP BY artist_norm
    `)
    .all();

  const flagged = [];
  for (const row of stats) {
    const manual = manualRules.get(row.artist_norm);
    if (manual === 'allow') continue;
    if (manual === 'block') {
      flagged.push({ artistNorm: row.artist_norm, reason: 'manual' });
      continue;
    }
    const reason = classifyAutoNonMusic(row);
    if (reason) {
      flagged.push({ artistNorm: row.artist_norm, reason });
    }
  }

  const updateStmt = db.prepare(
    'UPDATE scrobbles SET is_non_music = 1, non_music_reason = ? WHERE artist_norm = ?'
  );

  db.exec('BEGIN');
  try {
    db.exec("UPDATE scrobbles SET is_non_music = 0, non_music_reason = '' WHERE is_non_music != 0;");
    for (const item of flagged) {
      updateStmt.run(item.reason, item.artistNorm);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return flagged.length;
}

export function setArtistRule(db, { artist, action }) {
  const cleanArtist = String(artist || '').trim();
  const artistNorm = normalizeText(cleanArtist);
  if (!artistNorm || !['block', 'allow'].includes(action)) {
    throw new Error('Informe um artista válido e uma ação ("block" ou "allow").');
  }

  db.prepare(`
    INSERT INTO artist_rules (artist_norm, artist, action, reason, created_at)
    VALUES (?, ?, ?, 'manual', ?)
    ON CONFLICT(artist_norm) DO UPDATE SET
      artist = excluded.artist,
      action = excluded.action,
      reason = 'manual',
      created_at = excluded.created_at
  `).run(artistNorm, cleanArtist, action, new Date().toISOString());

  recomputeNonMusicFlags(db);
  return getNonMusicSummary(db);
}

export function deleteArtistRule(db, artistNorm) {
  const norm = normalizeText(artistNorm);
  if (!norm) {
    throw new Error('Artista inválido.');
  }
  db.prepare('DELETE FROM artist_rules WHERE artist_norm = ?').run(norm);
  recomputeNonMusicFlags(db);
  return getNonMusicSummary(db);
}

export function getNonMusicSummary(db) {
  const totals = db
    .prepare(`
      SELECT
        COUNT(*) AS hiddenPlays,
        COUNT(DISTINCT artist_norm) AS hiddenArtists
      FROM scrobbles
      WHERE is_non_music = 1
    `)
    .get();

  const hidden = db
    .prepare(`
      SELECT
        artist_norm AS artistNorm,
        MAX(artist) AS artist,
        COUNT(*) AS plays,
        MAX(non_music_reason) AS reason
      FROM scrobbles
      WHERE is_non_music = 1 AND artist_norm != ''
      GROUP BY artist_norm
      ORDER BY plays DESC, artist ASC
      LIMIT 120
    `)
    .all()
    .map((r) => ({ ...r }));

  const allowed = db
    .prepare(`
      SELECT artist_norm AS artistNorm, artist, created_at AS createdAt
      FROM artist_rules
      WHERE action = 'allow'
      ORDER BY created_at DESC
    `)
    .all()
    .map((r) => ({ ...r }));

  return {
    hiddenPlays: totals?.hiddenPlays || 0,
    hiddenArtists: totals?.hiddenArtists || 0,
    hidden,
    allowed,
  };
}

export function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value ?? ''));
}

export function getAllSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export function getArtworkCache(db, cacheKey) {
  return db
    .prepare('SELECT cache_key, image_url, source, updated_at FROM artwork_cache WHERE cache_key = ?')
    .get(cacheKey);
}

export function setArtworkCache(db, cacheKey, imageUrl, source) {
  db.prepare(`
    INSERT INTO artwork_cache (cache_key, image_url, source, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      image_url = excluded.image_url,
      source = excluded.source,
      updated_at = excluded.updated_at
  `).run(cacheKey, String(imageUrl || ''), String(source || 'none'), new Date().toISOString());
}

export function seedOverrides(db) {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM album_overrides').get();
  if (count > 0) return;

  const now = new Date().toISOString();
  const insert = db.prepare(
    'INSERT OR IGNORE INTO album_overrides (needle, needle_norm, album_name, created_at) VALUES (?, ?, ?, ?)'
  );
  db.exec('BEGIN');
  try {
    for (const [needle, albumName] of DEFAULT_ALBUM_OVERRIDES) {
      const needleNorm = normalizeText(needle);
      if (needleNorm) {
        insert.run(needle, needleNorm, albumName, now);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function loadOverrides(db) {
  return db
    .prepare('SELECT id, needle, needle_norm, album_name, created_at FROM album_overrides ORDER BY id ASC')
    .all()
    .map((r) => ({ ...r }));
}

function matchOverride(trackNorm, overrides) {
  for (const rule of overrides) {
    if (rule.needle_norm && trackNorm.includes(rule.needle_norm)) {
      return rule.album_name;
    }
  }
  return '';
}

export function applyOverrides(db) {
  const overrides = loadOverrides(db);
  const rows = db
    .prepare("SELECT id, track_norm FROM scrobbles WHERE album_raw = ''")
    .all();

  const updateStmt = db.prepare(
    'UPDATE scrobbles SET album = ?, album_norm = ?, album_inferred = ? WHERE id = ?'
  );

  let inferredCount = 0;
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      const inferred = matchOverride(row.track_norm || '', overrides);
      if (inferred) {
        inferredCount++;
        updateStmt.run(inferred, normalizeText(inferred), 1, row.id);
      } else {
        updateStmt.run('', '', 0, row.id);
      }
    }
    db.prepare('UPDATE datasets SET inferred_albums = ? WHERE id = 1').run(inferredCount);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recomputeNonMusicFlags(db);
  return inferredCount;
}

export function importCSV(db, { filename, content, fileSize = 0, fileMtime = 0 }) {
  const { headers, rows } = parseCSV(content);
  if (!headers.includes('artist') || !headers.includes('track')) {
    throw new Error('CSV inválido: cabeçalhos obrigatórios "artist" e "track" não encontrados.');
  }

  const overrides = loadOverrides(db);
  const insertStmt = db.prepare(`
    INSERT INTO scrobbles (
      uts, utc_time, year, month, day, hour, dow,
      artist, artist_norm, album_raw, album, album_norm, album_inferred,
      track, track_norm, artist_mbid, album_mbid, track_mbid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let totalRows = 0;
  let inferredAlbums = 0;

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM scrobbles; DELETE FROM datasets;');

    for (const row of rows) {
      const artist = row.artist || '';
      const track = row.track || '';
      if (!artist && !track) continue;

      const { uts, year, month, day, hour, dow } = parseScrobbleTimestamp(row);
      const albumRaw = row.album || '';
      const trackNorm = normalizeText(track);
      let album = albumRaw;
      let albumInferred = 0;

      if (!albumRaw) {
        const matched = matchOverride(trackNorm, overrides);
        if (matched) {
          album = matched;
          albumInferred = 1;
          inferredAlbums++;
        }
      }

      insertStmt.run(
        uts,
        row.utc_time || '',
        year,
        month,
        day,
        hour,
        dow,
        artist,
        normalizeText(artist),
        albumRaw,
        album,
        normalizeText(album),
        albumInferred,
        track,
        trackNorm,
        row.artist_mbid || '',
        row.album_mbid || '',
        row.track_mbid || ''
      );
      totalRows++;
    }

    db.prepare(`
      INSERT INTO datasets (id, filename, file_size, file_mtime, imported_at, total_rows, inferred_albums)
      VALUES (1, ?, ?, ?, ?, ?, ?)
    `).run(filename, fileSize, fileMtime, new Date().toISOString(), totalRows, inferredAlbums);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  recomputeNonMusicFlags(db);
  return {
    filename,
    totalRows,
    inferredAlbums,
  };
}

export function insertApiScrobbles(db, tracks, { replaceAll = false, username = '' } = {}) {
  const overrides = loadOverrides(db);
  const existsStmt = db.prepare(
    'SELECT 1 FROM scrobbles WHERE uts = ? AND artist_norm = ? AND track_norm = ? LIMIT 1'
  );
  const insertStmt = db.prepare(`
    INSERT INTO scrobbles (
      uts, utc_time, year, month, day, hour, dow,
      artist, artist_norm, album_raw, album, album_norm, album_inferred,
      track, track_norm, artist_mbid, album_mbid, track_mbid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let inserted = 0;
  let skipped = 0;

  db.exec('BEGIN');
  try {
    if (replaceAll) {
      db.exec('DELETE FROM scrobbles;');
    }

    for (const item of tracks) {
      const uts = Number.parseInt(item.uts, 10);
      const artist = String(item.artist || '').trim();
      const track = String(item.track || '').trim();
      if (!Number.isFinite(uts) || uts <= 0 || (!artist && !track)) {
        skipped++;
        continue;
      }

      const artistNorm = normalizeText(artist);
      const trackNorm = normalizeText(track);

      if (!replaceAll) {
        const dup = existsStmt.get(uts, artistNorm, trackNorm);
        if (dup) {
          skipped++;
          continue;
        }
      }

      const { year, month, day, hour, dow } = parseScrobbleTimestamp({ uts });
      const albumRaw = String(item.album || '').trim();
      let album = albumRaw;
      let albumInferred = 0;

      if (!albumRaw) {
        const matched = matchOverride(trackNorm, overrides);
        if (matched) {
          album = matched;
          albumInferred = 1;
        }
      }

      insertStmt.run(
        uts,
        item.utcTime || '',
        year,
        month,
        day,
        hour,
        dow,
        artist,
        artistNorm,
        albumRaw,
        album,
        normalizeText(album),
        albumInferred,
        track,
        trackNorm,
        item.artistMbid || '',
        item.albumMbid || '',
        item.trackMbid || ''
      );
      inserted++;
    }

    const totals = db
      .prepare(
        'SELECT COUNT(*) AS totalRows, COALESCE(SUM(CASE WHEN album_inferred = 1 THEN 1 ELSE 0 END), 0) AS inferredAlbums FROM scrobbles'
      )
      .get();

    const label = username ? `Last.fm API (@${username})` : 'Last.fm API';
    db.prepare(`
      INSERT INTO datasets (id, filename, file_size, file_mtime, imported_at, total_rows, inferred_albums)
      VALUES (1, ?, 0, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        filename = excluded.filename,
        file_size = excluded.file_size,
        file_mtime = excluded.file_mtime,
        imported_at = excluded.imported_at,
        total_rows = excluded.total_rows,
        inferred_albums = excluded.inferred_albums
    `).run(label, Date.now(), new Date().toISOString(), totals.totalRows, totals.inferredAlbums);

    db.exec('COMMIT');
    recomputeNonMusicFlags(db);
    return {
      inserted,
      skipped,
      totalRows: totals.totalRows,
      inferredAlbums: totals.inferredAlbums,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function autoImportWorkspaceCSV(db, workspaceDir) {
  const existing = db.prepare('SELECT * FROM datasets WHERE id = 1').get();
  if (existing && existing.filename && existing.filename.startsWith('Last.fm API')) {
    return {
      filename: existing.filename,
      totalRows: existing.total_rows,
      inferredAlbums: existing.inferred_albums,
      cached: true,
    };
  }

  const entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
  const csvFiles = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.csv'))
    .map((entry) => {
      const fullPath = path.join(workspaceDir, entry.name);
      const stat = fs.statSync(fullPath);
      const isRecentTracks = entry.name.toLowerCase().startsWith('recenttracks-');
      return {
        name: entry.name,
        fullPath,
        size: stat.size,
        mtime: stat.mtimeMs,
        priority: isRecentTracks ? 1 : 0,
      };
    })
    .sort((a, b) => b.priority - a.priority || b.mtime - a.mtime);

  if (csvFiles.length === 0) {
    return null;
  }

  const target = csvFiles[0];
  if (
    existing &&
    existing.filename === target.name &&
    existing.file_size === target.size &&
    Math.abs(existing.file_mtime - target.mtime) < 1
  ) {
    return {
      filename: existing.filename,
      totalRows: existing.total_rows,
      inferredAlbums: existing.inferred_albums,
      cached: true,
    };
  }

  const content = fs.readFileSync(target.fullPath, 'utf8');
  const result = importCSV(db, {
    filename: target.name,
    content,
    fileSize: target.size,
    fileMtime: target.mtime,
  });
  return { ...result, cached: false };
}

/**
 * Shared parameterized WHERE builder across all analytics & history queries.
 */
export function buildWhereClause(params = {}) {
  const clauses = [];
  const values = [];

  const q = normalizeText(params.q);
  if (q) {
    const like = `%${q}%`;
    clauses.push('(artist_norm LIKE ? OR album_norm LIKE ? OR track_norm LIKE ?)');
    values.push(like, like, like);
  }

  if (params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)) {
    clauses.push('day >= ?');
    values.push(params.from);
  }

  if (params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)) {
    clauses.push('day <= ?');
    values.push(params.to);
  }

  if (params.year !== undefined && params.year !== '' && params.year !== null) {
    const yearNum = Number.parseInt(params.year, 10);
    if (Number.isFinite(yearNum)) {
      clauses.push('year = ?');
      values.push(yearNum);
    }
  }

  if (params.month && /^\d{4}-\d{2}$/.test(params.month)) {
    clauses.push('month = ?');
    values.push(params.month);
  }

  if (params.artist) {
    clauses.push('artist = ?');
    values.push(params.artist);
  }

  if (params.album) {
    clauses.push('album = ?');
    values.push(params.album);
  }

  if (params.track) {
    clauses.push('track = ?');
    values.push(params.track);
  }

  if (params.hour !== undefined && params.hour !== '' && params.hour !== null) {
    const hourNum = Number.parseInt(params.hour, 10);
    if (Number.isFinite(hourNum) && hourNum >= 0 && hourNum <= 23) {
      clauses.push('hour = ?');
      values.push(hourNum);
    }
  }

  if (params.dow !== undefined && params.dow !== '' && params.dow !== null) {
    const dowNum = Number.parseInt(params.dow, 10);
    if (Number.isFinite(dowNum) && dowNum >= 0 && dowNum <= 6) {
      clauses.push('dow = ?');
      values.push(dowNum);
    }
  }

  if (params.musicOnly === '1' || params.musicOnly === true) {
    clauses.push('is_non_music = 0');
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return { whereSql, values };
}
