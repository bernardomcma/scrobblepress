import { buildWhereClause } from './db.js';

const WEEKDAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTH_NAMES_PT = [
  'jan', 'fev', 'mar', 'abr', 'mai', 'jun',
  'jul', 'ago', 'set', 'out', 'nov', 'dez',
];

function formatMonthLabel(ym) {
  const [y, m] = ym.split('-');
  const idx = Number.parseInt(m, 10) - 1;
  return `${MONTH_NAMES_PT[idx] || m}/${y.slice(2)}`;
}

function formatDayLabel(ymd) {
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y.slice(2)}`;
}

function computeStreaks(sortedDays) {
  if (sortedDays.length === 0) return { longestStreak: 0, currentStreak: 0 };

  let longest = 1;
  let run = 1;
  const toUtcDayNumber = (ymd) => Math.floor(Date.parse(`${ymd}T00:00:00Z`) / 86400000);

  let prevNum = toUtcDayNumber(sortedDays[0]);
  for (let i = 1; i < sortedDays.length; i++) {
    const currNum = toUtcDayNumber(sortedDays[i]);
    if (currNum - prevNum === 1) {
      run++;
      if (run > longest) longest = run;
    } else if (currNum > prevNum) {
      run = 1;
    }
    prevNum = currNum;
  }

  return { longestStreak: longest, currentStreak: run };
}

export function getMeta(db) {
  const dataset = db.prepare('SELECT * FROM datasets WHERE id = 1').get();
  const bounds = db
    .prepare('SELECT COUNT(*) AS plays, MIN(day) AS minDate, MAX(day) AS maxDate FROM scrobbles')
    .get();
  const years = db
    .prepare('SELECT DISTINCT year FROM scrobbles WHERE year IS NOT NULL ORDER BY year DESC')
    .all()
    .map((r) => r.year);
  const months = db
    .prepare(
      "SELECT month, COUNT(*) AS count FROM scrobbles WHERE month IS NOT NULL AND month != '' GROUP BY month ORDER BY month DESC"
    )
    .all()
    .map((r) => ({ month: r.month, count: r.count }));
  const { count: overrideCount } = db
    .prepare('SELECT COUNT(*) AS count FROM album_overrides')
    .get();
  const nonMusic = db
    .prepare(
      'SELECT COUNT(*) AS plays, COUNT(DISTINCT artist_norm) AS artists FROM scrobbles WHERE is_non_music = 1'
    )
    .get();

  return {
    dataset: dataset
      ? {
          filename: dataset.filename,
          importedAt: dataset.imported_at,
          totalRows: dataset.total_rows,
          inferredAlbums: dataset.inferred_albums,
        }
      : null,
    totalPlays: bounds.plays || 0,
    minDate: bounds.minDate || null,
    maxDate: bounds.maxDate || null,
    years,
    months,
    overrideCount: overrideCount || 0,
    nonMusicPlays: nonMusic?.plays || 0,
    nonMusicArtists: nonMusic?.artists || 0,
  };
}

export function getOverview(db, filters) {
  const { whereSql, values } = buildWhereClause(filters);

  const agg = db
    .prepare(`
      SELECT
        COUNT(*) AS plays,
        COUNT(DISTINCT CASE WHEN artist != '' THEN artist END) AS artists,
        COUNT(DISTINCT CASE WHEN album != '' THEN album END) AS albums,
        COUNT(DISTINCT CASE WHEN track != '' THEN track || '::' || artist END) AS tracks,
        COUNT(DISTINCT day) AS activeDays,
        SUM(CASE WHEN album_inferred = 1 THEN 1 ELSE 0 END) AS inferredCount,
        MIN(day) AS minDate,
        MAX(day) AS maxDate
      FROM scrobbles
      ${whereSql}
    `)
    .get(...values);

  const plays = agg.plays || 0;
  const activeDays = agg.activeDays || 0;

  const days = db
    .prepare(`SELECT DISTINCT day FROM scrobbles ${whereSql} ORDER BY day ASC`)
    .all(...values)
    .map((r) => r.day)
    .filter(Boolean);

  const { longestStreak, currentStreak } = computeStreaks(days);

  const topArtist = db
    .prepare(
      `SELECT artist AS name, COUNT(*) AS count FROM scrobbles ${whereSql ? `${whereSql} AND` : 'WHERE'} artist != '' GROUP BY artist ORDER BY count DESC LIMIT 1`
    )
    .get(...values);

  const topAlbum = db
    .prepare(
      `SELECT album AS name, COUNT(*) AS count FROM scrobbles ${whereSql ? `${whereSql} AND` : 'WHERE'} album != '' GROUP BY album ORDER BY count DESC LIMIT 1`
    )
    .get(...values);

  const topTrack = db
    .prepare(
      `SELECT track AS name, artist, COUNT(*) AS count FROM scrobbles ${whereSql ? `${whereSql} AND` : 'WHERE'} track != '' GROUP BY track, artist ORDER BY count DESC LIMIT 1`
    )
    .get(...values);

  const peakDay = db
    .prepare(
      `SELECT day, COUNT(*) AS count FROM scrobbles ${whereSql} GROUP BY day ORDER BY count DESC, day DESC LIMIT 1`
    )
    .get(...values);

  return {
    plays,
    artists: agg.artists || 0,
    albums: agg.albums || 0,
    tracks: agg.tracks || 0,
    activeDays,
    inferredCount: agg.inferredCount || 0,
    minDate: agg.minDate || null,
    maxDate: agg.maxDate || null,
    avgPerDay: activeDays > 0 ? Math.round((plays / activeDays) * 10) / 10 : 0,
    estimatedHours: Math.round(((plays * 3.3) / 60) * 10) / 10,
    longestStreak,
    currentStreak,
    topArtist: topArtist ? { ...topArtist } : null,
    topAlbum: topAlbum ? { ...topAlbum } : null,
    topTrack: topTrack ? { ...topTrack } : null,
    peakDay: peakDay ? { ...peakDay } : null,
  };
}

export function getRankings(db, filters, limit = 10) {
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 10, 1), 50);
  const { whereSql, values } = buildWhereClause(filters);
  const andPrefix = whereSql ? `${whereSql} AND` : 'WHERE';

  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM scrobbles ${whereSql}`).get(...values);
  const denom = total || 1;

  const artists = db
    .prepare(`
      SELECT artist AS name, COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} artist != ''
      GROUP BY artist
      ORDER BY count DESC, artist ASC
      LIMIT ?
    `)
    .all(...values, safeLimit)
    .map((r) => ({ name: r.name, count: r.count, share: Math.round((r.count / denom) * 1000) / 10 }));

  const albums = db
    .prepare(`
      SELECT album AS name, COUNT(*) AS count, MAX(artist) AS artist
      FROM scrobbles
      ${andPrefix} album != ''
      GROUP BY album
      ORDER BY count DESC, album ASC
      LIMIT ?
    `)
    .all(...values, safeLimit)
    .map((r) => ({
      name: r.name,
      artist: r.artist,
      count: r.count,
      share: Math.round((r.count / denom) * 1000) / 10,
    }));

  const tracks = db
    .prepare(`
      SELECT track AS name, artist, COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} track != ''
      GROUP BY track, artist
      ORDER BY count DESC, track ASC
      LIMIT ?
    `)
    .all(...values, safeLimit)
    .map((r) => ({
      name: r.name,
      artist: r.artist,
      count: r.count,
      share: Math.round((r.count / denom) * 1000) / 10,
    }));

  return { total, artists, albums, tracks };
}

export function getReplayCardData(db, filters) {
  const { whereSql, values } = buildWhereClause(filters);
  const andPrefix = whereSql ? `${whereSql} AND` : 'WHERE';

  const agg = db
    .prepare(`
      SELECT
        COUNT(*) AS plays,
        MIN(day) AS minDate,
        MAX(day) AS maxDate
      FROM scrobbles
      ${whereSql}
    `)
    .get(...values);

  const plays = agg?.plays || 0;
  const estimatedMinutes = Math.round(plays * 3.3);

  const artists = db
    .prepare(`
      SELECT artist AS name, COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} artist != ''
      GROUP BY artist
      ORDER BY count DESC, artist ASC
      LIMIT 3
    `)
    .all(...values)
    .map((r) => ({ name: r.name, count: r.count }));

  const tracks = db
    .prepare(`
      SELECT
        track AS name,
        artist,
        MAX(CASE WHEN album != '' THEN album END) AS album,
        COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} track != ''
      GROUP BY track, artist
      ORDER BY count DESC, track ASC
      LIMIT 3
    `)
    .all(...values)
    .map((r) => ({
      name: r.name,
      artist: r.artist,
      album: r.album || '',
      count: r.count,
    }));

  const albums = db
    .prepare(`
      SELECT album AS name, MAX(artist) AS artist, COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} album != ''
      GROUP BY album
      ORDER BY count DESC, album ASC
      LIMIT 3
    `)
    .all(...values)
    .map((r) => ({
      name: r.name,
      artist: r.artist || '',
      count: r.count,
    }));

  return {
    plays,
    estimatedMinutes,
    minDate: agg?.minDate || null,
    maxDate: agg?.maxDate || null,
    artists,
    tracks,
    albums,
  };
}

export function getTimeline(db, filters, requestedGranularity = 'auto') {
  const { whereSql, values } = buildWhereClause(filters);
  const bounds = db
    .prepare(`SELECT MIN(day) AS minDate, MAX(day) AS maxDate FROM scrobbles ${whereSql}`)
    .get(...values);

  if (!bounds.minDate || !bounds.maxDate) {
    return { granularity: 'month', points: [] };
  }

  let granularity = requestedGranularity;
  if (!['day', 'week', 'month', 'year'].includes(granularity)) {
    const spanDays =
      (Date.parse(`${bounds.maxDate}T00:00:00Z`) - Date.parse(`${bounds.minDate}T00:00:00Z`)) /
      86400000;
    if (spanDays <= 65) granularity = 'day';
    else if (spanDays <= 380) granularity = 'week';
    else granularity = 'month';
  }

  let rows;
  if (granularity === 'day') {
    rows = db
      .prepare(
        `SELECT day AS bucket, day AS startDay, day AS endDay, COUNT(*) AS count FROM scrobbles ${whereSql} GROUP BY day ORDER BY bucket ASC`
      )
      .all(...values);
    return {
      granularity,
      points: rows.map((r) => ({
        bucket: r.bucket,
        label: formatDayLabel(r.bucket),
        startDay: r.startDay,
        endDay: r.endDay,
        count: r.count,
      })),
    };
  }

  if (granularity === 'week') {
    rows = db
      .prepare(`
        SELECT
          strftime('%Y-W%W', day) AS bucket,
          MIN(day) AS startDay,
          MAX(day) AS endDay,
          COUNT(*) AS count
        FROM scrobbles
        ${whereSql}
        GROUP BY bucket
        ORDER BY bucket ASC
      `)
      .all(...values);
    return {
      granularity,
      points: rows.map((r) => ({
        bucket: r.bucket,
        label: formatDayLabel(r.startDay),
        startDay: r.startDay,
        endDay: r.endDay,
        count: r.count,
      })),
    };
  }

  if (granularity === 'year') {
    rows = db
      .prepare(`
        SELECT
          CAST(year AS TEXT) AS bucket,
          MIN(day) AS startDay,
          MAX(day) AS endDay,
          COUNT(*) AS count
        FROM scrobbles
        ${whereSql}
        GROUP BY year
        ORDER BY year ASC
      `)
      .all(...values);
    return {
      granularity,
      points: rows.map((r) => ({
        bucket: r.bucket,
        label: r.bucket,
        startDay: r.startDay,
        endDay: r.endDay,
        count: r.count,
      })),
    };
  }

  rows = db
    .prepare(`
      SELECT
        month AS bucket,
        MIN(day) AS startDay,
        MAX(day) AS endDay,
        COUNT(*) AS count
      FROM scrobbles
      ${whereSql}
      GROUP BY month
      ORDER BY month ASC
    `)
    .all(...values);

  return {
    granularity: 'month',
    points: rows.map((r) => ({
      bucket: r.bucket,
      label: formatMonthLabel(r.bucket),
      startDay: r.startDay,
      endDay: r.endDay,
      count: r.count,
    })),
  };
}

export function getHabits(db, filters, requestedYear) {
  const { whereSql, values } = buildWhereClause(filters);

  const hourRows = db
    .prepare(`SELECT hour, COUNT(*) AS count FROM scrobbles ${whereSql} GROUP BY hour`)
    .all(...values);
  const hourMap = new Map(hourRows.map((r) => [r.hour, r.count]));
  const hours = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: `${String(h).padStart(2, '0')}h`,
    count: hourMap.get(h) || 0,
  }));

  const dowRows = db
    .prepare(`SELECT dow, COUNT(*) AS count FROM scrobbles ${whereSql} GROUP BY dow`)
    .all(...values);
  const dowMap = new Map(dowRows.map((r) => [r.dow, r.count]));
  const weekdays = WEEKDAY_LABELS.map((label, dow) => ({
    dow,
    label,
    count: dowMap.get(dow) || 0,
  }));

  const availableYears = db
    .prepare(`SELECT DISTINCT year FROM scrobbles ${whereSql} ORDER BY year DESC`)
    .all(...values)
    .map((r) => r.year)
    .filter(Boolean);

  const parsedYear = Number.parseInt(requestedYear, 10);
  const heatmapYear = availableYears.includes(parsedYear)
    ? parsedYear
    : availableYears[0] || new Date().getFullYear();

  const { whereSql: hmWhere, values: hmValues } = buildWhereClause({
    ...filters,
    year: heatmapYear,
  });

  const dayRows = db
    .prepare(`SELECT day, COUNT(*) AS count FROM scrobbles ${hmWhere} GROUP BY day ORDER BY day ASC`)
    .all(...hmValues);

  let maxCount = 0;
  const days = dayRows.map((r) => {
    if (r.count > maxCount) maxCount = r.count;
    return { day: r.day, count: r.count };
  });

  return {
    hours,
    weekdays,
    heatmap: {
      year: heatmapYear,
      availableYears,
      maxCount,
      days,
    },
  };
}

export function getInsights(db, filters) {
  const { whereSql, values } = buildWhereClause(filters);
  const andPrefix = whereSql ? `${whereSql} AND` : 'WHERE';

  const totals = db
    .prepare(`
      SELECT
        COUNT(*) AS plays,
        COUNT(DISTINCT CASE WHEN artist != '' THEN artist END) AS artists,
        COUNT(DISTINCT CASE WHEN track != '' THEN track || '::' || artist END) AS tracks
      FROM scrobbles
      ${whereSql}
    `)
    .get(...values);

  const plays = totals.plays || 0;
  const top5Rows = db
    .prepare(
      `SELECT COUNT(*) AS count FROM scrobbles ${andPrefix} artist != '' GROUP BY artist ORDER BY count DESC LIMIT 5`
    )
    .all(...values);
  const top5Sum = top5Rows.reduce((acc, r) => acc + r.count, 0);

  const diversity = {
    plays,
    uniqueArtists: totals.artists || 0,
    uniqueTracks: totals.tracks || 0,
    uniqueArtistRatio: plays ? Math.round((totals.artists / plays) * 1000) / 10 : 0,
    uniqueTrackRatio: plays ? Math.round((totals.tracks / plays) * 1000) / 10 : 0,
    top5ArtistShare: plays ? Math.round((top5Sum / plays) * 1000) / 10 : 0,
    avgPlaysPerArtist: totals.artists ? Math.round((plays / totals.artists) * 10) / 10 : 0,
  };

  // Milestones at key scrobble positions in the filtered history
  const candidateTargets = [1, 1000, 5000, 10000, 25000, 50000, 75000, plays];
  const targets = [...new Set(candidateTargets.filter((n) => n >= 1 && n <= plays))].sort(
    (a, b) => a - b
  );
  const milestoneStmt = db.prepare(
    `SELECT uts, utc_time, day, artist, track, album FROM scrobbles ${whereSql} ORDER BY uts ASC, id ASC LIMIT 1 OFFSET ?`
  );
  const milestones = [];
  for (const pos of targets) {
    const row = milestoneStmt.get(...values, pos - 1);
    if (row) {
      milestones.push({
        position: pos,
        ...row,
      });
    }
  }

  // First-time artist discoveries per year (within filtered set)
  const discoveriesByYear = db
    .prepare(`
      SELECT first_year AS year, COUNT(*) AS count
      FROM (
        SELECT artist, MIN(year) AS first_year
        FROM scrobbles
        ${andPrefix} artist != ''
        GROUP BY artist
      )
      GROUP BY first_year
      ORDER BY first_year ASC
    `)
    .all(...values)
    .map((r) => ({ year: r.year, count: r.count }));

  // Top 5 binge days with dominant artist
  const bingeDayRows = db
    .prepare(
      `SELECT day, COUNT(*) AS count FROM scrobbles ${whereSql} GROUP BY day ORDER BY count DESC, day DESC LIMIT 5`
    )
    .all(...values);

  const domArtistStmt = db.prepare(`
    SELECT artist, COUNT(*) AS count
    FROM scrobbles
    ${andPrefix} day = ? AND artist != ''
    GROUP BY artist
    ORDER BY count DESC
    LIMIT 1
  `);

  const bingeDays = bingeDayRows.map((d) => {
    const top = domArtistStmt.get(...values, d.day);
    return {
      day: d.day,
      count: d.count,
      topArtist: top ? top.artist : null,
      topArtistCount: top ? top.count : 0,
    };
  });

  // On this day across years (fallback to latest active day's MM-DD if today has none)
  const now = new Date();
  const todayMmDd = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  let targetMmDd = todayMmDd;
  let isToday = true;

  let onThisDayRows = db
    .prepare(`
      SELECT year, COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} substr(day, 6, 5) = ?
      GROUP BY year
      ORDER BY year DESC
    `)
    .all(...values, targetMmDd);

  if (onThisDayRows.length === 0) {
    const latest = db
      .prepare(`SELECT MAX(day) AS maxDay FROM scrobbles ${whereSql}`)
      .get(...values);
    if (latest && latest.maxDay) {
      targetMmDd = latest.maxDay.slice(5, 10);
      isToday = false;
      onThisDayRows = db
        .prepare(`
          SELECT year, COUNT(*) AS count
          FROM scrobbles
          ${andPrefix} substr(day, 6, 5) = ?
          GROUP BY year
          ORDER BY year DESC
        `)
        .all(...values, targetMmDd);
    }
  }

  const yearTopTrackStmt = db.prepare(`
    SELECT artist, track, COUNT(*) AS count
    FROM scrobbles
    ${andPrefix} year = ? AND substr(day, 6, 5) = ?
    GROUP BY artist, track
    ORDER BY count DESC
    LIMIT 1
  `);

  const onThisDay = {
    mmdd: targetMmDd,
    isToday,
    years: onThisDayRows.map((r) => {
      const top = yearTopTrackStmt.get(...values, r.year, targetMmDd);
      return {
        year: r.year,
        count: r.count,
        topArtist: top ? top.artist : null,
        topTrack: top ? top.track : null,
      };
    }),
  };

  return {
    diversity,
    milestones,
    discoveriesByYear,
    bingeDays,
    onThisDay,
  };
}

export function getEntityDetail(db, filters, { type, name }) {
  if (!['artist', 'album', 'track'].includes(type) || !name) {
    throw new Error('Parâmetros inválidos para consulta de entidade.');
  }

  const { whereSql, values } = buildWhereClause(filters);
  const andPrefix = whereSql ? `${whereSql} AND` : 'WHERE';
  const entityCol = type;

  const summary = db
    .prepare(`
      SELECT
        COUNT(*) AS plays,
        MIN(day) AS firstPlay,
        MAX(day) AS lastPlay,
        COUNT(DISTINCT day) AS activeDays
      FROM scrobbles
      ${andPrefix} ${entityCol} = ?
    `)
    .get(...values, name);

  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM scrobbles ${whereSql}`).get(...values);
  const plays = summary.plays || 0;
  const share = total ? Math.round((plays / total) * 1000) / 10 : 0;

  const monthlyTimeline = db
    .prepare(`
      SELECT month, COUNT(*) AS count
      FROM scrobbles
      ${andPrefix} ${entityCol} = ?
      GROUP BY month
      ORDER BY month ASC
    `)
    .all(...values, name)
    .map((r) => ({ month: r.month, label: formatMonthLabel(r.month), count: r.count }));

  const peakMonth = monthlyTimeline.reduce(
    (best, cur) => (!best || cur.count > best.count ? cur : best),
    null
  );

  let topTracks = [];
  if (type === 'artist' || type === 'album') {
    topTracks = db
      .prepare(`
        SELECT track AS name, artist, COUNT(*) AS count
        FROM scrobbles
        ${andPrefix} ${entityCol} = ? AND track != ''
        GROUP BY track, artist
        ORDER BY count DESC
        LIMIT 10
      `)
      .all(...values, name)
      .map((r) => ({ ...r }));
  }

  let topAlbums = [];
  if (type === 'artist') {
    topAlbums = db
      .prepare(`
        SELECT album AS name, COUNT(*) AS count
        FROM scrobbles
        ${andPrefix} artist = ? AND album != ''
        GROUP BY album
        ORDER BY count DESC
        LIMIT 8
      `)
      .all(...values, name)
      .map((r) => ({ ...r }));
  }

  const recentPlays = db
    .prepare(`
      SELECT uts, utc_time, day, artist, track, album, album_inferred
      FROM scrobbles
      ${andPrefix} ${entityCol} = ?
      ORDER BY uts DESC, id DESC
      LIMIT 25
    `)
    .all(...values, name)
    .map((r) => ({ ...r }));

  return {
    type,
    name,
    plays,
    share,
    firstPlay: summary.firstPlay || null,
    lastPlay: summary.lastPlay || null,
    activeDays: summary.activeDays || 0,
    peakMonth,
    monthlyTimeline,
    topTracks,
    topAlbums,
    recentPlays,
  };
}

export function getScrobbles(db, filters, { page = 1, size = 50, sort = 'uts', dir = 'desc' }) {
  const { whereSql, values } = buildWhereClause(filters);
  const safeSize = Math.min(Math.max(Number.parseInt(size, 10) || 50, 10), 200);
  const sortCol = ['uts', 'artist', 'track', 'album'].includes(sort) ? sort : 'uts';
  const sortDir = dir === 'asc' ? 'ASC' : 'DESC';

  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM scrobbles ${whereSql}`).get(...values);
  const pages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Math.min(Math.max(Number.parseInt(page, 10) || 1, 1), pages);
  const offset = (safePage - 1) * safeSize;

  const rows = db
    .prepare(`
      SELECT id, uts, utc_time, day, artist, track, album, album_inferred
      FROM scrobbles
      ${whereSql}
      ORDER BY ${sortCol} ${sortDir}, id ${sortDir}
      LIMIT ? OFFSET ?
    `)
    .all(...values, safeSize, offset)
    .map((r) => ({ ...r }));

  return {
    total,
    page: safePage,
    size: safeSize,
    pages,
    sort: sortCol,
    dir: sortDir.toLowerCase(),
    rows,
  };
}

export function getExportRows(db, filters) {
  const { whereSql, values } = buildWhereClause(filters);
  return db
    .prepare(`
      SELECT uts, utc_time, day, artist, track, album, album_inferred
      FROM scrobbles
      ${whereSql}
      ORDER BY uts DESC, id DESC
      LIMIT 200000
    `)
    .all(...values)
    .map((r) => ({ ...r }));
}
