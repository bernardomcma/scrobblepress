import { initReplayCard } from './replay-card.js';

const $ = (id) => document.getElementById(id);

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);

const fmtInt = (n) => Number(n || 0).toLocaleString('pt-BR');

const fmtDate = (ymd) => {
  if (!ymd || !ymd.includes('-')) return ymd || '—';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
};

const fmtTimestamp = (uts) => {
  if (!uts) return '—';
  return new Date(Number(uts) * 1000).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
};

const WEEKDAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

const state = {
  tab: 'overview',
  q: '',
  from: '',
  to: '',
  year: '',
  artist: '',
  album: '',
  track: '',
  hour: '',
  dow: '',
  musicOnly: true,
  granularity: 'auto',
  limit: 10,
  heatmapYear: '',
  page: 1,
  size: 50,
  sort: 'uts',
  dir: 'desc',
  meta: null,
  drawer: null,
  syncMode: 'incremental',
  lastfmStatus: null,
};

let searchTimer = null;
let syncPollTimer = null;
let activeFetchToken = 0;
let artworkFetchToken = 0;
let replayCard = null;

function readUrlState() {
  const params = new URLSearchParams(window.location.search);
  const keys = ['tab', 'q', 'from', 'to', 'year', 'artist', 'album', 'track', 'hour', 'dow'];
  for (const key of keys) {
    if (params.has(key)) {
      state[key] = params.get(key) || '';
    }
  }
  if (params.get('musicOnly') === '0') {
    state.musicOnly = false;
  }
  if (!['overview', 'habits', 'insights', 'history'].includes(state.tab)) {
    state.tab = 'overview';
  }
}

function writeUrlState() {
  const params = new URLSearchParams();
  if (state.tab !== 'overview') params.set('tab', state.tab);
  if (!state.musicOnly) params.set('musicOnly', '0');
  for (const key of ['q', 'from', 'to', 'year', 'artist', 'album', 'track', 'hour', 'dow']) {
    if (state[key] !== '' && state[key] !== null && state[key] !== undefined) {
      params.set(key, String(state[key]));
    }
  }
  const qs = params.toString();
  const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, '', nextUrl);
}

function buildFilterQuery(extra = {}) {
  const params = new URLSearchParams();
  params.set('musicOnly', state.musicOnly ? '1' : '0');
  for (const key of ['q', 'from', 'to', 'year', 'artist', 'album', 'track', 'hour', 'dow']) {
    if (state[key] !== '' && state[key] !== null && state[key] !== undefined) {
      params.set(key, String(state[key]));
    }
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== '' && v !== null && v !== undefined) {
      params.set(k, String(v));
    }
  }
  return params.toString();
}

async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

function showToast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toast-container').appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function initTheme() {
  const saved = localStorage.getItem('lastfm_theme') || 'light';
  applyTheme(saved);
  $('theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem('lastfm_theme', next);
  });
}

function applyTheme(theme) {
  if (theme === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    $('theme-icon').textContent = '☀';
    $('theme-label').textContent = 'Dia';
  } else {
    delete document.documentElement.dataset.theme;
    $('theme-icon').textContent = '☾';
    $('theme-label').textContent = 'Noite';
  }
}

function syncFilterControls() {
  $('query').value = state.q;
  $('from').value = state.from;
  $('to').value = state.to;

  document.querySelectorAll('#period-presets .preset-btn').forEach((btn) => {
    const preset = btn.dataset.preset;
    const isAll = preset === 'all' && !state.from && !state.to && !state.year;
    btn.classList.toggle('active', isAll);
  });

  document.querySelectorAll('#year-presets .preset-btn').forEach((btn) => {
    btn.classList.toggle('active', String(state.year) === btn.dataset.year);
  });

  $('music-only-toggle').classList.toggle('active', Boolean(state.musicOnly));

  const chips = [];
  if (state.artist) chips.push({ key: 'artist', label: `Artista: ${state.artist}` });
  if (state.album) chips.push({ key: 'album', label: `Álbum: ${state.album}` });
  if (state.track) chips.push({ key: 'track', label: `Faixa: ${state.track}` });
  if (state.hour !== '') chips.push({ key: 'hour', label: `Hora: ${String(state.hour).padStart(2, '0')}h` });
  if (state.dow !== '') chips.push({ key: 'dow', label: `Dia: ${WEEKDAY_NAMES[Number(state.dow)] || state.dow}` });
  if (state.year) chips.push({ key: 'year', label: `Ano: ${state.year}` });

  const container = $('active-chips');
  if (chips.length === 0) {
    container.hidden = true;
    container.innerHTML = '';
  } else {
    container.hidden = false;
    container.innerHTML = chips
      .map(
        (c) =>
          `<span class="filter-chip">${esc(c.label)}<button type="button" data-clear-chip="${esc(c.key)}" aria-label="Remover filtro">✕</button></span>`
      )
      .join('');
  }
}

function renderMeta(meta) {
  state.meta = meta;
  if (meta.dataset) {
    $('dataset-pill').textContent = `${meta.dataset.filename} · ${fmtInt(meta.totalPlays)} audições · ${fmtInt(meta.dataset.inferredAlbums)} álbuns auto`;
  } else {
    $('dataset-pill').textContent = 'Nenhum histórico carregado';
  }
  $('empty-onboarding').hidden = (meta.totalPlays || 0) > 0;
  $('overrides-count').textContent = fmtInt(meta.overrideCount);
  $('non-music-count').textContent = fmtInt(meta.nonMusicArtists || 0);

  $('year-presets').innerHTML = (meta.years || [])
    .map(
      (y) =>
        `<button class="preset-btn ${String(state.year) === String(y) ? 'active' : ''}" data-year="${y}" type="button">${y}</button>`
    )
    .join('');

  if (meta.minDate) {
    $('from').min = meta.minDate;
    $('to').min = meta.minDate;
  }
  if (meta.maxDate) {
    $('from').max = meta.maxDate;
    $('to').max = meta.maxDate;
  }
}

function renderOverview(data) {
  $('kpi-plays').textContent = fmtInt(data.plays);
  $('kpi-plays-sub').textContent = data.activeDays
    ? `${data.avgPerDay.toLocaleString('pt-BR')} / dia ativo`
    : 'Sem audições';

  $('kpi-artists').textContent = fmtInt(data.artists);
  $('kpi-artists-sub').textContent = data.topArtist ? `Top: ${data.topArtist.name}` : '—';

  $('kpi-albums').textContent = fmtInt(data.albums);
  $('kpi-albums-sub').textContent = data.topAlbum ? `Top: ${data.topAlbum.name}` : '—';

  $('kpi-tracks').textContent = fmtInt(data.tracks);
  $('kpi-tracks-sub').textContent = data.topTrack ? `Top: ${data.topTrack.name}` : '—';

  $('kpi-hours').textContent = `${data.estimatedHours.toLocaleString('pt-BR')}h`;
  $('kpi-hours-sub').textContent =
    data.minDate && data.maxDate ? `${fmtDate(data.minDate)} – ${fmtDate(data.maxDate)}` : '—';

  $('kpi-streak').textContent = `${fmtInt(data.longestStreak)} dias`;
  $('kpi-streak-sub').textContent = data.peakDay
    ? `Pico: ${fmtDate(data.peakDay.day)} (${fmtInt(data.peakDay.count)})`
    : '—';
}

function renderTimeline(data) {
  const container = $('timeline-chart');
  const points = data.points || [];
  if (points.length === 0) {
    container.innerHTML = '<div class="empty">Sem dados para exibir na linha do tempo.</div>';
    return;
  }

  const width = 960;
  const height = 210;
  const padL = 42;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxVal = Math.max(...points.map((p) => p.count), 1);

  const step = plotW / points.length;
  const barW = Math.max(2, Math.min(28, step * 0.72));

  const gridLines = [0, 0.5, 1].map((ratio) => {
    const y = padT + plotH * (1 - ratio);
    const val = Math.round(maxVal * ratio);
    return `
      <line class="timeline-gridline" x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}"></line>
      <text class="timeline-axis" x="${padL - 8}" y="${y + 3}" text-anchor="end">${fmtInt(val)}</text>
    `;
  });

  const labelEvery = Math.max(1, Math.ceil(points.length / 10));
  const bars = points.map((p, idx) => {
    const h = Math.max(2, (p.count / maxVal) * plotH);
    const x = padL + idx * step + (step - barW) / 2;
    const y = padT + plotH - h;
    const tip = `${p.label}: ${fmtInt(p.count)} audições`;
    const xLabel =
      idx % labelEvery === 0 || idx === points.length - 1
        ? `<text class="timeline-axis" x="${x + barW / 2}" y="${height - 6}" text-anchor="middle">${esc(p.label)}</text>`
        : '';
    return `
      <rect class="timeline-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2"
        data-start="${esc(p.startDay)}" data-end="${esc(p.endDay)}" data-tip="${esc(tip)}"></rect>
      ${xLabel}
    `;
  });

  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${gridLines.join('')}${bars.join('')}</svg>`;
}

function getArtInitials(name) {
  return (
    String(name || '')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || '')
      .join('')
      .toUpperCase() || '♪'
  );
}

function buildArtRequestItem(type, item) {
  const key = `${type}::${item.artist || ''}::${item.name}`;
  if (type === 'artist') {
    return { key, type, artist: item.name };
  }
  if (type === 'album') {
    return { key, type, artist: item.artist || '', album: item.name };
  }
  return { key, type, artist: item.artist || '', track: item.name };
}

function renderRankingList(targetId, items, type) {
  const el = $(targetId);
  if (!items || items.length === 0) {
    el.innerHTML = '<div class="empty">Sem dados.</div>';
    return;
  }
  const max = items[0].count || 1;
  el.innerHTML = items
    .map((item, idx) => {
      const artReq = buildArtRequestItem(type, item);
      const artistAttr = item.artist ? `data-entity-artist="${esc(item.artist)}"` : '';
      return `
      <div class="rank-item" data-entity-type="${type}" data-entity-name="${esc(item.name)}" ${artistAttr}>
        <span class="rank-num">${idx + 1}</span>
        <span class="rank-art ${type === 'artist' ? 'is-artist' : ''}" data-art-key="${esc(artReq.key)}">${esc(getArtInitials(item.name))}</span>
        <div class="rank-main">
          <div class="rank-title" title="${esc(item.name)}">${esc(item.name)}</div>
          ${item.artist ? `<div class="rank-sub" title="${esc(item.artist)}">${esc(item.artist)}</div>` : ''}
          <div class="rank-bar-bg"><div class="rank-bar-fill" style="width:${(item.count / max) * 100}%"></div></div>
        </div>
        <div class="rank-meta">
          ${fmtInt(item.count)}
          <span class="rank-share">${item.share}%</span>
        </div>
      </div>`;
    })
    .join('');
}

async function hydrateRankingArtwork(data) {
  const token = ++artworkFetchToken;
  const items = [];
  const seen = new Set();

  for (const [type, list] of [
    ['artist', data.artists || []],
    ['album', data.albums || []],
    ['track', data.tracks || []],
  ]) {
    for (const item of list) {
      const req = buildArtRequestItem(type, item);
      if (!seen.has(req.key)) {
        seen.add(req.key);
        items.push(req);
      }
    }
  }

  if (items.length === 0) return;

  try {
    const res = await api('/api/artwork/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    });
    if (token !== artworkFetchToken) return;

    const results = res.results || {};
    document.querySelectorAll('[data-art-key]').forEach((el) => {
      const url = results[el.dataset.artKey];
      if (!url) return;
      el.style.backgroundImage = `url("${url}")`;
      el.classList.add('loaded');
    });
  } catch {
    // Keep monogram fallback silently if artwork lookup fails
  }
}

function renderRankings(data) {
  renderRankingList('rank-artists', data.artists, 'artist');
  renderRankingList('rank-albums', data.albums, 'album');
  renderRankingList('rank-tracks', data.tracks, 'track');
  hydrateRankingArtwork(data);
}

function renderHabits(data) {
  const hm = data.heatmap;
  const yearSelect = $('heatmap-year');
  const years = hm.availableYears || [];
  yearSelect.innerHTML = years
    .map((y) => `<option value="${y}" ${y === hm.year ? 'selected' : ''}>${y}</option>`)
    .join('');

  const dayMap = new Map((hm.days || []).map((d) => [d.day, d.count]));
  const maxCount = hm.maxCount || 1;
  const start = new Date(Date.UTC(hm.year, 0, 1));
  const end = new Date(Date.UTC(hm.year, 11, 31));
  const offset = start.getUTCDay();
  const gridStart = new Date(start.getTime() - offset * 86400000);

  const cells = [];
  for (let d = new Date(gridStart); d <= end || d.getUTCDay() !== 0; d = new Date(d.getTime() + 86400000)) {
    const ymd = d.toISOString().slice(0, 10);
    const inYear = d.getUTCFullYear() === hm.year;
    if (!inYear) {
      cells.push('<span class="hm-cell hm-0 hm-out"></span>');
      continue;
    }
    const count = dayMap.get(ymd) || 0;
    let level = 0;
    if (count > 0) {
      const ratio = count / maxCount;
      level = ratio > 0.75 ? 4 : ratio > 0.45 ? 3 : ratio > 0.2 ? 2 : 1;
    }
    const tip = `${fmtDate(ymd)}: ${fmtInt(count)} audições`;
    cells.push(
      `<span class="hm-cell hm-${level} clickable" data-hm-day="${ymd}" data-tip="${esc(tip)}"></span>`
    );
  }
  $('heatmap-container').innerHTML = `<div class="heatmap-grid">${cells.join('')}</div>`;

  const maxHour = Math.max(...data.hours.map((h) => h.count), 1);
  $('hours-chart').innerHTML = data.hours
    .map((h) => {
      const pct = Math.max(3, Math.round((h.count / maxHour) * 100));
      const active = String(state.hour) === String(h.hour) ? 'active' : '';
      const tip = `${h.label}: ${fmtInt(h.count)} audições`;
      return `
        <div class="hour-col ${active}" data-hour="${h.hour}" data-tip="${esc(tip)}">
          <div class="hour-bar-wrap"><div class="hour-bar" style="height:${pct}%"></div></div>
          <span class="hour-lbl">${h.hour % 3 === 0 ? h.hour : ''}</span>
        </div>`;
    })
    .join('');

  const maxDow = Math.max(...data.weekdays.map((w) => w.count), 1);
  $('weekdays-chart').innerHTML = data.weekdays
    .map((w) => {
      const pct = Math.round((w.count / maxDow) * 100);
      const active = String(state.dow) === String(w.dow) ? 'active' : '';
      return `
        <div class="weekday-row ${active}" data-dow="${w.dow}">
          <span class="weekday-lbl">${w.label}</span>
          <div class="weekday-bg"><div class="weekday-bar" style="width:${pct}%"></div></div>
          <span class="weekday-val">${fmtInt(w.count)}</span>
        </div>`;
    })
    .join('');
}

function renderInsights(data) {
  const div = data.diversity;
  $('diversity-panel').innerHTML = `
    <div class="div-metrics">
      <div class="div-box"><small>Média por artista</small><b>${div.avgPlaysPerArtist.toLocaleString('pt-BR')}x</b></div>
      <div class="div-box"><small>Taxa de descoberta</small><b>${div.uniqueArtistRatio}%</b></div>
      <div class="div-box"><small>Faixas únicas</small><b>${fmtInt(div.uniqueTracks)}</b></div>
      <div class="div-box"><small>Concentração Top 5</small><b>${div.top5ArtistShare}%</b></div>
    </div>
    <div>
      <small class="subtitle">Participação dos 5 artistas mais ouvidos no total</small>
      <div class="conc-bar"><div class="conc-fill" style="width:${Math.min(100, div.top5ArtistShare)}%"></div></div>
    </div>
  `;

  const disc = data.discoveriesByYear || [];
  const maxDisc = Math.max(...disc.map((d) => d.count), 1);
  $('discoveries-chart').innerHTML = disc.length
    ? disc
        .map(
          (d) => `
          <div class="weekday-row" data-year-jump="${d.year}">
            <span class="weekday-lbl">${d.year}</span>
            <div class="weekday-bg"><div class="weekday-bar" style="width:${(d.count / maxDisc) * 100}%"></div></div>
            <span class="weekday-val">${fmtInt(d.count)}</span>
          </div>`
        )
        .join('')
    : '<div class="empty">Sem dados.</div>';

  $('binge-days').innerHTML = (data.bingeDays || []).length
    ? data.bingeDays
        .map(
          (b) => `
          <div class="insight-row clickable" data-hm-day="${b.day}">
            <div>
              <strong>${fmtDate(b.day)}</strong>
              <div class="subtitle">${b.topArtist ? `Destaque: ${esc(b.topArtist)} (${fmtInt(b.topArtistCount)})` : ''}</div>
            </div>
            <strong>${fmtInt(b.count)} plays</strong>
          </div>`
        )
        .join('')
    : '<div class="empty">Sem dias registrados.</div>';

  const otd = data.onThisDay;
  $('onthisday-title').textContent = otd.isToday
    ? `Neste dia (${otd.mmdd.split('-').reverse().join('/')})`
    : `Memória de ${otd.mmdd.split('-').reverse().join('/')}`;
  $('onthisday-list').innerHTML = (otd.years || []).length
    ? otd.years
        .map(
          (y) => `
          <div class="insight-row">
            <div>
              <strong>${y.year}</strong>
              <div class="subtitle">${y.topTrack ? `${esc(y.topArtist)} — ${esc(y.topTrack)}` : ''}</div>
            </div>
            <strong>${fmtInt(y.count)} plays</strong>
          </div>`
        )
        .join('')
    : '<div class="empty">Nenhuma audição encontrada para esta data.</div>';

  $('milestones-list').innerHTML = (data.milestones || []).length
    ? data.milestones
        .map(
          (m) => `
          <div class="milestone-item">
            <div class="milestone-pos">#${fmtInt(m.position)} · ${fmtDate(m.day)}</div>
            <div class="milestone-track">${esc(m.track)}</div>
            <div class="milestone-meta">${esc(m.artist)}${m.album ? ` · ${esc(m.album)}` : ''}</div>
          </div>`
        )
        .join('')
    : '<div class="empty">Sem marcos disponíveis.</div>';
}

function renderHistory(data) {
  $('history-count').textContent = `${fmtInt(data.total)} resultados`;
  $('page-info').textContent = `Página ${data.page} de ${data.pages}`;
  $('prev-page').disabled = data.page <= 1;
  $('next-page').disabled = data.page >= data.pages;

  document.querySelectorAll('.sort-btn').forEach((btn) => {
    const active = btn.dataset.sort === data.sort;
    btn.classList.toggle('active', active);
    btn.querySelector('.sort-arrow').textContent = active ? (data.dir === 'asc' ? '↑' : '↓') : '';
  });

  const rows = data.rows || [];
  $('history-empty').hidden = rows.length > 0;
  $('history-rows').innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td><time>${esc(fmtTimestamp(r.uts))}</time></td>
        <td><button class="cell-link" type="button" data-entity-type="artist" data-entity-name="${esc(r.artist)}">${esc(r.artist)}</button></td>
        <td><button class="cell-link" type="button" data-entity-type="track" data-entity-name="${esc(r.track)}">${esc(r.track)}</button></td>
        <td class="hide-small">
          ${
            r.album
              ? `<button class="cell-link" type="button" data-entity-type="album" data-entity-name="${esc(r.album)}">${esc(r.album)}</button>`
              : '<span class="subtitle">—</span>'
          }
          ${r.album_inferred ? '<span class="auto-badge" title="Álbum identificado automaticamente">auto</span>' : ''}
        </td>
      </tr>`
    )
    .join('');
}

async function refreshActiveView() {
  const token = ++activeFetchToken;
  $('loading-indicator').hidden = false;
  writeUrlState();
  syncFilterControls();

  try {
    const qs = buildFilterQuery();
    if (state.tab === 'overview') {
      const [overview, rankings, timeline] = await Promise.all([
        api(`/api/overview?${qs}`),
        api(`/api/rankings?${buildFilterQuery({ limit: state.limit })}`),
        api(`/api/timeline?${buildFilterQuery({ granularity: state.granularity })}`),
      ]);
      if (token !== activeFetchToken) return;
      renderOverview(overview);
      renderTimeline(timeline);
      renderRankings(rankings);
    } else if (state.tab === 'habits') {
      const habits = await api(
        `/api/habits?${buildFilterQuery({ heatmapYear: state.heatmapYear })}`
      );
      if (token !== activeFetchToken) return;
      renderHabits(habits);
    } else if (state.tab === 'insights') {
      const insights = await api(`/api/insights?${qs}`);
      if (token !== activeFetchToken) return;
      renderInsights(insights);
    } else if (state.tab === 'history') {
      const history = await api(
        `/api/scrobbles?${buildFilterQuery({
          page: state.page,
          size: state.size,
          sort: state.sort,
          dir: state.dir,
        })}`
      );
      if (token !== activeFetchToken) return;
      renderHistory(history);
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    if (token === activeFetchToken) {
      $('loading-indicator').hidden = true;
    }
  }
}

function switchTab(tabName) {
  state.tab = tabName;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const match = panel.id === `tab-${tabName}`;
    panel.hidden = !match;
    panel.classList.toggle('active', match);
  });
  refreshActiveView();
}

async function openEntityDrawer(type, name, artistHint = '') {
  if (!name) return;
  state.drawer = { type, name };
  const labels = { artist: 'Artista', album: 'Álbum', track: 'Faixa' };
  $('drawer-kicker').textContent = labels[type] || 'Detalhes';
  $('drawer-title').textContent = name;
  $('drawer-ignore-btn').hidden = type !== 'artist';
  const drawerArt = $('drawer-art');
  drawerArt.hidden = true;
  drawerArt.style.backgroundImage = '';
  drawerArt.classList.toggle('is-artist', type === 'artist');
  $('drawer-body').innerHTML = '<div class="empty">Carregando detalhes…</div>';
  $('drawer-backdrop').hidden = false;
  $('entity-drawer').classList.add('open');
  $('entity-drawer').setAttribute('aria-hidden', 'false');

  const artParams = new URLSearchParams({ type });
  if (type === 'artist') {
    artParams.set('artist', name);
  } else if (type === 'album') {
    if (artistHint) artParams.set('artist', artistHint);
    artParams.set('album', name);
  } else {
    if (artistHint) artParams.set('artist', artistHint);
    artParams.set('track', name);
  }
  api(`/api/artwork?${artParams.toString()}`)
    .then((res) => {
      if (!state.drawer || state.drawer.type !== type || state.drawer.name !== name) return;
      if (res.url) {
        drawerArt.style.backgroundImage = `url("${res.url}")`;
        drawerArt.hidden = false;
      }
    })
    .catch(() => {});

  try {
    const detail = await api(
      `/api/entity?${buildFilterQuery({ type, name })}`
    );
    const maxMonth = Math.max(...detail.monthlyTimeline.map((m) => m.count), 1);
    const sparkBars = detail.monthlyTimeline
      .slice(-24)
      .map(
        (m) =>
          `<div style="flex:1;display:flex;align-items:flex-end;height:100%" data-tip="${esc(m.label)}: ${fmtInt(m.count)}">
            <div style="width:100%;height:${Math.max(6, (m.count / maxMonth) * 100)}%;background:var(--violet);border-radius:3px 3px 0 0"></div>
          </div>`
      )
      .join('');

    $('drawer-body').innerHTML = `
      <div class="drawer-kpis">
        <div class="div-box"><small>Audições no recorte</small><b>${fmtInt(detail.plays)}</b></div>
        <div class="div-box"><small>Participação</small><b>${detail.share}%</b></div>
        <div class="div-box"><small>Primeira vez</small><b>${fmtDate(detail.firstPlay)}</b></div>
        <div class="div-box"><small>Última vez</small><b>${fmtDate(detail.lastPlay)}</b></div>
      </div>

      ${
        detail.monthlyTimeline.length
          ? `<div class="drawer-section">
              <h4>Ritmo mensal ${detail.peakMonth ? `(pico: ${esc(detail.peakMonth.label)} · ${fmtInt(detail.peakMonth.count)})` : ''}</h4>
              <div style="display:flex;gap:3px;height:72px;padding:10px;background:var(--surface-alt);border-radius:10px">${sparkBars}</div>
            </div>`
          : ''
      }

      ${
        detail.topAlbums.length
          ? `<div class="drawer-section">
              <h4>Principais álbuns</h4>
              ${detail.topAlbums
                .map(
                  (a) =>
                    `<div class="insight-row" style="margin-bottom:6px"><span>${esc(a.name)}</span><strong>${fmtInt(a.count)}</strong></div>`
                )
                .join('')}
            </div>`
          : ''
      }

      ${
        detail.topTracks.length
          ? `<div class="drawer-section">
              <h4>Principais faixas</h4>
              ${detail.topTracks
                .map(
                  (t) =>
                    `<div class="insight-row" style="margin-bottom:6px"><span>${esc(t.name)}</span><strong>${fmtInt(t.count)}</strong></div>`
                )
                .join('')}
            </div>`
          : ''
      }

      <div class="drawer-section">
        <h4>Audições recentes</h4>
        ${detail.recentPlays
          .map(
            (p) =>
              `<div class="insight-row" style="margin-bottom:6px">
                <div><strong>${esc(p.track)}</strong><div class="subtitle">${esc(p.artist)}${p.album ? ` · ${esc(p.album)}` : ''}</div></div>
                <span class="subtitle">${esc(fmtTimestamp(p.uts))}</span>
              </div>`
          )
          .join('')}
      </div>
    `;
  } catch (err) {
    $('drawer-body').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

function closeDrawer() {
  state.drawer = null;
  $('drawer-backdrop').hidden = true;
  $('entity-drawer').classList.remove('open');
  $('entity-drawer').setAttribute('aria-hidden', 'true');
}

async function openOverridesModal() {
  $('modal-backdrop').hidden = false;
  await loadOverridesList();
}

function closeOverridesModal() {
  $('modal-backdrop').hidden = true;
}

const REASON_LABELS = {
  'canal-youtube': 'Canal YouTube',
  'formato-youtube': 'Formato YouTube',
  'titulo-video': 'Título de vídeo',
  'padrao-videos': 'Padrão de vídeos',
  anuncio: 'Anúncio',
  manual: 'Manual',
};

function renderMusicFilterModal(summary) {
  $('non-music-count').textContent = fmtInt(summary.hiddenArtists || 0);
  $('music-filter-summary').textContent = `${fmtInt(summary.hiddenArtists || 0)} canais/vídeos ocultados (${fmtInt(summary.hiddenPlays || 0)} audições) quando o modo "Só música" está ativo.`;

  const allowedSection = $('music-filter-allowed-section');
  const allowedList = summary.allowed || [];
  allowedSection.hidden = allowedList.length === 0;
  $('music-filter-allowed-list').innerHTML = allowedList
    .map(
      (item) => `
      <div class="music-filter-row">
        <div class="music-filter-row-main">
          <strong>${esc(item.artist)}</strong>
        </div>
        <button class="btn btn-ghost replay-mini-btn" type="button" data-del-music-rule="${esc(item.artistNorm)}">Voltar ao auto</button>
      </div>`
    )
    .join('');

  const hiddenList = summary.hidden || [];
  $('music-filter-hidden-list').innerHTML = hiddenList.length
    ? hiddenList
        .map(
          (item) => `
          <div class="music-filter-row">
            <div class="music-filter-row-main">
              <strong title="${esc(item.artist)}">${esc(item.artist)}</strong>
              <span class="music-filter-row-meta">
                <span>${fmtInt(item.plays)} plays</span>
                <span class="reason-badge">${esc(REASON_LABELS[item.reason] || item.reason)}</span>
              </span>
            </div>
            <button class="btn btn-ghost replay-mini-btn" type="button" data-allow-artist="${esc(item.artist)}">É música</button>
          </div>`
        )
        .join('')
    : '<div class="empty">Nenhum canal ou vídeo ocultado.</div>';
}

async function openMusicFilterModal() {
  $('music-filter-modal-backdrop').hidden = false;
  try {
    const summary = await api('/api/music-filter');
    renderMusicFilterModal(summary);
  } catch (err) {
    showToast(err.message);
  }
}

function closeMusicFilterModal() {
  $('music-filter-modal-backdrop').hidden = true;
}

function renderNowPlaying(nowPlaying) {
  const pill = $('now-playing-pill');
  if (!nowPlaying || !nowPlaying.track) {
    pill.hidden = true;
    $('now-playing-text').textContent = '';
    return;
  }
  pill.hidden = false;
  $('now-playing-text').textContent = `Tocando agora: ${nowPlaying.artist} — ${nowPlaying.track}`;
}

function renderLastfmStatus(data) {
  state.lastfmStatus = data;
  const { job, config } = data;

  if (!$('lastfm-username').value && config.username) {
    $('lastfm-username').value = config.username;
  }

  const keyInput = $('lastfm-apikey');
  const keyHint = $('lastfm-key-hint');
  if (config.hasApiKey) {
    keyInput.placeholder = 'Chave já salva (deixe em branco para manter)';
    keyHint.innerHTML =
      'API Key salva localmente no servidor. Só preencha se quiser substituir. <a href="https://www.last.fm/api/account/create" target="_blank" rel="noopener noreferrer">Gerenciar no Last.fm</a>';
  } else {
    keyInput.placeholder = 'Cole sua API Key do Last.fm';
  }

  const profileBox = $('lastfm-profile-box');
  if (config.profile) {
    profileBox.hidden = false;
    const avatarHtml = config.profile.avatar
      ? `<img class="lastfm-avatar" src="${esc(config.profile.avatar)}" alt="${esc(config.profile.username)}">`
      : '<div class="lastfm-avatar"></div>';
    const lastSyncText = config.lastSyncAt
      ? `Última sincronização: ${new Date(config.lastSyncAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`
      : 'Ainda não sincronizado via API';
    profileBox.innerHTML = `
      ${avatarHtml}
      <div>
        <strong>@${esc(config.profile.username)}</strong> · ${fmtInt(config.profile.playcount)} scrobbles no Last.fm
        <div class="subtitle">${esc(lastSyncText)}</div>
      </div>
    `;
  } else {
    profileBox.hidden = true;
    profileBox.innerHTML = '';
  }

  const running = job.status === 'running';
  $('lastfm-sync-start').disabled = running;
  $('lastfm-sync-cancel').hidden = !running;
  $('lastfm-btn').textContent = running
    ? `Sincronizando (${job.pagesFetched}/${job.totalPages || '?'})…`
    : 'Sincronizar Last.fm';

  if (job.nowPlaying) {
    renderNowPlaying(job.nowPlaying);
  }

  const progressBox = $('lastfm-progress');
  if (job.status === 'idle') {
    progressBox.hidden = true;
    return;
  }

  progressBox.hidden = false;
  const statusLabels = {
    running: job.mode === 'incremental' ? 'Buscando audições recentes…' : 'Sincronizando histórico completo…',
    completed: 'Sincronização concluída!',
    cancelled: 'Sincronização cancelada.',
    error: 'Erro na sincronização',
  };
  $('lastfm-progress-status').textContent = statusLabels[job.status] || job.status;
  $('lastfm-progress-pages').textContent = `${fmtInt(job.pagesFetched)} / ${fmtInt(job.totalPages)} páginas`;

  const pct =
    job.status === 'completed'
      ? 100
      : job.totalPages > 0
        ? Math.min(100, Math.round((job.pagesFetched / job.totalPages) * 100))
        : 10;
  $('lastfm-progress-fill').style.width = `${pct}%`;
  $('lastfm-progress-counts').textContent = `${fmtInt(job.tracksFetched)} faixas lidas · ${fmtInt(job.tracksInserted)} novas salvas · ${fmtInt(job.tracksSkipped)} já existentes`;

  const errorEl = $('lastfm-error');
  if (job.status === 'error' && job.error) {
    errorEl.hidden = false;
    errorEl.textContent = job.error;
  } else {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }
}

function stopSyncPolling() {
  if (syncPollTimer) {
    clearInterval(syncPollTimer);
    syncPollTimer = null;
  }
}

function startSyncPolling() {
  stopSyncPolling();
  syncPollTimer = setInterval(async () => {
    try {
      const data = await api('/api/lastfm/status');
      renderLastfmStatus(data);
      if (data.job.status !== 'running') {
        stopSyncPolling();
        const meta = await api('/api/meta');
        renderMeta(meta);
        await refreshActiveView();
        if (data.job.status === 'completed') {
          showToast(
            data.job.tracksInserted > 0
              ? `${fmtInt(data.job.tracksInserted)} novas audições importadas de @${data.job.username}!`
              : `Histórico de @${data.job.username} já está atualizado!`
          );
        } else if (data.job.status === 'error') {
          showToast(data.job.error || 'Erro ao sincronizar com o Last.fm.');
        }
      }
    } catch {
      stopSyncPolling();
    }
  }, 600);
}

async function openLastfmModal() {
  $('lastfm-modal-backdrop').hidden = false;
  try {
    const data = await api('/api/lastfm/status');
    renderLastfmStatus(data);
  } catch (err) {
    showToast(err.message);
  }
}

function closeLastfmModal() {
  $('lastfm-modal-backdrop').hidden = true;
}

async function loadOverridesList() {
  const { overrides } = await api('/api/overrides');
  $('overrides-count').textContent = fmtInt(overrides.length);
  $('overrides-list').innerHTML = overrides.length
    ? overrides
        .map(
          (o) => `
          <div class="override-row">
            <code>${esc(o.needle)}</code>
            <span>${esc(o.album_name)}</span>
            <button class="btn btn-ghost" type="button" data-del-override="${o.id}">Remover</button>
          </div>`
        )
        .join('')
    : '<div class="empty">Nenhuma regra cadastrada.</div>';
}

async function handleCsvUpload(file) {
  if (!file) return;
  try {
    $('loading-indicator').hidden = false;
    const text = await file.text();
    const res = await api('/api/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'X-Filename': encodeURIComponent(file.name),
      },
      body: text,
    });
    const meta = await api('/api/meta');
    renderMeta(meta);
    state.page = 1;
    await refreshActiveView();
    showToast(`${fmtInt(res.totalRows)} audições importadas de ${res.filename}!`);
  } catch (err) {
    showToast(err.message);
  } finally {
    $('loading-indicator').hidden = true;
  }
}

function bindEvents() {
  $('query').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = e.target.value.trim();
      state.page = 1;
      refreshActiveView();
    }, 220);
  });

  ['from', 'to'].forEach((id) => {
    $(id).addEventListener('change', (e) => {
      state[id] = e.target.value;
      state.year = '';
      state.page = 1;
      refreshActiveView();
    });
  });

  $('clear-filters').addEventListener('click', () => {
    Object.assign(state, {
      q: '',
      from: '',
      to: '',
      year: '',
      artist: '',
      album: '',
      track: '',
      hour: '',
      dow: '',
      page: 1,
    });
    refreshActiveView();
  });

  $('period-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    const preset = btn.dataset.preset;
    state.year = '';
    if (preset === 'all') {
      state.from = '';
      state.to = '';
    } else {
      const days = preset === '30d' ? 30 : 90;
      const maxStr = state.meta?.maxDate || new Date().toISOString().slice(0, 10);
      const end = new Date(`${maxStr}T00:00:00Z`);
      const start = new Date(end.getTime() - (days - 1) * 86400000);
      state.from = start.toISOString().slice(0, 10);
      state.to = maxStr;
    }
    state.page = 1;
    refreshActiveView();
  });

  $('year-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-year]');
    if (!btn) return;
    const clicked = btn.dataset.year;
    state.year = String(state.year) === clicked ? '' : clicked;
    state.from = '';
    state.to = '';
    state.page = 1;
    refreshActiveView();
  });

  $('active-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-clear-chip]');
    if (!btn) return;
    state[btn.dataset.clearChip] = '';
    state.page = 1;
    refreshActiveView();
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('granularity-control').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-granularity]');
    if (!btn) return;
    state.granularity = btn.dataset.granularity;
    document.querySelectorAll('#granularity-control .seg-btn').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
    refreshActiveView();
  });

  $('limit-control').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-limit]');
    if (!btn) return;
    state.limit = Number(btn.dataset.limit);
    document.querySelectorAll('#limit-control .seg-btn').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
    refreshActiveView();
  });

  $('heatmap-year').addEventListener('change', (e) => {
    state.heatmapYear = e.target.value;
    refreshActiveView();
  });

  $('page-size').addEventListener('change', (e) => {
    state.size = Number(e.target.value);
    state.page = 1;
    refreshActiveView();
  });

  $('prev-page').addEventListener('click', () => {
    if (state.page > 1) {
      state.page--;
      refreshActiveView();
    }
  });

  $('next-page').addEventListener('click', () => {
    state.page++;
    refreshActiveView();
  });

  document.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const col = btn.dataset.sort;
      if (state.sort === col) {
        state.dir = state.dir === 'desc' ? 'asc' : 'desc';
      } else {
        state.sort = col;
        state.dir = col === 'uts' ? 'desc' : 'asc';
      }
      state.page = 1;
      refreshActiveView();
    });
  });

  // Delegated interactions across charts, rankings, tables, heatmaps
  document.addEventListener('click', (e) => {
    const entityEl = e.target.closest('[data-entity-type]');
    if (entityEl) {
      openEntityDrawer(
        entityEl.dataset.entityType,
        entityEl.dataset.entityName,
        entityEl.dataset.entityArtist || ''
      );
      return;
    }

    const barEl = e.target.closest('.timeline-bar');
    if (barEl) {
      state.from = barEl.dataset.start;
      state.to = barEl.dataset.end;
      state.year = '';
      state.page = 1;
      refreshActiveView();
      return;
    }

    const dayEl = e.target.closest('[data-hm-day]');
    if (dayEl) {
      state.from = dayEl.dataset.hmDay;
      state.to = dayEl.dataset.hmDay;
      state.year = '';
      state.page = 1;
      switchTab('history');
      return;
    }

    const hourEl = e.target.closest('[data-hour]');
    if (hourEl) {
      const clicked = hourEl.dataset.hour;
      state.hour = String(state.hour) === clicked ? '' : clicked;
      state.page = 1;
      refreshActiveView();
      return;
    }

    const dowEl = e.target.closest('[data-dow]');
    if (dowEl) {
      const clicked = dowEl.dataset.dow;
      state.dow = String(state.dow) === clicked ? '' : clicked;
      state.page = 1;
      refreshActiveView();
      return;
    }

    const yearJump = e.target.closest('[data-year-jump]');
    if (yearJump) {
      state.year = yearJump.dataset.yearJump;
      state.from = '';
      state.to = '';
      state.page = 1;
      switchTab('overview');
    }
  });

  // Hover tooltip
  const tooltip = $('chart-tooltip');
  document.addEventListener('mousemove', (e) => {
    const target = e.target.closest('[data-tip]');
    if (!target) {
      tooltip.hidden = true;
      return;
    }
    tooltip.textContent = target.dataset.tip;
    tooltip.hidden = false;
    tooltip.style.left = `${Math.min(window.innerWidth - 220, e.clientX + 14)}px`;
    tooltip.style.top = `${Math.max(12, e.clientY - 34)}px`;
  });

  // Drawer & modal
  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  $('drawer-filter-btn').addEventListener('click', () => {
    if (!state.drawer) return;
    state[state.drawer.type] = state.drawer.name;
    state.page = 1;
    closeDrawer();
    refreshActiveView();
  });

  $('drawer-ignore-btn').addEventListener('click', async () => {
    if (!state.drawer || state.drawer.type !== 'artist') return;
    const artist = state.drawer.name;
    try {
      await api('/api/music-filter/rule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artist, action: 'block' }),
      });
      if (state.artist === artist) state.artist = '';
      closeDrawer();
      const meta = await api('/api/meta');
      renderMeta(meta);
      await refreshActiveView();
      showToast(`"${artist}" ocultado das estatísticas.`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('music-only-toggle').addEventListener('click', () => {
    state.musicOnly = !state.musicOnly;
    state.page = 1;
    refreshActiveView();
    showToast(state.musicOnly ? 'Modo Só música ativado.' : 'Exibindo tudo (incluindo vídeos/canais).');
  });

  $('music-filter-btn').addEventListener('click', openMusicFilterModal);
  $('music-filter-close').addEventListener('click', closeMusicFilterModal);
  $('music-filter-modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('music-filter-modal-backdrop')) closeMusicFilterModal();
  });

  $('music-filter-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const artist = $('music-filter-input').value.trim();
    if (!artist) return;
    try {
      const summary = await api('/api/music-filter/rule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artist, action: 'block' }),
      });
      $('music-filter-input').value = '';
      renderMusicFilterModal(summary);
      const meta = await api('/api/meta');
      renderMeta(meta);
      await refreshActiveView();
      showToast(`"${artist}" adicionado à lista de ignorados.`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('music-filter-hidden-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-allow-artist]');
    if (!btn) return;
    const artist = btn.dataset.allowArtist;
    try {
      const summary = await api('/api/music-filter/rule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artist, action: 'allow' }),
      });
      renderMusicFilterModal(summary);
      const meta = await api('/api/meta');
      renderMeta(meta);
      await refreshActiveView();
      showToast(`"${artist}" restaurado como música.`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('music-filter-allowed-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-music-rule]');
    if (!btn) return;
    try {
      const summary = await api(
        `/api/music-filter/rule/${encodeURIComponent(btn.dataset.delMusicRule)}`,
        { method: 'DELETE' }
      );
      renderMusicFilterModal(summary);
      const meta = await api('/api/meta');
      renderMeta(meta);
      await refreshActiveView();
      showToast('Regra removida e filtro recalculado.');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('overrides-btn').addEventListener('click', openOverridesModal);
  $('replay-card-btn').addEventListener('click', () => replayCard?.open());
  $('modal-close').addEventListener('click', closeOverridesModal);
  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop')) closeOverridesModal();
  });

  $('lastfm-btn').addEventListener('click', openLastfmModal);
  $('onboard-lastfm').addEventListener('click', openLastfmModal);
  $('onboard-csv').addEventListener('click', () => $('file-input').click());
  $('lastfm-modal-close').addEventListener('click', closeLastfmModal);
  $('lastfm-modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('lastfm-modal-backdrop')) closeLastfmModal();
  });

  $('lastfm-toggle-key').addEventListener('click', () => {
    const input = $('lastfm-apikey');
    const isPass = input.type === 'password';
    input.type = isPass ? 'text' : 'password';
    $('lastfm-toggle-key').textContent = isPass ? 'Ocultar' : 'Mostrar';
  });

  $('lastfm-mode-control').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sync-mode]');
    if (!btn) return;
    state.syncMode = btn.dataset.syncMode;
    document.querySelectorAll('#lastfm-mode-control .seg-btn').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
  });

  $('lastfm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('lastfm-username').value.trim();
    const apiKey = $('lastfm-apikey').value.trim();
    try {
      const res = await api('/api/lastfm/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, apiKey, mode: state.syncMode }),
      });
      $('lastfm-apikey').value = '';
      renderLastfmStatus(res);
      startSyncPolling();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('lastfm-sync-cancel').addEventListener('click', async () => {
    try {
      const res = await api('/api/lastfm/cancel', { method: 'POST' });
      renderLastfmStatus(res);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('override-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const needle = $('override-needle').value.trim();
    const albumName = $('override-album').value.trim();
    if (!needle || !albumName) return;
    try {
      const res = await api('/api/overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ needle, albumName }),
      });
      $('override-needle').value = '';
      $('override-album').value = '';
      await loadOverridesList();
      const meta = await api('/api/meta');
      renderMeta(meta);
      await refreshActiveView();
      showToast(`Regra salva! ${fmtInt(res.inferredCount)} álbuns identificados no total.`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('overrides-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-override]');
    if (!btn) return;
    try {
      await api(`/api/overrides/${btn.dataset.delOverride}`, { method: 'DELETE' });
      await loadOverridesList();
      const meta = await api('/api/meta');
      renderMeta(meta);
      await refreshActiveView();
      showToast('Regra removida e histórico recalculado.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Export & CSV Upload
  $('export-csv-btn').addEventListener('click', () => {
    window.location.href = `/api/export?${buildFilterQuery({ format: 'csv' })}`;
  });
  $('export-json-btn').addEventListener('click', () => {
    window.location.href = `/api/export?${buildFilterQuery({ format: 'json' })}`;
  });
  $('file-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleCsvUpload(file);
    e.target.value = '';
  });

  // Full-window drag-and-drop
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth++;
      $('drop-overlay').hidden = false;
    }
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('drop-overlay').hidden = true;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop-overlay').hidden = true;
    const file = e.dataTransfer?.files?.[0];
    if (file) handleCsvUpload(file);
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === '/' && !typing) {
      e.preventDefault();
      $('query').focus();
    } else if (e.key === 'Escape') {
      closeDrawer();
      closeOverridesModal();
      closeLastfmModal();
      closeMusicFilterModal();
      replayCard?.close();
      if (typing) document.activeElement.blur();
    } else if (!typing && state.tab === 'history') {
      if (e.key === 'ArrowLeft' && !$('prev-page').disabled) $('prev-page').click();
      if (e.key === 'ArrowRight' && !$('next-page').disabled) $('next-page').click();
    }
  });
}

async function boot() {
  initTheme();
  readUrlState();
  replayCard = initReplayCard({
    api,
    showToast,
    getState: () => state,
  });
  bindEvents();

  try {
    const [meta, lfm] = await Promise.all([api('/api/meta'), api('/api/lastfm/status')]);
    renderMeta(meta);
    renderLastfmStatus(lfm);
    if (lfm.job.status === 'running') {
      startSyncPolling();
    } else if (lfm.config.username && lfm.config.hasApiKey) {
      api('/api/lastfm/nowplaying')
        .then((res) => renderNowPlaying(res.nowPlaying))
        .catch(() => {});
    }
    switchTab(state.tab);
  } catch (err) {
    showToast(`Falha ao carregar metadados: ${err.message}`);
  }
}

boot();
