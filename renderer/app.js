'use strict';

/* ================================================================
 *  Capsule Player — منطق رابط کاربری
 *  سه حالت ظاهری:  capsule (کپسول بالای صفحه) | drop (رها کردن موزیک) | full (پلیر + پلی‌لیست)
 *  پلی‌لیست یک ساختار یک‌سطحی است: ریشه شامل موزیک‌ها و فولدرها، هر فولدر فقط موزیک دارد.
 * ================================================================ */

const $ = (s) => document.querySelector(s);
const card = $('#card'), audio = $('#audio'), list = $('#list'), menu = $('#menu');
const coverImg = $('#coverImg'), titleEl = $('#title'), artistEl = $('#artist');
const artBg = $('#artBg');
const seek = $('#seek'), seekFill = $('#seek .fill'), seekDot = $('#seek .dot');
const tElapsed = $('#tElapsed'), tRemain = $('#tRemain');
const viz = $('#viz'), bars = [...document.querySelectorAll('#viz span')];
const halo = $('#halo');
const dropText = $('#dropText');
const plCount = $('#plCount');
const DROP_MSG = 'موزیک در این قسمت رها کنید';

const PLACEHOLDER = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#2c2c2c"/>' +
  '<circle cx="39" cy="68" r="9" fill="#e8180c"/><circle cx="65" cy="62" r="9" fill="#e8180c"/>' +
  '<path d="M46 68V32l26-6v36" stroke="#e8180c" stroke-width="5" fill="none" stroke-linejoin="round"/></svg>');

const state = {
  library: [],          // آرایه ریشه: اعضا یا موزیک‌اند یا فولدر ({kind:'folder', tracks:[...]})
  order: [],            // ترتیب پخش فعلی (آرایه‌ای از id موزیک‌ها) — فقط در محدوده scope
  scope: { type: 'root' }, // محدوده پخش فعلی: { type:'root' } یا { type:'folder', id }
  currentId: null,
  playing: false,
  view: 'capsule',
  tab: 'all',            // تب فعلی پلی‌لیست: all | tracks | artists | playlists
  dragging: false,
  shuffle: false,
  repeat: 'off',         // off | all | one
  idleOrbEnabled: true,
  searchQuery: ''
};
let folderSeq = 0;
const artistOpen = new Set(); // کدام گروه‌های «خواننده‌ها» باز هستند (موقتی، فقط در همین اجرا)
const FOLDER_COLORS = ['#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#00C7BE', '#007AFF', '#5856D6', '#AF52DE', '#FF2D55', '#8E8E93'];

/* ---------------------------- حالت‌های نمایش ---------------------------- */
const ORDER = { capsule: 0, drop: 1, full: 2 };
let winKind = 'capsule', seq = 0, shrinkTimer = null;

function applyViewClass(v) {
  card.classList.remove('s-capsule', 's-drop', 's-full');
  card.classList.add('s-' + v);
  if (v === 'capsule') { hideMenu(); hideColorPicker(); }
  startLoop();
}

async function setView(v) {
  state.view = v;
  if (v === 'capsule') armIdleTimer();
  else { clearTimeout(idleTimer); card.classList.remove('orb'); }
  const my = ++seq;
  clearTimeout(shrinkTimer);
  if (ORDER[v] >= ORDER[winKind]) {
    if (winKind !== v) { await window.native.resize(v); winKind = v; }
    if (my !== seq) return;
    applyViewClass(v);
  } else {
    applyViewClass(v);
    shrinkTimer = setTimeout(async () => {
      if (my !== seq) return;
      await window.native.resize(v);
      winKind = v;
    }, 560);
  }
}

/* ---------------------------- متن‌های متحرک ---------------------------- */
function setMarquee(el, text) {
  const span = el.firstElementChild;
  span.textContent = text;
  el.classList.remove('run');
  requestAnimationFrame(() => {
    const over = span.scrollWidth - el.clientWidth;
    if (over > 2) {
      el.style.setProperty('--shift', `-${over + 6}px`);
      el.style.setProperty('--dur', `${Math.max(5, over / 16 + 4)}s`);
      el.classList.add('run');
    }
  });
}

/* ------------------- تم رنگی بر اساس کاور آهنگ (شیشه‌ای/نیمه‌شفاف) ------------------- */
const DEFAULT_THEME = {
  accent: '#e8180c', bg: 'rgba(26,26,26,.55)', panel: 'rgba(255,255,255,.07)', item: 'rgba(255,255,255,.055)',
  hover: 'rgba(255,255,255,.11)', track: 'rgba(0,0,0,.35)', menu: 'rgba(40,40,40,.72)'
};
const NEUTRAL_THEME = { ...DEFAULT_THEME, accent: '#e2e2e2' };
const themeCache = new Map();
let themeToken = 0;

function rgb2hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, mx ? d / mx : 0, mx];
}

function makeTheme(hue, sat) {
  const tint = Math.min(1, sat / 0.55);
  const bgS = 24 * tint;
  const hsl = (sPct, lPct) => `hsl(${Math.round(hue)} ${sPct.toFixed(1)}% ${lPct}%)`;
  const hsla = (sPct, lPct, a) => `hsla(${Math.round(hue)} ${sPct.toFixed(1)}% ${lPct}% / ${a})`;
  const accentL = hue > 195 && hue < 290 ? 64 : 56;
  // رنگ‌های پس‌زمینه/پنل/آیتم نیمه‌شفاف‌اند تا نور محو کاور آهنگ (artBg) از پشت شیشه دیده شود
  return {
    accent: hsl(Math.max(68, Math.min(96, sat * 100 + 10)), accentL),
    bg: hsla(bgS, 12, .55), panel: hsla(bgS * 0.85, 30, .16), item: hsla(bgS * 0.85, 26, .13),
    hover: hsla(bgS * 0.85, 32, .20), track: hsla(bgS, 8, .35), menu: hsla(bgS * 0.8, 24, .62)
  };
}

function extractTheme(t) {
  if (themeCache.has(t.id)) return Promise.resolve(themeCache.get(t.id));
  return new Promise((resolve) => {
    const done = (th) => { themeCache.set(t.id, th); resolve(th); };
    const img = new Image();
    img.onerror = () => done(DEFAULT_THEME);
    img.onload = () => {
      try {
        const S = 40, c = document.createElement('canvas');
        c.width = c.height = S;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, S, S);
        const px = g.getImageData(0, 0, S, S).data;
        const BINS = 18, wt = new Array(BINS).fill(0), cx = new Array(BINS).fill(0), cy = new Array(BINS).fill(0), ss = new Array(BINS).fill(0);
        for (let i = 0; i < px.length; i += 4) {
          const [h, s, v] = rgb2hsv(px[i], px[i + 1], px[i + 2]);
          if (v < 0.22 || s < 0.12) continue;
          const w = Math.pow(s, 1.6) * Math.pow(v, 0.6);
          const b = Math.floor(h / 360 * BINS) % BINS, rad = h * Math.PI / 180;
          wt[b] += w; cx[b] += Math.cos(rad) * w; cy[b] += Math.sin(rad) * w; ss[b] += s * w;
        }
        let best = 0;
        for (let b = 1; b < BINS; b++) if (wt[b] > wt[best]) best = b;
        if (wt[best] < 5) return done(NEUTRAL_THEME);
        let hue = Math.atan2(cy[best], cx[best]) * 180 / Math.PI; if (hue < 0) hue += 360;
        done(makeTheme(hue, ss[best] / wt[best]));
      } catch (_) { done(DEFAULT_THEME); }
    };
    img.src = t.cover;
  });
}

async function applyTheme(t) {
  const my = ++themeToken;
  const th = t && t.cover ? await extractTheme(t) : DEFAULT_THEME;
  if (my !== themeToken) return;
  const st = document.documentElement.style;
  st.setProperty('--accent', th.accent); st.setProperty('--bg', th.bg); st.setProperty('--panel', th.panel);
  st.setProperty('--item', th.item); st.setProperty('--hover', th.hover); st.setProperty('--track', th.track);
  st.setProperty('--menu', th.menu);
}

/* ------------------------- ساختار داده پلی‌لیست ------------------------- */
function findTrackById(id) {
  id = String(id);
  for (const e of state.library) {
    if (e.kind === 'folder') { const t = e.tracks.find((x) => String(x.id) === id); if (t) return t; }
    else if (String(e.id) === id) return e;
  }
  return null;
}
function findLocation(id) {
  id = String(id);
  for (let i = 0; i < state.library.length; i++) {
    const e = state.library[i];
    if (e.kind === 'folder') {
      const j = e.tracks.findIndex((t) => String(t.id) === id);
      if (j >= 0) return { parent: e, index: j };
    } else if (String(e.id) === id) {
      return { parent: null, index: i };
    }
  }
  return null;
}
function cur() { return state.currentId != null ? findTrackById(state.currentId) : null; }
function playQueue() {
  const out = [];
  for (const e of state.library) { if (e.kind === 'folder') out.push(...e.tracks); else out.push(e); }
  return out;
}
function shuffleArr(a) {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0;[a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// موزیک‌های «محدوده پخش» فعلی — وقتی از داخل یک فولدر پخش می‌کنید، پخش فقط همان فولدر است و با
// تمام شدنش به فولدر یا ریشه بعدی نمی‌رود مگر تکرار کل فعال باشد
function scopeTracks() {
  if (state.scope.type === 'folder') {
    const f = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(state.scope.id));
    return f ? f.tracks : [];
  }
  return state.library.filter((e) => e.kind !== 'folder');
}
function setScopeFromId(id) {
  const loc = findLocation(id);
  state.scope = loc && loc.parent ? { type: 'folder', id: loc.parent.id } : { type: 'root' };
}
function rebuildOrder() {
  const q = scopeTracks().map((t) => t.id);
  if (state.shuffle) {
    const rest = q.filter((id) => id !== state.currentId);
    state.order = q.includes(state.currentId) ? [state.currentId, ...shuffleArr(rest)] : shuffleArr(q);
  } else {
    state.order = q;
  }
}

/* ------------------------------ نمایش ------------------------------ */
function renderNow() {
  const t = cur();
  coverImg.src = t && t.cover ? t.cover : PLACEHOLDER;
  // نور محو پشت شیشه: همان کاور، بزرگ و بلور‌شده (در CSS)
  if (t && t.cover) { artBg.src = t.cover; artBg.classList.add('show'); }
  else { artBg.classList.remove('show'); }
  setMarquee(titleEl, t ? t.title : 'NO TRACK');
  setMarquee(artistEl, t ? (t.artist || 'ناشناس') : '—');
  card.classList.toggle('playing', state.playing);
  applyTheme(t);
}

function el(tag, cls) { const e = document.createElement('div'); if (cls) e.className = cls; return e; }

function buildTrackRow(t, parent, visualNest) {
  const nested = !!parent || !!visualNest;
  const row = el('div', 'item' + (nested ? ' nested' : '') + (String(t.id) === String(state.currentId) ? ' current' : ''));
  row.dataset.kind = 'track'; row.dataset.id = String(t.id);
  if (parent) row.dataset.parent = String(parent.id); // فقط عضویت واقعی در فولدر؛ گروه‌بندی خواننده صرفاً نمایشی است
  const av = el('div', 'av');
  const img = document.createElement('img'); img.draggable = false; img.src = t.thumb || t.cover || PLACEHOLDER;
  av.appendChild(img);
  const meta = el('div', 'meta');
  const tt = el('div', 't'); tt.textContent = t.title;
  const aa = el('div', 'a'); aa.textContent = t.artist || 'ناشناس';
  meta.append(tt, aa);
  const dot = el('span', 'dot');
  row.append(av, meta, dot);
  return row;
}

const FOLDER_SVG = '<svg viewBox="0 0 24 24"><path d="M3 6.5A2 2 0 0 1 5 4.5h3.2l2 2.3H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5Z"/></svg>';
const CHEV_SVG = '<svg viewBox="0 0 10 10"><path d="M3 1l4 4-4 4"/></svg>';

function buildFolderRow(f) {
  const hasCur = f.tracks.some((t) => String(t.id) === String(state.currentId));
  const row = el('div', 'folder' + (f.open ? ' open' : '') + (hasCur && !f.open ? ' haschild-current' : ''));
  row.dataset.kind = 'folder'; row.dataset.id = String(f.id);
  const av = el('div', 'av');
  if (f.image) {
    const img = document.createElement('img'); img.draggable = false; img.src = f.image; av.appendChild(img);
  } else {
    av.innerHTML = FOLDER_SVG;
    if (f.color) { av.classList.add('colored'); av.style.background = f.color; }
  }
  const meta = el('div', 'meta');
  const tt = el('div', 't'); tt.textContent = f.name;
  const aa = el('div', 'a'); aa.textContent = f.tracks.length + ' موزیک';
  meta.append(tt, aa);
  const chev = el('span', 'chev'); chev.innerHTML = CHEV_SVG;
  const dot = el('span', 'dot');
  row.append(av, meta, chev, dot);
  return row;
}

const ARTIST_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.2" r="3.6"/><path d="M4.5 20c0-4.1 3.4-7 7.5-7s7.5 2.9 7.5 7"/></svg>';

function buildArtistRow(name, tracks) {
  const open = artistOpen.has(name);
  const row = el('div', 'folder' + (open ? ' open' : ''));
  row.dataset.kind = 'artist'; row.dataset.name = name;
  const av = el('div', 'av'); av.innerHTML = ARTIST_SVG;
  const meta = el('div', 'meta');
  const tt = el('div', 't'); tt.textContent = name;
  const aa = el('div', 'a'); aa.textContent = tracks.length + ' موزیک';
  meta.append(tt, aa);
  const chev = el('span', 'chev'); chev.innerHTML = CHEV_SVG;
  row.append(av, meta, chev);
  return row;
}

function renderList() {
  const prevScroll = list.scrollTop;
  const frag = document.createDocumentFragment();
  let total = 0;

  const q = (state.searchQuery || '').trim().toLowerCase();
  if (q) {
    // هنگام جستجو، فهرست تخت همه موزیک‌های مطابق را نشان می‌دهد، صرف‌نظر از تب و فولدربندی
    const matches = playQueue().filter((t) =>
      (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q));
    for (const t of matches) frag.appendChild(buildTrackRow(t, null));
    list.replaceChildren(frag);
    list.scrollTop = 0;
    plCount.textContent = matches.length ? matches.length + ' نتیجه' : 'چیزی پیدا نشد';
    return;
  }

  if (state.tab === 'tracks') {
    const all = playQueue();
    for (const t of all) frag.appendChild(buildTrackRow(t, null));
    total = all.length;
  } else if (state.tab === 'artists') {
    const groups = new Map();
    for (const t of playQueue()) {
      const key = (t.artist || '').trim() || 'ناشناس';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    const names = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'fa'));
    for (const name of names) {
      const tracks = groups.get(name);
      total += tracks.length;
      frag.appendChild(buildArtistRow(name, tracks));
      if (artistOpen.has(name)) for (const t of tracks) frag.appendChild(buildTrackRow(t, null, true));
    }
  } else if (state.tab === 'playlists') {
    for (const f of state.library.filter((e) => e.kind === 'folder')) {
      frag.appendChild(buildFolderRow(f));
      if (f.open) for (const t of f.tracks) frag.appendChild(buildTrackRow(t, f));
      total++;
    }
  } else { // 'all'
    for (const e of state.library) {
      if (e.kind === 'folder') {
        frag.appendChild(buildFolderRow(e));
        total += e.tracks.length;
        if (e.open) for (const t of e.tracks) frag.appendChild(buildTrackRow(t, e));
      } else {
        frag.appendChild(buildTrackRow(e, null));
        total++;
      }
    }
  }

  list.replaceChildren(frag);
  list.scrollTop = prevScroll;
  plCount.textContent = total ? (state.tab === 'playlists' ? total + ' پلی‌لیست' : total + ' موزیک') : '';
}

function setTab(tab) {
  state.tab = tab;
  for (const b of $('#tabs').children) b.classList.toggle('active', b.dataset.tab === tab);
  renderList();
}

/* --------------- اسکرول افقی نوار دسته‌بندی‌ها (چرخ موس یا کشیدن) --------------- */
const tabsEl = $('#tabs');
let tabDrag = null, suppressTabClick = false;
tabsEl.addEventListener('wheel', (e) => {
  if (tabsEl.scrollWidth <= tabsEl.clientWidth) return;
  tabsEl.scrollLeft += (Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX);
  e.preventDefault();
}, { passive: false });
tabsEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  tabDrag = { x: e.clientX, scroll: tabsEl.scrollLeft, moved: false };
});
window.addEventListener('pointermove', (e) => {
  if (!tabDrag) return;
  const dx = e.clientX - tabDrag.x;
  if (Math.abs(dx) > 3) tabDrag.moved = true;
  tabsEl.scrollLeft = tabDrag.scroll - dx;
});
window.addEventListener('pointerup', () => {
  if (tabDrag && tabDrag.moved) { suppressTabClick = true; setTimeout(() => { suppressTabClick = false; }, 0); }
  tabDrag = null;
});
tabsEl.addEventListener('click', (e) => {
  if (suppressTabClick) return;
  const b = e.target.closest('button');
  if (b) setTab(b.dataset.tab);
});

function scrollCurrentIntoView() {
  const r = list.querySelector('.item.current');
  if (!r) return;
  const top = r.offsetTop, bottom = top + r.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
}

/* ------------------------------ ذخیره ------------------------------ */
function serializeLibrary(entries) {
  return entries.map((e) => e.kind === 'folder'
    ? { kind: 'folder', name: e.name, open: !!e.open, color: e.color || null, image: e.image || null, tracks: e.tracks.map((t) => ({ kind: 'track', path: t.path })) }
    : { kind: 'track', path: e.path });
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const t = cur();
    window.native.save({
      library: serializeLibrary(state.library),
      currentPath: t ? t.path : null,
      shuffle: state.shuffle,
      repeat: state.repeat
    });
  }, 300);
}

/* -------------------------- پخش و کنترل‌ها -------------------------- */
let ctx = null, analyser = null, freq = null;
function ensureGraph() {
  if (ctx) return;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaElementSource(audio);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.8;
    src.connect(analyser);
    analyser.connect(ctx.destination);
    freq = new Uint8Array(analyser.frequencyBinCount);
  } catch (_) { ctx = null; analyser = null; }
}

function play() {
  ensureGraph();
  if (ctx && ctx.state === 'suspended') ctx.resume();
  return audio.play().catch(() => {});
}
function pause() { audio.pause(); }

function loadById(id, autoplay) {
  const t = findTrackById(id);
  if (!t) return;
  state.currentId = t.id;
  audio.src = t.url;
  renderNow();
  renderList();
  setProgress(0);
  scrollCurrentIntoView();
  save();
  if (autoplay) play();
}

function toggle() {
  if (!state.order.length) return;
  if (state.currentId == null) { loadById(state.order[0], true); return; }
  if (audio.paused) play(); else pause();
}

// manual=true: دکمه بعدی/قبلی همیشه دور می‌زند. manual=false: پایان خودکار آهنگ، طبق حالت تکرار عمل می‌کند.
function next(manual) {
  if (!state.order.length) return false;
  const i = state.order.indexOf(state.currentId);
  let j = i + 1;
  if (j >= state.order.length) {
    if (manual || state.repeat === 'all') j = 0; else return false;
  }
  loadById(state.order[j], true);
  return true;
}

function prev() {
  if (!state.order.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  const i = state.order.indexOf(state.currentId);
  let j = i - 1; if (j < 0) j = state.order.length - 1;
  loadById(state.order[j], true);
}

// وقتی کاربر صریحاً یک موزیک را انتخاب می‌کند (کلیک یا منو)، محدوده پخش را به همان جا (ریشه یا آن فولدر) می‌بندد
function playTrackExplicit(id) {
  if (String(state.currentId) === String(id)) { toggle(); return; }
  setScopeFromId(id);
  rebuildOrder();
  loadById(id, true);
}
function playById(id) { playTrackExplicit(id); }

let errCount = 0;
audio.addEventListener('play', () => { state.playing = true; card.classList.add('playing'); startLoop(); });
audio.addEventListener('pause', () => { state.playing = false; card.classList.remove('playing'); resetViz(); resetHalo(); });
audio.addEventListener('playing', () => { errCount = 0; });
audio.addEventListener('timeupdate', updateProgress);
audio.addEventListener('ended', () => {
  if (state.repeat === 'one') { audio.currentTime = 0; play(); return; }
  if (!next(false)) {
    // آخرین موزیکِ همین محدوده (فولدر یا ریشه) تمام شد: متوقف می‌شود، نه اینکه برود سراغ بعدی
    audio.currentTime = 0; updateProgress();
    state.playing = false; card.classList.remove('playing'); resetViz(); resetHalo();
  }
});
audio.addEventListener('error', () => {
  if (!audio.getAttribute('src')) return;
  errCount++;
  if (errCount < state.order.length) setTimeout(() => next(true), 300);
});

$('#btnPlay').addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
$('#btnNext').addEventListener('click', (e) => { e.stopPropagation(); next(true); });
$('#btnPrev').addEventListener('click', (e) => { e.stopPropagation(); prev(); });
$('#btnShuffle').addEventListener('click', (e) => {
  e.stopPropagation();
  state.shuffle = !state.shuffle;
  $('#btnShuffle').classList.toggle('active', state.shuffle);
  rebuildOrder(); save();
});
const REPEAT_CYCLE = ['off', 'all', 'one'];
function updateRepeatUI() {
  const b = $('#btnRepeat');
  b.classList.toggle('active', state.repeat !== 'off');
  b.classList.toggle('one', state.repeat === 'one');
}
$('#btnRepeat').addEventListener('click', (e) => {
  e.stopPropagation();
  state.repeat = REPEAT_CYCLE[(REPEAT_CYCLE.indexOf(state.repeat) + 1) % REPEAT_CYCLE.length];
  updateRepeatUI(); save();
});

/* ---------------------------- نوار پیشرفت ---------------------------- */
function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function setProgress(r) {
  const p = Math.max(0, Math.min(1, r)) * 100 + '%';
  seekFill.style.width = p;
  seekDot.style.left = p;
}
function updateProgress() {
  const d = audio.duration, c = audio.currentTime || 0;
  setProgress(d && isFinite(d) ? c / d : 0);
  tElapsed.textContent = fmtTime(c);
  tRemain.textContent = '-' + fmtTime(d && isFinite(d) ? d - c : 0);
}
let seeking = false;
function seekTo(e) {
  const r = seek.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  if (isFinite(audio.duration)) audio.currentTime = x * audio.duration;
  setProgress(x);
}
seek.addEventListener('pointerdown', (e) => { if (!cur()) return; seeking = true; seek.setPointerCapture(e.pointerId); seekTo(e); });
seek.addEventListener('pointermove', (e) => { if (seeking) seekTo(e); });
seek.addEventListener('pointerup', () => { seeking = false; });
seek.addEventListener('pointercancel', () => { seeking = false; });

/* ---------------------------- ویژوالایزر ---------------------------- */
const BANDS = [[1, 4], [4, 12], [12, 40], [40, 110], [110, 250]];
const GAIN = [1.0, 1.1, 1.35, 1.8, 2.6];
const ORDER_BAR = [1, 0, 2, 4, 3];
const hs = [6, 10, 8, 9, 5];

function updateViz() {
  if (!analyser) return;
  analyser.getByteFrequencyData(freq);
  viz.classList.add('live');
  const capH = viz.clientHeight || 18;
  const MIN_H = capH * 0.10, MAX_H = capH * 0.38;
  for (let b = 0; b < BANDS.length; b++) {
    const [a, z] = BANDS[b];
    let sum = 0;
    for (let k = a; k < z; k++) sum += freq[k];
    const v = Math.min(1, (sum / (z - a) / 255) * GAIN[b]);
    const target = MIN_H + (MAX_H - MIN_H) * Math.pow(v, 1.1);
    const i = ORDER_BAR[b];
    hs[i] += (target - hs[i]) * (target > hs[i] ? 0.5 : 0.16);
    bars[i].style.height = hs[i].toFixed(1) + 'px';
  }
}
function resetViz() {
  viz.classList.remove('live');
  bars.forEach((b) => b.style.removeProperty('height'));
}

/* --------- هاله حلقه‌ای دور دایره (حالت بی‌کاری)، مثل ریپل دور دکمه ضبط صدا --------- */
const RING_COUNT = 3;
const RING_BASE = [8, 18, 30];    // فاصله پایه هر حلقه از لبه دایره (پیکسل)
const RING_RANGE = [12, 22, 34];  // بیشترین بازشدگی اضافه هنگام صدای بلند
const RING_OPACITY = [.75, .45, .22];
let haloRings = []; // haloRings[0] کوچک‌ترین/پررنگ‌ترین است؛ در DOM برعکس (حلقه بزرگ پشت، کوچک جلو) چیده می‌شود
function buildHalo() {
  const frag = document.createDocumentFragment();
  for (let i = RING_COUNT - 1; i >= 0; i--) {
    const el = document.createElement('span');
    el.className = 'ring'; el.dataset.i = i;
    frag.appendChild(el);
  }
  halo.replaceChildren(frag);
  haloRings = [0, 1, 2].map((i) => halo.querySelector(`[data-i="${i}"]`));
  resetHalo();
}
function resetHalo() {
  const base = card.clientHeight || 38;
  haloRings.forEach((el, i) => {
    const size = base + RING_BASE[i];
    el.style.width = size + 'px'; el.style.height = size + 'px';
    el.style.opacity = RING_OPACITY[i];
  });
}
function updateHalo() {
  if (!analyser) return;
  analyser.getByteFrequencyData(freq);
  let sum = 0;
  for (let i = 2; i < 42; i++) sum += freq[i];
  const v = Math.min(1, (sum / 40 / 255) * 1.6);
  const base = card.clientHeight || 38;
  haloRings.forEach((el, i) => {
    const size = base + RING_BASE[i] + v * RING_RANGE[i];
    el.style.width = size.toFixed(1) + 'px'; el.style.height = size.toFixed(1) + 'px';
    el.style.opacity = (RING_OPACITY[i] + v * (1 - RING_OPACITY[i]) * 0.7).toFixed(2);
  });
}

let raf = 0;
function startLoop() { if (!raf) raf = requestAnimationFrame(tick); }
function tick() {
  raf = 0;
  if (!state.playing) { updateProgress(); return; }
  updateProgress();
  if (state.view === 'capsule') { if (card.classList.contains('orb')) updateHalo(); else updateViz(); }
  raf = requestAnimationFrame(tick);
}

/* --------- حالت دایره‌ای بی‌کاری: چند ثانیه بدون حرکت موس روی کپسول --------- */
const IDLE_MS = 10000;
let idleTimer = null;
function armIdleTimer() {
  clearTimeout(idleTimer);
  if (state.view !== 'capsule' || !state.idleOrbEnabled) return;
  idleTimer = setTimeout(() => { card.classList.add('orb'); resetHalo(); }, IDLE_MS);
}
function wakeFromIdle() {
  if (card.classList.contains('orb')) card.classList.remove('orb');
  armIdleTimer();
}
document.addEventListener('mousemove', wakeFromIdle);
document.addEventListener('mousedown', wakeFromIdle);

/* ------------------------ اضافه کردن موزیک‌ها ------------------------ */
function addTracks(res) {
  const startEmpty = state.currentId == null;
  state.library.push(...res);
  if (startEmpty) state.scope = { type: 'root' };
  rebuildOrder();
  renderList();
  if (startEmpty && state.order.length) loadById(state.order[0], true);
  else save();
}

function removeById(id) {
  const loc = findLocation(id);
  if (!loc) return;
  const wasCurrent = String(state.currentId) === String(id);
  const wasPlaying = state.playing;
  const arr = loc.parent ? loc.parent.tracks : state.library;
  arr.splice(loc.index, 1);
  rebuildOrder();
  if (wasCurrent) {
    if (state.order.length) {
      const nid = state.order[Math.min(loc.index, state.order.length - 1)];
      loadById(nid, wasPlaying);
    } else {
      audio.pause(); audio.removeAttribute('src'); audio.load();
      state.currentId = null; renderNow(); setProgress(0);
    }
  }
  renderList(); save();
  if (!playQueue().length) setView('drop');
}

function createFolder() {
  const f = { kind: 'folder', id: 'f' + (++folderSeq), name: 'پوشه جدید', open: true, tracks: [] };
  state.library.unshift(f);
  if (state.tab !== 'all' && state.tab !== 'playlists') setTab('all'); else renderList();
  save();
  startRenameUI(f.id);
}
function toggleFolder(id) {
  const f = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(id));
  if (f) { f.open = !f.open; renderList(); save(); }
}
function renameFolder(id, name) {
  const f = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(id));
  if (f) { f.name = (name || '').trim() || f.name; renderList(); save(); }
}
function ungroupFolder(id) {
  const i = state.library.findIndex((e) => e.kind === 'folder' && String(e.id) === String(id));
  if (i < 0) return;
  const f = state.library[i];
  state.library.splice(i, 1, ...f.tracks);
  if (state.scope.type === 'folder' && String(state.scope.id) === String(id)) state.scope = { type: 'root' };
  rebuildOrder(); renderList(); save();
}
function moveTrackOutOfFolder(id) {
  const loc = findLocation(id);
  if (!loc || !loc.parent) return;
  const [t] = loc.parent.tracks.splice(loc.index, 1);
  state.library.push(t);
  if (String(state.currentId) === String(id)) state.scope = { type: 'root' };
  rebuildOrder(); renderList(); save();
}
function moveTrackToFolder(id, folderId) {
  const loc = findLocation(id);
  const folder = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(folderId));
  if (!loc || !folder) return;
  const srcArr = loc.parent ? loc.parent.tracks : state.library;
  const [t] = srcArr.splice(loc.index, 1);
  folder.tracks.push(t);
  folder.open = true;
  if (String(state.currentId) === String(id)) state.scope = { type: 'folder', id: folder.id };
  rebuildOrder(); renderList(); save();
}

function startRenameUI(folderId) {
  requestAnimationFrame(() => {
    const row = list.querySelector(`.folder[data-id="${CSS.escape(String(folderId))}"]`);
    if (!row) return;
    const tt = row.querySelector('.t');
    const old = tt.textContent;
    tt.textContent = '';
    const input = document.createElement('input');
    input.className = 'rename-input'; input.value = old; input.maxLength = 60;
    tt.appendChild(input);
    input.focus(); input.select();
    const commit = () => { renameFolder(folderId, input.value); };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); renameFolder(folderId, old); }
    });
    input.addEventListener('blur', commit, { once: true });
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('click', (e) => e.stopPropagation());
  });
}

$('#btnNewFolder').addEventListener('click', (e) => { e.stopPropagation(); createFolder(); });

/* --------------------- عکس و رنگ دلخواه برای فولدر --------------------- */
function downscaleImage(dataUrl, size) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = size; c.height = size;
        const g = c.getContext('2d');
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;
        g.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(c.toDataURL('image/jpeg', .85));
      } catch (_) { resolve(dataUrl); }
    };
    img.src = dataUrl;
  });
}
// انتخاب چند فایل موزیک از روی دیسک و افزودن مستقیم به یک فولدر (بدون نیاز به درگ‌اند‌دراپ)
async function addMusicToFolder(folderId) {
  const res = await window.native.pickTracks();
  if (!res.length) return;
  const folder = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(folderId));
  if (!folder) return;
  folder.tracks.push(...res);
  rebuildOrder(); renderList(); save();
}

async function pickFolderImage(folderId) {
  const raw = await window.native.pickFolderImage();
  if (!raw) return;
  const resized = await downscaleImage(raw, 160);
  const f = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(folderId));
  if (!f) return;
  f.image = resized; f.color = null;
  renderList(); save();
}

const colorPicker = $('#colorPicker');
let colorPickerFolderId = null;
function buildColorSwatches(selected) {
  colorPicker.replaceChildren();
  for (const c of FOLDER_COLORS) {
    const s = document.createElement('div');
    s.className = 'swatch' + (c === selected ? ' sel' : '');
    s.style.background = c; s.dataset.color = c;
    colorPicker.appendChild(s);
  }
}
function showColorPicker(folderId) {
  const row = list.querySelector(`.folder[data-id="${CSS.escape(String(folderId))}"]`);
  if (!row) return;
  const f = state.library.find((e) => e.kind === 'folder' && String(e.id) === String(folderId));
  colorPickerFolderId = folderId;
  buildColorSwatches(f ? f.color : null);
  const r = row.getBoundingClientRect();
  colorPicker.hidden = false;
  const w = colorPicker.offsetWidth, h = colorPicker.offsetHeight;
  const W = document.documentElement.clientWidth, H = document.documentElement.clientHeight;
  colorPicker.style.left = Math.max(4, Math.min(r.left + 10, W - w - 6)) + 'px';
  colorPicker.style.top = Math.max(4, Math.min(r.top + 10, H - h - 6)) + 'px';
}
function hideColorPicker() { colorPicker.hidden = true; colorPickerFolderId = null; }
colorPicker.addEventListener('click', (e) => {
  const sw = e.target.closest('.swatch');
  if (!sw || !colorPickerFolderId) return;
  const f = state.library.find((e2) => e2.kind === 'folder' && String(e2.id) === String(colorPickerFolderId));
  if (f) { f.color = sw.dataset.color; f.image = null; renderList(); save(); }
  hideColorPicker();
});
document.addEventListener('pointerdown', (e) => { if (!colorPicker.hidden && !colorPicker.contains(e.target)) hideColorPicker(); }, true);

/* ------------------------- درگ‌اند‌دراپ فایل ------------------------- */
let depth = 0, viewBeforeDrag = 'capsule';
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');

document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (++depth === 1) {
    state.dragging = true;
    setClickThrough(false); // در حین درگ موزیک، کل پنجره باید هدف رهاسازی معتبر بماند
    viewBeforeDrag = state.view === 'drop' ? viewBeforeDrag : state.view;
    card.classList.add('dragging');
    setView('drop');
  }
});
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  depth = Math.max(0, depth - 1);
  if (depth === 0) {
    state.dragging = false;
    card.classList.remove('dragging');
    setView(viewBeforeDrag);
  }
});
document.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth = 0; state.dragging = false;
  card.classList.remove('dragging');
  const paths = [...e.dataTransfer.files].map((f) => { try { return window.native.pathForFile(f); } catch (_) { return ''; } }).filter(Boolean);
  const res = paths.length ? await window.native.readTracks(paths) : [];
  if (!res.length) {
    dropText.textContent = 'فقط فایل موزیک قابل قبول است (MP3، FLAC، M4A، WAV، OGG)';
    setTimeout(() => {
      dropText.textContent = DROP_MSG;
      setView(playQueue().length ? viewBeforeDrag : 'capsule');
    }, 2200);
    return;
  }
  addTracks(res);
  await setView('full');
  window.native.focus();
});

/* ------------------ کلیک‌پذیری فقط روی خودِ کپسول/پلیر ------------------ */
// دور کارت یک حاشیه نامرئی (برای سایه نرم) در پنجره هست؛ آن حاشیه نباید جلوی کلیک روی زیرش را بگیرد.
// با هر حرکت موس بررسی می‌شود که آیا زیر نشانگر واقعاً چیزی از برنامه رسم شده یا فقط فضای خالی است.
let clickThroughOn = null;
function setClickThrough(ignore) {
  if (clickThroughOn === ignore) return;
  clickThroughOn = ignore;
  window.native.setIgnoreMouseEvents(ignore);
}
document.addEventListener('mousemove', (e) => {
  if (state.dragging) return; // حین درگ موزیک از اکسپلورر، کل پنجره باید هدف معتبر بماند
  try {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const onUi = !!el && el !== document.documentElement && el !== document.body;
    setClickThrough(!onUi);
  } catch (_) {
    setClickThrough(false); // در صورت هر خطایی، همیشه طرف «قابل‌کلیک» امن‌تر است
  }
});

/* ------------------- جابجایی دستی کپسول با موس (تنظیمات → جابجایی آزاد) ------------------- */
// عمداً با ردیابی ساده موس پیاده‌سازی شده، نه با ترفند native درگ پنجره، چون آن ترفند با خاموش/روشن
// شدن خودکار کلیک‌پذیری پنجره (بخش بالا) تداخل داشت و کل کپسول را غیرقابل‌کلیک می‌کرد.
let capsuleDrag = null, suppressCapsuleClick = false;
card.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !card.classList.contains('draggable') || state.view !== 'capsule') return;
  capsuleDrag = { x: e.screenX, y: e.screenY, moved: false };
});
document.addEventListener('mousemove', (e) => {
  if (!capsuleDrag) return;
  const dx = e.screenX - capsuleDrag.x, dy = e.screenY - capsuleDrag.y;
  if (!capsuleDrag.moved && Math.hypot(dx, dy) < 3) return;
  capsuleDrag.moved = true;
  window.native.moveWindowBy(dx, dy);
  capsuleDrag.x = e.screenX; capsuleDrag.y = e.screenY;
});
document.addEventListener('mouseup', () => {
  if (capsuleDrag && capsuleDrag.moved) { suppressCapsuleClick = true; setTimeout(() => { suppressCapsuleClick = false; }, 0); }
  capsuleDrag = null;
});

/* --------------------- کلیک روی کپسول / بسته شدن --------------------- */
document.addEventListener('click', () => {
  if (suppressCapsuleClick) return;
  if (state.view !== 'capsule') return;
  setView(playQueue().length ? 'full' : 'drop');
  window.native.focus();
});
window.native.onBlur(() => {
  hideMenu();
  if (state.dragging) return;
  if (state.view !== 'capsule') setView('capsule');
});
window.native.onMediaKey((k) => { if (k === 'toggle') toggle(); else if (k === 'next') next(true); else if (k === 'prev') prev(); });

// وقتی روی یک فایل موزیک در ویندوز راست‌کلیک و «Open with → Capsule Player» زده شود
window.native.onOpenFile(async (filePath) => {
  let t = playQueue().find((x) => x.path === filePath);
  if (!t) {
    const res = await window.native.readTracks([filePath]);
    if (!res.length) return;
    [t] = res;
    state.library.push(t);
  }
  state.scope = { type: 'root' };
  rebuildOrder();
  loadById(t.id, true);
  await setView('full');
  window.native.focus();
  save();
});

// موزیک تازه‌ای که در پوشه پیگیری‌شده ظاهر شده — بی‌سروصدا به ریشه پلی‌لیست اضافه می‌شود (بدون پخش خودکار)
window.native.onWatchedFile(async (filePath) => {
  if (playQueue().some((t) => t.path === filePath)) return;
  const res = await window.native.readTracks([filePath]);
  if (!res.length) return;
  state.library.push(...res);
  rebuildOrder(); renderList(); save();
});
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return; // تایپ در سرچ یا تغییر نام فولدر، میانبرها را فعال نکند
  if (e.key === 'Escape') { hideMenu(); if (state.view !== 'capsule') setView('capsule'); }
  else if (e.key === ' ') { e.preventDefault(); toggle(); }
});

/* ---------------------- منوی راست‌کلیک ---------------------- */
let menuCtx = null;
function showMenu(x, y, ctx2) {
  menuCtx = ctx2;
  for (const b of menu.children) {
    const need = b.dataset.for;
    let show;
    if (ctx2.kind === 'folder') show = need === 'folder';
    else show = need === 'track' || (need === 'nested' && !!ctx2.parent);
    b.hidden = !show;
  }
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const W = document.documentElement.clientWidth, H = document.documentElement.clientHeight;
  menu.style.left = Math.max(4, Math.min(x, W - w - 6)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, H - h - 6)) + 'px';
}
function hideMenu() { menu.hidden = true; menuCtx = null; }

list.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (e.target.closest('[data-kind="artist"]')) { hideMenu(); return; } // گروه خواننده یک فولدر واقعی نیست
  const fEl = e.target.closest('.folder');
  if (fEl) { showMenu(e.clientX, e.clientY, { kind: 'folder', id: fEl.dataset.id }); return; }
  const tEl = e.target.closest('.item');
  if (tEl) showMenu(e.clientX, e.clientY, { kind: 'track', id: tEl.dataset.id, parent: tEl.dataset.parent || null });
  else hideMenu();
});
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  // راست‌کلیک روی خودِ کپسول (نه پنل باز): پخش/توقف، بدون نیاز به باز کردن پنل
  if (state.view === 'capsule') toggle();
});
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) hideMenu(); }, true);
list.addEventListener('scroll', hideMenu);
menu.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.hidden || !menuCtx) return;
  const ctx2 = menuCtx;
  hideMenu();
  if (ctx2.kind === 'folder') {
    if (b.dataset.act === 'rename') startRenameUI(ctx2.id);
    else if (b.dataset.act === 'ungroup') ungroupFolder(ctx2.id);
    else if (b.dataset.act === 'image') pickFolderImage(ctx2.id);
    else if (b.dataset.act === 'addmusic') addMusicToFolder(ctx2.id);
    else if (b.dataset.act === 'color') showColorPicker(ctx2.id);
  } else {
    if (b.dataset.act === 'remove') removeById(ctx2.id);
    else if (b.dataset.act === 'play') playTrackExplicit(ctx2.id);
    else if (b.dataset.act === 'unfile') moveTrackOutOfFolder(ctx2.id);
  }
});

/* -------------- انتخاب از پلی‌لیست + جابجایی / فولدر با درگ -------------- */
let drag = null, suppressClick = false;

list.addEventListener('click', (e) => {
  if (suppressClick) return;
  const aEl = e.target.closest('[data-kind="artist"]');
  if (aEl) {
    const name = aEl.dataset.name;
    if (artistOpen.has(name)) artistOpen.delete(name); else artistOpen.add(name);
    renderList();
    return;
  }
  const fEl = e.target.closest('.folder');
  if (fEl) { toggleFolder(fEl.dataset.id); return; }
  const tEl = e.target.closest('.item');
  if (tEl) playById(tEl.dataset.id);
});

list.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('input')) return;
  if (state.tab !== 'all') return; // جابجایی/درگ‌اند‌دراپ فولدر فقط در تب «همه» فعال است
  const rowEl = e.target.closest('.item, .folder');
  if (!rowEl) return;
  drag = { el: rowEl, startY: e.clientY, startScroll: list.scrollTop, lastX: e.clientX, lastY: e.clientY, active: false };
});

window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  drag.lastX = e.clientX; drag.lastY = e.clientY;
  if (!drag.active) {
    if (Math.abs(e.clientY - drag.startY) < 5) return;
    startDrag();
  }
  updateDrag();
});

function startDrag() {
  drag.active = true;
  drag.isTrack = drag.el.dataset.kind === 'track';
  drag.parentKey = drag.el.dataset.parent || '';
  drag.rows = [...list.children];
  drag.siblings = drag.rows.filter((r) => (r.dataset.parent || '') === drag.parentKey);
  drag.from = drag.siblings.indexOf(drag.el);
  drag.pitch = drag.siblings.length > 1 ? drag.siblings[1].offsetTop - drag.siblings[0].offsetTop : drag.el.offsetHeight + 7;
  drag.target = drag.from;
  drag.dropFolder = null;
  drag.el.classList.add('dragging');
  // محدوده هر فولدر در حالت ساکن (پیش از شروع درگ) — تشخیص رهاسازی روی فولدر بر همین مبنا انجام می‌شود،
  // نه موقعیت لحظه‌ای تصویر، چون فولدرها ممکن است در جریان جابجایی موقتاً جابه‌جا نشان داده شوند
  drag.listTop = list.getBoundingClientRect().top;
  drag.folderZones = drag.isTrack
    ? drag.siblings.filter((r) => r.dataset.kind === 'folder').map((r) => ({ id: r.dataset.id, top: r.offsetTop, bottom: r.offsetTop + r.offsetHeight }))
    : [];
  hideMenu();
  const auto = () => {
    if (!drag || !drag.active) return;
    const r = list.getBoundingClientRect();
    if (drag.lastY < r.top + 28) list.scrollTop -= 7;
    else if (drag.lastY > r.bottom - 28) list.scrollTop += 7;
    updateDrag();
    requestAnimationFrame(auto);
  };
  requestAnimationFrame(auto);
}

function updateDrag() {
  const { el: dragEl, siblings, from, pitch } = drag;
  const dy = drag.lastY - drag.startY + (list.scrollTop - drag.startScroll);
  dragEl.style.transform = `translateY(${dy}px) scale(1.02)`;

  // آیا در حال معلق ماندن روی یک فولدر هستیم؟ محدوده‌های ثابت فولدرها (در startDrag ثبت شده) ملاک است
  let dropFolder = null;
  if (drag.isTrack && drag.folderZones.length) {
    const cursorY = drag.lastY - drag.listTop + list.scrollTop;
    const zone = drag.folderZones.find((z) => cursorY >= z.top && cursorY < z.bottom);
    if (zone) dropFolder = zone.id;
  }
  if (drag.dropFolder !== dropFolder) {
    const prevHL = list.querySelector('.folder.drop-target');
    if (prevHL) prevHL.classList.remove('drop-target');
    if (dropFolder) {
      const nextEl = [...list.children].find((r) => r.dataset.kind === 'folder' && r.dataset.id === dropFolder);
      if (nextEl) nextEl.classList.add('drop-target');
    }
    drag.dropFolder = dropFolder;
  }

  if (dropFolder) {
    // حالت «رها کردن داخل فولدر»: پیش‌نمایش جابجایی خاموش می‌شود تا فولدر زیر نشانگر ثابت بماند
    drag.target = drag.from;
    siblings.forEach((it) => { if (it !== dragEl) it.style.transform = ''; });
    return;
  }
  const target = Math.max(0, Math.min(siblings.length - 1, Math.round(from + dy / pitch)));
  drag.target = target;
  siblings.forEach((it, i) => {
    if (it === dragEl) return;
    if (it.dataset.kind === 'folder') { it.style.transform = ''; return; } // فولدرها هنگام جابجایی موزیک‌ها ثابت می‌مانند
    let shift = 0;
    if (from < target && i > from && i <= target) shift = -pitch;
    else if (from > target && i >= target && i < from) shift = pitch;
    it.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}

window.addEventListener('pointerup', () => {
  if (!drag) return;
  const d = drag; drag = null;
  const hl = list.querySelector('.folder.drop-target');
  if (hl) hl.classList.remove('drop-target');
  if (!d.active) return;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 0);

  if (d.dropFolder) {
    moveTrackToFolder(d.el.dataset.id, d.dropFolder);
    return;
  }
  if (d.target !== d.from) {
    const arr = d.parentKey === '' ? state.library
      : (state.library.find((e) => e.kind === 'folder' && String(e.id) === d.parentKey) || {}).tracks;
    if (arr) {
      const [moved] = arr.splice(d.from, 1);
      arr.splice(d.target, 0, moved);
      rebuildOrder(); save();
    }
  }
  renderList();
});

/* ------------------------------ تنظیمات ------------------------------ */
const btnSettings = $('#btnSettings'), btnCloseSettings = $('#btnCloseSettings'), btnResetPos = $('#btnResetPos');
const setDrag = $('#setDrag'), setTop = $('#setTop'), setStartup = $('#setStartup'), setOrb = $('#setOrb');

btnSettings.addEventListener('click', () => card.classList.add('settings-open'));
btnCloseSettings.addEventListener('click', () => card.classList.remove('settings-open'));
btnResetPos.addEventListener('click', () => window.native.resetPosition());

const btnPickWatch = $('#btnPickWatch'), watchFolderSub = $('#watchFolderSub');
function setWatchUI(folder) {
  if (folder) {
    watchFolderSub.textContent = 'در حال پیگیری: ' + folder;
    btnPickWatch.textContent = 'لغو پیگیری';
    btnPickWatch.dataset.active = '1';
  } else {
    watchFolderSub.textContent = 'موزیک‌های جدیدی که در این پوشه ظاهر شوند، خودکار اضافه می‌شوند — فعلاً انتخاب نشده';
    btnPickWatch.textContent = 'انتخاب';
    btnPickWatch.dataset.active = '0';
  }
}
btnPickWatch.addEventListener('click', async () => {
  if (btnPickWatch.dataset.active === '1') { await window.native.clearWatchFolder(); setWatchUI(null); }
  else { const folder = await window.native.pickWatchFolder(); if (folder) setWatchUI(folder); }
});

function wireToggle(input, key) {
  input.addEventListener('change', () => {
    window.native.setSetting(key, input.checked);
    if (key === 'dragEnabled') card.classList.toggle('draggable', input.checked);
    if (key === 'idleOrbEnabled') { state.idleOrbEnabled = input.checked; armIdleTimer(); }
  });
}
wireToggle(setDrag, 'dragEnabled');
wireToggle(setTop, 'alwaysOnTop');
wireToggle(setStartup, 'launchAtStartup');
wireToggle(setOrb, 'idleOrbEnabled');

async function loadAppSettings() {
  let s;
  try { s = await window.native.getSettings(); } catch (_) { return; }
  if (!s) return;
  setDrag.checked = !!s.dragEnabled;
  setTop.checked = s.alwaysOnTop !== false;
  setStartup.checked = !!s.launchAtStartup;
  setOrb.checked = s.idleOrbEnabled !== false;
  card.classList.toggle('draggable', !!s.dragEnabled);
  state.idleOrbEnabled = s.idleOrbEnabled !== false;
  setWatchUI(s.watchFolder || null);
}

/* ------------------------------ جستجو ------------------------------ */
const searchInput = $('#searchInput');
searchInput.addEventListener('input', (e) => { state.searchQuery = e.target.value; renderList(); });
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.target.value = ''; state.searchQuery = ''; renderList(); e.target.blur(); }
});

/* ------------------------------ شروع ------------------------------ */
async function restoreLibrary(saved) {
  if (!saved) return;
  if (!saved.library && Array.isArray(saved.paths)) { // فرمت نسخه قبلی برنامه
    saved = { library: saved.paths.map((p) => ({ kind: 'track', path: p })), currentPath: saved.paths[saved.index] || null };
  }
  const paths = [];
  const walk = (list2) => { for (const e of list2 || []) { if (e.kind === 'folder') walk(e.tracks); else if (e.path) paths.push(e.path); } };
  walk(saved.library);
  const fresh = paths.length ? await window.native.readTracks(paths) : [];
  const byPath = new Map(fresh.map((t) => [t.path, t]));
  const rebuild = (list2) => {
    const out = [];
    for (const e of list2 || []) {
      if (e.kind === 'folder') out.push({ kind: 'folder', id: 'f' + (++folderSeq), name: e.name || 'پوشه', open: !!e.open, color: e.color || null, image: e.image || null, tracks: rebuild(e.tracks) });
      else { const t = byPath.get(e.path); if (t) out.push(t); }
    }
    return out;
  };
  state.library = rebuild(saved.library);
  state.shuffle = !!saved.shuffle;
  state.repeat = saved.repeat === 'one' || saved.repeat === 'all' ? saved.repeat : 'off';
  if (saved.currentPath && byPath.has(saved.currentPath)) {
    state.currentId = byPath.get(saved.currentPath).id;
    setScopeFromId(state.currentId); // محدوده پخش را هم مطابق جایی که آن موزیک واقعاً هست برمی‌گرداند
  }
  rebuildOrder();
}

(async function init() {
  renderNow();
  buildHalo();
  await loadAppSettings();
  armIdleTimer();
  $('#btnShuffle').classList.toggle('active', state.shuffle);
  updateRepeatUI();
  try {
    const saved = await window.native.loadSaved();
    await restoreLibrary(saved);
    renderList();
    $('#btnShuffle').classList.toggle('active', state.shuffle);
    updateRepeatUI();
    if (state.currentId == null && state.order.length) state.currentId = state.order[0];
    if (state.currentId != null) {
      const t = findTrackById(state.currentId);
      if (t) { audio.src = t.url; renderNow(); renderList(); }
    }
  } catch (_) { /* اولین اجرا: پلی‌لیست خالی */ }
})();
