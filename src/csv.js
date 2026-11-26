export const DEFAULT_ALBUM_OVERRIDES = [
  ['superhero', 'Heroes & Villains'],
  ['til further notice', 'UTOPIA'],
  ['k-pop', 'UTOPIA'],
  ['too many nights', 'Heroes & Villains'],
  ['raindrops (insane)', 'Heroes & Villains'],
  ['trance', 'Heroes & Villains'],
  ['type shit', "WE DON'T TRUST YOU"],
  ['family ties', 'The Melodic Blue'],
  ['hot', 'So Much Fun'],
  ['gang gang', 'JACKBOYS'],
  ['skitzo', 'UTOPIA'],
  ['hotel lobby', 'Only Built for Infinity Links'],
  ['down in atlanta', 'Single — Down in Atlanta'],
  ['surround sound', 'The Forever Story'],
  ['you broke my heart', 'For All the Dogs Scary Hours Edition'],
  ["we still don't trust you", "WE STILL DON'T TRUST YOU"],
  ['everybody', 'VULTURES 1'],
  ['mamacita', 'Rodeo'],
  ['cinderella', "WE DON'T TRUST YOU"],
  ['king', 'Donda'],
  ['jimmy cooks', 'Honestly, Nevermind'],
  ['glock in my lap', 'Savage Mode II'],
  ['fe!n', 'UTOPIA'],
  ['712pm', 'I NEVER LIKED YOU'],
  ['praise the lord', 'Testing'],
  ['nightcrawler', 'Rodeo'],
  ["maria i'm drunk", 'Rodeo'],
  ['gorgeous', 'My Beautiful Dark Twisted Fantasy'],
  ['sicko mode', 'ASTROWORLD'],
  ['rich flex', 'Her Loss'],
  ['way 2 sexy', 'Certified Lover Boy'],
  ['laugh now cry later', 'Single — Laugh Now Cry Later'],
  ['just wanna rock', 'Pink Tape'],
  ['what did i miss', 'Single — What Did I Miss'],
  ['knife talk', 'Certified Lover Boy'],
  ['xtranho', '333'],
  ['4tal', '333'],
  ['isso é sério', '333'],
  ['auto bahn', '333'],
  ['autobahn', '333'],
];

/**
 * Normalizes strings for accent-insensitive, punctuation-tolerant matching.
 */
export function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * RFC-4180 compliant CSV parser returning { headers, rows }.
 */
export function parseCSV(text) {
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;

  for (let i = 0; i < cleanText.length; i++) {
    const c = cleanText[i];
    const next = cleanText[i + 1];

    if (c === '"' && quoted && next === '"') {
      value += '"';
      i++;
    } else if (c === '"') {
      quoted = !quoted;
    } else if (c === ',' && !quoted) {
      row.push(value);
      value = '';
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && next === '\n') i++;
      row.push(value);
      if (row.some((col) => col.length > 0)) {
        rows.push(row);
      }
      row = [];
      value = '';
    } else {
      value += c;
    }
  }

  if (value.length > 0 || row.length > 0) {
    row.push(value);
    if (row.some((col) => col.length > 0)) {
      rows.push(row);
    }
  }

  if (rows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = rows.shift().map((h) => h.trim());
  const mapped = rows.map((cols) => {
    const record = {};
    for (let i = 0; i < headers.length; i++) {
      record[headers[i]] = (cols[i] ?? '').trim();
    }
    return record;
  });

  return { headers, rows: mapped };
}

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Parses a Last.fm scrobble timestamp (uts preferred, utc_time fallback)
 * and extracts local calendar parts for habit analytics.
 */
export function parseScrobbleTimestamp(row) {
  let uts = Number.parseInt(row.uts, 10);
  if (!Number.isFinite(uts) || uts <= 0) {
    const utcTime = String(row.utc_time || '').trim();
    const match = utcTime.match(/(\d{1,2})\s+(\w{3})\s+(\d{4}),\s+(\d{2}):(\d{2})/);
    const parsedMs = match
      ? Date.parse(`${match[1]} ${match[2]} ${match[3]} ${match[4]}:${match[5]}:00 UTC`)
      : Date.parse(utcTime);
    uts = Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : 0;
  }

  const date = new Date(uts * 1000);
  const year = date.getFullYear();
  const monthNum = date.getMonth() + 1;
  const dayNum = date.getDate();
  const month = `${year}-${pad2(monthNum)}`;
  const day = `${month}-${pad2(dayNum)}`;
  const hour = date.getHours();
  const dow = date.getDay();

  return { uts, year, month, day, hour, dow };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serializes row objects into an RFC-4180 CSV string.
 */
export function formatCSV(rows, columns) {
  const lines = [columns.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(columns.map((col) => escapeCsvCell(row[col])).join(','));
  }
  return lines.join('\r\n');
}
