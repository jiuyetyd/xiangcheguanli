/**
 * 扫描引擎 —— 唯一会遍历磁盘目录的地方
 * 分阶段执行：列举 → 比对 → 补信息 → 写入索引
 * 同一时刻只允许一个任务；可取消（取消则不写索引，旧索引保持可用）
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const catalog = require('./catalog');
const { indexFile, computeShotDate, VIDEO_EXT } = require('./imgmeta');
const classifier = require('./classifier');

const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);
const ALL_EXT = new Set([...IMG_EXT, ...VIDEO_EXT]);   // 图片 + 视频，同入扫描白名单
/* 拍摄日期算法版本：老索引条目 dateVer 小于它时，同步会增量重算拍摄日期
 * （EXIF → 文件名 → 视频头），不用重读文件指纹。v2=初版识别；v3=扩充命名
 * （全下划线时间/全角数字/空格分隔14位/微信导出毫秒戳/「号」后缀）；v4=紧凑日期支持毫秒尾巴；
 * v5=日期+1-3位序号尾巴（QQ空间导出）+ 裸13位毫秒戳（微信系，值域限2000~2027） */
const DATE_VER = 5;
const MAX_DEPTH = 8;
const WALK_CONCURRENCY = 8;
const STAT_CONCURRENCY = 24;
const FILL_CONCURRENCY = 8;
const EMIT_INTERVAL = 90;

let emitter = () => {};
let active = null;
let lastEmit = 0;
const pendingEmit = {};

function setEmitter(fn) { emitter = typeof fn === 'function' ? fn : () => {}; }

function emit(force) {
  if (!active) return;
  const now = Date.now();
  if (!force && now - lastEmit < EMIT_INTERVAL) return;
  lastEmit = now;
  emitter('scan:progress', { ...active.progress, mode: active.mode });
}

function setPhase(phase, label, total) {
  if (!active) return;
  active.progress.phase = phase;
  active.progress.label = label;
  active.progress.done = 0;
  active.progress.total = total || 0;
  emit(true);
}

function status() {
  if (!active) return null;
  return { ...active.progress, mode: active.mode, startedAt: active.startedAt };
}

function isBusy() { return !!active; }

function cancel() {
  if (!active) return false;
  active.token.cancel = true;
  return true;
}

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

function underRoot(fp, r) {
  if (!r) return false;
  const pref = r.endsWith(path.sep) ? r : r + path.sep;
  return fp === r || fp.startsWith(pref);
}
function rootOf(fp, roots) {
  let best = '';
  for (const r of roots) {
    if (underRoot(fp, r) && r.length > best.length) best = r;
  }
  return best;
}

/** 列举：广度优先遍历目录，只收图片文件，不读文件内容 */
async function enumerate(roots, token, tick) {
  const files = [];
  const seenDirs = new Set();
  const queue = [];
  for (const r of roots) {
    if (!seenDirs.has(r)) { seenDirs.add(r); queue.push({ dir: r, depth: 0 }); }
  }
  let visited = 0;
  const worker = async () => {
    for (;;) {
      if (token.cancel) return;
      const item = queue.shift();
      if (!item) return;
      let ents;
      try { ents = await fsp.readdir(item.dir, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of ents) {
        if (ent.name.startsWith('.')) continue;
        const full = path.join(item.dir, ent.name);
        if (ent.isDirectory()) {
          if (item.depth < MAX_DEPTH && !seenDirs.has(full)) { seenDirs.add(full); queue.push({ dir: full, depth: item.depth + 1 }); }
        } else if (ent.isFile() && ALL_EXT.has(path.extname(ent.name).toLowerCase())) {
          files.push(full);
        }
      }
      visited++;
      if ((visited & 15) === 0) tick(files.length);
    }
  };
  await Promise.all(Array.from({ length: WALK_CONCURRENCY }, worker));
  return files;
}

async function runPool(items, limit, token, fn, onTick) {
  let cursor = 0;
  let done = 0;
  const worker = async () => {
    for (;;) {
      if (token.cancel) return;
      const i = cursor++;
      if (i >= items.length) return;
      await fn(items[i], i);
      done++;
      if (onTick) onTick(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length || 1) }, worker));
  return done;
}

/**
 * @param {'init'|'rebuild'|'add'|'sync'} mode
 * @param {Object} opts  add 模式需传 { folders: [] }
 */
async function run(mode, opts = {}) {
  if (active) return { busy: true, status: status() };

  const token = { cancel: false };
  const job = {
    mode,
    token,
    startedAt: Date.now(),
    progress: { phase: 'enumerate', label: '列举文件', done: 0, total: 0 },
  };
  active = job;
  lastEmit = 0;
  emit(true);

  try {
    /* ---------- 来源文件夹 ---------- */
    let roots;
    const norm = (f) => {
      try {
        let n = path.normalize(f);
        if (/^[A-Za-z]:[\\.]?$/.test(n)) return n.slice(0, 2) + path.sep;  // E: / E:// / E:. -> E://（盘根）
        return n.replace(/[\\/]+$/, '');   // 非盘根才去尾分隔符
      } catch (e) { return f; }
    };
    if (mode === 'add') {
      const add = (opts.folders || []).filter(Boolean).map(norm);
      roots = Array.from(new Set([...catalog.folders().map(norm), ...add]));
    } else {
      roots = catalog.folders().map(norm);
    }
    if (!roots.length) {
      return finish({ mode, added: 0, updated: 0, removed: 0, total: catalog.size(), ms: 0, cancelled: false, empty: true });
    }

    /* ---------- 第一阶段：列举 ---------- */
    setPhase('enumerate', '列举文件', 0);
    const files = await enumerate(mode === 'add' ? (opts.folders || []).map(norm) : roots, token, (n) => {
      if (!active) return;
      active.progress.done = n;
      emit();
    });
    if (token.cancel) return finish({ mode, cancelled: true });

    const uniqueFiles = Array.from(new Set(files));

    /* ---------- 第二阶段：比对 ---------- */
    const fullRebuild = (mode === 'init' || mode === 'rebuild');
    const next = fullRebuild ? new Map() : new Map(catalog.map());
    const seen = new Set();
    const needFill = [];
    const dateRefresh = [];   // 文件没变但拍摄日期算法升级过：只重算日期，不重读指纹
    let same = 0;
    const scannedRoots = mode === 'add' ? (opts.folders || []).map(norm) : roots;

    setPhase('compare', '比对索引', uniqueFiles.length);
    await runPool(uniqueFiles, STAT_CONCURRENCY, token, async (fp) => {
      let st;
      try { st = await fsp.stat(fp); } catch (e) { return; }
      const id = md5(fp);
      seen.add(id);
      const prev = next.get(id);
      if (!fullRebuild && prev && prev.size === st.size && Math.abs((prev.mtime || 0) - st.mtimeMs) < 1.5) {
        if ((prev.dateVer || 0) >= DATE_VER) {
          same++;
          if (prev.root !== rootOf(fp, roots)) prev.root = rootOf(fp, roots);
          return;
        }
        dateRefresh.push({ id, fp });
        return;
      }
      needFill.push({ id, fp, st });
    }, (done) => { active.progress.done = done; emit(); });
    if (token.cancel) return finish({ mode, cancelled: true });

    /* ---------- 第三阶段：补信息（只读新增/改动的文件头） ---------- */
    let added = 0, updated = 0;
    setPhase('fill', '读取新文件', needFill.length);
    await runPool(needFill, FILL_CONCURRENCY, token, async (item) => {
      const meta = await indexFile(item.fp, item.st.size);
      const had = next.has(item.id);
      // 视频条目带 kind:'video' + dur（秒）；照片不写 kind，向后兼容：无 kind 视为照片
      const isVideo = VIDEO_EXT.has(path.extname(item.fp).toLowerCase());
      // 拍摄日期：EXIF → 文件名日期 → 视频容器创建时间；都没有才用文件系统时间（常是转存时间，不可靠）
      const shot = await computeShotDate(item.fp, isVideo);
      /* v1.9.2：新文件入索引时顺手做智能分类，老索引由分类页「一键识别」增量补算 */
      let cls = { cat: 'other', by: 'none', score: 0 };
      try {
        cls = await classifier.classify(item.fp, {
          width: meta.width, height: meta.height, kind: isVideo ? 'video' : undefined,
        });
      } catch (e) {}
      const entry = {
        id: item.id,
        path: item.fp,
        name: path.basename(item.fp),
        size: item.st.size,
        mtime: item.st.mtimeMs,
        date: shot ? shot.ms : (item.st.birthtimeMs > 0 ? item.st.birthtimeMs : item.st.mtimeMs),
        dateSrc: shot ? shot.src : 'fs',
        dateVer: DATE_VER,
        category: cls.cat,
        catBy: cls.by,
        catVer: classifier.CAT_VER,
        width: meta.width,
        height: meta.height,
        hash: meta.hash,
        root: rootOf(item.fp, roots),
        dur: isVideo ? (meta.dur || 0) : 0,
      };
      if (isVideo) entry.kind = 'video';
      next.set(item.id, entry);
      if (had) updated++; else added++;
    }, (done) => { active.progress.done = done; emit(); });
    if (token.cancel) return finish({ mode, cancelled: true });

    /* ---------- v1.8.7：老索引补算拍摄日期（EXIF/文件名/视频头），不重读文件指纹 ---------- */
    let dateRefreshed = 0;
    if (dateRefresh.length) {
      setPhase('dates', '更新拍摄日期', dateRefresh.length);
      await runPool(dateRefresh, FILL_CONCURRENCY, token, async (item) => {
        const e = next.get(item.id);
        if (!e) return;
        const isVideo = VIDEO_EXT.has(path.extname(item.fp).toLowerCase());
        const shot = await computeShotDate(item.fp, isVideo);
        if (shot) { e.date = shot.ms; e.dateSrc = shot.src; }
        else e.dateSrc = 'fs';   // 识别不出就明确标记为文件系统时间（保留原 date 值）
        e.dateVer = DATE_VER;
        dateRefreshed++;
      }, (done) => { active.progress.done = done; emit(); });
      if (token.cancel) return finish({ mode, cancelled: true });
    }

    /* ---------- 移除已消失的文件（仅同步模式） ---------- */
    let removed = 0;
    /* v1.9.0 指纹重联：记录被移除条目的指纹与路径，主进程用它把收藏/相册/标签
       迁移到移动/重命名后的新条目上（id 是 md5(路径)，路径一变 id 就变） */
    const movedOut = [];
    if (mode === 'sync') {
      for (const [id, p] of next) {
        if (seen.has(id)) continue;
        const inScope = roots.some(r => underRoot(p.path || '', r));
        if (inScope) { movedOut.push({ id, hash: p.hash || '', path: p.path || '' }); next.delete(id); removed++; }
      }
    }

    /* ---------- 第四阶段：写入索引 ---------- */
    setPhase('write', '写入索引', 1);
    catalog.replaceAll(next, roots);
    catalog.flush();
    active.progress.done = 1;
    emit(true);

    const ms = Date.now() - job.startedAt;
    return finish({ mode, added, updated, removed, same, dateRefreshed, total: next.size, ms, cancelled: false, movedOut });
  } catch (e) {
    return finish({ mode, error: String(e && e.message || e), cancelled: false });
  } finally {
    active = null;
  }
}

function finish(summary) {
  if (active) active.progress.phase = 'done';
  const payload = { ...summary, at: Date.now() };
  emitter('scan:done', payload);
  return payload;
}

/** 索引里还有多少条目的拍摄日期是旧算法算的（启动时判断要不要自动补算） */
function staleDateCount() {
  let n = 0;
  for (const p of catalog.list()) {
    if ((p.dateVer || 0) < DATE_VER) n++;
  }
  return n;
}

module.exports = { run, cancel, status, isBusy, setEmitter, staleDateCount };
