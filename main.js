'use strict';
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, protocol, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const mm = require('music-metadata');

/* ------------------------------------------------------------------ *
 *  تنظیمات ساده — فقط همین دو عدد را اگر خواستید تغییر دهید
 *  UI_SCALE : اندازه کل پلیر (۱ = اندازه طراحی شما، ۱.۱۵ = کمی بزرگ‌تر)
 *  TOP_GAP  : فاصله کپسول از لبه بالای صفحه (به پیکسل)
 * ------------------------------------------------------------------ */
const UI_SCALE = 1.15;
const TOP_GAP = 8;

// اندازه کپسول بسته — باید با --cap-w و --cap-h در renderer/style.css یکی باشد
// (معادل تقریبی ۵ سانت × ۱ سانت روی مانیتور با ۹۶ نقطه در اینچ و ۱۰۰٪ بزرگ‌نمایی ویندوز)
const CAP_W = 164, CAP_H = 33;
// حاشیه نامرئی دور خود کارت در هر سه حالت — هم فضای لازم برای محو نرم سایه را می‌دهد (وگرنه سایه به
// لبه پنجره می‌خورد و بریده/تیز به نظر می‌رسد)، هم رها کردن موزیک روی کپسول کوچک را راحت‌تر می‌کند.
// باید با --margin در renderer/style.css یکی باشد.
const MARGIN = 48;

// اندازه سه حالت پلیر (بر اساس طراحی شما) + حاشیه سایه دور هر سه
const BASE = {
  capsule: { w: CAP_W + 2 * MARGIN, h: CAP_H + 2 * MARGIN },
  drop: { w: 382 + 2 * MARGIN, h: 370 + 2 * MARGIN },
  full: { w: 382 + 2 * MARGIN, h: 576 + 2 * MARGIN }
};
const SIZES = {};
for (const k of Object.keys(BASE)) {
  SIZES[k] = { w: Math.ceil(BASE[k].w * UI_SCALE), h: Math.ceil(BASE[k].h * UI_SCALE) };
}

const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.weba']);
const MIME = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.weba': 'audio/webm'
};

protocol.registerSchemesAsPrivileged([{
  scheme: 'media',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true }
}]);

let win = null;
let tray = null;
let idCounter = 0;
const trackPaths = new Map(); // id -> مسیر فایل (رندرر فقط با id به فایل دسترسی دارد)

// وقتی برنامه از طریق «Open with» روی یک فایل موزیک اجرا شود، ویندوز مسیر فایل را به عنوان آرگومان می‌دهد
function pickFileArg(argv) {
  for (const a of argv || []) {
    if (!a || a.startsWith('--')) continue;
    if (!AUDIO_EXT.has(path.extname(a).toLowerCase())) continue;
    try { if (fs.statSync(a).isFile()) return a; } catch (_) { /* نادیده گرفته می‌شود */ }
  }
  return null;
}
function openFileInApp(p) {
  if (!win) return;
  win.webContents.send('open-file', p);
  win.showInactive();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (win) win.showInactive();
    const f = pickFileArg(argv);
    if (f) openFileInApp(f);
  });
  app.whenReady().then(start);
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
}

function savePath() { return path.join(app.getPath('userData'), 'playlist.json'); }
function iconPath() { return path.join(__dirname, 'assets', 'icon.png'); }

/* ---------------------------- پنجره ---------------------------- */
function applyBounds(kind) {
  const s = SIZES[kind] || SIZES.capsule;
  const wa = screen.getPrimaryDisplay().workArea;
  const margin = Math.round(MARGIN * UI_SCALE);
  win.setBounds({
    x: Math.round(wa.x + (wa.width - s.w) / 2),
    y: wa.y + TOP_GAP - margin, // چون خودِ کارت دیگر در top:0 پنجره نیست، بلکه margin پایین‌تر است
    width: s.w,
    height: s.h
  }, false);
}

function createWindow() {
  const s = SIZES.capsule;
  win = new BrowserWindow({
    width: s.w, height: s.h,
    frame: false, transparent: true, hasShadow: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false,
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
      spellcheck: false
    }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  applyBounds('capsule');
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    win.webContents.setZoomFactor(UI_SCALE);
    applyBounds('capsule');
    win.showInactive();
    const f = pickFileArg(process.argv);
    if (f) openFileInApp(f);
  });
  // وقتی روی جای دیگری از دسکتاپ/برنامه‌ها کلیک شود، پنجره فوکوس را از دست می‌دهد
  win.on('blur', () => { if (win && !win.isDestroyed()) win.webContents.send('window-blur'); });
}

/* --------------------- خواندن فایل‌های موزیک --------------------- */
function collect(paths, out = []) {
  for (const p of paths) {
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        const names = fs.readdirSync(p).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        collect(names.map((n) => path.join(p, n)), out);
      } else if (AUDIO_EXT.has(path.extname(p).toLowerCase())) {
        out.push(p);
      }
    } catch (_) { /* فایل نامعتبر نادیده گرفته می‌شود */ }
  }
  return out;
}

function imageToDataURL(pic, size) {
  try {
    let img = nativeImage.createFromBuffer(Buffer.from(pic.data));
    if (img.isEmpty()) throw new Error('empty');
    if (img.getSize().width > size) img = img.resize({ width: size, quality: 'good' });
    return 'data:image/jpeg;base64,' + img.toJPEG(88).toString('base64');
  } catch (_) {
    return null;
  }
}

async function readOne(p) {
  let common = {};
  try {
    const meta = await mm.parseFile(p, { skipPostHeaders: true });
    common = meta.common || {};
  } catch (_) { /* اگر تگ‌ها خوانده نشد از نام فایل استفاده می‌شود */ }
  const id = ++idCounter;
  trackPaths.set(String(id), p);
  let cover = null, thumb = null;
  try {
    const pic = common.picture && common.picture.length ? mm.selectCover(common.picture) : null;
    if (pic) { cover = imageToDataURL(pic, 360); thumb = imageToDataURL(pic, 96); }
  } catch (_) { /* بدون کاور */ }
  return {
    id, path: p, url: 'media://track/' + id,
    title: common.title || path.basename(p, path.extname(p)),
    artist: common.artist || common.albumartist || '',
    cover, thumb
  };
}

async function readMany(files) {
  const out = [];
  for (const f of files) out.push(await readOne(f));
  return out;
}

/* ------------------- پخش فایل با پشتیبانی از پرش ------------------- */
function registerMediaProtocol() {
  protocol.handle('media', (request) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range',
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const id = new URL(request.url).pathname.replace(/^\//, '');
    const filePath = trackPaths.get(id);
    if (!filePath) return new Response('Not found', { status: 404, headers: cors });
    let size;
    try { size = fs.statSync(filePath).size; } catch (_) { return new Response('Not found', { status: 404, headers: cors }); }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'audio/mpeg';
    const base = { ...cors, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
    const range = request.headers.get('range');
    const m = range && /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : size - 1;
      if (!m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { ...base, 'Content-Range': 'bytes */' + size } });
      }
      const stream = fs.createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream), {
        status: 206,
        headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) }
      });
    }
    return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
      status: 200, headers: { ...base, 'Content-Length': String(size) }
    });
  });
}

/* --------------------------- ارتباط با رابط --------------------------- */
function registerIpc() {
  ipcMain.handle('win:resize', (_e, kind) => { if (win) applyBounds(kind); return true; });
  ipcMain.on('win:focus', () => { if (win) { win.focus(); } });
  ipcMain.on('app:quit', () => app.quit());

  ipcMain.handle('tracks:read', async (_e, paths) => readMany(collect(Array.isArray(paths) ? paths : [])));

  // ساختار پلی‌لیست (فولدرها و ترتیب) اینجا فقط خوانده/نوشته می‌شود؛
  // اعتبارسنجی وجود فایل‌ها و ساخت اطلاعات موزیک در صفحه رندرر با tracks:read انجام می‌شود.
  ipcMain.handle('playlist:load', async () => {
    try {
      return JSON.parse(fs.readFileSync(savePath(), 'utf8'));
    } catch (_) {
      return null;
    }
  });

  ipcMain.on('playlist:save', (_e, data) => {
    try {
      fs.mkdirSync(path.dirname(savePath()), { recursive: true });
      fs.writeFileSync(savePath(), JSON.stringify(data), 'utf8');
    } catch (_) { /* ذخیره‌سازی اختیاری است */ }
  });

  // انتخاب عکس دلخواه برای یک فولدر از روی دیسک
  ipcMain.handle('folder:pickImage', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: 'انتخاب عکس پوشه',
      properties: ['openFile'],
      filters: [{ name: 'تصویر', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    });
    if (result.canceled || !result.filePaths.length) return null;
    try {
      const p = result.filePaths[0];
      const buf = fs.readFileSync(p);
      const ext = path.extname(p).slice(1).toLowerCase();
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext] || 'image/png';
      return 'data:' + mime + ';base64,' + buf.toString('base64');
    } catch (_) {
      return null;
    }
  });
}

function sendKey(k) { if (win && !win.isDestroyed()) win.webContents.send('media-key', k); }

function createTray() {
  try {
    const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('Capsule Player');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'پخش / توقف', click: () => sendKey('toggle') },
      { label: 'بعدی', click: () => sendKey('next') },
      { label: 'قبلی', click: () => sendKey('prev') },
      { type: 'separator' },
      { label: 'خروج از برنامه', click: () => app.quit() }
    ]));
  } catch (_) { /* اگر آیکون نبود، برنامه همچنان کار می‌کند */ }
}

function start() {
  registerMediaProtocol();
  registerIpc();
  createWindow();
  createTray();
  screen.on('display-metrics-changed', () => { if (win) applyBounds('capsule'); });
  // دکمه‌های مدیای کیبورد
  globalShortcut.register('MediaPlayPause', () => sendKey('toggle'));
  globalShortcut.register('MediaNextTrack', () => sendKey('next'));
  globalShortcut.register('MediaPreviousTrack', () => sendKey('prev'));
}
