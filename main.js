const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, protocol, Menu } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

/* ---- 可选启动参数：--data-dir=<绝对路径> 指定数据目录 ----
 * 用途：隔离测试 / 便携使用。必须在 require catalog/scanner（其 init 会读取
 * userData 路径）之前生效，否则隔离不完整。
 */
let dataDirOverride = null;
for (const a of process.argv) {
  const m = /^--data-dir=(.+)$/.exec(a);
  if (m) dataDirOverride = path.resolve(m[1]);
}
if (dataDirOverride) {
  try {
    fs.mkdirSync(dataDirOverride, { recursive: true });
    app.setPath('userData', dataDirOverride);
  } catch (e) {
    console.error('--data-dir 生效失败，回退默认目录', e);
  }
}

const catalog = require('./catalog');
const scanner = require('./scanner');
const simscan = require('./simscan');
const { readDims, indexFile, readExifLite, computeShotDate, parseFilenameDate, VIDEO_EXT } = require('./imgmeta');
const classifier = require('./classifier');
const facesvc = require('./facesvc');

// 全程使用简体中文（菜单、原生对话框、日期格式）
app.commandLine.appendSwitch('lang', 'zh-CN');
app.setName('九爷相册管理');

// 沿用旧版数据目录（%APPDATA%\myalbum），升级后收藏/相册/标签/缓存全部保留
// （--data-dir 启动参数优先：上面的解析已在 require catalog 前改写过 userData）
try {
  if (!dataDirOverride) app.setPath('userData', path.join(app.getPath('appData'), 'myalbum'));
} catch (e) {}

let win = null;

// 单实例锁：二次启动时聚焦已打开的窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

/* ============ 本地持久化状态 ============ */
const STATE_PATH = () => path.join(app.getPath('userData'), 'state.json');
const RECYCLE_DIR = () => path.join(app.getPath('userData'), 'RecycleBin');
const THUMB_DIR = () => path.join(app.getPath('userData'), 'Thumbs');
const DEFAULT_STATE = () => ({
  favorites: [],
  albums: [],
  trashed: [],
  folders: [],
  tags: [],
  photoTags: {},
  persons: [],   // v1.9.3 人物：[{pid, name, centroid(b64), k}]
  settings: { theme: 'light', autoPlaySec: 3, thumbQuality: 'balanced' },
  metaCache: {},
});
let state = DEFAULT_STATE();

function loadState() {
  try {
    if (fs.existsSync(STATE_PATH())) {
      let raw = null;
      try {
        raw = JSON.parse(fs.readFileSync(STATE_PATH(), 'utf-8'));
      } catch (e) {
        // state.json 损坏（如写一半断电）：尝试用上次原子写留下的临时文件恢复
        try {
          const tmp = STATE_PATH() + '.tmp';
          if (fs.existsSync(tmp)) {
            raw = JSON.parse(fs.readFileSync(tmp, 'utf-8'));
            console.warn('state.json 损坏，已从 state.json.tmp 恢复');
          }
        } catch (e2) {}
      }
      if (raw) {
        const d = DEFAULT_STATE();
        state = {
          ...d, ...raw,
          favorites: raw.favorites || [],
          albums: raw.albums || [],
          trashed: raw.trashed || [],
          folders: raw.folders || [],
          tags: raw.tags || [],
          photoTags: raw.photoTags || {},
          persons: Array.isArray(raw.persons) ? raw.persons : [],
          settings: { ...d.settings, ...(raw.settings || {}) },
          metaCache: raw.metaCache || {},
        };
      }
    }
  } catch (e) { /* 用默认空状态 */ }
}

// 合并写盘：高频操作（收藏/贴标签）不再每次全量写文件
let _saveTimer = null;
function saveState() {
  if (_saveTimer) return;
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    flushState();
  }, 400);
}
function flushState() {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH()), { recursive: true });
    const tmp = STATE_PATH() + '.tmp';
    const payload = JSON.stringify(state);
    try {
      // 原子写：先写临时文件再改名，写一半崩溃不会损坏 state.json（参考 catalog.js 模式）
      fs.writeFileSync(tmp, payload, 'utf-8');
      fs.renameSync(tmp, STATE_PATH());
    } catch (e) {
      // Windows 目标被占用时 renameSync 会抛错：清理临时文件，降级为直接覆盖写，保证功能不中断
      try { fs.unlinkSync(tmp); } catch (e2) {}
      fs.writeFileSync(STATE_PATH(), payload, 'utf-8');
    }
  } catch (e) { console.error('saveState error', e); }
}
loadState();
try { fs.mkdirSync(RECYCLE_DIR(), { recursive: true }); } catch (e) {}
try { fs.mkdirSync(THUMB_DIR(), { recursive: true }); } catch (e) {}

/* ============ 索引库：照片清单唯一来源 ============ */
catalog.init(app.getPath('userData'));
// 1.5 及更早版本只有 state.folders：迁移过来，首次进界面提示建索引（不自动扫盘）
(function migrateFolders() {
  if (!catalog.folders().length && state.folders.length) {
    catalog.setFolders(state.folders);
    catalog.flush();
  } else if (catalog.folders().length) {
    state.folders = catalog.folders();
  }
})();
scanner.setEmitter((channel, payload) => {
  // v1.9.0 指纹重联：同步发现文件被移动/重命名（旧条目消失）时，把收藏/相册/标签迁移到新条目
  if (channel === 'scan:done' && payload && Array.isArray(payload.movedOut) && payload.movedOut.length) {
    relinkOrphans(payload.movedOut);
  }
  // v1.9.3 扫描后自动补算新人脸
  if (channel === 'scan:done') setTimeout(tryAutoFace, 2000);
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
});

/* ---- v1.9.0 指纹重联 ----
 * 照片 id 是 md5(路径)，文件一移动/重命名 id 就变，收藏/相册/标签全断线。
 * 用 dHash 感知指纹把旧 id 关联到新条目：同 hash 候选里选路径最接近旧路径的
 * （公共前后缀相似度——改名/移动的文件路径必然大部分吻合），
 * 完全重复内容的照片也是同 hash，靠路径相似度区分，已被占用的候选不复用 */
function pathSim(a, b) {
  let p = 0; const n = Math.min(a.length, b.length);
  while (p < n && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return p + s;
}
function relinkOrphans(movedOut) {
  try {
    const byId = new Map(movedOut.map(m => [m.id, m]));
    let relinked = 0;
    const used = new Set();
    const findReplacement = (oldId) => {
      const m = byId.get(oldId);
      if (!m || !m.hash) return null;
      let best = null, bestScore = -1;
      for (const c of catalog.list()) {
        if (c.hash !== m.hash || used.has(c.id)) continue;
        const score = pathSim(m.path || '', c.path || '');
        if (score > bestScore) { best = c; bestScore = score; }
      }
      return best;
    };
    // 收藏：孤儿 id 换成重联到的 id
    if (state.favorites.some(id => !catalog.get(id))) {
      const nextFav = [];
      for (const id of state.favorites) {
        if (catalog.get(id)) { nextFav.push(id); continue; }
        const rep = findReplacement(id);
        if (rep) { nextFav.push(rep.id); used.add(rep.id); relinked++; }
      }
      state.favorites = [...new Set(nextFav)];
    }
    // 相册条目：同样替换（找不到保留原 id，文件将来回来还能接上）
    for (const a of state.albums) {
      const items = a.items || [];
      if (!items.some(id => !catalog.get(id))) continue;
      const nextItems = [];
      for (const id of items) {
        if (catalog.get(id)) { nextItems.push(id); continue; }
        const rep = findReplacement(id);
        if (rep) { nextItems.push(rep.id); used.add(rep.id); relinked++; }
        else nextItems.push(id);
      }
      a.items = [...new Set(nextItems)];
    }
    // 照片标签：key 是照片 id，重联后把标签搬到新 id 名下
    for (const pid of Object.keys(state.photoTags)) {
      if (catalog.get(pid) || !state.photoTags[pid] || !state.photoTags[pid].length) continue;
      const rep = findReplacement(pid);
      if (rep && !state.photoTags[rep.id]) {
        state.photoTags[rep.id] = state.photoTags[pid];
        used.add(rep.id); relinked++;
        delete state.photoTags[pid];
      }
    }
    if (relinked > 0) {
      saveState();
      console.log(`[relink] 已按指纹重联 ${relinked} 条收藏/相册/标签`);
      if (win && !win.isDestroyed()) win.webContents.send('relink:done', { count: relinked });
    }
  } catch (e) { console.error('relinkOrphans error', e); }
}

/* ---- 相似扫描：进度上报 + 感知哈希 ph 批量回写 catalog ---- */
let simSinkQueue = [];
function flushSimSink() {
  if (!simSinkQueue.length) return;
  for (const [id, ph] of simSinkQueue) {
    const cur = catalog.get(id);
    if (cur) catalog.upsert({ ...cur, ph });   // catalog.upsert 是整条覆盖，先取出旧条目合并
  }
  simSinkQueue = [];
  catalog.flush();
}
simscan.setEmitter((channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
});
simscan.setSink((id, ph) => {
  simSinkQueue.push([id, ph]);
  if (simSinkQueue.length >= 50) flushSimSink();   // 每 50 个落一次盘
});

/* ---- 相似扫描工作窗口：解码崩溃隔离 ----
 * 解码在隐藏 BrowserWindow 的渲染进程进行，畸形图片导致的原生解码崩溃只
 * 带走这个窗口；render-process-gone 时销毁并通知 simscan 重建续扫。 */
let simWorkerWin = null;
function ensureSimWorker() {
  if (simWorkerWin && !simWorkerWin.isDestroyed()) return simWorkerWin;
  const w = simWorkerWin = new BrowserWindow({
    width: 480, height: 360,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'simworker-preload.js'),
      backgroundThrottling: false,
    },
  });
  w.setMenu(null);
  w.on('closed', () => { if (simWorkerWin === w) simWorkerWin = null; });
  // 页面就绪信号：loadFile 完成前 webContents.send 会静默丢消息，必须等它
  const ready = new Promise((resolve) => {
    w.webContents.once('did-finish-load', resolve);
  });
  w.webContents.on('render-process-gone', () => {
    try { if (w && !w.isDestroyed()) w.destroy(); } catch (e) { /* 忽略 */ }
    if (simWorkerWin === w) simWorkerWin = null;
    simscan.onWorkerGone();   // 在途批记跳过 → 重建窗口 → 继续扫描
  });
  w.loadFile(path.join(__dirname, 'simworker.html'));
  w._simReady = ready;
  return w;
}
simscan.setWorkerFactory(() => ({ win: ensureSimWorker(), ready: simWorkerWin && simWorkerWin._simReady ? simWorkerWin._simReady : Promise.resolve() }));

/* ---- v1.9.3 人脸识别（人物聚类）：编排器初始化 + 自动触发 ---- */
facesvc.init({
  modelsDir: app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(__dirname, 'models'),
  dataDir: app.getPath('userData'),
  getState: () => state,
  saveState: () => saveState(),
  send: (ch, p) => { if (win && !win.isDestroyed()) win.webContents.send(ch, p); },
  buildThumb: (photo, maxW) => buildThumb(photo, maxW),
  thumbDir: () => THUMB_DIR(),
});
function tryAutoFace() {
  try {
    if (facesvc.isBusy() || scanner.isBusy() || simscan.isBusy() || classifyJob) return;
    if (!catalog.folders().length) return;
    if (facesvc.pendingCount() > 0) facesvc.run({}).catch(() => {});
  } catch (e) {}
}

/* ============ 缩略图协议（替代 base64 传输，浏览器原生懒加载） ============ */
protocol.registerSchemesAsPrivileged([{
  scheme: 'albumthumb',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
}]);

const photoIndex = new Map();   // id -> photo（缩略图协议用）
// 1×1 透明 PNG（视频条目命中缩略图协议时的兜底图）
const TRANSPARENT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
function refreshPhotoIndex() {
  photoIndex.clear();
  for (const p of catalog.list()) photoIndex.set(p.id, p);
}
const thumbJobs = new Map();    // cacheFile -> Promise<Buffer>
let thumbActive = 0;
const thumbWaiters = [];
function withThumbSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      thumbActive++;
      fn().then(resolve, reject).finally(() => {
        thumbActive--;
        const next = thumbWaiters.shift();
        if (next) next();
      });
    };
    if (thumbActive < 4) run(); else thumbWaiters.push(run);
  });
}

async function buildThumb(photo, maxW) {
  const cacheFile = path.join(THUMB_DIR(), `${photo.id}_${maxW}.png`);
  try {
    const cs = await fsp.stat(cacheFile);
    if (cs.size > 0 && cs.mtimeMs >= (photo.mtime || 0)) return await fsp.readFile(cacheFile);
  } catch (e) {}

  if (thumbJobs.has(cacheFile)) return thumbJobs.get(cacheFile);
  const job = withThumbSlot(async () => {
    let img = null;
    // Windows/macOS：调用系统缩略图缓存，比整图解码快很多
    try {
      img = await nativeImage.createThumbnailFromPath(photo.path, { width: maxW, height: maxW });
    } catch (e) {}
    if (!img || img.isEmpty()) {
      try { img = nativeImage.createFromPath(photo.path); } catch (e) {}
    }
    if (!img || img.isEmpty()) return null;
    const s = img.getSize();
    if (s.width > maxW) img = img.resize({ width: maxW, quality: 'good' });
    const png = img.toPNG();
    fsp.writeFile(cacheFile, png).catch(() => {});
    return png;
  }).finally(() => thumbJobs.delete(cacheFile));
  thumbJobs.set(cacheFile, job);
  return job;
}

function registerThumbProtocol() {
  protocol.handle('albumthumb', async (req) => {
    try {
      const u = new URL(req.url);
      const id = u.hostname;
      const w = Math.min(640, Math.max(80, parseInt(u.searchParams.get('w') || '260', 10) || 260));
      let photo = photoIndex.get(id);
      if (!photo) {
        const t = state.trashed.find(x => x.id === id);
        if (t) photo = { ...t, path: t.trashedPath };
      }
      if (!photo) return new Response('', { status: 404 });
      // 视频卡片不走缩略图协议（渲染层直接用 <video>），这里返回 1×1 透明 PNG 兜底
      if (photo.kind === 'video') {
        return new Response(Buffer.from(TRANSPARENT_PNG, 'base64'), {
          headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' },
        });
      }
      const buf = await buildThumb(photo, w);
      if (!buf) return new Response('', { status: 404 });
      return new Response(buf, {
        headers: {
          'content-type': 'image/png',
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    } catch (e) {
      return new Response('', { status: 500 });
    }
  });
}

/* ============ 窗口 ============ */
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 960, minHeight: 620,
    title: '九爷相册管理',
    backgroundColor: '#F4F6F8',
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  setTimeout(() => { if (win && !win.isVisible()) win.show(); }, 3000);
  win.loadFile('index.html');
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

/* ============ 中文菜单 ============ */
function buildChineseMenu() {
  const tpl = [
    {
      label: '文件',
      submenu: [
        { label: '添加照片文件夹…', accelerator: 'CmdOrCtrl+O', click: () => win && win.webContents.send('menu-add-folder') },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '强制重新加载', role: 'forceReload' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '关闭', role: 'close' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于九爷相册管理',
          click: () => {
            dialog.showMessageBox(win, {
              type: 'info',
              title: '关于',
              message: '九爷相册管理',
              detail: `版本 ${app.getVersion()}\n九爷出品 · 必属精品\n本地照片管理，所有数据都保存在本机。`,
              buttons: ['确定'],
              noLink: true,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

app.whenReady().then(() => {
  refreshPhotoIndex();
  registerThumbProtocol();
  buildChineseMenu();
  createWindow();
  /* 拍摄日期算法升级（v3：扩充文件名命名识别）后，老索引自动同步一次补算。
     检测到旧版本条目就自动跑，一次性动作 */
  setTimeout(() => {
    try {
      if (scanner.isBusy() || simscan.isBusy()) return;
      if (!catalog.folders().length) return;
      if (scanner.staleDateCount() > 0) scanner.run('sync');
    } catch (e) {}
  }, 1200);
  setTimeout(tryAutoFace, 4500);   // v1.9.3 启动后自动补算待识别人脸
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; flushState(); } });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

/* ============ IPC ============ */

// 选择照片文件夹（可多选）
ipcMain.handle('select-folder', async () => {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'multiSelections'],
    title: '选择存放照片的文件夹（可多选）',
    buttonLabel: '选择文件夹',
  });
  if (res.canceled) return [];
  return res.filePaths;
});

/* ---- 照片清单：只读索引库，启动与切页都不扫盘 ---- */
function decoratePhoto(p, favSet, albumOf) {
  return {
    ...p,
    ext: path.extname(p.name).toLowerCase().slice(1),
    favorite: favSet.has(p.id),
    albums: albumOf.get(p.id) || [],
    tags: state.photoTags[p.id] || [],
  };
}
function catalogPayload() {
  const favSet = new Set(state.favorites);
  const albumOf = new Map();
  for (const a of state.albums) for (const id of (a.items || [])) {
    if (!albumOf.has(id)) albumOf.set(id, []);
    albumOf.get(id).push(a.id);
  }
  const photos = catalog.list()
    .map(p => decoratePhoto(p, favSet, albumOf))
    .sort((a, b) => b.date - a.date);
  return {
    folders: catalog.folders(),
    photos,
    count: photos.length,
    indexedAt: catalog.indexedAt(),
    busy: scanner.isBusy(),
    status: scanner.status(),
  };
}

ipcMain.handle('catalog-load', async () => catalogPayload());
ipcMain.handle('scan-status', async () => scanner.status());
ipcMain.handle('scan-cancel', async () => scanner.cancel());

// 添加文件夹：只扫新加的这个目录，合并进索引；已添加的目录不再重复扫
ipcMain.handle('catalog-add-folders', async (event, folders) => {
  const list = (folders || []).filter(Boolean);
  if (!list.length) return { ok: false, cancelled: true };
  if (scanner.isBusy() || simscan.isBusy() || facesvc.isBusy()) return { busy: true, status: scanner.status() };
  const res = await scanner.run('add', { folders: list });
  refreshPhotoIndex();
  state.folders = catalog.folders();
  saveState();
  return { ok: true, ...res };
});

// 手动同步：先比修改时间 + 文件大小，没变的照片一张都不读
ipcMain.handle('catalog-sync', async () => {
  if (scanner.isBusy() || simscan.isBusy() || facesvc.isBusy()) return { busy: true, status: scanner.status() };
  if (!catalog.folders().length) return { ok: false, empty: true };
  const res = await scanner.run('sync');
  refreshPhotoIndex();
  return { ok: true, ...res };
});

// 重建索引：忽略缓存全部重读（只在设置页提供）
ipcMain.handle('catalog-rebuild', async () => {
  if (scanner.isBusy() || simscan.isBusy() || facesvc.isBusy()) return { busy: true, status: scanner.status() };
  if (!catalog.folders().length) return { ok: false, empty: true };
  const res = await scanner.run('rebuild');
  refreshPhotoIndex();
  return { ok: true, ...res };
});

// 移除文件夹：只从索引里去掉条目，磁盘上的照片不动
ipcMain.handle('catalog-remove-folder', async (event, folder) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true };
  // 大小写规范化：catalog.removeFolder 是精确匹配，先把传入目录对齐到 folders 里的真实条目
  let target = folder;
  const lower = String(folder || '').toLowerCase();
  const match = catalog.folders().find(f => f.toLowerCase() === lower);
  if (match) target = match;
  const n = catalog.removeFolder(target);
  catalog.flush();
  refreshPhotoIndex();
  state.folders = catalog.folders();
  saveState();
  return { ok: true, removed: n, ...catalogPayload() };
});

// 单个文件入索引（保存新图片后用，避免为此整目录重扫）
async function addFileToCatalog(fp) {
  const st = await fsp.stat(fp);
  const id = crypto.createHash('md5').update(fp).digest('hex');
  const meta = await indexFile(fp, st.size);
  const isVideo = VIDEO_EXT.has(path.extname(fp).toLowerCase());
  const shot = await computeShotDate(fp, isVideo);
  let cls = { cat: 'other', by: 'none' };
  try { cls = await classifier.classify(fp, { width: meta.width, height: meta.height, kind: isVideo ? 'video' : undefined }); } catch (e) {}
  const roots = catalog.folders();
  const root = roots.find(r => fp.startsWith(r + path.sep)) || path.dirname(fp);
  catalog.upsert({
    id, path: fp, name: path.basename(fp), size: st.size, mtime: st.mtimeMs,
    date: shot ? shot.ms : (st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs),
    dateSrc: shot ? shot.src : 'fs', dateVer: 5,
    category: cls.cat, catBy: cls.by, catVer: classifier.CAT_VER,
    width: meta.width, height: meta.height, hash: meta.hash, root,
    dur: isVideo ? (meta.dur || 0) : 0,
  });
  if (isVideo) catalog.get(id).kind = 'video';
  catalog.flush();
  refreshPhotoIndex();
  return id;
}
ipcMain.handle('catalog-add-file', async (event, fp) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true };
  try { return { ok: true, id: await addFileToCatalog(fp) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/* ---- 相似照片扫描（dHash 感知哈希） ---- */
ipcMain.handle('similarity-scan', async () => {
  if (scanner.isBusy() || simscan.isBusy() || facesvc.isBusy()) return { busy: true };
  // 本轮相似识别只针对照片：视频（kind==='video'）跳过，工作窗口的 <img> 解码不了视频
  const all = catalog.list();
  const videoSkipped = all.filter(p => p.kind === 'video').length;
  // ph 已缓存的条目原样传入（simscan 直接参与聚类，不再解码），只补算缺 ph 的
  const photos = all.filter(p => p.kind !== 'video').map(p => ({ id: p.id, path: p.path, size: p.size, ph: p.ph || '' }));
  const res = await simscan.run(photos);
  flushSimSink();        // 收尾：把队列里剩余的 ph 落盘
  catalog.flush();
  refreshPhotoIndex();
  return { ok: true, ...res, videoSkipped };
});

ipcMain.handle('similarity-cancel', async () => simscan.cancel());

// 工作窗口回传：批次解码结果 / 聚类结果，转发给 simscan（run 内部处理进度与 sink）
ipcMain.on('sim-result', (event, payload) => {
  simscan.onWorkerResult(payload);
});

// 清理前全文件校验：入参 [ids]（一组一数组，多组二维数组），逐个流式 sha256
ipcMain.handle('verify-groups', async (event, groups) => {
  const arr = (Array.isArray(groups) && Array.isArray(groups[0])) ? groups : [groups];
  const map = {};
  const errors = [];
  for (const g of arr) {
    for (const id of g || []) {
      const p = catalog.get(id) || photoIndex.get(id);
      if (!p || !p.path) { errors.push(id); continue; }
      try {
        const h = crypto.createHash('sha256');
        await new Promise((resolve, reject) => {
          const rs = fs.createReadStream(p.path);
          rs.on('data', c => h.update(c));
          rs.on('error', reject);
          rs.on('end', resolve);
        });
        map[id] = 'f:' + h.digest('hex');
      } catch (e) { errors.push(id); }
    }
  }
  return { map, errors };
});

// 清空缩略图缓存
ipcMain.handle('clear-thumb-cache', async () => {
  try {
    for (const f of await fsp.readdir(THUMB_DIR())) {
      try { await fsp.unlink(path.join(THUMB_DIR(), f)); } catch (e) {}
    }
    return true;
  } catch (e) { return false; }
});

// 读取原图 dataURL（编辑器 / 详情预览用，限制最大边避免过大）
ipcMain.handle('image-dataurl', async (event, filePath, maxDim = 2600) => {
  try {
    let img = nativeImage.createFromPath(filePath);
    if (img.isEmpty()) return null;
    const s = img.getSize();
    if (Math.max(s.width, s.height) > maxDim) {
      const scale = maxDim / Math.max(s.width, s.height);
      img = img.resize({ width: Math.max(1, Math.round(s.width * scale)), height: Math.max(1, Math.round(s.height * scale)) });
    }
    return img.toDataURL();
  } catch (e) { return null; }
});

ipcMain.handle('open-image', async (event, filePath) => {
  try { await shell.openPath(filePath); return true; } catch (e) { return false; }
});

ipcMain.handle('reveal-image', async (event, filePath) => {
  try { shell.showItemInFolder(filePath); return true; } catch (e) { return false; }
});

ipcMain.handle('toggle-favorite', async (event, id, fav) => {
  const s = new Set(state.favorites);
  if (fav) s.add(id); else s.delete(id);
  state.favorites = Array.from(s);
  saveState();
  return true;
});

/* ---- 相册管理 ---- */
ipcMain.handle('get-albums', async () => state.albums);
ipcMain.handle('create-album', async (event, name) => {
  const album = { id: 'a_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), name, items: [] };
  state.albums.push(album);
  saveState();
  return album;
});
ipcMain.handle('rename-album', async (event, id, name) => {
  const a = state.albums.find(x => x.id === id);
  if (a) { a.name = name; saveState(); }
  return !!a;
});
ipcMain.handle('delete-album', async (event, id) => {
  state.albums = state.albums.filter(x => x.id !== id);
  saveState();
  return true;
});
ipcMain.handle('album-add', async (event, albumId, ids) => {
  const a = state.albums.find(x => x.id === albumId);
  if (a) { a.items = Array.from(new Set([...a.items, ...ids])); saveState(); }
  return !!a;
});
ipcMain.handle('album-remove', async (event, albumId, id) => {
  const a = state.albums.find(x => x.id === albumId);
  if (a) { a.items = a.items.filter(x => x !== id); saveState(); }
  return true;
});

/* ---- 标签系统 ---- */
ipcMain.handle('get-tags', async () => ({ tags: state.tags, photoTags: state.photoTags }));
ipcMain.handle('create-tag', async (event, name, color) => {
  const tag = { id: 't_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), name, color: color || '#0FB89A' };
  state.tags.push(tag);
  saveState();
  return tag;
});
ipcMain.handle('delete-tag', async (event, id) => {
  state.tags = state.tags.filter(t => t.id !== id);
  for (const pid of Object.keys(state.photoTags)) {
    state.photoTags[pid] = (state.photoTags[pid] || []).filter(t => t !== id);
  }
  saveState();
  return true;
});
ipcMain.handle('toggle-photo-tag', async (event, photoId, tagId) => {
  const arr = new Set(state.photoTags[photoId] || []);
  if (arr.has(tagId)) arr.delete(tagId); else arr.add(tagId);
  if (arr.size) state.photoTags[photoId] = Array.from(arr); else delete state.photoTags[photoId];
  saveState();
  return Array.from(arr);
});

/* ---- 设置 ---- */
ipcMain.handle('get-settings', async () => state.settings);
ipcMain.handle('set-settings', async (event, patch) => {
  state.settings = { ...state.settings, ...patch };
  saveState();
  return state.settings;
});

/* ---- 回收站 ---- */
ipcMain.handle('trash-photos', async (event, photos) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true };
  const moved = [];
  const failed = [];
  for (const p of photos) {
    try {
      if (!fs.existsSync(p.path)) { failed.push({ id: p.id, name: p.name, reason: '文件不存在' }); continue; }
      const dest = path.join(RECYCLE_DIR(), path.basename(p.path));
      let finalDest = dest;
      let i = 1;
      while (fs.existsSync(finalDest)) {
        const ext = path.extname(dest);
        finalDest = path.join(RECYCLE_DIR(), `${path.basename(dest, ext)}_${i}${ext}`);
        i++;
      }
      // rename 跨卷会抛 EXDEV，降级为复制+删除
      try {
        await fsp.rename(p.path, finalDest);
      } catch (err) {
        if (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EINVAL') {
          await fsp.copyFile(p.path, finalDest);
          await fsp.unlink(p.path);
        } else {
          throw err;
        }
      }
      state.trashed.push({ ...p, originalPath: p.path, trashedPath: finalDest, trashedAt: Date.now() });
      photoIndex.delete(p.id);
      catalog.remove(p.id);      // 索引里不留残留记录
      moved.push(p.id);
    } catch (e) {
      failed.push({ id: p.id, name: p.name, reason: String(e && e.message || e) });
    }
  }
  state.favorites = state.favorites.filter(id => !moved.includes(id));
  if (moved.length) { catalog.flush(); refreshPhotoIndex(); }
  saveState();
  return { moved, failed };
});

ipcMain.handle('get-trashed', async () => state.trashed);

// 批量恢复：内部循环，最后统一刷新一次索引（v1.9.0）
ipcMain.handle('restore-photos', async (event, ids) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true, restored: [], failed: [] };
  const restored = [];
  const failed = [];
  for (const id of (ids || [])) {
    const t = state.trashed.find(x => x.id === id);
    if (!t) { failed.push({ id, name: '?', reason: '记录不存在' }); continue; }
    try {
      if (fs.existsSync(t.trashedPath)) {
        try {
          await fsp.rename(t.trashedPath, t.originalPath);
        } catch (err) {
          if (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EINVAL') {
            await fsp.copyFile(t.trashedPath, t.originalPath);
            try { fs.rmSync(t.trashedPath, { force: true }); } catch (e) {}
          } else {
            throw err;
          }
        }
      }
      state.trashed = state.trashed.filter(x => x.id !== id);
      catalog.upsert({
        id: t.id, path: t.originalPath, name: t.name, size: t.size, mtime: t.mtime,
        date: t.date, width: t.width, height: t.height, hash: t.hash, root: t.root,
        kind: t.kind, dur: t.dur || 0,
        dateSrc: t.dateSrc, dateVer: t.dateVer || 0,
      });
      restored.push(id);
    } catch (e) { failed.push({ id, name: t.name, reason: String(e && e.message || e) }); }
  }
  if (restored.length) { catalog.flush(); refreshPhotoIndex(); saveState(); }
  return { restored, failed };
});

// 批量彻底删除（v1.9.0）
ipcMain.handle('delete-forever-many', async (event, ids) => {
  const done = [];
  for (const id of (ids || [])) {
    const t = state.trashed.find(x => x.id === id);
    if (!t) continue;
    try { if (fs.existsSync(t.trashedPath)) await fsp.unlink(t.trashedPath); } catch (e) {}
    state.trashed = state.trashed.filter(x => x.id !== id);
    done.push(id);
  }
  if (done.length) saveState();
  return { done };
});

ipcMain.handle('restore-photo', async (event, id) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true };
  const t = state.trashed.find(x => x.id === id);
  if (!t) return false;
  try {
    if (fs.existsSync(t.trashedPath)) {
      // rename 跨卷会抛 EXDEV，降级为复制+删除（删除失败忽略，回收站残留副本可接受）
      try {
        await fsp.rename(t.trashedPath, t.originalPath);
      } catch (err) {
        if (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EINVAL') {
          await fsp.copyFile(t.trashedPath, t.originalPath);
          try { fs.rmSync(t.trashedPath, { force: true }); } catch (e) {}
        } else {
          throw err;
        }
      }
    }
    state.trashed = state.trashed.filter(x => x.id !== id);
    catalog.upsert({
      id: t.id, path: t.originalPath, name: t.name, size: t.size, mtime: t.mtime,
      date: t.date, width: t.width, height: t.height, hash: t.hash, root: t.root,
      kind: t.kind, dur: t.dur || 0,   // 视频恢复时保留 kind/dur（照片上为 undefined，写盘时自然省略）
      dateSrc: t.dateSrc, dateVer: t.dateVer || 0,   // 拍摄日期来源；旧版本条目 dateVer 缺失会在下次同步时补算
    });
    catalog.flush();
    refreshPhotoIndex();
    saveState();
    return true;
  } catch (e) { console.error('restore-photo failed', t && t.name, String(e && e.message || e)); return false; }
});

ipcMain.handle('delete-forever', async (event, id) => {
  const t = state.trashed.find(x => x.id === id);
  if (!t) return false;
  try { if (fs.existsSync(t.trashedPath)) await fsp.unlink(t.trashedPath); } catch (e) {}
  state.trashed = state.trashed.filter(x => x.id !== id);
  saveState();
  return true;
});

ipcMain.handle('empty-trash', async () => {
  for (const t of state.trashed) {
    try { if (fs.existsSync(t.trashedPath)) await fsp.unlink(t.trashedPath); } catch (e) {}
  }
  state.trashed = [];
  saveState();
  return true;
});

/* ---- 图片详情 / EXIF ---- */
ipcMain.handle('image-details', async (event, p) => {
  const exif = readExifLite(p.path);
  let st = {};
  try { st = fs.statSync(p.path); } catch (e) {}
  let width = p.width, height = p.height;
  // 扫描时未识别出尺寸的格式，打开详情再解码一次
  if (!width || !height) {
    try {
      const d = await readDims(p.path);
      if (d.width) { width = d.width; height = d.height; }
    } catch (e) {}
  }
  return {
    name: p.name, path: p.path, size: st.size || p.size,
    width, height,
    created: st.birthtimeMs || st.mtimeMs, modified: st.mtimeMs,
    ext: path.extname(p.name).toLowerCase().slice(1),
    exif,
  };
});

/* ---- 保存 canvas 编码结果 ---- */
ipcMain.handle('save-image-data', async (event, dataUrl, sourcePath, suffix, forceExt) => {
  try {
    const base64 = dataUrl.split(',')[1];
    const buf = Buffer.from(base64, 'base64');
    const dir = path.dirname(sourcePath);
    const ext = path.extname(sourcePath);
    const stem = path.basename(sourcePath, ext);
    const finalExt = forceExt ? (forceExt.startsWith('.') ? forceExt : '.' + forceExt) : ext;
    let dest = path.join(dir, `${stem}${suffix}${finalExt}`);
    let i = 1;
    while (fs.existsSync(dest)) {
      dest = path.join(dir, `${stem}${suffix}_${i}${finalExt}`);
      i++;
    }
    await fsp.writeFile(dest, buf);
    try { await addFileToCatalog(dest); } catch (e) {}
    return { ok: true, path: dest, size: buf.length };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// 批量复制导出
ipcMain.handle('export-images', async (event, photos, destDir) => {
  let n = 0;
  for (const p of photos) {
    try {
      if (!fs.existsSync(p.path)) continue;
      let dest = path.join(destDir, path.basename(p.path));
      let i = 1;
      while (fs.existsSync(dest)) {
        const ext = path.extname(dest);
        dest = path.join(destDir, `${path.basename(dest, ext)}_${i}${ext}`);
        i++;
      }
      await fsp.copyFile(p.path, dest);
      n++;
    } catch (e) {}
  }
  return n;
});

ipcMain.handle('select-export-dir', async () => {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'],
    title: '选择导出目标文件夹',
    buttonLabel: '导出到此处',
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

// 批量重命名
ipcMain.handle('batch-rename', async (event, items) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true };
  const map = [];
  const failed = [];
  for (const it of items) {
    try {
      if (!fs.existsSync(it.path)) { failed.push({ path: it.path, name: it.newName, reason: '文件不存在' }); continue; }
      // 双保险：过滤文件名非法字符，过滤后为空则跳过计入失败
      const newName = String(it.newName || '').replace(/[\\\/:*?"<>|\r\n]/g, '').trim();
      if (!newName) { failed.push({ path: it.path, name: it.newName, reason: '文件名包含非法字符' }); continue; }
      const dir = path.dirname(it.path);
      let dest = path.join(dir, newName);
      if (path.dirname(dest) !== dir) { failed.push({ path: it.path, name: newName, reason: '目标路径非法' }); continue; }
      let i = 1;
      if (dest !== it.path && fs.existsSync(dest)) {
        const ext = path.extname(newName);
        const stem = path.basename(newName, ext);
        while (fs.existsSync(dest)) { dest = path.join(dir, `${stem}_${i}${ext}`); i++; }
      }
      if (dest === it.path) { map.push({ oldPath: it.path, newPath: dest, newName: path.basename(dest) }); continue; }
      await fsp.rename(it.path, dest);
      const oldId = crypto.createHash('md5').update(it.path).digest('hex');
      const newId = crypto.createHash('md5').update(dest).digest('hex');
      state.favorites = state.favorites.map(x => x === oldId ? newId : x);
      state.albums.forEach(a => { a.items = (a.items || []).map(x => x === oldId ? newId : x); });
      if (state.photoTags[oldId]) { state.photoTags[newId] = state.photoTags[oldId]; delete state.photoTags[oldId]; }
      state.trashed.forEach(t => { if (t.id === oldId) t.id = newId; });
      const cp = catalog.get(oldId);
      if (cp) {
        catalog.remove(oldId);
        // 文件名变了：拍摄日期重算一遍（文件名来源的日期随改名变化，其余来源重算结果一致）
        const isVideo = VIDEO_EXT.has(path.extname(dest).toLowerCase());
        const shot = await computeShotDate(dest, isVideo);
        catalog.upsert({
          ...cp, id: newId, path: dest, name: path.basename(dest),
          ...(shot ? { date: shot.ms, dateSrc: shot.src, dateVer: 5 } : {}),
        });
      }
      map.push({ oldPath: it.path, newPath: dest, newName: path.basename(dest), oldId, newId });
    } catch (e) {
      failed.push({ path: it.path, name: it.newName, reason: String(e && e.message || e) });
    }
  }
  catalog.flush();
  refreshPhotoIndex();
  saveState();
  return { map, failed };
});

/* ---- v1.9.2 智能分类：全库增量识别 / 手动改分类 ---- */
let classifyJob = null;
function classifySend(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}
ipcMain.handle('classify-status', async () => ({
  running: !!classifyJob,
  done: classifyJob ? classifyJob.done : 0,
  total: classifyJob ? classifyJob.total : 0,
  pending: catalog.list().filter(p => (p.catVer || 0) < classifier.CAT_VER).length,
}));
ipcMain.handle('classify-cancel', async () => { if (classifyJob) classifyJob.cancel = true; return true; });
ipcMain.handle('classify-run', async (event, opts = {}) => {
  if (classifyJob || facesvc.isBusy()) return { busy: true };
  const force = !!opts.force;
  const todo = catalog.list().filter(p => force || (p.catVer || 0) < classifier.CAT_VER);
  const job = { cancel: false, done: 0, total: todo.length, changed: 0 };
  classifyJob = job;
  const started = Date.now();
  let summary = {};
  try {
    for (const p of todo) {
      if (job.cancel) break;
      if (!fs.existsSync(p.path)) { job.done++; continue; }
      let cls = null;
      try { cls = await classifier.classify(p.path, { width: p.width, height: p.height, kind: p.kind }); } catch (e) {}
      if (cls) {
        if (p.category !== cls.cat || p.catBy !== cls.by) job.changed++;
        p.category = cls.cat; p.catBy = cls.by;
      } else {
        p.category = p.category || 'other'; p.catBy = p.catBy || 'none';
      }
      p.catVer = classifier.CAT_VER;
      job.done++;
      if (job.done % 8 === 0 || job.done === todo.length) {
        classifySend('classify:progress', { done: job.done, total: job.total });
        await new Promise(r => setImmediate(r));   // 让出事件循环，界面进度才刷得动
      }
    }
  } finally {
    catalog.flush();
    refreshPhotoIndex();
    summary = {
      done: job.done, total: job.total, changed: job.changed,
      cancelled: job.cancel, ms: Date.now() - started,
    };
    classifySend('classify:done', summary);
    classifyJob = null;
  }
  return { ok: true, ...summary };
});
ipcMain.handle('classify-set', async (event, id, cat) => {
  const p = catalog.get(id);
  if (!p) return { ok: false };
  if (!classifier.KNOWN_KEYS.has(cat)) return { ok: false, error: '未知分类' };
  p.category = cat; p.catBy = 'manual'; p.catVer = classifier.CAT_VER;
  catalog.save(); refreshPhotoIndex();
  return { ok: true, category: cat };
});

ipcMain.handle('get-app-info', async () => ({ version: app.getVersion() }));

/* ---- v1.9.3 人物：人脸识别 / 聚类 / 手动管理 ---- */
ipcMain.handle('face-run', async (event, opts = {}) => {
  if (scanner.isBusy() || simscan.isBusy()) return { busy: true };
  return facesvc.run(opts);
});
ipcMain.handle('face-cancel', async () => facesvc.cancel());
ipcMain.handle('face-status', async () => facesvc.status());
ipcMain.handle('face-list', async () => ({ persons: facesvc.listPersons() }));
ipcMain.handle('face-rename', async (event, pid, name) => facesvc.rename(pid, name));
ipcMain.handle('face-merge', async (event, pidA, pidB) => facesvc.mergePersons(pidA, pidB));
ipcMain.handle('face-delete', async (event, pid) => facesvc.deletePerson(pid));
ipcMain.handle('face-assign', async (event, id, idx, pid) => facesvc.assignFace(id, idx, pid));
ipcMain.handle('face-crops', async (event, id) => facesvc.faceCrops(id));
ipcMain.handle('face-recluster', async () => facesvc.recluster());
