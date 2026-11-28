const CARD_W = 1080;
const CARD_H = 1920;

const MONTH_FULL_PT = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const THEMES = {
  amber: {
    label: 'Âmbar',
    swatch: 'linear-gradient(135deg, #f2a900, #9b2219)',
    top: 'rgba(235, 168, 12, 0.88)',
    topLeft: 'rgba(154, 34, 28, 0.82)',
    right: 'rgba(195, 124, 18, 0.56)',
    bottom: 'rgba(205, 134, 16, 0.68)',
  },
  ruby: {
    label: 'Rubi',
    swatch: 'linear-gradient(135deg, #fa2d48, #6b1025)',
    top: 'rgba(245, 45, 76, 0.84)',
    topLeft: 'rgba(130, 16, 48, 0.82)',
    right: 'rgba(195, 34, 68, 0.56)',
    bottom: 'rgba(218, 42, 72, 0.64)',
  },
  violet: {
    label: 'Violeta',
    swatch: 'linear-gradient(135deg, #8f6bff, #3a1d7a)',
    top: 'rgba(138, 102, 255, 0.84)',
    topLeft: 'rgba(78, 30, 148, 0.82)',
    right: 'rgba(118, 72, 224, 0.54)',
    bottom: 'rgba(130, 88, 240, 0.62)',
  },
  emerald: {
    label: 'Esmeralda',
    swatch: 'linear-gradient(135deg, #19b87a, #0b4f4a)',
    top: 'rgba(24, 184, 122, 0.82)',
    topLeft: 'rgba(14, 86, 78, 0.84)',
    right: 'rgba(18, 145, 104, 0.52)',
    bottom: 'rgba(22, 164, 114, 0.6)',
  },
  ocean: {
    label: 'Oceano',
    swatch: 'linear-gradient(135deg, #2d8cff, #15316e)',
    top: 'rgba(46, 142, 255, 0.84)',
    topLeft: 'rgba(22, 52, 122, 0.84)',
    right: 'rgba(34, 108, 220, 0.54)',
    bottom: 'rgba(44, 126, 238, 0.62)',
  },
};

function formatMonthTitle(ym) {
  if (!ym || !ym.includes('-')) return ym || '—';
  const [y, m] = ym.split('-');
  const idx = Number.parseInt(m, 10) - 1;
  return `${MONTH_FULL_PT[idx] || m} de ${y}`;
}

function formatDateShort(ymd) {
  if (!ymd || !ymd.includes('-')) return ymd || '';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y.slice(2)}`;
}

function slugify(str) {
  return String(str || 'replay')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'replay';
}

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function extractPaletteFromImages(images) {
  const sourceImg = images.find(Boolean);
  if (!sourceImg) return THEMES.amber;

  try {
    const sample = document.createElement('canvas');
    sample.width = 24;
    sample.height = 24;
    const sctx = sample.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(sourceImg, 0, 0, 24, 24);
    const { data } = sctx.getImageData(0, 0, 24, 24);

    let best = null;
    let bestScore = -1;
    let avgR = 0;
    let avgG = 0;
    let avgB = 0;
    let count = 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      avgR += r;
      avgG += g;
      avgB += b;
      count++;

      const score = sat * 1.6 + (lum > 0.16 && lum < 0.85 ? 0.6 : 0.1);
      if (score > bestScore && lum > 0.12) {
        bestScore = score;
        best = [r, g, b];
      }
    }

    if (!best || count === 0) return THEMES.amber;
    const [r, g, b] = best;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max - min < 22) {
      // Monochrome cover: fall back to rich amber glow
      return THEMES.amber;
    }

    const ar = Math.round(avgR / count);
    const ag = Math.round(avgG / count);
    const ab = Math.round(avgB / count);
    const secR = Math.min(255, Math.round(r * 0.65 + ar * 0.35));
    const secG = Math.min(255, Math.round(g * 0.55 + ag * 0.35));
    const secB = Math.min(255, Math.round(b * 0.65 + ab * 0.35));

    return {
      top: `rgba(${r}, ${g}, ${b}, 0.86)`,
      topLeft: `rgba(${Math.round(secR * 0.72)}, ${Math.round(secG * 0.55)}, ${Math.round(secB * 0.72)}, 0.82)`,
      right: `rgba(${r}, ${g}, ${b}, 0.54)`,
      bottom: `rgba(${secR}, ${secG}, ${secB}, 0.64)`,
    };
  } catch {
    return THEMES.amber;
  }
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawImageCover(ctx, img, dx, dy, dw, dh) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawFallbackArt(ctx, cx, cy, size, label) {
  const grad = ctx.createRadialGradient(
    cx - size * 0.18,
    cy - size * 0.18,
    size * 0.08,
    cx,
    cy,
    size * 0.72
  );
  grad.addColorStop(0, '#2c2926');
  grad.addColorStop(1, '#100f0e');
  ctx.fillStyle = grad;
  ctx.fillRect(cx - size / 2, cy - size / 2, size, size);

  const initials = String(label || '♪')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase() || '♪';

  ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.font = '800 96px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, cx, cy + 4);
}

function drawRoundedArt(ctx, img, x, y, w, h, r, fallbackLabel) {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  if (img) {
    drawImageCover(ctx, img, x, y, w, h);
  } else {
    drawFallbackArt(ctx, x + w / 2, y + h / 2, Math.max(w, h), fallbackLabel);
  }
  ctx.restore();

  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();
  ctx.restore();
}

function drawCircleArt(ctx, img, cx, cy, r, fallbackLabel) {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 34;
  ctx.shadowOffsetY = 12;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#0d0d0d';
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    drawImageCover(ctx, img, cx - r, cy - r, r * 2, r * 2);
  } else {
    drawFallbackArt(ctx, cx, cy, r * 2, fallbackLabel);
  }
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.stroke();
  ctx.restore();
}

function truncateText(ctx, text, maxWidth) {
  const str = String(text || '');
  if (ctx.measureText(str).width <= maxWidth) return str;
  const ellipsis = '…';
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(str.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return str.slice(0, lo).trimEnd() + ellipsis;
}

function drawMusicNoteIcon(ctx, x, y, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#ffffff';
  const s = size / 24;
  ctx.scale(s, s);

  // Clean beamed eighth-note icon
  ctx.beginPath();
  ctx.moveTo(9, 17);
  ctx.lineTo(9, 4.5);
  ctx.quadraticCurveTo(9, 3.3, 10.2, 3.0);
  ctx.lineTo(20.2, 1.1);
  ctx.quadraticCurveTo(21.5, 0.85, 21.5, 2.2);
  ctx.lineTo(21.5, 15);
  ctx.lineTo(18.5, 15);
  ctx.lineTo(18.5, 6.4);
  ctx.lineTo(12, 7.6);
  ctx.lineTo(12, 17);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(7.5, 18.2, 3.6, 2.7, -0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(17.9, 16.2, 3.6, 2.7, -0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawRadialBlob(ctx, cx, cy, r, color) {
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, color);
  grad.addColorStop(0.45, color.replace(/[\d.]+\)$/, (m) => `${(parseFloat(m) * 0.42).toFixed(2)})`));
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
}

function renderReplayCanvas(canvas, model) {
  const ctx = canvas.getContext('2d');
  const {
    title,
    metricLine,
    brandLabel,
    palette,
    artists,
    tracks,
    albums,
    images,
  } = model;

  // 1. Base black background & ambient Apple Music Replay glows
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  drawRadialBlob(ctx, 640, -20, 740, palette.top);
  drawRadialBlob(ctx, 40, 260, 720, palette.topLeft);
  drawRadialBlob(ctx, 1020, 560, 540, palette.right);
  drawRadialBlob(ctx, 960, 1860, 520, palette.bottom);

  // Subtle dark scrim on lower-left so typography stays crisp
  const scrim = ctx.createLinearGradient(0, 320, 620, 1200);
  scrim.addColorStop(0, 'rgba(0, 0, 0, 0)');
  scrim.addColorStop(0.4, 'rgba(0, 0, 0, 0.45)');
  scrim.addColorStop(1, 'rgba(0, 0, 0, 0.72)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // 2. Top header: "Replay" (left) and brand mark (right)
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 50px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('Replay', 54, 198);

  const brandFont = '700 42px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.font = brandFont;
  const safeBrand = truncateText(ctx, brandLabel || 'ScrobblePress', 380);
  const brandWidth = ctx.measureText(safeBrand).width;
  const iconSize = 36;
  const iconGap = 10;
  const rightMargin = 54;
  ctx.textAlign = 'right';
  ctx.fillText(safeBrand, CARD_W - rightMargin, 196);
  drawMusicNoteIcon(
    ctx,
    CARD_W - rightMargin - brandWidth - iconGap - iconSize,
    163,
    iconSize
  );

  // 3. Period title & metric subtitle
  let titleSize = 78;
  ctx.font = `700 ${titleSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  while (titleSize > 48 && ctx.measureText(title).width > CARD_W - 120) {
    titleSize -= 4;
    ctx.font = `700 ${titleSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(title, CARD_W / 2, 360);

  ctx.font = '600 38px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.58)';
  ctx.fillText(metricLine, CARD_W / 2, 430);

  // 4. Right column artworks (Track #1, Album #1, then Artist #1 circle overlapping on top)
  const artX = 626;
  const artSize = 480;
  drawRoundedArt(ctx, images.track, artX, 900, artSize, artSize, 28, tracks[0]?.name || '♪');
  drawRoundedArt(ctx, images.album, artX, 1386, artSize, artSize, 28, albums[0]?.name || '♪');
  drawCircleArt(ctx, images.artist, 866, 760, 236, artists[0]?.name || '♪');

  // 5. Left column rankings
  const xNum = 62;
  const xText = 132;
  const maxTextW = 468;

  const drawSectionHeader = (line1, line2, y) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 46px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(line1, xText, y);
    ctx.fillText(line2, xText, y + 54);
  };

  // Section 1: Artistas mais ouvidos
  drawSectionHeader('Artistas mais', 'ouvidos', 566);
  for (let i = 0; i < 3; i++) {
    const item = artists[i];
    const rowY = 690 + i * 62;
    ctx.textAlign = 'left';
    ctx.font = '600 30px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fillText(String(i + 1), xNum, rowY);

    ctx.font = '600 34px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = item ? '#ffffff' : 'rgba(255, 255, 255, 0.25)';
    ctx.fillText(item ? truncateText(ctx, item.name, maxTextW) : '—', xText, rowY);
  }

  // Section 2: Músicas mais ouvidas
  drawSectionHeader('Músicas mais', 'ouvidas', 944);
  for (let i = 0; i < 3; i++) {
    const item = tracks[i];
    const rowY = 1070 + i * 94;
    ctx.textAlign = 'left';
    ctx.font = '600 30px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fillText(String(i + 1), xNum, rowY);

    ctx.font = '600 34px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = item ? '#ffffff' : 'rgba(255, 255, 255, 0.25)';
    ctx.fillText(item ? truncateText(ctx, item.name, maxTextW) : '—', xText, rowY);

    ctx.font = '500 30px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.54)';
    ctx.fillText(item ? truncateText(ctx, item.artist || '', maxTextW) : '', xText, rowY + 38);
  }

  // Section 3: Álbuns mais ouvidos
  drawSectionHeader('Álbuns mais', 'ouvidos', 1398);
  for (let i = 0; i < 3; i++) {
    const item = albums[i];
    const rowY = 1524 + i * 94;
    ctx.textAlign = 'left';
    ctx.font = '600 30px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fillText(String(i + 1), xNum, rowY);

    ctx.font = '600 34px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = item ? '#ffffff' : 'rgba(255, 255, 255, 0.25)';
    ctx.fillText(item ? truncateText(ctx, item.name, maxTextW) : '—', xText, rowY);

    ctx.font = '500 30px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.54)';
    ctx.fillText(item ? truncateText(ctx, item.artist || '', maxTextW) : '', xText, rowY + 38);
  }
}

export function initReplayCard({ api, showToast, getState }) {
  const backdrop = document.getElementById('replay-modal-backdrop');
  const closeBtn = document.getElementById('replay-modal-close');
  const canvas = document.getElementById('replay-canvas');
  const scopeGroup = document.getElementById('replay-scope-control');
  const monthWrap = document.getElementById('replay-month-wrap');
  const monthSelect = document.getElementById('replay-month-select');
  const yearWrap = document.getElementById('replay-year-wrap');
  const yearSelect = document.getElementById('replay-year-select');
  const swatchesEl = document.getElementById('replay-theme-swatches');
  const metricGroup = document.getElementById('replay-metric-control');
  const brandGroup = document.getElementById('replay-brand-control');
  const customBrandInput = document.getElementById('replay-brand-custom');
  const refreshArtBtn = document.getElementById('replay-refresh-art');
  const downloadBtn = document.getElementById('replay-download-btn');
  const copyBtn = document.getElementById('replay-copy-btn');
  const statusEl = document.getElementById('replay-status');
  const artFileInput = document.getElementById('replay-art-file');

  const localState = {
    scope: 'month',
    month: '',
    year: '',
    theme: 'amber',
    metric: 'minutes',
    brandMode: 'scrobblepress',
    customBrand: '',
    data: null,
    images: { artist: null, track: null, album: null },
    overrides: { artist: null, track: null, album: null },
    pendingSlot: null,
    fetchToken: 0,
  };

  function buildSwatches() {
    const items = [
      { id: 'amber', label: 'Âmbar', swatch: THEMES.amber.swatch },
      { id: 'auto', label: 'Auto (capa)', swatch: 'conic-gradient(#f2a900, #fa2d48, #8f6bff, #19b87a, #f2a900)' },
      { id: 'ruby', label: 'Rubi', swatch: THEMES.ruby.swatch },
      { id: 'violet', label: 'Violeta', swatch: THEMES.violet.swatch },
      { id: 'emerald', label: 'Esmeralda', swatch: THEMES.emerald.swatch },
      { id: 'ocean', label: 'Oceano', swatch: THEMES.ocean.swatch },
    ];
    swatchesEl.innerHTML = items
      .map(
        (t) => `
        <button
          type="button"
          class="swatch-btn ${localState.theme === t.id ? 'active' : ''}"
          data-replay-theme="${t.id}"
          title="${t.label}"
        >
          <span class="swatch-dot" style="background:${t.swatch}"></span>
          <span>${t.label}</span>
        </button>`
      )
      .join('');
  }

  function populatePeriods() {
    const appState = getState();
    const months = appState.meta?.months || [];
    const years = appState.meta?.years || [];

    monthSelect.innerHTML = months
      .map(
        (m) =>
          `<option value="${m.month}">${formatMonthTitle(m.month)} (${Number(m.count).toLocaleString('pt-BR')})</option>`
      )
      .join('');

    yearSelect.innerHTML = years
      .map((y) => `<option value="${y}">${y}</option>`)
      .join('');

    if (!localState.month || !months.some((m) => m.month === localState.month)) {
      localState.month = months[0]?.month || '';
    }
    if (!localState.year || !years.includes(Number(localState.year))) {
      localState.year = years[0] ? String(years[0]) : '';
    }

    if (appState.year && years.includes(Number(appState.year))) {
      localState.year = String(appState.year);
      localState.scope = 'year';
    } else if (appState.from || appState.to || appState.artist || appState.album || appState.track || appState.q) {
      localState.scope = 'current';
    }

    monthSelect.value = localState.month;
    yearSelect.value = localState.year;
    syncScopeControls();
  }

  function syncScopeControls() {
    scopeGroup.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scope === localState.scope);
    });
    monthWrap.hidden = localState.scope !== 'month';
    yearWrap.hidden = localState.scope !== 'year';
  }

  function resolveTitle() {
    const appState = getState();
    if (localState.scope === 'month') {
      return formatMonthTitle(localState.month);
    }
    if (localState.scope === 'year') {
      return localState.year || 'Ano';
    }
    if (appState.year) return String(appState.year);
    if (appState.from && appState.to) {
      return `${formatDateShort(appState.from)} – ${formatDateShort(appState.to)}`;
    }
    if (appState.from) return `desde ${formatDateShort(appState.from)}`;
    if (appState.to) return `até ${formatDateShort(appState.to)}`;
    if (appState.artist) return appState.artist;
    return 'todo o histórico';
  }

  function resolveBrandLabel() {
    const appState = getState();
    if (localState.brandMode === 'lastfm') return 'Last.fm';
    if (localState.brandMode === 'user') {
      const custom = customBrandInput.value.trim();
      if (custom) return custom;
      const username = appState.lastfmStatus?.config?.username;
      return username ? `@${username}` : '@lastfm';
    }
    return 'ScrobblePress';
  }

  function updateArtSlotPreviews() {
    const slots = [
      { key: 'artist', label: localState.data?.artists?.[0]?.name || 'Artista #1' },
      { key: 'track', label: localState.data?.tracks?.[0]?.name || 'Música #1' },
      { key: 'album', label: localState.data?.albums?.[0]?.name || 'Álbum #1' },
    ];
    for (const s of slots) {
      const btn = document.querySelector(`[data-art-slot="${s.key}"]`);
      if (!btn) continue;
      const thumb = btn.querySelector('.art-slot-thumb');
      const nameEl = btn.querySelector('.art-slot-name');
      const src = localState.overrides[s.key] || localState.data?.artwork?.[s.key] || '';
      if (src) {
        thumb.style.backgroundImage = `url("${src}")`;
        thumb.textContent = '';
      } else {
        thumb.style.backgroundImage = '';
        thumb.textContent = '♪';
      }
      nameEl.textContent = s.label;
    }
  }

  function draw() {
    if (!localState.data) return;
    const data = localState.data;
    const title = resolveTitle();
    const metricLine =
      localState.metric === 'plays'
        ? `${Number(data.plays || 0).toLocaleString('pt-BR')} audições`
        : `${Number(data.estimatedMinutes || 0).toLocaleString('pt-BR')} minutos`;

    const images = {
      artist: localState.images.artist,
      track: localState.images.track,
      album: localState.images.album,
    };

    const palette =
      localState.theme === 'auto'
        ? extractPaletteFromImages([images.album, images.track, images.artist])
        : THEMES[localState.theme] || THEMES.amber;

    renderReplayCanvas(canvas, {
      title,
      metricLine,
      brandLabel: resolveBrandLabel(),
      palette,
      artists: data.artists || [],
      tracks: data.tracks || [],
      albums: data.albums || [],
      images,
    });
  }

  async function loadCardData(refreshArt = false) {
    const token = ++localState.fetchToken;
    statusEl.textContent = refreshArt ? 'Atualizando capas…' : 'Gerando imagem…';

    const params = new URLSearchParams();
    const appState = getState();
    params.set('musicOnly', appState.musicOnly ? '1' : '0');
    if (localState.scope === 'month' && localState.month) {
      params.set('month', localState.month);
    } else if (localState.scope === 'year' && localState.year) {
      params.set('year', localState.year);
    } else {
      for (const k of ['q', 'from', 'to', 'year', 'artist', 'album', 'track', 'hour', 'dow']) {
        if (appState[k] !== '' && appState[k] !== undefined && appState[k] !== null) {
          params.set(k, String(appState[k]));
        }
      }
    }
    if (refreshArt) params.set('refresh', '1');

    try {
      const [data] = await Promise.all([
        api(`/api/replay-card?${params.toString()}`),
        document.fonts?.ready || Promise.resolve(),
      ]);
      if (token !== localState.fetchToken) return;

      localState.data = data;
      if (refreshArt) {
        localState.overrides = { artist: null, track: null, album: null };
      }
      updateArtSlotPreviews();
      draw();

      const artistSrc = localState.overrides.artist || data.artwork?.artist || '';
      const trackSrc = localState.overrides.track || data.artwork?.track || '';
      const albumSrc = localState.overrides.album || data.artwork?.album || '';

      const [artistImg, trackImg, albumImg] = await Promise.all([
        loadImage(artistSrc),
        loadImage(trackSrc),
        loadImage(albumSrc),
      ]);
      if (token !== localState.fetchToken) return;

      localState.images = { artist: artistImg, track: trackImg, album: albumImg };
      draw();
      statusEl.textContent = data.plays
        ? `${Number(data.plays).toLocaleString('pt-BR')} audições no período`
        : 'Sem audições neste período';
    } catch (err) {
      if (token !== localState.fetchToken) return;
      statusEl.textContent = err.message;
      showToast(err.message);
    }
  }

  function exportBlob() {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Não foi possível gerar o PNG.'));
        },
        'image/png',
        1.0
      );
    });
  }

  async function open() {
    const appState = getState();
    const defaultUser = appState.lastfmStatus?.config?.username;
    if (defaultUser && !customBrandInput.value) {
      customBrandInput.value = `@${defaultUser}`;
    }
    populatePeriods();
    buildSwatches();
    backdrop.hidden = false;
    await loadCardData(false);
  }

  function close() {
    backdrop.hidden = true;
  }

  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  scopeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    localState.scope = btn.dataset.scope;
    localState.overrides = { artist: null, track: null, album: null };
    syncScopeControls();
    loadCardData(false);
  });

  monthSelect.addEventListener('change', (e) => {
    localState.month = e.target.value;
    localState.overrides = { artist: null, track: null, album: null };
    loadCardData(false);
  });

  yearSelect.addEventListener('change', (e) => {
    localState.year = e.target.value;
    localState.overrides = { artist: null, track: null, album: null };
    loadCardData(false);
  });

  swatchesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-replay-theme]');
    if (!btn) return;
    localState.theme = btn.dataset.replayTheme;
    swatchesEl.querySelectorAll('.swatch-btn').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
    draw();
  });

  metricGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-metric]');
    if (!btn) return;
    localState.metric = btn.dataset.metric;
    metricGroup.querySelectorAll('.seg-btn').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
    draw();
  });

  brandGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-brand]');
    if (!btn) return;
    localState.brandMode = btn.dataset.brand;
    brandGroup.querySelectorAll('.seg-btn').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
    customBrandInput.hidden = localState.brandMode !== 'user';
    draw();
  });

  customBrandInput.addEventListener('input', draw);

  document.querySelectorAll('[data-art-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      localState.pendingSlot = btn.dataset.artSlot;
      artFileInput.click();
    });
  });

  artFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    const slot = localState.pendingSlot;
    e.target.value = '';
    if (!file || !slot) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      localState.overrides[slot] = dataUrl;
      localState.images[slot] = await loadImage(dataUrl);
      updateArtSlotPreviews();
      draw();
    };
    reader.readAsDataURL(file);
  });

  refreshArtBtn.addEventListener('click', () => loadCardData(true));

  downloadBtn.addEventListener('click', async () => {
    try {
      const blob = await exportBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `replay-${slugify(resolveTitle())}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Imagem Replay salva em PNG!');
    } catch (err) {
      showToast(err.message);
    }
  });

  copyBtn.addEventListener('click', async () => {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        throw new Error('Seu navegador não suporta copiar imagens; use Baixar PNG.');
      }
      const blob = await exportBlob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('Imagem copiada para a área de transferência!');
    } catch (err) {
      showToast(err.message || 'Falha ao copiar imagem.');
    }
  });

  return { open, close };
}
