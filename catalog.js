/**
 * 索引库 catalog.json —— 照片清单的唯一来源
 * 界面只读这里；磁盘扫描只由扫描引擎写入这里。
 * 收藏 / 相册 / 标签 / 回收站仍保存在 state.json，两者互不影响。
 */
const fs = require('fs');
const path = require('path');

const VERSION = 2;

let filePath = '';
let data = { version: VERSION, folders: [], photos: {}, indexedAt: 0, builtAt: 0 };
let index = new Map();

function init(userDataDir) {
  filePath = path.join(userDataDir, 'catalog.json');
  load();
}

function load() {
  index = new Map();
  data = { version: VERSION, folders: [], photos: {}, indexedAt: 0, builtAt: 0 };
  try {
    if (fs.existsSync(filePath)) {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      data.folders = Array.isArray(raw.folders) ? raw.folders.filter(f => typeof f === 'string') : [];
      data.indexedAt = Number(raw.indexedAt) || 0;
      data.builtAt = Number(raw.builtAt) || 0;
      const photos = raw.photos && typeof raw.photos === 'object' ? raw.photos : {};
      for (const id of Object.keys(photos)) {
        const p = photos[id];
        if (!p || !p.path) continue;
        p.id = id;
        index.set(id, p);
      }
    }
  } catch (e) {
    // 文件损坏：从空索引开始，界面会提示重建
    index = new Map();
  }
}

/* ---------- 查询 ---------- */
const size = () => index.size;
const get = (id) => index.get(id);
const has = (id) => index.has(id);
const folders = () => data.folders.slice();
const list = () => Array.from(index.values());
const indexedAt = () => data.indexedAt;
const map = () => index;

/* ---------- 修改 ---------- */
function setFolders(list2) {
  data.folders = Array.from(new Set((list2 || []).filter(Boolean)));
}

function upsert(photo) {
  if (!photo || !photo.id) return;
  index.set(photo.id, photo);
}

function remove(id) {
  return index.delete(id);
}

function removeFolder(folder) {
  let n = 0;
  const pref = folder.endsWith(path.sep) ? folder : folder + path.sep;
  for (const [id, p] of index) {
    if (p.root === folder || p.path === folder || (p.path || '').startsWith(pref)) {
      index.delete(id);
      n++;
    }
  }
  data.folders = data.folders.filter(f => f !== folder);
  return n;
}

function replaceAll(nextMap, nextFolders) {
  index = new Map(nextMap);
  if (nextFolders) setFolders(nextFolders);
  data.indexedAt = Date.now();
  if (!data.builtAt) data.builtAt = data.indexedAt;
}

/* ---------- 落盘（合并写 + 原子替换） ---------- */
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 800);
}
function saveNow() {
  if (!filePath) return false;
  const payload = {
    version: VERSION,
    folders: data.folders,
    indexedAt: data.indexedAt,
    builtAt: data.builtAt,
    photos: {},
  };
  for (const [id, p] of index) payload.photos[id] = p;
  const tmp = filePath + '.tmp';
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf-8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    return false;
  }
}
function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  return saveNow();
}

module.exports = {
  init, load, size, get, has, folders, list, indexedAt, map,
  setFolders, upsert, remove, removeFolder, replaceAll,
  save, saveNow, flush, VERSION,
};
