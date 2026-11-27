'use strict';
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, protocol, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const mm = require('music-metadata');

/* ------------------------------------------------------------------ *
 *  تنظیمات ساده
 *  TOP_GAP : فاصله کپسول از لبه بالای صفحه (به پیکسل)
 *
 *  نکته فنی: اندازه کل برنامه قبلاً با زوم کروم (setZoomFactor) ۱۵٪ بزرگ می‌شد، که باعث
 *  می‌شد نوشته‌ها کمی تار به نظر برسند (زوم کسری در کروم متن را کاملاً شارپ رندر نمی‌کند).
 *  برای همین دیگر از زوم استفاده نمی‌شود؛ همان ۱۵٪ مستقیماً در خودِ اعداد پیکسلی CSS
 *  (renderer/style.css) اعمال شده، پس این اعداد زیر هم باید دقیقاً با مقادیر --cap-w/--cap-h/--margin
 *  و اندازه #card.s-drop/#card.s-full در style.css یکی باشند.
 * ------------------------------------------------------------------ */
const TOP_GAP = 8;
const CAP_W = 189, CAP_H = 38; // باید با --cap-w/--cap-h در style.css یکی باشد
const MARGIN = 55;             // باید با --margin در style.css یکی باشد

const BASE = {
  capsule: { w: CAP_W + 2 * MARGIN, h: CAP_H + 2 * MARGIN },
  drop: { w: 439 + 2 * MARGIN, h: 425 + 2 * MARGIN },
  full: { w: 439 + 2 * MARGIN, h: 662 + 2 * MARGIN }
};
const SIZES = BASE; // دیگر ضربی در کار نیست؛ همین اعداد مستقیماً اندازه واقعی پنجره‌اند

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
function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function iconPath() { return path.join(__dirname, 'assets', 'icon.png'); }

/* ---------------------------- تنظیمات ---------------------------- */
const DEFAULT_SETTINGS = { dragEnabled: false, alwaysOnTop: true, launchAtStartup: false, idleOrbEnabled: true, capsulePos: null, watchFolder: null };
let settings = { ...DEFAULT_SETTINGS };
let saveSettingsTimer = null;
function loadSettings() {
  try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) }; }
  catch (_) { settings = { ...DEFAULT_SETTINGS }; }
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(settings), 'utf8'); }
  catch (_) { /* ذخیره‌سازی اختیاری است */ }
}
function applySetting(key, value) {
  if (!win) return;
  if (key === 'alwaysOnTop') win.setAlwaysOnTop(!!value, value ? 'screen-saver' : undefined);
  else if (key === 'launchAtStartup') app.setLoginItemSettings({ openAtLogin: !!value });
  // dragEnabled و idleOrbEnabled صرفاً در صفحه رندر اثر دارند، نیازی به کاری در این‌جا ندارند
}

/* -------------------- پیگیری خودکار یک پوشه (مثلاً Downloads) -------------------- */
// هر موزیکی که در این پوشه ظاهر شود (دانلود/کپی شود)، خودکار به ریشه پلی‌لیست اضافه می‌شود
let watcher = null;
const recentlyWatched = new Set();
function stopWatching() { if (watcher) { try { watcher.close(); } catch (_) { /* نادیده گرفته می‌شود */ } watcher = null; } }
function startWatching(folder) {
  stopWatching();
  if (!folder) return;
  try {
    watcher = fs.watch(folder, { persistent: true }, (_eventType, filename) => {
      if (!filename) return;
      if (!AUDIO_EXT.has(path.extname(filename).toLowerCase())) return;
      const full = path.join(folder, filename);
      if (recentlyWatched.has(full)) return;
      // کمی صبر می‌کند تا کپی/دانلود فایل کامل شده باشد
      setTimeout(() => {
        fs.stat(full, (err, st) => {
          if (err || !st.isFile()) return; // فایل حذف/جابجا شده یا هنوز کامل نیست
          recentlyWatched.add(full);
          setTimeout(() => recentlyWatched.delete(full), 15000);
          if (win) win.webContents.send('watched-file', full);
        });
      }, 1200);
    });
  } catch (_) { /* پوشه در دسترس نیست؛ نادیده گرفته می‌شود */ }
}

/* ---------------------------- پنجره ---------------------------- */
// موقعیت دلخواهی که کاربر کپسول را به آن‌جا کشیده (اگر کشیده باشد)؛ با گزینه «درگ آزاد» در تنظیمات
function sanitizedAnchor() {
  const a = settings.capsulePos;
  if (!a || typeof a.x !== 'number' || typeof a.y !== 'number') return null;
  const onAnyDisplay = screen.getAllDisplays().some((d) =>
    a.x >= d.bounds.x - 100 && a.x <= d.bounds.x + d.bounds.width + 100 &&
    a.y >= d.bounds.y - 100 && a.y <= d.bounds.y + d.bounds.height + 100);
  return onAnyDisplay ? a : null; // اگر آن مانیتور دیگر وصل نیست، موقعیت ذخیره‌شده نادیده گرفته می‌شود
}
function defaultAnchor() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(wa.x + (wa.width - CAP_W) / 2), y: wa.y + TOP_GAP };
}
let lastKind = 'capsule';
let programmaticMove = false;
function applyBounds(kind) {
  lastKind = kind;
  const s = SIZES[kind] || SIZES.capsule;
  const a = sanitizedAnchor() || defaultAnchor();
  const centerX = a.x + CAP_W / 2; // حالت‌های باز هم افقی وسط‌چین روی همان نقطه کپسول می‌مانند
  programmaticMove = true;
  win.setBounds({
    x: Math.round(centerX - s.w / 2),
    y: a.y - MARGIN, // چون خودِ کارت دیگر در top:0 پنجره نیست، بلکه margin پایین‌تر است
    width: s.w,
    height: s.h
  }, false);
  programmaticMove = false;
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
  win.setAlwaysOnTop(settings.alwaysOnTop, settings.alwaysOnTop ? 'screen-saver' : undefined);
  applyBounds('capsule');
  // موقعیت جدید کپسول مستقیماً در هندلر win:move-by (پایین‌تر) و به‌صورت همزمان ذخیره می‌شود،
  // نه با گوش‌دادن به رویداد native 'moved' — چون آن رویداد می‌تواند با یک فاصله زمانی (نه همزمان با
  // setBounds) برسد؛ اگر کاربر بلافاصله بعد از کشیدن کلیک می‌کرد، آن کلیک گاهی زودتر از رسیدن
  // رویداد 'moved' پردازش می‌شد و کپسول موقعیت درست را نمی‌دید و به‌جای پیش‌فرض برمی‌گشت.
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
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
  // جابجایی دستی کپسول با موس (بدون تکیه بر ترفند native app-region، که با خاموش/روشن کردن خودکار
  // کلیک‌پذیری پنجره تداخل پیدا می‌کرد و کل کپسول را غیرقابل‌کلیک می‌کرد)
  ipcMain.on('win:move-by', (_e, dx, dy) => {
    if (!win || !settings.dragEnabled) return;
    const b = win.getBounds();
    const nx = Math.round(b.x + dx), ny = Math.round(b.y + dy);
    win.setBounds({ x: nx, y: ny, width: b.width, height: b.height }, false);
    // موقعیت جدید همین‌جا و همزمان با جابجایی خودِ پنجره ثبت می‌شود (نه با منتظر ماندن برای رویداد
    // 'moved')، تا اگر بلافاصله بعد از رها کردن موس کلیک شود، کپسول موقعیت درست را بشناسد
    settings.capsulePos = { x: nx + MARGIN, y: ny + MARGIN };
    clearTimeout(saveSettingsTimer);
    saveSettingsTimer = setTimeout(saveSettings, 300); // در حین کشیدن مداوم، روی دیسک ننویسد
  });
  // شیر اطمینان: اگر به هر دلیلی کلیک‌پذیری پنجره گیر کرد، از اینجا همیشه می‌شود برگرداندش
  ipcMain.on('win:force-interactive', () => { if (win) win.setIgnoreMouseEvents(false); });
  // پنجره مستطیلی و نامرئی اطراف کارت (برای جا دادن سایه) نباید جلوی کلیک روی زیرش را بگیرد؛
  // رندرر با حرکت موس تشخیص می‌دهد کی روی خودِ کپسول/پلیر است و کی روی فضای خالی اطراف آن
  ipcMain.on('win:ignore-mouse', (_e, ignore) => { if (win) win.setIgnoreMouseEvents(!!ignore, { forward: true }); });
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

  // انتخاب چند فایل موزیک از روی دیسک (گزینه «افزودن موزیک» در منوی راست‌کلیک فولدر)
  ipcMain.handle('tracks:pick', async () => {
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      title: 'انتخاب موزیک',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'موزیک', extensions: [...AUDIO_EXT].map((e) => e.slice(1)) }]
    });
    if (result.canceled || !result.filePaths.length) return [];
    return readMany(result.filePaths);
  });

  // تنظیمات
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:set', (_e, key, value) => {
    settings[key] = value;
    saveSettings();
    applySetting(key, value);
    return settings;
  });
  ipcMain.handle('watch:pick', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, { title: 'انتخاب پوشه برای پیگیری خودکار', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths.length) return null;
    const folder = result.filePaths[0];
    settings.watchFolder = folder; saveSettings();
    startWatching(folder);
    return folder;
  });
  ipcMain.handle('watch:clear', () => {
    settings.watchFolder = null; saveSettings(); stopWatching();
    return true;
  });
  ipcMain.handle('settings:resetPosition', () => {
    settings.capsulePos = null;
    saveSettings();
    if (win) applyBounds(lastKind);
    return settings;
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
      {
        label: 'کپسول به کلیک واکنش نمی‌دهد؟ این را بزنید',
        click: () => {
          if (win) win.setIgnoreMouseEvents(false);
          settings.dragEnabled = false; saveSettings();
        }
      },
      { type: 'separator' },
      { label: 'خروج از برنامه', click: () => app.quit() }
    ]));
  } catch (_) { /* اگر آیکون نبود، برنامه همچنان کار می‌کند */ }
}

function start() {
  loadSettings();
  app.setLoginItemSettings({ openAtLogin: !!settings.launchAtStartup });
  if (settings.watchFolder) startWatching(settings.watchFolder);
  registerMediaProtocol();
  registerIpc();
  createWindow();
  createTray();
  screen.on('display-metrics-changed', () => { if (win) applyBounds(lastKind); });
  // دکمه‌های مدیای کیبورد
  globalShortcut.register('MediaPlayPause', () => sendKey('toggle'));
  globalShortcut.register('MediaNextTrack', () => sendKey('next'));
  globalShortcut.register('MediaPreviousTrack', () => sendKey('prev'));
}
