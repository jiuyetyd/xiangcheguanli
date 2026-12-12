/* ============ 九爷相册管理 · 渲染层 v1.2 ============ */
const S = {
  folders: [], photos: [], thumbs: {},
  page: 'all', mode: 'timeline', keyword: '',
  selectMode: false, selected: new Set(),
  albums: [], trashed: [], tags: [], photoTags: {},
  settings: { theme: 'light', autoPlaySec: 3 },
  viewerList: [], viewerIdx: 0,
  zoom: 1, zoomX: 0, zoomY: 0,   // 查看器缩放/平移
  dupGroups: [], dupMarked: new Set(),
  simGroups: [],
  simScanned: false, simScanning: false,
  sort: 'date-desc',
  filters: { type: 'all', fav: 'all', from: '', to: '', src: 'all', cat: 'all', tag: 'all', folder: 'all' },
  photoOnly: false,   // 全部照片页：只看照片（隐藏视频）
  currentAlbumId: null, currentTag: null, currentCategory: null, currentPerson: null,
  classifyRunning: false, classifyDone: 0, classifyTotal: 0,
  faceRunning: false, faceDone: 0, faceTotal: 0, faceFaces: 0, persons: [],
  playing: false, playTimer: null,
  detailPhoto: null,
};
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const content = $('#content');

const ico = {
  heart: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 21l-1.4-1.3C5.4 15 2 11.9 2 8.2 2 5.4 4.2 3.2 7 3.2c1.7 0 3.3.8 4.3 2.1l.7.9.7-.9c1-1.3 2.6-2.1 4.3-2.1 2.8 0 5 2.2 5 5 0 3.7-3.4 6.8-8.6 11.5z"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3 6.3 6.9 1-5 4.9 1.2 6.9L12 17.8 5.9 21l1.2-6.9-5-4.9 6.9-1z"/></svg>',
};

/* ============ 工具 ============ */
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(t._timer); t._timer = setTimeout(() => t.classList.remove('on'), 2200);
}
function fmtDate(ms) { const d=new Date(ms); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; }
function fmtDateFull(ms) { const d=new Date(ms); return `${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; }
function fmtSize(n) { if(n<1024)return n+' B'; if(n<1048576)return (n/1024).toFixed(1)+' KB'; if(n<1073741824)return (n/1048576).toFixed(1)+' MB'; return (n/1073741824).toFixed(2)+' GB'; }
function groupByDate(list) { const m=new Map(); for(const p of list){const k=fmtDate(p.date); if(!m.has(k))m.set(k,[]); m.get(k).push(p);} return [...m.entries()].sort((a,b)=>b[0].localeCompare(a[0])); }
function esc(s){ return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function tagById(id){ return S.tags.find(t=>t.id===id); }
/* Windows 裸路径转 file:// URL（encodeURI 不转义 # 和 ?，需手动补） */
function fileUrl(p){
  let u = String(p).replace(/\\/g,'/');
  if(!/^file:/.test(u)) u = 'file:///' + u.replace(/^\/+/,'');
  return encodeURI(u).replace(/#/g,'%23').replace(/\?/g,'%3F');
}
/* 过滤文件名非法字符（Windows 保留字符 + 换行），过滤后 trim */
function sanitizeName(x){ return String(x||'').replace(/[\\\/:*?"<>|\r\n]/g,'').trim(); }
/* 视频条目：索引里 kind==='video'，无 kind 视为照片（向后兼容旧索引） */
function isVideo(p){ return !!p && p.kind === 'video'; }
/* 时长：h:mm:ss 或 m:ss */
function fmtDur(sec){
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}` : `${m}:${String(s).padStart(2,'0')}`;
}
/* 分辨率文案：拿不到显示 — */
function fmtDims(p){ return (p.width && p.height) ? `${p.width}×${p.height}` : '—'; }

/* ============ v1.9.1 高级筛选 / 搜索语法 ============ */
/* ============ v1.9.2 智能分类体系 ============ */
const CATS = [
  { key: 'people',     label: '人物', glyph: '人', desc: '人像 · 自拍 · 合影 · 全家福', color: '#e879a6' },
  { key: 'landscape',  label: '风景', glyph: '景', desc: '山水 · 旅行 · 天空 · 日落',   color: '#3fa9d8' },
  { key: 'animal',     label: '动物', glyph: '动', desc: '猫狗 · 宠物 · 鸟兽鱼虫',       color: '#e0a458' },
  { key: 'plant',      label: '花草', glyph: '花', desc: '花卉 · 绿植 · 树木 · 盆栽',   color: '#52b788' },
  { key: 'food',       label: '美食', glyph: '食', desc: '餐饮 · 蛋糕 · 烧烤 · 咖啡',   color: '#e07a5f' },
  { key: 'building',   label: '建筑', glyph: '筑', desc: '楼房 · 街景 · 古建 · 桥梁',   color: '#8d99ae' },
  { key: 'vehicle',    label: '交通', glyph: '车', desc: '汽车 · 摩托 · 火车 · 飞机',   color: '#6c7ae0' },
  { key: 'object',     label: '物品', glyph: '物', desc: '数码 · 首饰 · 玩具 · 日常物', color: '#b08bb5' },
  { key: 'document',   label: '文档', glyph: '文', desc: '票据 · 证件 · 合同 · 扫描件', color: '#7d8790' },
  { key: 'screenshot', label: '截图', glyph: '屏', desc: '屏幕截图 · 聊天记录 · 界面', color: '#5c6bc0' },
  { key: 'other',      label: '其他', glyph: '他', desc: '暂未能自动归类的内容',       color: '#9aa0a6' },
];
const CAT_BY_KEY = Object.fromEntries(CATS.map(c => [c.key, c]));
function catKey(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v || v === 'all') return 'all';
  if (CAT_BY_KEY[v]) return v;
  for (const c of CATS) {
    if (c.label.toLowerCase() === v || c.label.toLowerCase().includes(v) || v.includes(c.label.toLowerCase())) return c.key;
  }
  const alias = { 人像:'people', 人物:'people', 照片:'people', 风光:'landscape', 景色:'landscape', 旅游:'landscape',
    宠物:'animal', 花卉:'plant', 绿植:'plant', 餐饮:'food', 楼房:'building', 汽车:'vehicle',
    截图:'screenshot', 票据:'document', 文件:'document' };
  return alias[v] || v;
}
function photoCat(p) { return CAT_BY_KEY[p.category] ? p.category : 'other'; }

const DEFAULT_FILTERS = { type: 'all', fav: 'all', from: '', to: '', src: 'all', cat: 'all', tag: 'all', folder: 'all' };
const FILTER_LABELS = {
  type: '文件类型', fav: '收藏状态', from: '开始日期', to: '结束日期',
  src: '日期来源', cat: '智能分类', tag: '标签', folder: '文件夹', keyword: '搜索',
};
const FILTER_VALUES = {
  type: { photo: '仅照片', video: '仅视频' },
  fav: { yes: '已收藏', no: '未收藏' },
  src: { exif: 'EXIF', filename: '文件名', media: '视频元数据', fs: '文件系统' },
  cat: Object.fromEntries(CATS.map(c => [c.key, c.label])),
};
/* 搜索框快捷语法：folder:2023 / cat:风景 / tag:家人 / src:filename / date:2022-02 / after / before / year / type / fav */
function parseQuery(q) {
  const raw = String(q || '').trim();
  const quick = {};
  const re = /(folder|cat|tag|src|type|fav|date|after|before|year)\s*[:：]\s*("[^"]+"|'[^']+'|\S+)/gi;
  let m;
  const rest = raw.replace(re, (full, key, val) => {
    quick[key.toLowerCase()] = String(val).replace(/^["']|["']$/g, '').toLowerCase();
    return ' ';
  });
  return { text: rest.trim().toLowerCase(), quick };
}
function fmtYMD(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function datePrefix(raw) { return String(raw || '').replace(/[\/]/g, '-').replace(/[^\d-]/g, ''); }
function srcKey(raw) {
  const v = String(raw || '').toLowerCase();
  if (/^(exif|拍摄|相机)$/.test(v)) return 'exif';
  if (/^(filename|文件名|名称)$/.test(v)) return 'filename';
  if (/^(media|视频|元数据)$/.test(v)) return 'media';
  if (/^(fs|文件系统|文件)$/.test(v)) return 'fs';
  return v;
}
function favKey(raw) {
  const v = String(raw || '').toLowerCase();
  if (/^(yes|true|1|收藏|已收藏)$/.test(v)) return 'yes';
  if (/^(no|false|0|未收藏)$/.test(v)) return 'no';
  return '';
}
function typeKey(raw) {
  const v = String(raw || '').toLowerCase();
  if (/^(video|视频)$/.test(v)) return 'video';
  if (/^(photo|image|照片)$/.test(v)) return 'photo';
  return '';
}
function tagMatches(p, raw) {
  const v = String(raw || '').toLowerCase();
  if (!v) return true;
  if ((p.tags || []).some(id => String(id).toLowerCase() === v)) return true;
  const t = S.tags.find(x => x.id.toLowerCase() === v || x.name.toLowerCase().includes(v) || v.includes(x.name.toLowerCase()));
  return t ? (p.tags || []).includes(t.id) : false;
}
function folderMatches(p, raw) {
  const v = String(raw || '').toLowerCase();
  if (!v) return true;
  return [p.path, p.root, lastDirName(p.path)].some(x => String(x || '').toLowerCase().includes(v));
}
function applyQuickFilters(p, q) {
  if (q.type && typeKey(q.type) && isVideo(p) !== (typeKey(q.type) === 'video')) return false;
  if (q.fav && favKey(q.fav) && (!!p.favorite !== (favKey(q.fav) === 'yes'))) return false;
  if (q.src && srcKey(q.src) !== srcKey(p.dateSrc || 'fs')) return false;
  if (q.cat && catKey(q.cat) !== 'all' && photoCat(p) !== catKey(q.cat)) return false;
  if (q.tag && !tagMatches(p, q.tag)) return false;
  if (q.folder && !folderMatches(p, q.folder)) return false;
  if (q.date && !fmtYMD(p.date).startsWith(datePrefix(q.date))) return false;
  if (q.year && !String(new Date(p.date).getFullYear()).includes(String(q.year).replace(/\D/g, ''))) return false;
  if (q.after && fmtYMD(p.date) < datePrefix(q.after)) return false;
  if (q.before && fmtYMD(p.date) > datePrefix(q.before)) return false;
  return true;
}
function hasActiveFilters() {
  const f = S.filters;
  const panel = Object.keys(DEFAULT_FILTERS).some(k => String(f[k] || '') !== String(DEFAULT_FILTERS[k] || ''));
  if (panel) return true;
  return Object.keys(parseQuery(S.keyword).quick).length > 0;
}
function activeFilterChips() {
  const chips = [];
  const f = S.filters;
  for (const k of Object.keys(DEFAULT_FILTERS)) {
    if (String(f[k] || '') === String(DEFAULT_FILTERS[k] || '')) continue;
    const v = FILTER_VALUES[k] ? (FILTER_VALUES[k][f[k]] || f[k]) : f[k];
    chips.push({ key: k, text: `${FILTER_LABELS[k]}：${v}` });
  }
  const q = parseQuery(S.keyword);
  if (Object.keys(q.quick).length) chips.push({ key: 'keyword', text: `快捷条件：${S.keyword}` });
  return chips;
}
function filterBarHTML(n) {
  const chips = activeFilterChips();
  if (!chips.length) return '';
  return `<div class="filter-bar"><b>筛选出 ${n} 张</b>
    ${chips.map(c => `<span class="filter-chip">${esc(c.text)}<i data-clear="${c.key}" title="移除条件">✕</i></span>`).join('')}
    <span class="filter-clear" id="filterClearAll">清除全部筛选</span></div>`;
}
function bindFilterBar() {
  $$('[data-clear]').forEach(el => el.onclick = () => clearOneFilter(el.dataset.clear));
  const all = $('#filterClearAll');
  if (all) all.onclick = resetAllFilters;
}
function clearOneFilter(key) {
  if (key === 'keyword') {
    S.keyword = '';
    const el = $('#searchInput'); if (el) el.value = '';
  } else {
    S.filters[key] = DEFAULT_FILTERS[key];
  }
  render();
}
function resetAllFilters() {
  S.filters = { ...DEFAULT_FILTERS };
  S.keyword = '';
  const el = $('#searchInput'); if (el) el.value = '';
  closeFilterPanel(); render(); toast('已清除全部筛选');
}
function updateFilterUI() {
  const btn = $('#btnFilter');
  if (btn) btn.classList.toggle('active', hasActiveFilters());
  const f = S.filters;
  const set = (id, v) => { const el = $(id); if (el) el.value = v || ''; };
  set('#fType', f.type); set('#fFav', f.fav); set('#fSrc', f.src);
  set('#fCat', f.cat); set('#fTag', f.tag); set('#fFolder', f.folder); set('#fFrom', f.from); set('#fTo', f.to);
  const fill = (id, pairs) => {
    const el = $(id); if (!el) return;
    const sig = JSON.stringify(pairs);
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.innerHTML = pairs.map(([v, t, title]) => `<option value="${esc(v)}"${title ? ` title="${esc(title)}"` : ''}>${esc(t)}</option>`).join('');
    el.value = id === '#fTag' ? f.tag : f.folder;
  };
  fill('#fCat', [['all', '全部分类'], ...CATS.map(c => [c.key, c.label])]);
  fill('#fTag', [['all', '全部标签'], ...S.tags.map(t => [t.id, t.name])]);
  const roots = S.folders.length ? S.folders : [...new Set(S.photos.map(p => p.root).filter(Boolean))];
  fill('#fFolder', [['all', '全部文件夹'], ...roots.map(r => [r, lastDirName(r), r])]);
}
function toggleFilterPanel() {
  const p = $('#filterPanel'); if (!p) return;
  const on = !p.classList.contains('on');
  if (on) updateFilterUI();
  p.classList.toggle('on', on);
  $('#btnFilter').classList.toggle('on', on);
}
function closeFilterPanel() {
  const p = $('#filterPanel'); if (!p) return;
  p.classList.remove('on');
  const b = $('#btnFilter'); if (b) b.classList.remove('on');
}
function readFilterPanel() {
  const get = (id) => { const el = $(id); return el ? el.value : DEFAULT_FILTERS[id]; };
  S.filters = {
    type: get('#fType'), fav: get('#fFav'), src: get('#fSrc'), cat: get('#fCat'),
    tag: get('#fTag'), folder: get('#fFolder'),
    from: get('#fFrom'), to: get('#fTo'),
  };
}

/* ============ 视频缩略图：进入可视区才设 src（IntersectionObserver） ============ */
let _vObserver = null;
function videoObserver(){
  if (_vObserver) return _vObserver;
  _vObserver = new IntersectionObserver((ents) => {
    for (const en of ents) {
      const el = en.target;
      if (en.isIntersecting) {
        const src = el.dataset.vsrc;
        if (src && !el.getAttribute('src')) {
          el.src = src;
          el.addEventListener('error', () => {
            // Chromium 播不了的容器（avi/wmv/flv 等）：显示不支持提示层
            el.classList.add('vunsup');
            const tip = document.createElement('div');
            tip.className = 'vunsup-tip';
            tip.textContent = '该格式不支持在线播放';
            (el.parentElement || el).appendChild(tip);
          }, { once: true });
        }
      } else {
        try { el.pause(); } catch (e) {}   // 离开视口暂停，不卸载
      }
    }
  }, { rootMargin: '200px' });
  return _vObserver;
}
function bindVideoThumbs(){
  const ob = videoObserver();
  $$('video.vthumb[data-vsrc]').forEach(el => ob.observe(el));
}

/* ============ 数据加载 ============ */
async function init() {
  bindScanEvents();
  await loadSideData();
  applySettings();
  await reloadCatalog(true);
}

/* 只读索引库：启动、切页、增删文件夹之后都走这里，一次磁盘目录都不遍历 */
let _loadingCatalog = false;
async function reloadCatalog() {
  if (_loadingCatalog) return;
  _loadingCatalog = true;
  try {
    const c = await window.api.catalogLoad();
    S.folders = c.folders || [];
    S.photos = c.photos || [];
    S.indexedAt = c.indexedAt || 0;
    S.scanBusy = !!c.busy;
    if (c.busy && c.status) updateScanUI(c.status);
    updateFolderLabel();
    computeDupGroups();
    updateBadges();
    render();
  } finally { _loadingCatalog = false; }
}
function updateFolderLabel() {
  const el = $('#folderPath');
  if (!el) return;
  el.textContent = S.folders.length ? `${S.folders.length} 个文件夹 · ${S.folders[0]}` : '尚未选择文件夹';
  el.title = S.folders.join('\n');
}
async function loadSideData() {
  const [tg, st, albums, trashed] = await Promise.all([
    window.api.getTags(), window.api.getSettings(), window.api.getAlbums(), window.api.getTrashed(),
  ]);
  S.tags = tg.tags || []; S.photoTags = tg.photoTags || {};
  S.settings = st || S.settings;
  S.albums = albums || [];
  S.trashed = trashed || [];
  // v1.9.3 人物列表
  if (window.api.faceList) { try { S.persons = (await window.api.faceList()).persons || []; } catch (e) { S.persons = []; } }
  // 同步照片上的 tags / favorite 状态
  for (const p of S.photos) { p.tags = S.photoTags[p.id] || []; }
  updateBadges();
}
function applySettings() {
  document.body.classList.toggle('theme-dark', S.settings.theme === 'dark');
}
function updateBadges() {
  $('#cntAll').textContent = S.photos.length;
  $('#cntFav').textContent = S.photos.filter(p => p.favorite).length;
  $('#cntVideo').textContent = S.photos.filter(p => p.kind === 'video').length;
  $('#cntTrash').textContent = S.trashed.length;
  $('#cntDup').textContent = S.dupGroups.length;
  const cb = $('#cntCategory');
  if (cb) cb.textContent = S.photos.filter(p => (p.catVer || 0) >= 1 && photoCat(p) !== 'other').length;
}
/* ============ 扫描进度：2px 细进度条 + 胶囊状态（不遮内容） ============ */
const PHASE_LABEL = { enumerate: '列举文件', compare: '比对索引', fill: '读取新文件', write: '写入索引', done: '完成' };
function bindScanEvents() {
  window.api.onScanProgress((p) => updateScanUI(p));
  window.api.onSimProgress((p) => updateSimUI(p));
  window.api.onSimDone(async (p) => {
    S.simScanning = false;
    hideScanUI();
    // 相似组是 id 数组，过滤掉已不在清单里的 id
    const ids = new Set(S.photos.map(x => x.id));
    S.simGroups = (p.groups || []).map(g => g.filter(id => ids.has(id))).filter(g => g.length >= 2);
    S.simScanned = true;
    if (p.cancelled) toast('已取消相似比对');
    else toast(`发现 ${S.simGroups.length} 组相似照片`);
    if (S.page === 'dedup') renderDedup(); else updateBadges();
  });
  window.api.onScanDone(async (p) => {
    hideScanUI();
    S.scanBusy = false;
    if (p.cancelled) toast('已取消，索引保持原样');
    else if (p.error) toast('同步失败：' + p.error);
    else if (p.mode === 'rebuild' || p.mode === 'init') toast(`索引已建立：${p.total.toLocaleString()} 张照片`);
    else {
      const parts = [];
      if (p.added) parts.push(`新增 ${p.added}`);
      if (p.updated) parts.push(`更新 ${p.updated}`);
      if (p.dateRefreshed) parts.push(`拍摄日期修正 ${p.dateRefreshed}`);
      if (p.removed) parts.push(`移除 ${p.removed}`);
      toast(parts.length ? `同步完成：${parts.join(' · ')}` : '已是最新，没有变化');
    }
    await reloadCatalog();
  });
  // v1.9.2 智能分类进度
  if (window.api.onClassifyProgress) {
    window.api.onClassifyProgress((p) => {
      S.classifyDone = p.done || 0; S.classifyTotal = p.total || 0;
      if (S.page === 'category' && !S.currentCategory) renderCategory();
    });
    window.api.onClassifyDone(async (p) => {
      S.classifyRunning = false;
      await reloadCatalog();
      toast(p && p.cancelled
        ? `已停止识别（完成 ${p.done} 张）`
        : `识别完成：${p ? p.done : 0} 张，更新 ${p ? p.changed : 0} 张`);
    });
  }
  // v1.9.3 人脸识别进度
  if (window.api.onFaceProgress) {
    window.api.onFaceProgress((p) => {
      S.faceRunning = true; S.faceDone = p.done || 0; S.faceTotal = p.total || 0; S.faceFaces = p.faces || 0;
      if (S.page === 'people' && !S.currentPerson) renderPeople();
    });
    window.api.onFaceDone(async (p) => {
      S.faceRunning = false;
      await reloadCatalog();
      try { S.persons = (await window.api.faceList()).persons || []; } catch (e) {}
      if (S.page === 'people') render();
      toast(p && p.cancelled
        ? `已停止人脸识别（完成 ${p.done} 张）`
        : `人脸识别完成：${p.faces || 0} 张脸 · ${p.persons || 0} 个人物${p && p.error ? `（${p.error}）` : ''}`);
    });
  }
}
function updateScanUI(p) {
  const bar = $('#scanBar'), pill = $('#scanPill'), text = $('#scanText');
  if (!bar) return;
  S.scanBusy = true;
  bar.classList.add('on');
  const hasTotal = p.total > 0;
  bar.classList.toggle('indet', !hasTotal);
  bar.firstElementChild.style.width = hasTotal ? Math.min(100, (p.done / p.total) * 100).toFixed(1) + '%' : '35%';
  pill.classList.add('on');
  const label = PHASE_LABEL[p.phase] || '处理中';
  text.textContent = hasTotal
    ? `${label} ${Number(p.done).toLocaleString()} / ${Number(p.total).toLocaleString()}`
    : `${label}…`;
}
/* 相似比对：复用顶部进度条与胶囊，文案区分 */
function updateSimUI(p) {
  const bar = $('#scanBar'), pill = $('#scanPill'), text = $('#scanText');
  if (!bar) return;
  S.simScanning = true;
  bar.classList.add('on');
  const hasTotal = p && p.total > 0;
  bar.classList.toggle('indet', !hasTotal);
  bar.firstElementChild.style.width = hasTotal ? Math.min(100, (p.done / p.total) * 100).toFixed(1) + '%' : '35%';
  pill.classList.add('on');
  text.textContent = hasTotal
    ? `相似比对 ${Number(p.done).toLocaleString()} / ${Number(p.total).toLocaleString()}`
    : '相似比对…';
}
function hideScanUI() {
  const bar = $('#scanBar'), pill = $('#scanPill');
  if (bar) { bar.classList.remove('on', 'indet'); if (bar.firstElementChild) bar.firstElementChild.style.width = '0'; }
  if (pill) pill.classList.remove('on');
}
/* 所有入口都走这里：同一时刻只允许一个任务 */
async function startScan(kind, folders) {
  if (S.scanBusy) { toast('正在处理，请稍候'); return null; }
  S.scanBusy = true;
  let res = null;
  try {
    if (kind === 'add') res = await window.api.catalogAddFolders(folders || []);
    else if (kind === 'sync') res = await window.api.catalogSync();
    else res = await window.api.catalogRebuild();
  } catch (e) {
    S.scanBusy = false; hideScanUI(); toast('操作失败：' + e.message); return null;
  }
  if (res && res.busy) { S.scanBusy = false; toast('正在处理，请稍候'); return res; }
  if (res && res.empty) { S.scanBusy = false; toast('还没有添加照片文件夹'); return res; }
  if (res && res.cancelled) { S.scanBusy = false; hideScanUI(); }
  return res;
}

/* 缩略图走自定义协议：浏览器直接按需请求 + 磁盘缓存，无需 base64 全量传输 */
function thumbSrc(p) {
  const v = Math.round(p.mtime || p.trashedAt || 0);
  return `albumthumb://${p.id}?w=260&v=${v}`;
}
function thumbHTML(p, cls=''){
  // 照片路径完全不变；视频不走 albumthumb 协议，直接 <video> 显示首帧，
  // src 由 IntersectionObserver 进入可视区后从 data-vsrc 设置
  if (isVideo(p)) {
    return `<video class="vthumb ${cls}" data-vsrc="${fileUrl(p.path)}" preload="metadata" muted playsinline></video>`;
  }
  return `<img data-id="${p.id}" src="${thumbSrc(p)}" loading="lazy" decoding="async" class="thumb-img loaded ${cls}" alt="">`;
}
/* 视频卡片的角标 + 时长（thumbCard / 去重卡统一使用） */
function videoBadges(p){
  return `<span class="vbadge">▶</span>${p.dur ? `<span class="vdur">${fmtDur(p.dur)}</span>` : ''}`;
}

/* ============ 去重分组 ============ */
function computeDupGroups() {
  const byHash = new Map();
  for (const p of S.photos) {
    if (!p.hash) continue; // 哈希还没算完的不参与去重
    if(!byHash.has(p.hash))byHash.set(p.hash,[]);
    byHash.get(p.hash).push(p);
  }
  S.dupGroups = [...byHash.values()].filter(g=>g.length>1)
    .sort((a,b)=>b[0].size*(b.length-1)-a[0].size*(a.length-1));
  // 清掉已不在清单里的标记（照片被清理/重命名后 id 会变）
  const ids = new Set(S.photos.map(p => p.id));
  for (const id of [...S.dupMarked]) if (!ids.has(id)) S.dupMarked.delete(id);
  updateBadges();
}
function photoById(id){ return S.photos.find(x=>x.id===id); }
/* 所在文件夹：只显示最后一级目录名 */
function lastDirName(pth){
  const i = Math.max(String(pth).lastIndexOf('\\'), String(pth).lastIndexOf('/'));
  const dir = i > 0 ? String(pth).slice(0, i) : '';
  const j = Math.max(dir.lastIndexOf('\\'), dir.lastIndexOf('/'));
  return (j >= 0 ? dir.slice(j + 1) : dir) || '—';
}

/* ============ 当前列表（页面 + 搜索 + 标签 + 排序）============ */
function currentPhotos() {
  let list = S.photos.slice();
  if (S.page === 'favorite') list = list.filter(p => p.favorite);
  else if (S.page === 'video') list = list.filter(p => p.kind === 'video');
  else if (S.page === 'all') {
    // 只看照片：过滤掉视频（不影响「视频」「收藏」页各自的过滤）
    if (S.photoOnly) list = list.filter(p => !isVideo(p));
  }
  else if (S.page === 'albums') list = S.currentAlbumId ? list.filter(p => (S.albums.find(a=>a.id===S.currentAlbumId)?.items||[]).includes(p.id)) : list;
  else if (S.page === 'category' && S.currentCategory) list = list.filter(p => photoCat(p) === S.currentCategory);
  else if (S.page === 'people' && S.currentPerson) list = list.filter(p => (p.faces || []).some(f => f.pid === S.currentPerson));
  if (S.currentTag) list = list.filter(p => (p.tags||[]).includes(S.currentTag));

  // 高级筛选只作用于浏览页，避免切到相册/标签页后出现看不见条件的“隐形过滤”
  const advanced = ['all', 'favorite', 'video', 'category'].includes(S.page) || (S.page === 'people' && !!S.currentPerson);
  if (advanced) {
    const f = S.filters;
    if (f.type === 'photo') list = list.filter(p => !isVideo(p));
    else if (f.type === 'video') list = list.filter(p => isVideo(p));
    if (f.fav === 'yes') list = list.filter(p => !!p.favorite);
    else if (f.fav === 'no') list = list.filter(p => !p.favorite);
    if (f.from) list = list.filter(p => fmtYMD(p.date) >= f.from);
    if (f.to) list = list.filter(p => fmtYMD(p.date) <= f.to);
    if (f.src !== 'all') list = list.filter(p => srcKey(p.dateSrc || 'fs') === srcKey(f.src));
    if (f.cat !== 'all') list = list.filter(p => photoCat(p) === catKey(f.cat));
    if (f.tag !== 'all') list = list.filter(p => (p.tags || []).includes(f.tag));
    if (f.folder !== 'all') list = list.filter(p => (p.root || '') === f.folder || String(p.path || '').startsWith(f.folder));
  }

  // 搜索框：快捷语法 + 自由文本（文件名 / 路径 / 文件夹 / 标签 / 日期）
  const { text, quick } = parseQuery(S.keyword);
  if (advanced && Object.keys(quick).length) list = list.filter(p => applyQuickFilters(p, quick));
  if (text) {
    list = list.filter(p => {
      if (String(p.name || '').toLowerCase().includes(text)) return true;
      if (String(p.path || '').toLowerCase().includes(text)) return true;
      if (lastDirName(p.path).toLowerCase().includes(text)) return true;
      if (fmtDateFull(p.date).toLowerCase().includes(text) || fmtYMD(p.date).includes(text)) return true;
      const cat = CAT_BY_KEY[photoCat(p)];
      if (cat && (cat.label.toLowerCase().includes(text) || cat.desc.toLowerCase().includes(text))) return true;
      return (p.tags || []).some(id => {
        const t = tagById(id);
        return t && t.name.toLowerCase().includes(text);
      });
    });
  }

  const [field, dir] = S.sort.split('-');
  // 文件名自然排序：数字按数值比较（1.jpg、2.jpg、10.jpg），与 Windows 资源管理器习惯一致
  const _nameCollator = new Intl.Collator('zh', { numeric: true });
  list.sort((a,b) => {
    let r = 0;
    if (field==='date') r = a.date - b.date;
    else if (field==='name') r = _nameCollator.compare(a.name, b.name);
    else if (field==='size') r = a.size - b.size;
    return dir==='asc' ? r : -r;
  });
  return list;
}

/* ============ 渲染入口 ============ */
function render() {
  hideYearNav();   // 年份快跳只在时间轴浏览页显示，renderBrowse 会按需重建
  updateBadges();
  updateFilterUI();
  const titles = {
    all:['全部照片',`${S.photos.length} 张照片`], favorite:['我的收藏',`${S.photos.filter(p=>p.favorite).length} 张收藏`],
    video:['视频',`${S.photos.filter(p=>p.kind==='video').length} 个视频`],
    people:['人物相册','按人物智能聚合'], category:['智能分类','按内容自动归类'], tags:['标签管理','给照片贴标签，快速归类'],
    albums:['自定义相册',`${S.albums.length} 个相册`], dedup:['智能去重',`发现 ${S.dupGroups.length} 组重复`],
    trash:['回收站',`${S.trashed.length} 张待清理`], stats:['统计分析','你的照片数据一览'], settings:['设置','偏好与文件夹管理'],
  };
  let [t, sub0] = titles[S.page] || titles.all;
  let sub = sub0;
  // 只看照片：计数与过滤结果一致（提示已过滤的视频数）
  if (S.page === 'all' && S.photoOnly) {
    const vids = S.photos.filter(p => isVideo(p)).length;
    sub = `${S.photos.length - vids} 张照片${vids ? `（已过滤 ${vids} 个视频）` : ''}`;
  }
  if (S.page === 'category' && S.currentCategory) {
    const c = CAT_BY_KEY[S.currentCategory];
    t = c ? c.label : '智能分类';
    sub = `${c ? c.desc : ''} · ${currentPhotos().length} 张`;
  }
  if (S.page === 'people' && S.currentPerson) {
    const per = S.persons.find(x => x.pid === S.currentPerson);
    t = per ? personName(per) : '人物';
    sub = `${currentPhotos().length} 张`;
  }
  if (['all', 'favorite', 'video'].includes(S.page)) {
    const shown = currentPhotos().length;
    const base = S.page === 'favorite' ? S.photos.filter(p => p.favorite).length
      : S.page === 'video' ? S.photos.filter(p => p.kind === 'video').length
      : S.photos.length;
    if (shown !== base) sub = `${sub} · 筛选出 ${shown} 张`;
  }
  $('#pageTitle').textContent = (S.page==='tags' && S.currentTag) ? (tagById(S.currentTag)?.name || t) : t;
  $('#pageSub').textContent = sub;
  const browse = ['all','favorite','video'].includes(S.page) || (S.page === 'category' && !!S.currentCategory) || (S.page === 'people' && !!S.currentPerson);
  $('#searchBox').style.display = (browse || (S.page==='tags' && S.currentTag)) ? 'flex' : 'none';
  const fbVis = $('#btnFilter');
  if (fbVis) fbVis.style.display = browse ? 'flex' : 'none';
  if (!browse) closeFilterPanel();
  $('#modeSwitch').style.display = browse ? 'flex' : 'none';
  $('#sortBox').style.display = (['all','favorite','video'].includes(S.page) || browse) ? 'flex' : 'none';
  // 「只看照片」切换只在全部照片页显示
  const pbtn = $('#photoOnlyBtn');
  if (pbtn) {
    pbtn.style.display = S.page === 'all' ? 'inline-flex' : 'none';
    pbtn.classList.toggle('on', S.photoOnly);
  }

  if ((!S.folders.length || !S.photos.length) && !['trash','stats','settings','category'].includes(S.page)) { renderEmptyFolder(); return; }
  switch (S.page) {
    case 'all': case 'favorite': case 'video': renderBrowse(); break;
    case 'category': if (S.currentCategory) renderBrowse(); else renderCategory(); break;
    case 'people': if (S.currentPerson) renderBrowse(); else renderPeople(); break;
    case 'albums': renderAlbums(); break;
    case 'dedup': renderDedup(); break;
    case 'trash': renderTrash(); break;
    case 'stats': renderStats(); break;
    case 'settings': renderSettings(); break;
    case 'tags': renderTags(); break;
  }
  // 视频缩略图懒加载：每次重绘后重新观察新插入的 <video>
  bindVideoThumbs();
  // 内容淡入（macOS 风格），仅切换页面/模式时触发，避免每次选择都动画
  if (_lastRenderKey !== (S.page+'|'+S.mode+'|'+S.sort+'|'+S.currentAlbumId+'|'+S.currentTag)) {
    _lastRenderKey = S.page+'|'+S.mode+'|'+S.sort+'|'+S.currentAlbumId+'|'+S.currentTag;
    content.classList.remove('page-in');
    void content.offsetWidth; // 强制重排以重启动画
    content.classList.add('page-in');
  }
}
let _lastRenderKey = '';
function renderEmptyFolder() {
  const hasFolders = S.folders.length > 0;
  if (hasFolders && S.photos.length === 0) {
    content.innerHTML = `<div class="empty index-card">
      <div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H9l1.8 2h7.7A1.5 1.5 0 0 1 20 7.5V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z"/><path d="M8 12.5h8M12 9v7"/></svg></div>
      <h3>建立索引（一次性）</h3>
      <p>已添加 ${S.folders.length} 个文件夹。建立索引会读取每张照片的文件头，记下尺寸、指纹和路径。<br>只做这一次，之后每次打开都是秒开，不再遍历磁盘。</p>
      <button id="buildIndex">开始建立索引</button>
      <div class="idx-hint">${S.scanBusy ? '正在处理…' : '照片较多时需要几十秒，进度见顶部提示'}</div>
    </div>`;
    $('#buildIndex').onclick = () => startScan('rebuild');
    return;
  }
  content.innerHTML = `<div class="empty">
    <div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></div>
    <h3>选择你的照片文件夹</h3>
    <p>点击左下角「选择照片文件夹」，导入电脑上存放照片的目录（可多选）。所有照片都在本地处理，不会上传到任何地方。</p>
    <button id="emptyBtn">选择文件夹</button>
  </div>`;
  $('#emptyBtn').onclick = pickFolder;
}
async function pickFolder() {
  const picked = await window.api.selectFolder();
  if (!picked || !picked.length) return;
  if (S.scanBusy) { toast('正在处理，请稍候'); return; }
  const low = (s) => String(s).toLowerCase();
  // 大小写不敏感：Windows 路径不区分大小写，仅大小写不同的目录视为已添加
  const fresh = picked.filter(f =>
    !S.folders.some(k => {
      const fl = low(f), kl = low(k);
      return fl === kl || fl.startsWith(kl + '\\') || fl.startsWith(kl + '/') || kl.startsWith(fl + '\\') || kl.startsWith(fl + '/');
    }));
  if (!fresh.length) { toast('这些文件夹已经添加过了'); return; }
  await startScan('add', fresh);
}

/* ============ 浏览视图 ============ */
function bindCatBack() {
  const b = $('#catBack');
  if (b) b.onclick = () => { S.currentCategory = null; render(); };
  const pb = $('#personBack');
  if (pb) pb.onclick = () => { S.currentPerson = null; render(); };
}
function personActionsHTML() {
  const per = S.persons.find(x => x.pid === S.currentPerson);
  if (!per) return '';
  const others = S.persons.filter(x => x.pid !== per.pid);
  return `<div class="person-actions">
    <span class="pa-name">${esc(personName(per))} · ${per.count} 张</span>
    <span class="spacer"></span>
    <button id="paRename">重命名</button>
    ${others.length ? `<select id="paMergeSel">${others.map(x => `<option value="${x.pid}">合并到：${esc(personName(x))}</option>`).join('')}</select><button id="paMerge">合并</button>` : ''}
    <button id="paDelete" class="danger">删除该人物</button>
  </div>`;
}
function bindPersonActions() {
  const bar = $('.person-actions');
  if (!bar) return;
  const per = S.persons.find(x => x.pid === S.currentPerson);
  const refresh = async () => { S.persons = (await window.api.faceList()).persons || []; await reloadCatalog(); };
  const rn = $('#paRename');
  if (rn) rn.onclick = () => showPrompt('给人物起个名字（如：爸爸）', async (name) => {
    if (!name) return;
    await window.api.faceRename(per.pid, name);
    await refresh(); toast('已命名');
  });
  const mg = $('#paMerge');
  if (mg) mg.onclick = async () => {
    const target = $('#paMergeSel').value;
    if (!target || !per) return;
    if (!(await askConfirm('确定把这两个人物合并吗？\n合并后不可自动拆分，可在详情页手动调整。'))) return;
    await window.api.faceMerge(target, per.pid);
    S.currentPerson = target;
    await refresh(); toast('已合并');
  };
  const del = $('#paDelete');
  if (del) del.onclick = async () => {
    if (!(await askConfirm('删除这个人物？\n只解除关联，照片本身不受影响。'))) return;
    await window.api.faceDelete(per.pid);
    S.currentPerson = null;
    await refresh(); toast('已删除人物');
  };
}
function renderBrowse() {
  const list = currentPhotos();
  const bar = filterBarHTML(list.length);
  let back = '';
  if (S.page === 'category' && S.currentCategory) back = '<div class="cat-back" id="catBack">← 返回分类总览</div>';
  else if (S.page === 'people' && S.currentPerson) back = '<div class="cat-back" id="personBack">← 返回人物列表</div>';
  const actions = (S.page === 'people' && S.currentPerson) ? personActionsHTML() : '';
  if (!list.length) {
    renderEmptyList();
    if (back) content.insertAdjacentHTML('afterbegin', back);
    if (actions) content.insertAdjacentHTML('afterbegin', actions);
    if (bar) { content.insertAdjacentHTML('afterbegin', bar); bindFilterBar(); }
    bindCatBack(); bindPersonActions();
    return;
  }
  let html = bar + back + actions;
  if (S.mode === 'timeline') {
    const groups = groupByDate(list);
    for (const [date, items] of groups) {
      html += `<div class="group" data-date="${date}"><div class="group-head"><h3>${date}</h3><span>${items.length} 张</span></div><div class="grid">`;
      html += items.map(p => thumbCard(p)).join('');
      html += `</div></div>`;
    }
  } else if (S.mode === 'masonry') {
    html = `<div class="masonry">${list.map(p => thumbCard(p)).join('')}</div>`;
  } else if (S.mode === 'big') {
    const heroes = list.slice(0, 8);
    html = `<div class="sec-title"><h3>精选</h3><span class="hint">横向滑动浏览</span></div>
      <div class="hero-scroll">${heroes.map(p => `
        <div class="hero-card" data-open="${p.id}">${thumbHTML(p)}<div class="g"></div>
          <div class="txt"><h4>${esc(p.name)}</h4><p>${fmtDateFull(p.date)}</p></div></div>`).join('')}</div>
      <div class="sec-title"><h3>全部照片</h3><span class="hint">${list.length} 张</span></div>
      <div class="grid dense">${list.map(p => thumbCard(p)).join('')}</div>`;
  }
  if (S.selectMode) html += batchBarHTML();
  content.innerHTML = html;
  bindFilterBar();
  bindCatBack();
  bindPersonActions();
  bindBrowse();
  // 时间轴：右侧年份快跳导航（≥2 个年份才显示）
  if (S.mode === 'timeline') bindYearNav(groupByDate(list));
}

/* ============ 时间轴年份快跳导航 ============ */
let _yearScrollHandler = null, _yearScrollTimer = null;
function bindYearNav(groups) {
  let nav = $('#yearNav');
  if (!nav) { nav = document.createElement('div'); nav.id = 'yearNav'; document.body.appendChild(nav); }
  const years = [];
  for (const [date] of groups) { const y = date.slice(0, 4); if (!years.includes(y)) years.push(y); }
  if (years.length < 2) { nav.style.display = 'none'; return; }
  nav.innerHTML = years.map(y => `<span data-year="${y}">${y}</span>`).join('');
  nav.style.display = 'flex';
  nav.querySelectorAll('span').forEach(el => el.onclick = () => {
    // 即时定位：全局 html{scroll-behavior:smooth} 会让 scrollTop 赋值也走平滑动画，
    // 长距离跳转动画慢且会被后续校正打断，这里临时切 auto 保证一次到位
    const go = () => {
      const grp = content.querySelector(`.group[data-date^="${el.dataset.year}"]`);
      if (!grp) return;
      const cTop = content.getBoundingClientRect().top;
      const prev = content.style.scrollBehavior;
      content.style.scrollBehavior = 'auto';
      content.scrollTop += grp.getBoundingClientRect().top - cTop - 24;
      content.style.scrollBehavior = prev;
    };
    go(); setTimeout(go, 350);
  });
  // content 滚动时高亮当前年份（节流 120ms）
  if (!_yearScrollHandler) {
    _yearScrollHandler = () => {
      clearTimeout(_yearScrollTimer);
      _yearScrollTimer = setTimeout(() => {
        const nv = $('#yearNav');
        if (!nv || nv.style.display === 'none') return;
        let cur = '';
        const topLimit = content.getBoundingClientRect().top + 90;
        for (const g of content.querySelectorAll('.group[data-date]')) {
          if (g.getBoundingClientRect().top <= topLimit) cur = g.dataset.date.slice(0, 4);
          else break;
        }
        nv.querySelectorAll('span').forEach(s => s.classList.toggle('on', s.dataset.year === cur));
      }, 120);
    };
    content.addEventListener('scroll', _yearScrollHandler, { passive: true });
  }
  _yearScrollHandler();
}
function hideYearNav() { const n = $('#yearNav'); if (n) n.style.display = 'none'; }
function thumbCard(p) {
  const tagDots = (p.tags||[]).map(id=>tagById(id)).filter(Boolean).slice(0,3)
    .map(t=>`<i class="tdot" style="background:${t.color}" title="${esc(t.name)}"></i>`).join('');
  // 视频卡片：<video> + 右上角 ▶ 角标 + 左下角时长（0 则不显示）
  const media = isVideo(p)
    ? `${thumbHTML(p)}${videoBadges(p)}`
    : thumbHTML(p);
  return `<div class="thumb ${S.selected.has(p.id)?'sel':''}" data-id="${p.id}" data-open="${p.id}">
    ${media}<div class="check">✓</div>
    ${p.favorite ? `<span class="fav" data-fav="${p.id}" title="点击取消收藏">${ico.heart}</span>` : ''}
    ${tagDots ? `<span class="tdots">${tagDots}</span>` : ''}
  </div>`;
}
function renderEmptyList() {
  const msg = S.page==='favorite' ? '还没有收藏的照片，浏览时点♡收藏'
    : S.page==='video' ? '还没有视频，点右上角「增量同步」把视频文件补进索引'
    : (S.page==='all' && S.photoOnly) ? '已开启「只看照片」，当前没有可显示的照片'
    : S.currentTag ? '这个标签下还没有照片' : '没有找到匹配的照片';
  content.innerHTML = `<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4-4"/></svg></div><h3>${msg}</h3></div>`;
}
function bindBrowse() {
  $$('.thumb[data-open]').forEach(el => {
    el.onclick = (e) => {
      const id = el.dataset.open;
      if (S.selectMode) { toggleSelect(id); return; }
      openViewer(id);
    };
    el.ondblclick = () => { const id=el.dataset.open; if(!S.selectMode){ const p=S.photos.find(x=>x.id===id); if(p) window.api.openImage(p.path); } };
    el.oncontextmenu = (e) => { e.preventDefault(); const id=el.dataset.open; if(!S.selectMode) enterSelectMode(id); };
  });
  // 收藏徽标点击 = 直接切换收藏（不打开放大查看）
  $$('.fav[data-fav]').forEach(el => el.onclick = async (e) => {
    e.stopPropagation();
    const p = S.photos.find(x => x.id === el.dataset.fav);
    if (!p) return;
    p.favorite = !p.favorite;
    await window.api.toggleFavorite(p.id, p.favorite);
    toast(p.favorite ? '已收藏' : '已取消收藏');
    if (!p.favorite && S.page === 'favorite') { S.photos = S.photos.filter(x => x.id !== p.id); }
    render();
  });
  $$('.hero-card[data-open]').forEach(el => el.onclick = () => { if(!S.selectMode) openViewer(el.dataset.open); });
  bindBatchBar();
}

/* ============ 批量选择 ============ */
function toggleSelect(id){
  if(S.selected.has(id))S.selected.delete(id); else S.selected.add(id);
  // 就地更新，避免整页重绘导致闪烁
  const el=content.querySelector(`.thumb[data-id="${id}"]`);
  if(el) el.classList.toggle('sel', S.selected.has(id));
  const cnt=$('.batch-bar .cnt b'); if(cnt) cnt.textContent=S.selected.size;
}
function enterSelectMode(id){ S.selectMode=true; if(id)S.selected.add(id); render(); }
function exitSelectMode(){ S.selectMode=false; S.selected.clear(); render(); }
function batchBarHTML() {
  const n = S.selected.size;
  // 选中项全部已收藏时，收藏按钮变成「取消收藏」
  const selPhotos = [...S.selected].map(id => S.photos.find(x => x.id === id)).filter(Boolean);
  const allFav = selPhotos.length > 0 && selPhotos.every(p => p.favorite);
  return `<div class="batch-bar">
    <span class="cnt">已选 <b>${n}</b> 张</span>
    <span class="exit-sel" id="btnExitSel">取消</span><span class="sp"></span>
    <span class="exit-sel" id="btnSelectAll">全选</span>
    <button id="btnBatchFav">${allFav ? '♥ 取消收藏' : '♡ 收藏'}</button>
    <button id="btnBatchAlbum">加入相册</button>
    <button id="btnBatchTag">贴标签</button>
    <button id="btnBatchRename">重命名</button>
    <button id="btnBatchConvert">转换/压缩</button>
    <button id="btnBatchExport">导出</button>
    <button class="danger" id="btnBatchTrash">移入回收站</button>
  </div>`;
}
function bindBatchBar() {
  const on=(s,fn)=>{const e=$(s); if(e)e.onclick=fn;};
  on('#btnExitSel', exitSelectMode);
  on('#btnSelectAll', ()=>{ const ids=currentPhotos().map(p=>p.id); if(S.selected.size===ids.length)S.selected.clear(); else ids.forEach(id=>S.selected.add(id)); render(); });
  on('#btnBatchFav', async ()=>{
    const selPhotos = [...S.selected].map(id => S.photos.find(x => x.id === id)).filter(Boolean);
    const allFav = selPhotos.length > 0 && selPhotos.every(p => p.favorite);
    for (const p of selPhotos) { p.favorite = !allFav; await window.api.toggleFavorite(p.id, !allFav); }
    toast(allFav ? `已取消收藏 ${selPhotos.length} 张` : `已收藏 ${selPhotos.length} 张`);
    exitSelectMode();
  });
  on('#btnBatchAlbum', ()=>showAlbumPicker([...S.selected]));
  on('#btnBatchTag', ()=>showTagPicker([...S.selected]));
  on('#btnBatchRename', ()=>showRenameDialog([...S.selected]));
  on('#btnBatchConvert', ()=>showConvertDialog([...S.selected]));
  on('#btnBatchExport', async ()=>{
    const dest=await window.api.selectExportDir(); if(!dest)return;
    const items=[...S.selected].map(id=>S.photos.find(x=>x.id===id)).filter(Boolean);
    const n=await window.api.exportImages(items,dest); toast(`已导出 ${n} 张到目标文件夹`); exitSelectMode();
  });
  on('#btnBatchTrash', async ()=>{
    const items=[...S.selected].map(id=>S.photos.find(x=>x.id===id)).filter(Boolean);
    const res=await window.api.trashPhotos(items);
    if(res && res.busy){toast('正在处理索引，请稍后再试');return;}
    const moved=res.moved||[]; const movedSet=new Set(moved);
    let msg=`已移入回收站 ${moved.length} 张`;
    if(moved.length<items.length && res.failed && res.failed.length) msg+=`，${res.failed.length} 张失败（文件可能被占用）`;
    toast(msg);
    S.photos=S.photos.filter(p=>!movedSet.has(p.id)); await loadSideData(); exitSelectMode();
  });
}

/* ============ 人物相册（v1.9.3 人脸识别聚类） ============ */
function personName(per) { return per && per.name ? per.name : `人物 ${(per ? per.seq : 0) + 1}`; }
async function refreshPersons() {
  try { S.persons = (await window.api.faceList()).persons || []; } catch (e) {}
}
async function doFaceRun(force) {
  if (S.faceRunning) return;
  S.faceRunning = true; S.faceDone = 0; S.faceTotal = 0; S.faceFaces = 0;
  render();
  try {
    const res = await window.api.faceRun({ force });
    if (res && res.busy) { S.faceRunning = false; toast('已有识别任务在运行'); render(); }
  } catch (e) { S.faceRunning = false; toast('识别失败：' + (e && e.message || e)); render(); }
}
function bindFaceToolbar() {
  const run = $('#faceRun'), all = $('#faceRunAll'), stop = $('#faceStop'), recl = $('#faceRecl');
  if (run) run.onclick = () => doFaceRun(false);
  if (all) all.onclick = () => doFaceRun(true);
  if (stop) stop.onclick = async () => { await window.api.faceCancel(); toast('正在停止…'); };
  if (recl) recl.onclick = async () => {
    if (!(await askConfirm('重新聚类会按人脸特征重排全部人物，已命名的名字会尽量保留。\n继续？'))) return;
    toast('重聚类中…');
    const r = await window.api.faceRecluster();
    if (r && r.ok) {
      await refreshPersons();
      await reloadCatalog();
      toast(`重聚类完成：${r.persons} 个人物 · ${r.faces} 张脸`);
    }
  };
}
function renderPeople() {
  const pending = S.photos.filter(p => p.kind !== 'video' && !p.fd).length;
  const pct = S.faceTotal ? Math.min(100, Math.round(S.faceDone / S.faceTotal * 100)) : 0;
  const running = S.faceRunning;
  const withCovers = S.persons.filter(x => x.coverId && x.count > 0);
  let html = `<div class="cat-toolbar">
    <span class="pending">${S.persons.filter(x => x.count > 0 || x.name).length} 个人物 · 已识别 ${S.photos.filter(p => p.fd).length} 张${pending ? ` · <b>${pending}</b> 张待识别` : ''}</span>
    <span class="spacer"></span>
    ${running ? `<button id="faceStop">停止识别</button>`
      : `<button class="primary" id="faceRun">${pending ? '识别新人脸' : '增量识别'}</button>${pending ? '' : '<button id="faceRunAll">重新识别全部</button>'}`}
    ${!running && S.persons.length ? '<button id="faceRecl">重新聚类</button>' : ''}
    <div class="cat-progress${running ? ' on' : ''}"><i style="width:${pct}%"></i></div>
  </div>`;
  if (!withCovers.length) {
    html += `<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3.2 3.2 0 0 1 0 6"/><path d="M18 14.4c1.8.9 3 2.8 3 5.1"/></svg></div>
      <h3>还没有识别出人物</h3><p>点上方「识别新人脸」开始全库人脸识别（纯本地离线，照片不出电脑）。<br>识别完成后这里会出现人物卡片，点击即可浏览 TA 的照片。</p></div>`;
  } else {
    html += '<div class="people-grid">' + withCovers.map(per => {
      const cover = S.photos.find(p => p.id === per.coverId);
      return `<div class="person" data-pid="${per.pid}" title="${esc(personName(per))} · ${per.count} 张">
        <div class="av">${cover ? thumbHTML(cover) : ''}</div>
        <div class="nm">${esc(personName(per))}</div>
        <div class="ct">${per.count} 张</div>
      </div>`;
    }).join('') + '</div>';
    html += `<div class="stat-hint" style="margin:14px 4px">按人脸特征自动聚类，同名不一定同脸，可在详情页手动归组纠错；侧脸、远景、糊图可能漏检。</div>`;
  }
  content.innerHTML = html;
  bindFaceToolbar();
  $$('.person').forEach(el => el.onclick = () => { S.currentPerson = el.dataset.pid; S.keyword=''; $('#searchInput').value=''; render(); });
}
function catCounts() {
  const counts = Object.fromEntries(CATS.map(c => [c.key, 0]));
  let pending = 0;
  for (const p of S.photos) {
    counts[photoCat(p)]++;
    if ((p.catVer || 0) < 1) pending++;
  }
  return { counts, pending };
}
function bindCatToolbar() {
  const run = $('#catRun'), all = $('#catRunAll'), stop = $('#catStop');
  if (run) run.onclick = () => doClassify(false);
  if (all) all.onclick = () => doClassify(true);
  if (stop) stop.onclick = async () => { await window.api.classifyCancel(); toast('正在停止…'); };
  $$('[data-cat]').forEach(el => el.onclick = () => { S.currentCategory = el.dataset.cat; render(); });
}
async function doClassify(force) {
  if (S.classifyRunning) return;
  S.classifyRunning = true; S.classifyDone = 0; S.classifyTotal = 0;
  render();
  try {
    const res = await window.api.classifyRun({ force });
    if (res && res.busy) toast('已有识别任务在运行');
  } catch (e) { toast('识别失败：' + (e && e.message || e)); }
}
function renderCategory() {
  const { counts, pending } = catCounts();
  const pct = S.classifyTotal ? Math.min(100, Math.round(S.classifyDone / S.classifyTotal * 100)) : 0;
  const running = S.classifyRunning;
  let html = `<div class="cat-toolbar">
    <span class="pending">已归类 ${S.photos.length - pending} 张${pending ? ` · <b>${pending}</b> 张待识别` : ''}</span>
    <span class="spacer"></span>
    ${running
      ? `<button id="catStop">停止识别</button>`
      : `<button class="primary" id="catRun">${pending ? '一键识别' : '重新识别'}</button>${pending ? '<button id="catRunAll">重新识别全部</button>' : ''}`}
    <div class="cat-progress${running ? ' on' : ''}"><i style="width:${pct}%"></i></div>
  </div>`;
  if (!S.photos.length) {
    html += `<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/></svg></div><h3>还没有照片</h3><p>先选择照片文件夹并建立索引，再来做智能分类。</p></div>`;
  } else {
    html += '<div class="cat-grid">' + CATS.map(c => {
      const first = S.photos.find(p => photoCat(p) === c.key && !isVideo(p));
      const cover = first
        ? `<img src="${thumbSrc(first)}" loading="lazy" alt="">`
        : `<div class="cat-glyph" style="background:${c.color}">${c.glyph}</div>`;
      return `<div class="cat-card" data-cat="${c.key}">
        <div class="cat-cover">${cover}</div>
        <div class="cat-body"><div class="cn">${c.label}</div><div class="cd" title="${esc(c.desc)}">${esc(c.desc)}</div>
        <div class="cc">${counts[c.key] || 0} 张</div></div>
      </div>`;
    }).join('') + '</div>';
  }
  content.innerHTML = html;
  bindCatToolbar();
}

/* ============ 自定义相册 ============ */
function renderAlbums() {
  if (S.currentAlbumId) {
    const album=S.albums.find(a=>a.id===S.currentAlbumId);
    if(!album){S.currentAlbumId=null; return renderAlbums();}
    const items=S.photos.filter(p=>album.items.includes(p.id));
    let html=`<div class="sec-title"><h3>${esc(album.name)}</h3><span class="hint"><span id="backAlbums" style="cursor:pointer;color:var(--teal-d);font-weight:700">← 返回相册列表</span></span></div>`;
    if(!items.length)html+=`<div class="empty"><h3>相册为空</h3><p>浏览照片时多选，点「加入相册」即可添加。</p></div>`;
    else html+=`<div class="grid">${items.map(p=>thumbCard(p)).join('')}</div>`;
    content.innerHTML=html;
    $('#backAlbums').onclick=()=>{S.currentAlbumId=null;render();};
    bindBrowse(); return;
  }
  let html=`<div class="sec-title"><h3>我的相册</h3><span class="hint">${S.albums.length} 个 · <span id="newAlbum" style="cursor:pointer;color:var(--teal-d);font-weight:700">＋ 新建相册</span></span></div>`;
  if(!S.albums.length){
    html+=`<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></div><h3>还没有相册</h3><p>把照片归类到不同相册，方便管理和回忆。</p><button id="newAlbum2">新建相册</button></div>`;
  }else{
    html+=`<div class="album-grid">${S.albums.map(a=>{
      const items=S.photos.filter(p=>a.items.includes(p.id)); const cover=items[0];
      return `<div class="album-card" data-album="${a.id}"><div class="album-cover">${cover?thumbHTML(cover):''}<div class="gradient"></div><span class="cnt">${items.length} 张</span></div>
        <div class="album-meta"><h4>${esc(a.name)}</h4><p>点击打开 · <span class="album-rename" data-ren="${a.id}" style="color:var(--teal-d);cursor:pointer">重命名</span> · <span class="album-del" data-del="${a.id}" style="color:#E5484D;cursor:pointer">删除</span></p></div></div>`;
    }).join('')}</div>`;
  }
  content.innerHTML=html;
  const bindNew=(sel)=>{const el=$(sel); if(el)el.onclick=()=>showPrompt('新建相册',name=>{if(name)window.api.createAlbum(name).then(a=>{S.albums.push(a);render();toast('相册已创建');});});};
  bindNew('#newAlbum'); bindNew('#newAlbum2');
  $$('.album-card').forEach(el=>el.onclick=e=>{
    if(e.target.classList.contains('album-del')||e.target.classList.contains('album-rename'))return;
    S.currentAlbumId=el.dataset.album;render();
  });
  $$('.album-del').forEach(el=>el.onclick=async e=>{
    e.stopPropagation();
    if(await askConfirm('确定删除这个相册吗？\n（不会删除照片本身）')){await window.api.deleteAlbum(el.dataset.del);S.albums=await window.api.getAlbums();render();}
  });
  $$('.album-rename').forEach(el=>el.onclick=e=>{
    e.stopPropagation(); const a=S.albums.find(x=>x.id===el.dataset.ren);
    showPrompt('重命名相册',async name=>{if(name){await window.api.renameAlbum(a.id,name);S.albums=await window.api.getAlbums();render();}});
  });
}

/* ============ 智能去重 ============ */
function dupGroupHTML(kind, gi, members) {
  // kind: 'dup'（完全相同）| 'sim'（相似）；交互统一：单击标记、双击看大图
  const label = kind === 'dup' ? `第 ${gi + 1} 组 · ${members.length} 张相同照片` : `第 ${gi + 1} 组 · ${members.length} 张相似照片`;
  let html = `<div class="dup-group"><h4>${label} <span class="pill">点击照片标记要清理的</span></h4><div class="dup-row">`;
  members.forEach(p => {
    const marked = S.dupMarked.has(p.id);
    // 视频与其他条目统一卡片风格（▶ 角标），信息行分辨率拿不到显示「视频」
    const dims = isVideo(p) ? (p.width && p.height ? `${p.width}×${p.height}` : '视频') : `${p.width}×${p.height}`;
    html += `<div class="dup-item ${marked ? 'marked' : ''}" data-g="${gi}" data-gk="${kind}" data-p="${p.id}" title="单击标记要清理 · 双击查看大图">${thumbHTML(p)}${isVideo(p)?videoBadges(p):''}<div class="mark">${marked ? '✕' : '○'}</div><div class="info">${dims} · ${fmtSize(p.size)} · ${esc(lastDirName(p.path))} · ${fmtDate(p.date)}</div></div>`;
  });
  html += '</div></div>';
  return html;
}

function renderDedup() {
  const dupRemovable = S.dupGroups.reduce((n, g) => n + g.length - 1, 0);
  const simRemovable = S.simGroups.reduce((n, g) => n + g.length - 1, 0);

  let html = `<div class="dup-stat"><div class="stat-card"><div class="n">${S.dupGroups.length}</div><div class="l">组完全相同</div></div><div class="stat-card"><div class="n">${S.simGroups.length}</div><div class="l">组相似照片</div></div><div class="stat-card"><div class="n">${dupRemovable + simRemovable}</div><div class="l">张可清理</div></div></div>`;

  /* ---- 上半：完全相同 ---- */
  html += `<div class="sec-title"><h3>完全相同</h3><span class="hint">按文件内容哈希比对 · ${S.dupGroups.length} 组</span></div>`;
  if (!S.dupGroups.length) {
    html += `<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M20 6L9 17l-5-5"/></svg></div><h3>没有发现重复照片</h3><p>已按文件内容哈希比对，当前文件夹里没有完全相同的照片。</p></div>`;
  } else {
    S.dupGroups.forEach((g, gi) => { html += dupGroupHTML('dup', gi, g); });
  }

  /* ---- 下半：相似照片 ---- */
  html += `<div class="sec-title"><h3>相似照片</h3><span class="hint">按画面内容感知哈希比对 · ${S.simGroups.length} 组</span></div>`;
  if (!S.simScanned) {
    html += `<div class="sim-guide"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-6-6-9 9"/></svg></div>
      <h3>识别相似照片</h3><p>按画面内容比对，找出构图雷同的连拍、修图副本等相似照片。<br>首次扫描需解码每张照片，较慢；之后再扫描只补算新增照片，几秒即可完成。扫描过程可随时取消。</p>
      ${S.simScanning ? '<button id="btnSimCancel">取消扫描</button>' : '<button id="btnSimScan">扫描相似照片</button>'}</div>`;
  } else if (!S.simGroups.length) {
    html += `<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M20 6L9 17l-5-5"/></svg></div><h3>没有发现相似照片</h3><p>画面内容比对完成，当前照片里没有明显相似的一组。</p>
      <button id="btnRescanSim">重新扫描</button></div>`;
  } else {
    S.simGroups.forEach((g, gi) => {
      const members = g.map(photoById).filter(Boolean);
      if (members.length >= 2) html += dupGroupHTML('sim', gi, members);
    });
  }

  /* ---- 底部操作条：两个区块共用 ---- */
  if (S.dupGroups.length || S.simGroups.length) {
    html += `<div class="batch-bar"><span class="cnt" id="dupCnt"></span><span class="sp"></span><button id="btnMarkAll">一键选择</button><button id="btnMarkNone">清空选择</button><button class="primary" id="btnCleanMarked" ${S.dupMarked.size ? '' : 'disabled'}>清理所选</button></div>`;
  }
  content.innerHTML = html;
  updateDupBar();
  bindVideoThumbs();   // renderDedup 也会被相似扫描事件直接调用，绕过 render()，这里补观察

  /* ---- 事件 ---- */
  const bs = $('#btnSimScan'); if (bs) bs.onclick = startSimScan;
  const bsx = $('#btnSimCancel'); if (bsx) bsx.onclick = () => { window.api.similarityCancel(); toast('正在取消…'); };
  const rs = $('#btnRescanSim'); if (rs) rs.onclick = startSimScan;
  const bc = $('#btnCleanMarked'); if (bc) bc.onclick = cleanMarked;
  const bma = $('#btnMarkAll'); if (bma) bma.onclick = markAllDup;
  const bmn = $('#btnMarkNone'); if (bmn) bmn.onclick = () => { S.dupMarked.clear(); refreshDupMarks(); };
  bindDupItems();
}

/* ---- 一键选择：每组自动保留一张最优，其余标记待清理 ---- */
function dupKeepOf(members) {
  let best = members[0];
  for (const p of members) {
    if ((p.width * p.height > best.width * best.height)
      || (p.width * p.height === best.width * best.height && p.date > best.date)
      || (p.width * p.height === best.width * best.height && p.date === best.date && p.size > best.size)) best = p;
  }
  return best;
}
function markAllDup() {
  let n = 0;
  S.dupGroups.forEach(g => {
    const members = g.filter(Boolean);
    if (members.length < 2) return;
    const keep = dupKeepOf(members);
    members.forEach(p => { if (p.id !== keep.id) { if (!S.dupMarked.has(p.id)) n++; S.dupMarked.add(p.id); } });
  });
  S.simGroups.forEach(g => {
    const members = g.map(photoById).filter(Boolean);
    if (members.length < 2) return;
    const keep = dupKeepOf(members);
    members.forEach(p => { if (p.id !== keep.id) { if (!S.dupMarked.has(p.id)) n++; S.dupMarked.add(p.id); } });
  });
  refreshDupMarks();
  toast(n ? `已标记 ${n} 张（每组保留一张最优）` : '没有需要清理的重复项');
}

/* ---- 去重页点选：单击切标记（延时防误触双击），双击开查看器 ---- */
let _dupClickTimer = null;
function bindDupItems() {
  $$('.dup-item').forEach(el => {
    const id = el.dataset.p;
    el.onclick = () => {
      clearTimeout(_dupClickTimer);
      _dupClickTimer = setTimeout(() => toggleDupMark(id), 180);
    };
    el.ondblclick = (e) => {
      e.stopPropagation();
      clearTimeout(_dupClickTimer);
      const gi = +el.dataset.g;
      const list = el.dataset.gk === 'sim'
        ? (S.simGroups[gi] || []).map(photoById).filter(Boolean)
        : (S.dupGroups[gi] || []);
      openViewer(id, list);
    };
  });
}

function toggleDupMark(id) {
  if (S.dupMarked.has(id)) S.dupMarked.delete(id); else S.dupMarked.add(id);
  // 就地更新卡片标记态，避免整页重绘闪烁
  const el = content.querySelector(`.dup-item[data-p="${id}"]`);
  if (el) {
    el.classList.toggle('marked', S.dupMarked.has(id));
    const badge = el.querySelector('.mark');
    if (badge) badge.textContent = S.dupMarked.has(id) ? '✕' : '○';
  }
  updateDupBar();
}

/* 批量标记/清空后统一刷新所有卡片标记态与底部统计 */
function refreshDupMarks() {
  content.querySelectorAll('.dup-item').forEach(el => {
    const on = S.dupMarked.has(el.dataset.p);
    el.classList.toggle('marked', on);
    const badge = el.querySelector('.mark');
    if (badge) badge.textContent = on ? '✕' : '○';
  });
  updateDupBar();
}

function updateDupBar() {
  const cnt = $('#dupCnt'), btn = $('#btnCleanMarked');
  if (!cnt) return;
  const n = S.dupMarked.size;
  if (!n) {
    cnt.textContent = '点击照片标记要清理的重复项';
  } else {
    let bytes = 0;
    for (const id of S.dupMarked) { const p = photoById(id); if (p) bytes += p.size; }
    cnt.innerHTML = `已选 <b>${n}</b> 张 · 预计释放 ${fmtSize(bytes)}`;
  }
  if (btn) btn.disabled = !n;
}

/* ---- 清理所选：完全相同的组先全文件校验，有差异的组自动剔除 ---- */
async function cleanMarked() {
  const items = [...S.dupMarked].map(photoById).filter(Boolean);
  if (!items.length) return;
  const bytes = items.reduce((n, p) => n + p.size, 0);
  if (!(await askConfirm(`将把 ${items.length} 张照片移入回收站（可恢复）。\n预计释放空间 ${fmtSize(bytes)}。确定吗？`, '开始校验并清理'))) return;
  const btn = $('#btnCleanMarked');
  if (btn) { btn.disabled = true; btn.textContent = '校验中…'; }

  // 只校验被标记照片所在的完全相同组
  const verifyGroups = [];
  for (const g of S.dupGroups) {
    if (g.some(p => S.dupMarked.has(p.id))) verifyGroups.push(g.map(p => p.id));
  }
  let diffIds = new Set();
  let diffMsg = '';
  if (verifyGroups.length) {
    const vr = await window.api.verifyGroups(verifyGroups);
    if (!vr || vr.busy) {
      if (btn) { btn.disabled = false; btn.textContent = '清理所选'; }
      toast('正在处理，请稍候'); return;
    }
    const fmap = vr.map || {};
    for (const ids of verifyGroups) {
      const hs = ids.map(id => fmap[id]);
      if (hs.some(h => !h) || hs.some(h => h !== hs[0])) ids.forEach(id => diffIds.add(id));   // 全文件哈希有差异：该组不清理
    }
    if (diffIds.size) {
      const n = items.filter(p => diffIds.has(p.id)).length;
      if (n) diffMsg = `${n} 张内容实际有差异，已跳过`;
    }
  }
  const finalRemove = items.filter(p => !diffIds.has(p.id));
  if (btn) { btn.disabled = false; btn.textContent = '清理所选'; }
  if (!finalRemove.length) { toast(diffMsg ? diffMsg + '，未清理任何照片' : '校验未通过，未清理任何照片'); return; }

  const res = await window.api.trashPhotos(finalRemove);
  if (res && res.busy) { toast('正在处理索引，请稍后再试'); return; }
  const moved = res.moved || []; const rmIds = new Set(moved);
  const freed = finalRemove.filter(p => rmIds.has(p.id)).reduce((n, p) => n + p.size, 0);
  S.photos = S.photos.filter(p => !rmIds.has(p.id));
  for (const id of moved) S.dupMarked.delete(id);
  await loadSideData(); computeDupGroups();
  toast(`已清理 ${moved.length} 张 · 释放 ${fmtSize(freed)}${diffMsg ? ' · ' + diffMsg : ''}${res.failed && res.failed.length ? ` · ${res.failed.length} 张失败` : ''}`);
  render();
}

/* ---- 相似扫描入口：主进程对已有 ph 的直接复用，增量很快 ---- */
async function startSimScan() {
  if (S.simScanning || S.scanBusy) { toast('正在处理，请稍候'); return; }
  S.simScanning = true;
  if (S.page === 'dedup') renderDedup();
  updateSimUI({ done: 0, total: 0 });
  try {
    const res = await window.api.similarityScan();
    if (res && res.busy) { S.simScanning = false; hideScanUI(); toast('正在处理，请稍候'); if (S.page === 'dedup') renderDedup(); }
    // 正常结束由 sim:done 事件统一处理
  } catch (e) {
    S.simScanning = false; hideScanUI();
    toast('相似照片扫描失败：' + (e && e.message || e));
    if (S.page === 'dedup') renderDedup();
  }
}

/* ============ 回收站 ============ */
/* 回收站恢复进行中：串行处理，防连点并发（按钮 disabled + 页级标记双保险） */
let _trashRestoring = false;
/* v1.9.0 回收站多选（独立于浏览页的 S.selected） */
let _trashSel = new Set();
function renderTrash() {
  // 按删除时间倒序：最新删的排最前
  const list = S.trashed.slice().sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
  _trashSel = new Set([..._trashSel].filter(id => list.some(t => t.id === id)));
  const nSel = _trashSel.size;
  let html = `<div class="trash-toolbar">
    <h3>回收站</h3><span class="hint">${list.length} 项${nSel ? ` · 已选 ${nSel}` : ''}</span><span class="sp"></span>
    ${list.length ? `<span class="trash-op" id="trashSelAll">${nSel === list.length ? '取消全选' : '全选'}</span>
      ${nSel ? `<span class="trash-op ok" id="trashRestoreSel">恢复所选</span><span class="trash-op danger" id="trashDelSel">彻底删除所选</span>` : ''}
      <span class="trash-op ok" id="trashRestoreAll">全部恢复</span>
      <span class="trash-op danger" id="emptyTrash">清空</span>` : ''}
  </div>`;
  if (!list.length) {
    _trashSel.clear();
    content.innerHTML = html + `<div class="empty"><div class="ill"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/></svg></div><h3>回收站是空的</h3></div>`;
    return;
  }
  html += list.map(t => `<div class="trash-item ${_trashSel.has(t.id) ? 'sel' : ''}" data-tid="${t.id}">
    <div class="tcheck">✓</div>
    ${isVideo(t) ? `<video class="vthumb" data-vsrc="${fileUrl(t.trashedPath || t.path)}" preload="metadata" muted playsinline></video>` : `<img src="${thumbSrc(t)}" loading="lazy" alt="">`}
    <div class="meta"><h4>${esc(t.name)}</h4><p>删除于 ${fmtDateFull(t.trashedAt)}</p></div>
    <button data-restore="${t.id}">恢复</button><button class="del" data-delForever="${t.id}">彻底删除</button>
  </div>`).join('');
  content.innerHTML = html;
  bindVideoThumbs();
  const restoreByIds = async (ids) => {
    if (_trashRestoring) { toast('正在恢复，请稍候'); return; }
    _trashRestoring = true;
    try {
      const res = await window.api.restorePhotos(ids);
      if (res && res.busy) { toast('正在处理索引，请稍后再试'); return; }
      const ok = (res.restored || []).length, fail = (res.failed || []).length;
      toast(`已恢复 ${ok} 张${fail ? `，${fail} 张失败（原文件夹可能已改变）` : ''}`);
      _trashSel.clear();
      await reloadCatalog(); await loadSideData(); render();
    } catch (e) { toast('恢复失败，原文件夹可能已改变'); }
    finally { _trashRestoring = false; }
  };
  $('#trashSelAll').onclick = () => { if (_trashSel.size === list.length) _trashSel.clear(); else list.forEach(t => _trashSel.add(t.id)); render(); };
  const rs = $('#trashRestoreSel'); if (rs) rs.onclick = () => restoreByIds([..._trashSel]);
  const ra = $('#trashRestoreAll'); if (ra) ra.onclick = () => restoreByIds(list.map(t => t.id));
  const ds = $('#trashDelSel'); if (ds) ds.onclick = async () => {
    if (!(await askConfirm(`彻底删除所选 ${_trashSel.size} 项？\n此操作不可恢复。`, '彻底删除'))) return;
    const res = await window.api.deleteForeverMany([..._trashSel]);
    toast(`已彻底删除 ${(res.done || []).length} 项`);
    _trashSel.clear();
    await loadSideData(); render();
  };
  $('#emptyTrash').onclick = async () => { if (!(await askConfirm('确定清空回收站吗？\n此操作不可恢复。'))) return; await window.api.emptyTrash(); S.trashed = []; _trashSel.clear(); render(); toast('回收站已清空'); };
  // 点击条目切换选中（按钮区域除外）
  $$('.trash-item').forEach(el => el.onclick = (e) => {
    if (e.target.closest('button')) return;
    const id = el.dataset.tid;
    if (_trashSel.has(id)) _trashSel.delete(id); else _trashSel.add(id);
    el.classList.toggle('sel', _trashSel.has(id));
    // 就地更新工具条
    render();
  });
  $$('[data-restore]').forEach(el => el.onclick = async () => {
    if (_trashRestoring) { toast('正在恢复，请稍候'); return; }
    _trashRestoring = true;
    el.disabled = true; el.textContent = '恢复中…';
    try {
      const res = await window.api.restorePhoto(el.dataset.restore);
      if (res && res.busy) { toast('正在处理索引，请稍后再试'); return; }
      if (res === true) { toast('已恢复'); await loadSideData(); await reloadCatalog(); }
      else toast('恢复失败，原文件夹可能已改变');
    } catch (e) {
      toast('恢复失败，原文件夹可能已改变');
    } finally {
      _trashRestoring = false;
      if (el.isConnected) { el.disabled = false; el.textContent = '恢复'; }
    }
  });
  $$('[data-delForever]').forEach(el => el.onclick = async () => { if (!(await askConfirm('彻底删除后不可恢复，确定吗？'))) return; await window.api.deleteForever(el.dataset.delForever); S.trashed = await window.api.getTrashed(); _trashSel.delete(el.dataset.delForever); render(); toast('已彻底删除'); });
}

/* ============ 标签页 ============ */
const TAG_COLORS = ['#0FB89A','#E5484D','#F5A623','#4C7CF3','#9B51E0','#EB5AAF','#00A6C4','#7CB342'];
function renderTags() {
  let chips = S.tags.map(t=>{
    const cnt=S.photos.filter(p=>(p.tags||[]).includes(t.id)).length;
    return `<div class="tag-chip ${S.currentTag===t.id?'on':''}" data-tag="${t.id}" style="background:${t.color}22;color:${t.color}">
      <span class="dot" style="background:${t.color}"></span>${esc(t.name)} <span style="opacity:.65">${cnt}</span>
      <span class="x" data-deltag="${t.id}" title="删除标签">✕</span></div>`;
  }).join('');
  let html=`<div class="tag-toolbar">${chips}<button class="tag-add" id="addTag">＋ 新建标签</button>
    ${S.currentTag?`<button class="tag-add" id="clearTag" style="border-style:solid">显示全部</button>`:''}</div>`;
  if (S.currentTag) { html += `<div class="sec-title"><h3>${esc(tagById(S.currentTag)?.name||'')} 中的照片</h3><span class="hint">${currentPhotos().length} 张</span></div>`; }
  else html += `<div class="sec-title"><h3>所有标签</h3><span class="hint">点击标签查看照片 · 浏览时可右键多选贴标签</span></div>`;
  content.innerHTML=html;
  if (S.currentTag) {
    const list=currentPhotos();
    if(list.length) content.innerHTML += `<div class="grid">${list.map(p=>thumbCard(p)).join('')}</div>`;
    else content.innerHTML += `<div class="empty"><h3>这个标签下还没有照片</h3><p>浏览照片时右键多选，选择「贴标签」即可归类。</p></div>`;
    bindBrowse();
  }
  $('#addTag').onclick=()=>showTagCreate();
  const ct=$('#clearTag'); if(ct)ct.onclick=()=>{S.currentTag=null;render();};
  $$('.tag-chip').forEach(el=>el.onclick=e=>{
    if(e.target.dataset.deltag)return;
    S.currentTag=(S.currentTag===el.dataset.tag)?null:el.dataset.tag; S.page='tags'; render();
  });
  $$('[data-deltag]').forEach(el=>el.onclick=async e=>{
    e.stopPropagation(); if(!(await askConfirm('删除这个标签？\n（不会删除照片）')))return;
    await window.api.deleteTag(el.dataset.deltag);
    if(S.currentTag===el.dataset.deltag)S.currentTag=null;
    await loadSideData(); render(); toast('标签已删除');
  });
}
function showTagCreate() {
  const mask=$('#modalMask'), modal=mask.querySelector('.modal');
  modal.innerHTML=`<h3>新建标签</h3><input type="text" id="tagName" placeholder="输入标签名称" maxlength="12">
    <div class="color-row">${TAG_COLORS.map((c,i)=>`<div class="color-opt ${i===0?'on':''}" data-color="${c}" style="background:${c}"></div>`).join('')}</div>
    <div class="acts"><button id="tagCancel">取消</button><button class="ok" id="tagOk">创建</button></div>`;
  mask.classList.add('on'); $('#tagName').focus();
  let color=TAG_COLORS[0];
  modal.querySelectorAll('.color-opt').forEach(o=>o.onclick=()=>{modal.querySelectorAll('.color-opt').forEach(x=>x.classList.remove('on'));o.classList.add('on');color=o.dataset.color;});
  $('#tagCancel').onclick=()=>mask.classList.remove('on');
  const ok=async()=>{const v=$('#tagName').value.trim(); if(!v){toast('请输入标签名称');return;} await window.api.createTag(v,color); mask.classList.remove('on'); await loadSideData(); render(); toast('标签已创建');};
  $('#tagOk').onclick=ok; $('#tagName').onkeydown=e=>{if(e.key==='Enter')ok();};
}
function showTagPicker(ids) {
  const mask=$('#modalMask'), modal=mask.querySelector('.modal');
  if(!S.tags.length){modal.innerHTML=`<h3>还没有标签</h3><p style="color:var(--sub);font-size:12.5px;line-height:1.7">请先到「标签管理」新建几个标签，再回来给照片贴标签。</p><div class="acts"><button id="pickCancel">知道了</button></div>`;mask.classList.add('on');$('#pickCancel').onclick=()=>mask.classList.remove('on');return;}
  modal.innerHTML=`<h3>贴标签（${ids.length} 张）</h3><div style="display:flex;flex-wrap:wrap;gap:9px;margin-top:4px">
    ${S.tags.map(t=>`<div class="tag-chip" data-t="${t.id}" style="background:${t.color}22;color:${t.color}"><span class="dot" style="background:${t.color}"></span>${esc(t.name)}</div>`).join('')}
    </div><div class="acts"><button id="pickCancel">完成</button></div>`;
  mask.classList.add('on'); $('#pickCancel').onclick=()=>{mask.classList.remove('on');exitSelectMode();};
  modal.querySelectorAll('[data-t]').forEach(el=>el.onclick=async()=>{
    for(const id of ids) await window.api.togglePhotoTag(id, el.dataset.t);
    await loadSideData(); toast('标签已更新'); render();
  });
}

/* ============ 统计面板 ============ */
function renderStats() {
  const total=S.photos.length;
  const totalSize=S.photos.reduce((n,p)=>n+p.size,0);
  const favs=S.photos.filter(p=>p.favorite).length;
  const vids=S.photos.filter(p=>isVideo(p)).length;
  const totalDays=new Set(S.photos.map(p=>fmtDate(p.date))).size;
  const byExt={}; for(const p of S.photos){const e=(p.ext||'jpg').toUpperCase();byExt[e]=(byExt[e]||0)+1;}
  const extArr=Object.entries(byExt).sort((a,b)=>b[1]-a[1]);
  const maxExt=Math.max(1,...extArr.map(x=>x[1]));
  const byYear={}; for(const p of S.photos){const y=new Date(p.date).getFullYear(); byYear[y]=(byYear[y]||0)+1;}
  const yearArr=Object.entries(byYear).sort((a,b)=>a[0]-b[0]).slice(-8);
  const maxYear=Math.max(1,...yearArr.map(x=>x[1]));
  const byMonth={}; for(const p of S.photos){const d=new Date(p.date); const k=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; byMonth[k]=(byMonth[k]||0)+1;}
  const monthKeys=Object.keys(byMonth).sort().slice(-24);
  const maxMonth=Math.max(1,...monthKeys.map(k=>byMonth[k]));

  /* v1.9.1：日期来源 / 文件夹占用 / 重复可释放空间 */
  const SRC_LABEL = { exif:'EXIF 拍摄时间', filename:'文件名识别', media:'视频元数据', fs:'文件系统时间' };
  const bySrc = { exif:0, filename:0, media:0, fs:0 };
  for (const p of S.photos) { const k = bySrc[p.dateSrc] === undefined ? 'fs' : p.dateSrc; bySrc[k]++; }
  const srcArr = Object.entries(bySrc).sort((a,b)=>b[1]-a[1]);
  const maxSrc = Math.max(1, ...srcArr.map(x=>x[1]));
  const realDate = bySrc.exif + bySrc.filename + bySrc.media;
  const realPct = total ? Math.round(realDate / total * 100) : 0;

  const byRoot = new Map();
  for (const p of S.photos) {
    const r = p.root || String(p.path || '').substring(0, Math.max(String(p.path).lastIndexOf('\\'), String(p.path).lastIndexOf('/')));
    if (!byRoot.has(r)) byRoot.set(r, { n:0, size:0 });
    const o = byRoot.get(r); o.n++; o.size += p.size || 0;
  }
  const rootArr = [...byRoot.entries()].sort((a,b)=>b[1].size-a[1].size).slice(0,8);
  const maxRootSize = Math.max(1, ...rootArr.map(x=>x[1].size));
  const dupGroups = S.dupGroups.length;
  const dupRedundant = S.dupGroups.reduce((n,g)=>n+Math.max(0,g.length-1),0);
  const dupBytes = S.dupGroups.reduce((n,g)=>{
    const sorted=g.slice().sort((a,b)=>(b.size||0)-(a.size||0));
    return n + sorted.slice(1).reduce((s,p)=>s+(p.size||0),0);
  },0);
  const simGroups = S.simGroups.length;
  const trashSize = S.trashed.reduce((n,t)=>n+(t.size||0),0);
  /* v1.9.2：分类分布 */
  const { counts: catCnt, pending: catPending } = catCounts();
  const catArr = CATS.map(c => [c.label, catCnt[c.key] || 0, c.color]).sort((a, b) => b[1] - a[1]);
  const maxCat = Math.max(1, ...catArr.map(x => x[1]));
  /* v1.9.3：人物 */
  const faceTotalN = S.photos.reduce((n, p) => n + (p.faces ? p.faces.length : 0), 0);
  const perArr = S.persons.filter(x => x.count > 0).sort((a, b) => b.count - a.count).slice(0, 8)
    .map(x => [personName(x), x.count]);
  const maxPer = Math.max(1, ...perArr.map(x => x[1]));

  let html=`<div class="stats-wrap">
    <div class="stat-hero">
      <div class="stat-box"><div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-6-6-9 9"/></svg></div><div class="num">${total}</div><div class="lab">照片总数</div></div>
      <div class="stat-box"><div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 7h16v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 7l3-3h10l3 3"/></svg></div><div class="num">${fmtSize(totalSize)}</div><div class="lab">占用空间</div></div>
      <div class="stat-box"><div class="ic">${ico.heart}</div><div class="num">${favs}</div><div class="lab">收藏照片</div></div>
      <div class="stat-box"><div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg></div><div class="num">${totalDays}</div><div class="lab">记录天数</div></div>
      <div class="stat-box"><div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.5l5 2.5-5 2.5z" fill="currentColor" stroke="none"/></svg></div><div class="num">${vids}</div><div class="lab">视频</div></div>
    </div>
    <div class="stat-split">
      <div class="stat-panel"><h4>🧭 拍摄日期来源 <span style="font-size:11px;color:var(--sub);font-weight:600">真实日期覆盖 ${realPct}%</span></h4>
        ${srcArr.map(([k,n])=>`<div class="bar-row"><div class="bl">${SRC_LABEL[k]||k}</div><div class="bt"><div class="bf" style="width:${n/maxSrc*100}%"></div></div><div class="bv">${n} 张 · ${total?Math.round(n/total*100):0}%</div></div>`).join('')}
        <div class="stat-hint">EXIF / 文件名 / 视频元数据计入真实拍摄日期，文件系统时间只作兜底。</div>
      </div>
      <div class="stat-panel"><h4>📂 来源文件夹占用（前 8）</h4>
        ${rootArr.map(([r,o])=>`<div class="bar-row"><div class="bl" title="${esc(r)}">${esc(lastDirName(r))}</div><div class="bt"><div class="bf" style="width:${o.size/maxRootSize*100}%"></div></div><div class="bv">${fmtSize(o.size)} · ${o.n} 张</div></div>`).join('')||'<p style="color:var(--sub);font-size:12px">暂无数据</p>'}
      </div>
    </div>
    <div class="stat-panel"><h4>◈ 智能分类分布 <span style="font-size:11px;color:var(--sub);font-weight:600">${catPending ? `${catPending} 张待识别` : '已全部识别'}</span></h4>
      ${catArr.map(([label, n, color]) => `<div class="bar-row"><div class="bl">${label}</div><div class="bt"><div class="bf" style="width:${n / maxCat * 100}%;background:${color}"></div></div><div class="bv">${n} 张 · ${total ? Math.round(n / total * 100) : 0}%</div></div>`).join('')}
      <div class="stat-hint">识别基于文件名/文件夹关键词与画面颜色特征，纯本地离线完成；详情页可手动改分类。</div>
    </div>
    <div class="stat-panel"><h4>👥 人物（人脸识别） <span style="font-size:11px;color:var(--sub);font-weight:600">${faceTotalN ? `${S.persons.length} 个人物 · ${faceTotalN} 张脸` : '尚未识别'}</span></h4>
      ${perArr.map(([name, n]) => `<div class="bar-row"><div class="bl">${esc(name)}</div><div class="bt"><div class="bf" style="width:${n / maxPer * 100}%;background:#e879a6"></div></div><div class="bv">${n} 张</div></div>`).join('') || '<p style="color:var(--sub);font-size:12px">还没识别人脸，去「人物相册」开始识别</p>'}
      <div class="stat-hint">按人脸特征自动聚类，照片全部在本机处理。</div>
    </div>
    <div class="stat-panel"><h4>🧹 整理空间</h4>
      <div class="stat-summary">
        <div class="mini"><div class="n">${dupGroups}</div><div class="l">组完全相同</div></div>
        <div class="mini"><div class="n">${dupRedundant}</div><div class="l">张重复可清理</div></div>
        <div class="mini"><div class="n">${fmtSize(dupBytes)}</div><div class="l">重复占用空间</div></div>
      </div>
      <div class="stat-hint">另有 ${simGroups} 组相似照片待确认；回收站 ${S.trashed.length} 项，占用 ${fmtSize(trashSize)}。清理重复项前仍会逐字节校验，防止误删。</div>
    </div>
    <div class="stat-panel"><h4>📁 格式分布</h4>${extArr.map(([e,n])=>`<div class="bar-row"><div class="bl">${e}</div><div class="bt"><div class="bf" style="width:${n/maxExt*100}%"></div></div><div class="bv">${n} 张</div></div>`).join('')||'<p style="color:var(--sub);font-size:12px">暂无数据</p>'}</div>
    <div class="stat-panel"><h4>📅 年份分布</h4>${yearArr.map(([y,n])=>`<div class="bar-row"><div class="bl">${y}</div><div class="bt"><div class="bf" style="width:${n/maxYear*100}%"></div></div><div class="bv">${n} 张</div></div>`).join('')||'<p style="color:var(--sub);font-size:12px">暂无数据</p>'}</div>
    <div class="stat-panel"><h4>🗓 月度热力（近 24 个月）</h4><div class="heat-grid">${monthKeys.map(k=>{const n=byMonth[k];const a=0.12+0.88*(n/maxMonth);return `<div class="heat-cell" style="background:rgba(15,184,154,${a.toFixed(2)});color:${a>0.5?'#fff':'var(--sub)'}" title="${k}：${n} 张">${n}</div>`;}).join('')||'<p style="color:var(--sub);font-size:12px">暂无数据</p>'}</div></div>
  </div>`;
  content.innerHTML=html;
}

/* ============ 设置页 ============ */
/* ============ 移除照片来源文件夹（设置页与快捷浮层共用） ============ */
async function removeFolderEntry(f) {
  if(!(await askConfirm(`移除这个文件夹？\n只从索引里去掉，磁盘上的照片不会被删除。`))) return false;
  const res=await window.api.catalogRemoveFolder(f);
  if(res && res.busy){toast('正在处理索引，请稍后再试');return false;}
  if(res && res.ok){
    S.folders=res.folders||[]; S.photos=res.photos||[]; S.indexedAt=res.indexedAt||S.indexedAt;
    for(const p of S.photos) p.tags=S.photoTags[p.id]||[];
    updateFolderLabel(); computeDupGroups(); updateBadges(); render();
    toast(`已移除，索引少 ${res.removed} 张（磁盘文件未改动）`);
    return true;
  }
  return false;
}

/* ============ 快捷浮层：照片来源文件夹管理（侧栏 #folderPath 点出） ============ */
function toggleFolderPopover() {
  const old = $('#folderPop');
  if (old) { closeFolderPopover(old); return; }
  const pop = document.createElement('div');
  pop.id = 'folderPop';
  pop.innerHTML = `
    <div class="fp-head"><h4>照片来源文件夹</h4><button class="fp-close" title="关闭">✕</button></div>
    <div class="fp-list"></div>
    <button class="fp-add" id="fpAdd">＋ 添加文件夹</button>`;
  document.body.appendChild(pop);
  // 定位：贴着侧栏的 #folderPath，向上展开
  const fp = $('#folderPath');
  const r = fp ? fp.getBoundingClientRect() : { left: 20, top: window.innerHeight - 240 };
  pop.style.left = Math.max(12, r.left) + 'px';
  pop.style.bottom = Math.max(12, window.innerHeight - r.top + 8) + 'px';
  const renderList = () => {
    const list = pop.querySelector('.fp-list');
    list.innerHTML = S.folders.map(f =>
      `<div class="fp-item"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="var(--teal)"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span class="fp" title="${esc(f)}">${esc(lastDirName(f))}</span><span class="fx" data-fprm="${esc(f)}">移除</span></div>`
    ).join('') || '<div class="fp-item fp-empty">尚未添加文件夹</div>';
    list.querySelectorAll('[data-fprm]').forEach(el => el.onclick = async () => {
      if (await removeFolderEntry(el.dataset.fprm)) renderList();
    });
  };
  renderList();
  $('#fpAdd').onclick = async () => { closeFolderPopover(pop); pickFolder(); };
  pop.querySelector('.fp-close').onclick = () => closeFolderPopover(pop);
  // 点浮层外部关闭（延迟绑定，避免触发它的这次点击立即关闭）
  const onDocDown = (e) => {
    const fp = $('#folderPath');
    if (!pop.contains(e.target) && !(fp && fp.contains(e.target))) closeFolderPopover(pop);
  };
  pop._onDocDown = onDocDown;
  setTimeout(() => document.addEventListener('mousedown', onDocDown), 0);
}
function closeFolderPopover(pop) {
  const el = pop || $('#folderPop');
  if (!el) return;
  if (el._onDocDown) document.removeEventListener('mousedown', el._onDocDown);
  el.remove();
}

function renderSettings() {
  const dark=S.settings.theme==='dark';
  const indexed = S.indexedAt ? fmtDateFull(S.indexedAt) : '尚未建立';
  let html=`<div class="settings-wrap">
    <div class="set-group">
      <div class="set-row"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></div><div class="st"><h4>深色主题</h4><p>夜间浏览更护眼</p></div><label class="switch"><input type="checkbox" id="setTheme" ${dark?'checked':''}><span class="track"><span class="thumb-sw"></span></span></label></div>
      <div class="set-row"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></div><div class="st"><h4>幻灯片间隔</h4><p>自动播放时每张停留时间</p></div><select id="setPlay">${[2,3,5,8].map(s=>`<option value="${s}" ${S.settings.autoPlaySec==s?'selected':''}>${s} 秒</option>`).join('')}</select></div>
    </div>
    <div class="set-group">
      <div class="set-row"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 6h16M4 12h10M4 18h7"/></svg></div><div class="st"><h4>索引状态</h4><p>${S.photos.length.toLocaleString()} 张照片 · 上次更新 ${indexed}</p></div><span class="idx-badge ${S.scanBusy?'busy':''}">${S.scanBusy?'处理中':'已就绪'}</span></div>
      <div class="set-row"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg></div><div class="st"><h4>增量同步</h4><p>先比修改时间和文件大小，没变的照片一张都不读</p></div><button class="set-btn" id="setSync">立即同步</button></div>
      <div class="set-row" style="border-bottom:none"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 4v6h6"/><path d="M20 20v-6h-6"/><path d="M20 9A8 8 0 0 0 6.3 5.7L4 8"/><path d="M4 15a8 8 0 0 0 13.7 3.3L20 16"/></svg></div><div class="st"><h4>重建索引</h4><p>忽略缓存全部重读，用于修正索引异常</p></div><button class="set-btn" id="setRebuild">重建索引</button></div>
    </div>
    <div class="set-group">
      <div class="set-row" style="border-bottom:none"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></div><div class="st"><h4>照片来源文件夹</h4><p>已添加 ${S.folders.length} 个 · 移除只影响索引，不动磁盘文件</p></div><button id="addFolder" style="height:32px;padding:0 13px;border:1px solid var(--teal);border-radius:8px;background:var(--teal-l);color:var(--teal-d);cursor:pointer;font-family:inherit;font-size:12px;font-weight:700">＋ 添加</button></div>
      <div class="folder-list">${S.folders.map((f,i)=>`<div class="folder-item"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="var(--teal)"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span class="fp" title="${esc(f)}">${esc(f)}</span><span class="fx" data-rmfolder="${esc(f)}">移除</span></div>`).join('')||'<div class="folder-item" style="color:var(--sub)">尚未添加文件夹</div>'}</div>
    </div>
    <div class="set-group">
      <div class="set-row" style="border-bottom:none"><div class="si"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg></div><div class="st"><h4>关于九爷相册管理</h4><p>九爷出品 · 必属精品</p></div><button id="aboutBtn" style="height:32px;padding:0 13px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);cursor:pointer;font-family:inherit;font-size:12px;font-weight:700">查看题词</button></div>
    </div>
  </div>`;
  content.innerHTML=html;
  $('#setTheme').onchange=async e=>{S.settings.theme=e.target.checked?'dark':'light';await window.api.setSettings({theme:S.settings.theme});applySettings();};
  $('#setPlay').onchange=async e=>{S.settings.autoPlaySec=+e.target.value;await window.api.setSettings({autoPlaySec:S.settings.autoPlaySec});toast('已设置');};
  $('#addFolder').onclick=pickFolder;
  $('#setSync').onclick=async()=>{ const r=await startScan('sync'); if(r&&r.ok) toast('正在同步…'); };
  $('#setRebuild').onclick=async()=>{
    if(!(await askConfirm('重建索引会忽略缓存，把所有照片重新读一遍。\n照片很多时需要几十秒，期间可以继续浏览。'))) return;
    const r=await startScan('rebuild'); if(r&&r.ok) toast('正在重建索引…');
  };
  $$('[data-rmfolder]').forEach(el=>el.onclick=()=>removeFolderEntry(el.dataset.rmfolder));
  $('#aboutBtn').onclick=()=>openAbout();
}

/* ============ 相册选择器（批量加入） ============ */
function showAlbumPicker(ids) {
  const mask=$('#modalMask'), modal=mask.querySelector('.modal');
  if(!S.albums.length){toast('请先新建一个相册');return;}
  modal.innerHTML=`<h3>加入相册</h3><div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;max-height:260px;overflow:auto">
    ${S.albums.map(a=>`<div class="album-pick" data-a="${a.id}" style="padding:11px 13px;border:1px solid var(--line);border-radius:9px;cursor:pointer;font-weight:600">${esc(a.name)} <span style="float:right;color:var(--sub);font-weight:400">${a.items.length} 张</span></div>`).join('')}
    </div><div class="acts"><button id="pickCancel">取消</button></div>`;
  mask.classList.add('on'); $('#pickCancel').onclick=()=>mask.classList.remove('on');
  modal.querySelectorAll('.album-pick').forEach(el=>el.onclick=async()=>{
    await window.api.albumAdd(el.dataset.a,ids); mask.classList.remove('on');
    S.albums=await window.api.getAlbums(); toast(`已加入「${S.albums.find(a=>a.id===el.dataset.a).name}」`); exitSelectMode();
  });
}
/* ============ 中文确认框（替代系统英文按钮） ============ */
function askConfirm(text, okText = '确定') {
  return new Promise(resolve => {
    const mask = $('#modalMask'), modal = mask.querySelector('.modal');
    modal.innerHTML = `<h3>请确认</h3><p class="confirm-text">${esc(text).replace(/\n/g, '<br>')}</p>
      <div class="acts"><button id="cfCancel">取消</button><button class="ok" id="cfOk">${esc(okText)}</button></div>`;
    mask.classList.add('on');
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      mask.classList.remove('on');
      mask.onclick = null;
      resolve(v);
    };
    $('#cfCancel').onclick = () => finish(false);
    $('#cfOk').onclick = () => finish(true);
    mask.onclick = e => { if (e.target === mask) finish(false); };
    const onKey = e => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        document.removeEventListener('keydown', onKey, true);
        finish(e.key === 'Enter');
      }
    };
    document.addEventListener('keydown', onKey, true);
  });
}

/* ============ 通用输入框 ============ */
function showPrompt(title, cb) {
  const mask=$('#modalMask'), modal=mask.querySelector('.modal');
  modal.innerHTML=`<h3>${title}</h3><input type="text" id="promptInput" placeholder="输入名称">
    <div class="acts"><button id="promptCancel">取消</button><button class="ok" id="promptOk">确定</button></div>`;
  mask.classList.add('on'); $('#promptInput').focus();
  $('#promptCancel').onclick=()=>mask.classList.remove('on');
  $('#promptOk').onclick=()=>{const v=$('#promptInput').value.trim();mask.classList.remove('on');cb(v);};
  $('#promptInput').onkeydown=e=>{if(e.key==='Enter')$('#promptOk').click();};
}

/* ============ 批量重命名 ============ */
function showRenameDialog(ids) {
  const photos=ids.map(id=>S.photos.find(x=>x.id===id)).filter(Boolean).sort((a,b)=>a.date-b.date);
  const mask=$('#modalMask'), modal=mask.querySelector('.modal');
  modal.innerHTML=`<h3>批量重命名（${photos.length} 张）</h3>
    <div style="font-size:12px;color:var(--sub);margin-bottom:10px">选择命名规则，按拍摄时间先后编号</div>
    <select id="renRule" style="width:100%;height:38px;border:1px solid var(--line);border-radius:9px;padding:0 10px;font-family:inherit;font-size:13px;background:var(--soft);color:var(--ink)">
      <option value="date">日期_序号（如 20231208_001）</option>
      <option value="prefix">自定义前缀_序号</option>
      <option value="time">日期时分_序号</option>
    </select>
    <input type="text" id="renPrefix" placeholder="自定义前缀（选填，仅前缀模式用）" style="margin-top:10px">
    <div id="renPreview" style="margin-top:12px;max-height:150px;overflow:auto;font-size:11.5px;color:var(--sub);line-height:1.9"></div>
    <div class="acts"><button id="renCancel">取消</button><button class="ok" id="renOk">执行重命名</button></div>`;
  mask.classList.add('on');
  const preview=()=>{
    const rule=$('#renRule').value, prefix=$('#renPrefix').value.trim()||'照片';
    const lines=photos.slice(0,6).map((p,i)=>`${esc(p.name)} → ${esc(genName(p,i,rule,prefix))}`);
    $('#renPreview').innerHTML=lines.join('<br>')+(photos.length>6?`<br>… 共 ${photos.length} 张`:'');
  };
  $('#renRule').onchange=preview; $('#renPrefix').oninput=preview; preview();
  $('#renCancel').onclick=()=>mask.classList.remove('on');
  $('#renOk').onclick=async()=>{
    const rule=$('#renRule').value, prefix=$('#renPrefix').value.trim()||'照片';
    const items=photos.map((p,i)=>({path:p.path,newName:genName(p,i,rule,prefix)}));
    const res=await window.api.batchRename(items); mask.classList.remove('on');
    if(res && res.busy){toast('正在处理索引，请稍后再试');return;}
    const map=res.map||[]; const failed=res.failed||[];
    if(map.length){ const mp=new Map(map.map(m=>[m.oldPath,m]));
      for(const p of S.photos){ const m=mp.get(p.path); if(m){p.path=m.newPath;p.name=m.newName;p.id=m.newId||p.id;} }
      await reloadCatalog();
    }
    toast(`已重命名 ${map.length} 张${failed.length?`，${failed.length} 张失败（文件名含非法字符或文件被占用）`:''}`); exitSelectMode();
  };
}
function genName(p, i, rule, prefix) {
  const d=new Date(p.date); const ymd=`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
  const seq=String(i+1).padStart(3,'0'); const ext=pathExt(p.name);
  let base;
  if(rule==='date') base=`${ymd}_${seq}`;
  else if(rule==='time') base=`${ymd}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}_${seq}`;
  else base=`${sanitizeName(prefix)||'照片'}_${seq}`;
  return sanitizeName(base+ext);
}
function pathExt(name){const i=name.lastIndexOf('.');return i>0?name.slice(i):'';}

/* ============ 批量转换 / 压缩 ============ */
function showConvertDialog(ids) {
  const photos=ids.map(id=>S.photos.find(x=>x.id===id)).filter(Boolean);
  const mask=$('#modalMask'), modal=mask.querySelector('.modal');
  modal.innerHTML=`<h3>转换格式 / 压缩（${photos.length} 张）</h3>
    <div style="font-size:12px;color:var(--sub);margin-bottom:10px">在原图同目录另存新文件（后缀 _转换），不覆盖原图</div>
    <div style="display:flex;gap:10px">
      <select id="cvFmt" style="flex:1;height:38px;border:1px solid var(--line);border-radius:9px;padding:0 10px;font-family:inherit;font-size:13px;background:var(--soft);color:var(--ink)">
        <option value="jpeg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option><option value="origin">保持原格式</option>
      </select>
      <select id="cvQuality" style="flex:1;height:38px;border:1px solid var(--line);border-radius:9px;padding:0 10px;font-family:inherit;font-size:13px;background:var(--soft);color:var(--ink)">
        <option value="0.92">高质量 92%</option><option value="0.8">中等 80%</option><option value="0.6">压缩 60%</option><option value="0.4">强压缩 40%</option>
      </select>
    </div>
    <div style="margin-top:14px;height:6px;background:var(--soft);border-radius:3px;overflow:hidden"><div id="cvBar" style="height:100%;width:0;background:var(--teal);transition:width .2s"></div></div>
    <div id="cvTip" style="font-size:11px;color:var(--sub);margin-top:8px">准备就绪</div>
    <div class="acts"><button id="cvCancel">取消</button><button class="ok" id="cvOk">开始处理</button></div>`;
  mask.classList.add('on');
  $('#cvCancel').onclick=()=>mask.classList.remove('on');
  $('#cvOk').onclick=async()=>{
    const fmt=$('#cvFmt').value, q=+$('#cvQuality').value;
    $('#cvOk').disabled=true; let done=0, fail=0;
    for(const p of photos){
      try{
        const dataUrl=await window.api.imageDataUrl(p.path, 4000);
        if(!dataUrl){fail++;continue;}
        let target=fmt, ext=null;
        if(fmt==='origin'){ target=({jpg:'jpeg',jpeg:'jpeg',png:'png',webp:'webp',gif:'png',bmp:'png'})[p.ext]||'jpeg'; }
        ext = target==='jpeg'?'jpg':target;
        const out = await dataUrlToFormat(dataUrl, target, q);
        const res=await window.api.saveImageData(out, p.path, '_转换', ext);
        if(!res.ok)fail++; else done++;
      }catch(e){fail++;}
      $('#cvBar').style.width=`${((done+fail)/photos.length*100).toFixed(0)}%`;
      $('#cvTip').textContent=`处理中 ${done+fail}/${photos.length}`;
    }
    $('#cvOk').disabled=false; mask.classList.remove('on');
    toast(`完成：成功 ${done} 张${fail?`，失败 ${fail} 张`:''}`);
  };
}
function dataUrlToFormat(dataUrl, type, quality) {
  return new Promise(resolve=>{
    const img=new Image();
    img.onload=()=>{
      const c=document.createElement('canvas'); c.width=img.width; c.height=img.height;
      const ctx=c.getContext('2d'); ctx.drawImage(img,0,0);
      resolve(c.toDataURL('image/'+type, quality));
    };
    img.onerror=()=>resolve(dataUrl);
    img.src=dataUrl;
  });
}

/* ============ 查看器缩放 / 平移 ============ */
const ZOOM_MIN = 0.5, ZOOM_MAX = 8;
function resetZoom() {
  S.zoom = 1; S.zoomX = 0; S.zoomY = 0;
  const img = $('#vImg');
  if (img) { img.style.transform = ''; img.classList.remove('zoomed', 'dragging'); }
  updateZoomUI();
}
function updateZoomUI() {
  const val = $('#vZoomVal'); if (val) val.textContent = Math.round(S.zoom * 100) + '%';
  const tools = $('#zoomTools');
  if (tools) tools.style.display = ($('#viewer').classList.contains('on') && $('#vVideo').style.display !== 'none') ? 'none' : 'flex';
}
function clampPan() {
  const img = $('#vImg'); if (!img) return;
  if (S.zoom <= 1.001) { S.zoomX = 0; S.zoomY = 0; return; }
  const mx = Math.max(0, (img.offsetWidth * S.zoom - window.innerWidth) / 2) + 80;
  const my = Math.max(0, (img.offsetHeight * S.zoom - window.innerHeight) / 2) + 80;
  S.zoomX = Math.max(-mx, Math.min(mx, S.zoomX));
  S.zoomY = Math.max(-my, Math.min(my, S.zoomY));
}
function applyZoom() {
  const img = $('#vImg'); if (!img) return;
  img.style.transform = `translate(${S.zoomX}px, ${S.zoomY}px) scale(${S.zoom})`;
  img.classList.toggle('zoomed', S.zoom > 1.001);
  updateZoomUI();
}
/** 以屏幕坐标 (ax,ay) 为锚点缩放；不传则居中 */
function setZoom(z, ax, ay) {
  const img = $('#vImg'); if (!img) return;
  const nz = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  if (Math.abs(nz - S.zoom) < 1e-4) return;
  const c = $('#viewer').getBoundingClientRect();
  const cx = c.left + c.width / 2, cy = c.top + c.height / 2;
  if (ax == null) { ax = cx; ay = cy; }
  // 视觉位置 = 中心 + 平移 + (图内点)×缩放；保持锚点下的图内点不动
  const px = (ax - cx - S.zoomX) / S.zoom, py = (ay - cy - S.zoomY) / S.zoom;
  S.zoomX = ax - cx - px * nz; S.zoomY = ay - cy - py * nz;
  S.zoom = nz;
  clampPan(); applyZoom();
}
function zoomStep(k, ax, ay) { setZoom(S.zoom * k, ax, ay); }
function zoomOriginal() {
  const img = $('#vImg'); if (!img || !img.offsetWidth) return;
  const p = S.viewerList[S.viewerIdx];
  const target = p && p.width ? p.width / img.offsetWidth : 2;
  setZoom(target);
}

/* ============ 大图预览 ============ */
function openViewer(id, list) {
  S.viewerList=list||currentPhotos();
  const idx=S.viewerList.findIndex(p=>p.id===id); S.viewerIdx=idx<0?0:idx;
  showViewer(); $('#viewer').classList.add('on');
}
const _preload = new Map(); // path -> Image，预加载缓存
function preloadAt(i) {
  const p = S.viewerList[(i + S.viewerList.length) % S.viewerList.length];
  if (!p || isVideo(p) || _preload.has(p.path)) return;   // 视频不预载
  const im = new Image(); im.src = fileUrl(p.path); _preload.set(p.path, im);
}
function showViewer() {
  const p=S.viewerList[S.viewerIdx]; if(!p)return;
  resetZoom();   // 换照片总是回到适应窗口
  const vimg=$('#vImg'), vvid=$('#vVideo'), verr=$('#vVErr');
  if (isVideo(p)) {
    // 视频：隐藏 <img>，走 <video> 自动播放；不支持格式由 error 事件显示提示层
    verr.style.display='none';
    vimg.style.display='none'; vvid.style.display='';
    vvid.src=fileUrl(p.path);
    const play=vvid.play(); if (play && play.catch) play.catch(()=>{});
    const metaParts=[fmtDateFull(p.date)];
    if (p.dur) metaParts.push(fmtDur(p.dur));
    if (p.width && p.height) metaParts.push(`${p.width}×${p.height}`);
    metaParts.push(fmtSize(p.size));
    $('#vMeta').textContent=metaParts.join(' · ');
    $('#vEdit').style.display='none';   // 视频不提供图片编辑
  } else {
    // 照片：暂停并清空视频 src 释放解码资源，恢复原有 <img> 逻辑
    try { vvid.pause(); } catch (e) {}
    vvid.removeAttribute('src'); vvid.load();
    verr.style.display='none';
    vvid.style.display='none'; vimg.style.display='';
    $('#vEdit').style.display='';
    vimg.classList.remove('loaded');
    vimg.src=fileUrl(p.path);
    if (vimg.complete) vimg.classList.add('loaded');
    else vimg.onload=()=>vimg.classList.add('loaded');
    $('#vMeta').textContent=`${fmtDateFull(p.date)} · ${p.width}×${p.height} · ${fmtSize(p.size)}`;
  }
  $('#vTitle').textContent=p.name;
  $('#vFav').textContent=p.favorite?'♥':'♡'; $('#vFav').style.color=p.favorite?'#FF5A7A':'#fff';
  // 空闲预加载前后各两张，翻页几乎无等待
  const idle = window.requestIdleCallback || ((fn)=>setTimeout(fn,120));
  idle(()=>{ preloadAt(S.viewerIdx+1); preloadAt(S.viewerIdx+2); preloadAt(S.viewerIdx-1); preloadAt(S.viewerIdx-2); });
  // 幻灯片进行中遇视频：按视频时长停留（无时长固定 8 秒），照片维持设置间隔
  if (S.playing) restartSlideTimer(p);
  updateZoomUI();   // 视频模式隐藏缩放控件
}
function closeViewer() {
  stopSlideshow();
  const vvid=$('#vVideo');
  if (vvid) { try { vvid.pause(); } catch (e) {} vvid.removeAttribute('src'); vvid.load(); }
  const verr=$('#vVErr'); if (verr) verr.style.display='none';
  $('#viewer').classList.remove('on');
  resetZoom();
}
function navViewer(step) { if(S.viewerList.length<1)return; S.viewerIdx=(S.viewerIdx+step+S.viewerList.length)%S.viewerList.length; showViewer(); }

/* ============ 幻灯片 ============ */
/* 幻灯片停留时间：照片按设置间隔；视频按视频时长（无时长固定 8 秒） */
function restartSlideTimer(p){
  clearInterval(S.playTimer);
  const wait = isVideo(p) ? ((p.dur > 0 ? p.dur : 8) + 0.5) * 1000 : (S.settings.autoPlaySec || 3) * 1000;
  S.playTimer=setInterval(()=>navViewer(1), wait);
}
function toggleSlideshow() {
  if(S.playing){stopSlideshow();toast('已暂停幻灯片');return;}
  if(S.viewerList.length<2){toast('至少需要 2 张照片');return;}
  S.playing=true; $('#vPlay').textContent='⏸ 暂停'; $('#vPlay').classList.add('slide-on');
  restartSlideTimer(S.viewerList[S.viewerIdx]);
  toast('幻灯片播放中');
}
function stopSlideshow(){ S.playing=false; clearInterval(S.playTimer); S.playTimer=null; const b=$('#vPlay'); if(b){b.textContent='▶ 幻灯片';b.classList.remove('slide-on');} }

/* ============ 图片详情 ============ */
async function openDetail(p) {
  S.detailPhoto=p; const mask=$('#detailMask');
  $('#detailRows').innerHTML='<div style="color:var(--sub);font-size:12px;padding:10px 0">读取中…</div>';
  mask.classList.add('on');
  const d=await window.api.imageDetails(p);
  // 预览：照片用缩略图协议 <img>；视频换 <video>（协议对视频只返回透明兜底图）
  const dImg=$('#detailImg'), dBox=dImg.parentElement;
  if (isVideo(p)) {
    dImg.style.display='none';
    let dv=dBox.querySelector('video');
    if (!dv) { dv=document.createElement('video'); dv.controls=true; dv.muted=true; dv.playsInline=true; dv.preload='metadata'; dBox.appendChild(dv); }
    dv.src=fileUrl(p.path); dv.style.display='';
  } else {
    const dv=dBox.querySelector('video');
    if (dv) { try { dv.pause(); } catch (e) {} dv.removeAttribute('src'); dv.style.display='none'; }
    dImg.style.display='';
    dImg.src=thumbSrc(p);
  }
  const rows=[
    ['文件名',d.name],['格式',d.ext?.toUpperCase()],['分辨率',(d.width&&d.height)?`${d.width} × ${d.height}`:'—'],
    ['文件大小',fmtSize(d.size)],
  ];
  if (isVideo(p)) rows.push(['时长',fmtDur(p.dur||0)]);
  const SRC_TXT={exif:'EXIF 拍摄时间',filename:'文件名识别',media:'视频元数据',fs:'文件系统时间'};
  rows.push(
    ['拍摄时间',fmtDateFull(p.date)],
    ['日期来源',SRC_TXT[p.dateSrc]||'—'],
    ['相机',[d.exif?.make,d.exif?.model].filter(Boolean).join(' ')||'—'],
    ['创建时间',fmtDateFull(d.created)],['修改时间',fmtDateFull(d.modified)],
    ['所在文件夹',d.path.substring(0,Math.max(d.path.lastIndexOf('\\'),d.path.lastIndexOf('/')))],
  );
  const catSelHTML = `<select id="detailCat" title="手动指定分类（不会被自动识别覆盖）">${CATS.map(c=>`<option value="${c.key}"${photoCat(p)===c.key?' selected':''}>${c.label}</option>`).join('')}</select>${p.catBy==='manual'?' <span style="font-size:10px;color:var(--sub)">手动指定</span>':''}`;
  const faceSection = (!isVideo(p) && (p.faces || []).length)
    ? `<div style="margin-top:16px"><div style="font-size:12px;font-weight:700;margin-bottom:9px">识别到的人脸（${p.faces.length}）</div>
       <div class="face-list" id="detailFaces"><span style="color:var(--sub);font-size:12px">读取中…</span></div></div>`
    : '';
  $('#detailRows').innerHTML=rows.map(([k,v])=>`<div class="detail-row"><span class="k">${k}</span><span class="v">${esc(v||'—')}</span></div>`).join('')
    +`<div class="detail-row"><span class="k">智能分类</span><span class="v">${catSelHTML}</span></div>`
    +`<div style="margin-top:16px"><div style="font-size:12px;font-weight:700;margin-bottom:9px">标签</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">${S.tags.map(t=>`<span class="tag-chip ${(p.tags||[]).includes(t.id)?'on':''}" data-dtag="${t.id}" style="background:${t.color}22;color:${t.color}"><span class="dot" style="background:${t.color}"></span>${esc(t.name)}</span>`).join('')||'<span style="color:var(--sub);font-size:12px">暂无标签，去「标签管理」新建</span>'}</div></div>`
    +faceSection;
  $('#detailCat').onchange=async e=>{
    const res=await window.api.classifySet(p.id,e.target.value);
    if(res&&res.ok){ p.category=res.category; p.catBy='manual'; p.catVer=1; toast('分类已更新'); render(); }
    else toast('分类修改失败');
  };
  $$('[data-dtag]').forEach(el=>el.onclick=async()=>{
    const r=await window.api.togglePhotoTag(p.id,el.dataset.dtag); p.tags=r;
    S.photoTags[p.id]=r; el.classList.toggle('on'); toast('标签已更新');
  });
  // v1.9.3 人脸裁剪图 + 手动归组
  if ($('#detailFaces')) {
    const res = await window.api.faceCrops(p.id);
    const el = $('#detailFaces');
    if (!el) return;   // 详情面板已关闭
    el.innerHTML = (res.faces || []).map(f => {
      const opts = ['<option value="">未关联</option>']
        .concat(S.persons.map(x => `<option value="${x.pid}"${f.pid === x.pid ? ' selected' : ''}>${esc(personName(x))}</option>`))
        .concat(['<option value="__new__">＋ 新建人物</option>']);
      return `<div class="face-item">
        ${f.url ? `<img src="${f.url}" alt="脸${f.i + 1}">` : '<div class="noimg">—</div>'}
        <div class="face-meta">
          <select data-face="${f.i}" title="这张脸属于谁">${opts.join('')}</select>
          <span class="fs">${Math.round((f.s || 0) * 100)}%</span>
        </div>
      </div>`;
    }).join('') || '<span style="color:var(--sub);font-size:12px">未识别到人脸</span>';
    $$('#detailFaces select').forEach(sel => sel.onchange = async () => {
      const r = await window.api.faceAssign(p.id, +sel.dataset.face, sel.value || null);
      if (r && r.ok) {
        p.faces[+sel.dataset.face].pid = r.pid;
        await refreshPersons();
        toast(r.pid ? '已归到该人物' : '已取消关联');
        if (S.page === 'people') render();
      } else toast(r && r.error ? r.error : '操作失败');
    });
  }
}

/* ============ 图片编辑器 ============ */
const ED = {
  photo:null, img:null, canvas:null, ctx:null,
  rot:0, flipH:false, flipV:false,
  bright:100, contrast:100, sat:100, fx:'none',
  crop:'free', cutout:false, tol:30,
  origCutout:null,
};
const FX_FILTER = {
  none:'', gray:'grayscale(1)', sepia:'sepia(1)',
  warm:'sepia(.45) saturate(1.5) hue-rotate(-8deg)', cool:'hue-rotate(175deg) saturate(.85)',
  vivid:'saturate(1.8) contrast(1.12)', fade:'contrast(.82) brightness(1.1) sepia(.22)',
};
async function openEditor(p) {
  ED.photo=p;
  const mask=$('#editor');
  $('#edName').textContent=`${p.name} · ${p.width}×${p.height}`;
  mask.classList.add('on');
  $('#edCanvas').style.opacity='0';
  const dataUrl=await window.api.imageDataUrl(p.path, 2600);
  if(!dataUrl){toast('无法加载此图片进行编辑');closeEditor();return;}
  const img=new Image();
  img.onload=()=>{
    ED.img=img; ED.canvas=$('#edCanvas'); ED.ctx=ED.canvas.getContext('2d',{willReadFrequently:true});
    resetEditor(); ED.canvas.style.opacity='1';
  };
  img.onerror=()=>{toast('图片解码失败');closeEditor();};
  img.src=dataUrl;
}
function closeEditor(){ $('#editor').classList.remove('on'); ED.img=null; }
function resetEditor(){
  ED.rot=0; ED.flipH=false; ED.flipV=false; ED.bright=100; ED.contrast=100; ED.sat=100;
  ED.fx='none'; ED.crop='free'; ED.cutout=false; ED.tol=30; ED.origCutout=null;
  $('#rBright').value=100; $('#rContrast').value=100; $('#rSat').value=100; $('#rTol').value=30;
  $('#vBright').textContent='100'; $('#vContrast').textContent='100'; $('#vSat').textContent='100'; $('#vTol').textContent='30';
  $$('.ed-btn-grid button').forEach(b=>b.classList.remove('act'));
  $$('.fx-grid button').forEach(b=>b.classList.remove('act'));
  renderEditor();
}
function cropRect(w,h,ratio){
  if(!ratio||ratio==='free')return {x:0,y:0,w,h};
  const [rw,rh]=ratio.split(':').map(Number); const target=rw/rh;
  let cw,ch; if(w/h>target){ch=h;cw=h*target;}else{cw=w;ch=w/target;}
  return {x:(w-cw)/2,y:(h-ch)/2,w:cw,h:ch};
}
function renderEditor(){
  if(!ED.img||!ED.canvas)return;
  const img=ED.img;
  const cr=cropRect(img.width,img.height,ED.crop);
  const tmp=document.createElement('canvas'); tmp.width=Math.round(cr.w); tmp.height=Math.round(cr.h);
  const tctx=tmp.getContext('2d',{willReadFrequently:true});
  const filter=`brightness(${ED.bright}%) contrast(${ED.contrast}%) saturate(${ED.sat}%) ${FX_FILTER[ED.fx]||''}`.trim();
  tctx.filter=filter;
  tctx.drawImage(img, cr.x, cr.y, cr.w, cr.h, 0, 0, tmp.width, tmp.height);
  tctx.filter='none';

  const swapped = ED.rot===90||ED.rot===270;
  const cv=ED.canvas, ctx=ED.ctx;
  cv.width = swapped ? tmp.height : tmp.width;
  cv.height = swapped ? tmp.width : tmp.height;
  ctx.clearRect(0,0,cv.width,cv.height);
  ctx.save();
  ctx.translate(cv.width/2, cv.height/2);
  ctx.rotate(ED.rot*Math.PI/180);
  ctx.scale(ED.flipH?-1:1, ED.flipV?-1:1);
  ctx.drawImage(tmp, -tmp.width/2, -tmp.height/2);
  ctx.restore();

  if(ED.cutout) applyCutout(false);
}
function applyCutout(commit){
  const ctx=ED.ctx, cv=ED.canvas, w=cv.width, h=cv.height;
  const pixels=ctx.getImageData(0,0,w,h);
  if(commit){ ED.origCutout=ctx.getImageData(0,0,w,h); }
  const src=ED.origCutout||pixels;
  const sample=(x,y)=>{const i=(y*w+x)*4;return [src.data[i],src.data[i+1],src.data[i+2]];};
  const s=12, corners=[sample(2,2),sample(w-3,2),sample(2,h-3),sample(w-3,h-3)];
  const bg=[0,1,2].map(k=>corners.reduce((n,c)=>n+c[k],0)/4);
  const d=src.data;
  for(let i=0;i<d.length;i+=4){
    const dist=Math.sqrt((d[i]-bg[0])**2+(d[i+1]-bg[1])**2+(d[i+2]-bg[2])**2);
    if(dist<ED.tol) d[i+3]=0;
  }
  ctx.putImageData(pixels,0,0);
}
function bindEditor() {
  $$('.ed-btn-grid [data-ed]').forEach(b=>b.onclick=()=>{
    const op=b.dataset.ed;
    if(op==='rotL'){ED.rot=(ED.rot-90+360)%360; ED.cutout=false; ED.origCutout=null;}
    else if(op==='rotR'){ED.rot=(ED.rot+90)%360; ED.cutout=false; ED.origCutout=null;}
    else if(op==='flipH')ED.flipH=!ED.flipH;
    else if(op==='flipV')ED.flipV=!ED.flipV;
    renderEditor();
  });
  const range=(sel,key,label)=>{const el=$(sel);el.oninput=()=>{ED[key]=+el.value;$(label).textContent=el.value;renderEditor();};};
  range('#rBright','bright','#vBright'); range('#rContrast','contrast','#vContrast'); range('#rSat','sat','#vSat');
  $('[data-reset="adjust"]').onclick=()=>{ED.bright=100;ED.contrast=100;ED.sat=100;$('#rBright').value=100;$('#rContrast').value=100;$('#rSat').value=100;$('#vBright').textContent='100';$('#vContrast').textContent='100';$('#vSat').textContent='100';renderEditor();};
  $$('[data-fx]').forEach(b=>b.onclick=()=>{
    ED.fx=b.dataset.fx;
    if(ED.fx==='auto'){ED.bright=112;ED.contrast=115;ED.sat=125;$('#rBright').value=112;$('#rContrast').value=115;$('#rSat').value=125;$('#vBright').textContent='112';$('#vContrast').textContent='115';$('#vSat').textContent='125';ED.fx='none';}
    $$('[data-fx]').forEach(x=>x.classList.remove('act')); b.classList.add('act'); renderEditor();
  });
  $$('[data-crop]').forEach(b=>b.onclick=()=>{ED.crop=b.dataset.crop;$$('[data-crop]').forEach(x=>x.classList.remove('act'));b.classList.add('act');ED.cutout=false;ED.origCutout=null;renderEditor();});
  $('#rTol').oninput=()=>{ED.tol=+$('#rTol').value;$('#vTol').textContent=ED.tol;if(ED.cutout){ED.origCutout=null;renderEditor();ED.cutout=true;applyCutout(true);}};
  $('#edCutout').onclick=()=>{ED.cutout=true;ED.origCutout=null;renderEditor();ED.origCutout=ED.ctx.getImageData(0,0,ED.canvas.width,ED.canvas.height);applyCutout(true);toast('已尝试去除纯色背景（可点撤销）');};
  $('#edCutoutCancel').onclick=()=>{ED.cutout=false;ED.origCutout=null;renderEditor();toast('已撤销抠图');};
  $('#edReset').onclick=resetEditor;
  $('#edClose').onclick=closeEditor;
  $('#edSave').onclick=async()=>{
    // 保存前确保抠图已应用
    if(ED.cutout&&!ED.origCutout){ED.origCutout=ED.ctx.getImageData(0,0,ED.canvas.width,ED.canvas.height);applyCutout(true);}
    const type=ED.cutout?'png':'jpeg';
    const dataUrl=ED.canvas.toDataURL('image/'+type, 0.92);
    const res=await window.api.saveImageData(dataUrl, ED.photo.path, '_编辑', type==='png'?'png':null);
    if(res.ok){toast('已保存新图片到原文件夹'); await reloadCatalog();}
    else toast('保存失败：'+res.error);
  };
}

/* ============ 关于面板 ============ */
function openAbout(){
  window.api.getAppInfo().then(info=>{$('#aboutVer').textContent='九爷相册管理 · 版本 '+info.version;}).catch(()=>{});
  $('#aboutMask').classList.add('on');
}

/* ============ 全局事件绑定 ============ */
function bindGlobal() {
  if (window.api.onMenuAddFolder) window.api.onMenuAddFolder(() => pickFolder());
  $('#btnFolder').onclick=pickFolder;
  $('#folderPath').onclick=toggleFolderPopover;
  $('#brandSign').onclick=openAbout;
  if($('#btnSync')) $('#btnSync').onclick=()=>startScan('sync');
  if($('#scanCancel')) $('#scanCancel').onclick=()=>{ if (S.simScanning) { window.api.similarityCancel(); toast('正在取消…'); } else { window.api.scanCancel(); toast('正在取消…'); } };
  $('#aboutClose').onclick=()=>$('#aboutMask').classList.remove('on');
  $('#aboutMask').onclick=e=>{if(e.target===$('#aboutMask'))$('#aboutMask').classList.remove('on');};

  $('#nav').onclick=async e=>{
    const item=e.target.closest('.nav-item'); if(!item)return;
    $$('.nav-item').forEach(x=>x.classList.remove('on')); item.classList.add('on');
    S.page=item.dataset.page; S.selectMode=false; S.selected.clear(); S.keyword='';
    $('#searchInput').value=''; S.currentAlbumId=null; S.currentTag=null; S.currentCategory=null;
    S.currentPerson=null;   // 侧栏点人物相册总是回到人物列表，避免卡在单人浏览
    stopSlideshow();
    if (S.page === 'people') await refreshPersons();   // 改名/合并/删除后拿最新人物数据
    render();
  };
  $('#modeSwitch').onclick=e=>{
    const b=e.target.closest('button'); if(!b)return;
    $$('#modeSwitch button').forEach(x=>x.classList.remove('on')); b.classList.add('on');
    S.mode=b.dataset.mode; render();
  };
  $('#sortSelect').value=S.sort;
  $('#sortSelect').onchange=e=>{S.sort=e.target.value;render();};
  // 只看照片：切换后立即重绘
  $('#photoOnlyBtn').onclick=()=>{ S.photoOnly=!S.photoOnly; render(); };
  let searchTimer=null;
  $('#searchInput').oninput=e=>{
    const v=e.target.value;
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>{ if(S.keyword!==v.trim()){S.keyword=v.trim();render();} },140);
  };

  // 高级筛选面板
  const fb = $('#btnFilter'), fp = $('#filterPanel');
  if (fb) fb.onclick = toggleFilterPanel;
  if ($('#filterClose')) $('#filterClose').onclick = closeFilterPanel;
  if ($('#filterApply')) $('#filterApply').onclick = () => {
    readFilterPanel(); closeFilterPanel(); render();
    toast(hasActiveFilters() ? '筛选已应用' : '已显示全部照片');
  };
  if ($('#filterReset')) $('#filterReset').onclick = resetAllFilters;
  if (fp) {
    const onDown = (e) => {
      if (!fp.contains(e.target) && fb && !fb.contains(e.target)) closeFilterPanel();
    };
    fp._onDocDown = onDown;
    setTimeout(() => document.addEventListener('mousedown', onDown), 0);
  }

  // viewer 控件
  $('#vClose').onclick=closeViewer;
  $('#vPrev').onclick=()=>navViewer(-1);
  $('#vNext').onclick=()=>navViewer(1);
  // 缩放：滚轮以光标为锚点、双击切换、拖拽平移、单击（非放大）关闭
  const vimg=$('#vImg');
  let clickTimer=null, drag=null;
  vimg.onclick=()=>{
    if(S.zoom>1.001) return;
    clearTimeout(clickTimer);
    clickTimer=setTimeout(()=>{clickTimer=null;closeViewer();},220);
  };
  vimg.ondblclick=(e)=>{
    e.preventDefault(); clearTimeout(clickTimer); clickTimer=null;
    if(S.zoom>1.001) resetZoom(); else zoomStep(2,e.clientX,e.clientY);
  };
  $('#viewer').addEventListener('wheel',(e)=>{
    if(!$('#viewer').classList.contains('on')||$('#vVideo').style.display!=='none')return;
    e.preventDefault();
    zoomStep(e.deltaY<0?1.15:1/1.15,e.clientX,e.clientY);
  },{passive:false});
  vimg.addEventListener('mousedown',(e)=>{
    if(S.zoom<=1.001||e.button!==0)return;
    e.preventDefault();
    drag={x:e.clientX,y:e.clientY,tx:S.zoomX,ty:S.zoomY};
    vimg.classList.add('dragging');
  });
  window.addEventListener('mousemove',(e)=>{
    if(!drag)return;
    S.zoomX=drag.tx+(e.clientX-drag.x); S.zoomY=drag.ty+(e.clientY-drag.y);
    clampPan(); applyZoom();
  });
  window.addEventListener('mouseup',()=>{ if(drag){drag=null;vimg.classList.remove('dragging');} });
  $('#vZoomIn').onclick=()=>zoomStep(1.25);
  $('#vZoomOut').onclick=()=>zoomStep(1/1.25);
  $('#vZoomVal').onclick=resetZoom;
  $('#vZoomOne').onclick=zoomOriginal;
  // 查看器视频解码失败（Chromium 不支持的容器格式）：显示不支持提示层
  $('#vVideo').addEventListener('error', () => {
    const verr=$('#vVErr');
    if (verr && $('#viewer').classList.contains('on') && $('#vVideo').style.display !== 'none') verr.style.display='flex';
  });
  $('#vPlay').onclick=toggleSlideshow;
  $('#vInfo').onclick=()=>{const p=S.viewerList[S.viewerIdx];if(p)openDetail(p);};
  $('#vEdit').onclick=()=>{const p=S.viewerList[S.viewerIdx];if(p)openEditor(p);};
  $('#vFav').onclick=async()=>{
    const p=S.viewerList[S.viewerIdx]; p.favorite=!p.favorite;
    await window.api.toggleFavorite(p.id,p.favorite); showViewer(); render();
  };
  $('#vOpen').onclick=()=>{const p=S.viewerList[S.viewerIdx];if(p)window.api.openImage(p.path);};
  $('#vReveal').onclick=()=>{const p=S.viewerList[S.viewerIdx];if(p)window.api.revealImage(p.path);};
  $('#vTrash').onclick=async()=>{
    const p=S.viewerList[S.viewerIdx]; if(!p)return;
    const res=await window.api.trashPhotos([p]);
    if(res && res.busy){toast('正在处理索引，请稍后再试');return;}
    const moved=res.moved||[];
    if(!moved.length){toast('移入回收站失败（文件可能被占用）');return;}
    S.photos=S.photos.filter(x=>x.id!==p.id);
    S.viewerList=S.viewerList.filter(x=>x.id!==p.id); await loadSideData(); computeDupGroups();
    closeViewer(); render(); toast('已移入回收站');
  };

  // 详情面板
  $('#detailClose').onclick=()=>$('#detailMask').classList.remove('on');
  $('#detailMask').onclick=e=>{if(e.target===$('#detailMask'))$('#detailMask').classList.remove('on');};

  // 右键多选（桌面端）
  content.addEventListener('contextmenu', e=>{
    const t=e.target.closest('.thumb'); if(!t)return;
    e.preventDefault(); if(!S.selectMode)enterSelectMode(t.dataset.open);
  });
  // 长按多选（触屏）
  let pressTimer=null;
  content.addEventListener('touchstart',e=>{const t=e.target.closest('.thumb');if(!t)return;pressTimer=setTimeout(()=>enterSelectMode(t.dataset.open),600);},{passive:true});
  content.addEventListener('touchend',()=>clearTimeout(pressTimer));

  // 快捷键
  document.addEventListener('keydown',e=>{
    if($('#editor').classList.contains('on')){ if(e.key==='Escape')closeEditor(); return; }
    if($('#detailMask').classList.contains('on')){ if(e.key==='Escape')$('#detailMask').classList.remove('on'); return; }
    if($('#viewer').classList.contains('on')){
      if(e.key==='Escape')closeViewer();
      if(e.key==='ArrowLeft')navViewer(-1);
      if(e.key==='ArrowRight')navViewer(1);
      if(e.key===' '){e.preventDefault();toggleSlideshow();}
      if((e.key==='d'||e.key==='D'))$('#vFav').click();
      if(e.key==='+'||e.key==='='){e.preventDefault();zoomStep(1.25);}
      if(e.key==='-'||e.key==='_'){e.preventDefault();zoomStep(1/1.25);}
      if(e.key==='0'){e.preventDefault();resetZoom();}
      if(e.key==='1'){e.preventDefault();zoomOriginal();}
      if(e.key==='Delete'){ e.preventDefault(); askConfirm('把这张照片移入回收站？（可恢复）').then(ok=>{ if(ok) $('#vTrash').click(); }); }
      return;
    }
    if(e.key==='Escape'){
      if($('#aboutMask').classList.contains('on'))$('#aboutMask').classList.remove('on');
      else if($('#modalMask').classList.contains('on'))$('#modalMask').classList.remove('on');
      else if(S.selectMode)exitSelectMode();
    }
    if((e.ctrlKey||e.metaKey)&&e.key==='a'&&S.selectMode){e.preventDefault();currentPhotos().forEach(p=>S.selected.add(p.id));render();}
  });
}

bindGlobal();
bindEditor();
init();
