/* facesvc.js — 人脸识别编排（主进程侧）
 * 流程：catalog 待处理照片 → 生成 800px 缩略图（nativeImage，含方向矫正）
 *      → utilityProcess(faceworker.js) 检测+嵌入 → 特征向量落 faces.bin
 *      → 在线贪心聚类（质心余弦 ≥0.45 归组）→ 人脸框+pid 写回 catalog
 * 支持手动改名/合并/删除/归组，全量重聚类按分数排序 + 合并 pass。
 */
const path = require('path');
const fs = require('fs');
const { utilityProcess } = require('electron');
const catalog = require('./catalog');
const facestore = require('./facestore');
const imgutil = require('./imgutil');

/* ---------- 常量 ---------- */
const T_ASSIGN = 0.45;   // 归组阈值（同人余弦下限）
const T_MERGE = 0.55;    // 重聚类时簇合并阈值
const BATCH = 6;         // 每批派发张数
const THUMB_W = 800;     // 人脸检测用缩略图边长
const DIM = facestore.DIM;
const MAX_CRASHES = 3;

/* ---------- 注入依赖（main.js 提供） ---------- */
let deps = {
  modelsDir: 'models',
  getState: () => ({}),
  saveState: () => {},
  send: () => {},
  buildThumb: async () => null,
  thumbDir: () => '',
};

function init(d) { deps = { ...deps, ...d }; facestore.init(d.dataDir); }

/* ---------- 工具 ---------- */
function personsArr() {
  const st = deps.getState();
  if (!Array.isArray(st.persons)) st.persons = [];
  return st.persons;
}
function f32ToB64(v) { return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64'); }
function b64ToF32(s) {
  const buf = Buffer.from(String(s || ''), 'base64');
  const v = new Float32Array(DIM);
  for (let i = 0; i < DIM && i * 4 + 4 <= buf.length; i++) v[i] = buf.readFloatLE(i * 4);
  return v;
}
function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
function cos(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
function newPid() { return 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

/** 在线归组：返回 pid（命中现有质心或新建人物） */
function assignEmb(emb) {
  const persons = personsArr();
  let best = null, bs = -1;
  for (const per of persons) {
    if (!per.centroid) continue;
    const c = cos(emb, b64ToF32(per.centroid));
    if (c > bs) { bs = c; best = per; }
  }
  if (best && bs >= T_ASSIGN) {
    const cur = b64ToF32(best.centroid);
    const k = Math.max(1, best.k || 1);
    for (let i = 0; i < DIM; i++) cur[i] = cur[i] * k + emb[i];
    normalize(cur);
    best.centroid = f32ToB64(cur);
    best.k = k + 1;
    return best.pid;
  }
  const pid = newPid();
  persons.push({ pid, name: null, centroid: f32ToB64(Float32Array.from(emb)), k: 1 });
  return pid;
}

/* ---------- 任务状态 ---------- */
let job = null;
function isBusy() { return !!job; }
function cancel() { if (job) job.cancel = true; return true; }
function pendingCount() { return catalog.list().filter(p => p.kind !== 'video' && !p.fd).length; }
function status() {
  return {
    running: !!job,
    done: job ? job.done : 0,
    total: job ? job.total : 0,
    pending: pendingCount(),
    persons: personsArr().length,
    faces: catalog.list().reduce((n, p) => n + (p.faces ? p.faces.length : 0), 0),
  };
}

/* ---------- worker 消息协议 ---------- */
function forkWorker() {
  const child = utilityProcess.fork(path.join(__dirname, 'faceworker.js'), [], {
    serviceName: 'face-worker',
    stdio: 'inherit',   // worker 的 console 输出透传到主进程，便于诊断
  });
  const state = { ready: null, initError: null, pending: new Map(), exits: 0, exitWaiters: [] };
  state.ready = new Promise((resolve) => { state.readyResolve = resolve; });
  child.on('message', (msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'ready') { state.readyResolve(); return; }
    if (msg.type === 'init-error') { state.initError = msg.error; state.readyResolve(); return; }
    if (msg.type === 'result') {
      const r = state.pending.get(msg.batchId);
      state.pending.delete(msg.batchId);
      if (r) r(msg);
      return;
    }
    if (msg.type === 'aborted') { state.aborted = true; }
  });
  child.on('exit', (code) => {
    if (code) console.warn('[face-worker] 退出 code=' + code);
    // 崩溃/退出：唤醒所有等待中的批次（结果按失败处理）与 ready 等待
    for (const [, r] of state.pending) r(null);
    state.pending.clear();
    state.exited = true;
    state.readyResolve();
    for (const w of state.exitWaiters) w();
  });
  child._faceState = state;
  return child;
}

/* ---------- 主流程 ---------- */
async function run(opts = {}) {
  if (job) return { busy: true };
  const force = !!opts.force;
  const todo = catalog.list().filter(p => p.kind !== 'video' && (force || !p.fd));
  if (!todo.length) {
    deps.send('face:done', { done: 0, total: 0, skipped: 0, faces: 0, persons: personsArr().length, cancelled: false });
    return { ok: true, done: 0, total: 0 };
  }
  job = { cancel: false, done: 0, total: todo.length, skipped: 0, faces: 0, started: Date.now() };
  const beforePersons = personsArr().length;
  let crashes = 0;
  let worker = null;
  const processed = new Set();   // 崩溃重跑时跳过已处理条目

  const aborted = () => job.cancel || crashes >= MAX_CRASHES;

  try {
    while (!aborted()) {
      worker = forkWorker();
      worker.postMessage({ type: 'init', modelsDir: deps.modelsDir });   // 先发 init，worker 加载模型后回 ready
      await new Promise((resolve) => {
        const to = setTimeout(() => { worker._faceState.initError = worker._faceState.initError || 'worker 就绪超时'; resolve(); }, 30000);
        worker._faceState.ready.then(() => { clearTimeout(to); resolve(); });
      });
      if (worker._faceState.initError) { job.error = '模型加载失败：' + worker._faceState.initError; break; }
      crashes = 0;

      // 分批派发
      let i = 0;
      while (i < todo.length && !aborted()) {
        const slice = todo.slice(i, i + BATCH).filter(p => !processed.has(p.id));
        i += BATCH;
        const batch = [];
        for (const p of slice) {
          processed.add(p.id);
          if (!fs.existsSync(p.path)) { job.skipped++; job.done++; continue; }
          try {
            const buf = await deps.buildThumb(p, THUMB_W);
            if (!buf) { job.skipped++; job.done++; continue; }
            // buildThumb 的缓存写盘是异步的，等文件落地（最多 3s）再交给 worker 读路径
            const tp = path.join(deps.thumbDir(), `${p.id}_${THUMB_W}.png`);
            let ok = false;
            for (let t = 0; t < 30; t++) {
              try { if (fs.statSync(tp).size > 0) { ok = true; break; } } catch (e) {}
              await new Promise(r => setTimeout(r, 100));
            }
            if (!ok) { job.skipped++; job.done++; continue; }
            batch.push({ id: p.id, src: tp });
          } catch (e) { job.skipped++; job.done++; }
        }
        if (!batch.length) continue;
        if (job.cancel) { worker.postMessage({ type: 'abort' }); break; }
        const st8 = worker._faceState;
        st8.seq = (st8.seq || 0) + 1;
        const bid = st8.seq;
        const res = await new Promise((resolve) => {
          worker._faceState.pending.set(bid, resolve);
          worker.postMessage({ type: 'analyze', batchId: bid, batch });
        });
        if (!res) { crashes++; console.warn('[facesvc] 批次无响应，crashes=', crashes); break; }   // worker 崩溃/退出：重建续扫（未处理项仍在 todo 里）
        for (const it of res.items || []) applyResult(it);
        job.skipped += (res.skipped || []).length;
        job.done += batch.length;
        if (job.done % (BATCH * 2) === 0 || job.done >= job.total) {
          deps.saveState();
          deps.send('face:progress', { done: job.done, total: job.total, faces: job.faces });
        }
        await new Promise(r => setImmediate(r));
      }
      break;
    }
  } catch (e) {
    job.error = String(e && e.message || e);
  } finally {
    try { if (worker) worker.postMessage({ type: 'abort' }); } catch (e) {}
    setTimeout(() => { try { if (worker) worker.kill(); } catch (e) {} }, 3000);
    catalog.flush();
    deps.saveState();
    const summary = {
      done: job.done, total: job.total, skipped: job.skipped, faces: job.faces,
      newPersons: personsArr().length - beforePersons,
      persons: personsArr().length,
      cancelled: job.cancel,
      error: job.error || undefined,
      ms: Date.now() - job.started,
    };
    deps.send('face:done', summary);
    job = null;
    return { ok: true, ...summary };
  }
}

/** 把 worker 结果写进 catalog + 特征落盘 + 归组 */
function embFromB64(s) {
  const b = Buffer.from(String(s || ''), 'base64');
  const v = new Float32Array(b.length / 4);
  for (let i = 0; i < v.length; i++) v[i] = b.readFloatLE(i * 4);
  return v;
}
function applyResult(it) {
  const p = catalog.get(it.id);
  if (!p) return;
  try {
    const embs = (it.faces || []).map(f => (typeof f.emb === 'string' ? embFromB64(f.emb) : f.emb));
    p.faces = (it.faces || []).map(f => ({ x: f.x, y: f.y, w: f.w, h: f.h, s: f.s, pid: null }));
    // 无论有无脸都写一条 n=0..n 的记录并标记 fd，避免无脸照片永远被当作“待识别”
    const fd = facestore.append(it.id, embs);
    p.fd = fd; p.fdTw = THUMB_W; p.fdVer = 1;
    if (embs.length) {
      p.faces.forEach((f, idx) => { f.pid = assignEmb(embs[idx]); });
      job.faces += p.faces.length;
    }
  } catch (e) { job.skipped++; }
  catalog.save();
}

/* ---------- 人物管理 ---------- */
function listPersons() {
  const persons = personsArr();
  const agg = new Map();
  for (const p of catalog.list()) {
    if (!p.faces) continue;
    for (const f of p.faces) {
      if (!f.pid) continue;
      const c = agg.get(f.pid) || { count: 0, coverId: null, area: 0 };
      c.count++;
      const area = f.w * f.h;
      if (area > c.area) { c.area = area; c.coverId = p.id; }
      agg.set(f.pid, c);
    }
  }
  const seen = new Set();
  const out = [];
  persons.forEach((x, i) => {
    const a = agg.get(x.pid);
    const count = a ? a.count : 0;
    if (!count && !x.name) return;   // 没照片也没名字：不出现在界面
    seen.add(x.pid);
    out.push({ pid: x.pid, name: x.name || null, seq: i, count, coverId: a ? a.coverId : null });
  });
  return out;
}

function rename(pid, name) {
  const per = personsArr().find(x => x.pid === pid);
  if (!per) return { ok: false };
  per.name = String(name || '').trim().slice(0, 30) || null;
  deps.saveState();
  return { ok: true, name: per.name };
}

function mergePersons(pidA, pidB) {
  if (pidA === pidB) return { ok: false };
  const persons = personsArr();
  const a = persons.find(x => x.pid === pidA), b = persons.find(x => x.pid === pidB);
  if (!a || !b) return { ok: false };
  // 质心按样本数加权合并
  const ka = Math.max(1, a.k || 1), kb = Math.max(1, b.k || 1);
  const ca = b64ToF32(a.centroid), cb = b64ToF32(b.centroid);
  const sum = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) sum[i] = ca[i] * ka + cb[i] * kb;
  normalize(sum);
  a.centroid = f32ToB64(sum); a.k = ka + kb;
  if (!a.name && b.name) a.name = b.name;
  // B 的脸全部改挂 A
  for (const p of catalog.list()) {
    if (!p.faces) continue;
    for (const f of p.faces) if (f.pid === pidB) { f.pid = pidA; }
  }
  personsArr().splice(persons.indexOf(b), 1);
  catalog.flush(); deps.saveState();
  return { ok: true };
}

function deletePerson(pid) {
  const persons = personsArr();
  const idx = persons.findIndex(x => x.pid === pid);
  if (idx < 0) return { ok: false };
  for (const p of catalog.list()) {
    if (!p.faces) continue;
    for (const f of p.faces) if (f.pid === pid) { f.pid = null; }
  }
  persons.splice(idx, 1);
  catalog.flush(); deps.saveState();
  return { ok: true };
}

/** 手动归组：pid='__new__' 以该脸特征新建人物；null 取消关联 */
function assignFace(id, idx, pid) {
  const p = catalog.get(id);
  if (!p || !Array.isArray(p.faces) || !p.faces[idx]) return { ok: false };
  if (!p.fd) return { ok: false, error: '该照片尚未做过人脸识别' };
  if (pid === '__new__') {
    const embs = facestore.readEmbs(p.fd.o, p.fd.n);
    const emb = embs[idx];
    if (!emb) return { ok: false, error: '特征缺失，请先重新识别' };
    pid = newPid();
    personsArr().push({ pid, name: null, centroid: f32ToB64(Float32Array.from(emb)), k: 1 });
  }
  p.faces[idx].pid = pid || null;
  catalog.save(); deps.saveState();
  return { ok: true, pid: p.faces[idx].pid };
}

/** 详情页人脸裁剪图（基于 800px 缩略图，坐标同缩略图空间） */
async function faceCrops(id) {
  const p = catalog.get(id);
  if (!p || !Array.isArray(p.faces) || !p.faces.length) return { faces: [] };
  try {
    const buf = await deps.buildThumb(p, THUMB_W);
    if (!buf) return { faces: [] };
    const tp = path.join(deps.thumbDir(), `${id}_${THUMB_W}.png`);
    // buildThumb 的缓存写盘是异步的，等文件落地（最多 2s）
    for (let t = 0; t < 20; t++) {
      try { if (fs.statSync(tp).size > 0) break; } catch (e) {}
      await new Promise(r => setTimeout(r, 100));
    }
    const img = imgutil.decodeImage(tp);
    const persons = personsArr();
    const out = p.faces.map((f, i) => {
      let url = null;
      try { url = 'data:image/png;base64,' + imgutil.cropPNG(img.rgb, img.w, img.h, f, 120).toString('base64'); } catch (e) {}
      const per = persons.find(x => x.pid === f.pid);
      return { i, url, pid: f.pid || null, name: per ? per.name : null, s: f.s };
    });
    return { faces: out };
  } catch (e) {
    return { faces: [] };
  }
}

/* ---------- 全量重聚类 ---------- */
function recluster() {
  if (job) return { busy: true };
  const persons = personsArr();
  const oldPersons = persons.map(x => ({ pid: x.pid, name: x.name, centroid: x.centroid ? b64ToF32(x.centroid) : null }));
  // 收集全部人脸特征
  const emap = facestore.index();
  const faces = [];
  for (const p of catalog.list()) {
    if (!p.faces || !p.fd) continue;
    const rec = emap.get(p.id);
    if (!rec || rec.n < p.faces.length) continue;
    const embs = facestore.readEmbs(rec.o, rec.n);
    p.faces.forEach((f, i) => { if (embs[i]) faces.push({ p, i, f, emb: embs[i] }); });
  }
  if (!faces.length) return { ok: true, persons: 0, faces: 0 };
  faces.sort((a, b) => b.f.s - a.f.s);

  // 贪心归组
  const clusters = [];
  for (const fc of faces) {
    let best = null, bs = -1;
    for (const c of clusters) {
      const sim = cos(fc.emb, c.centroid);
      if (sim > bs) { bs = sim; best = c; }
    }
    if (best && bs >= T_ASSIGN) { addMember(best, fc.emb); best.members.push(fc); }
    else clusters.push({ centroid: Float32Array.from(fc.emb), members: [fc] });
  }
  // 合并 pass
  let merged = true;
  while (merged) {
    merged = false;
    outer:
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        if (cos(clusters[i].centroid, clusters[j].centroid) >= T_MERGE) {
          for (const fc of clusters[j].members) clusters[i].members.push(fc);
          recomputeCentroid(clusters[i]);
          clusters.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  // 名字继承（旧质心 vs 新质心）
  const usedPids = new Set();
  const nextPersons = [];
  clusters.forEach((c, ci) => {
    let pid = null, name = null;
    if (c.members.length >= 2) {   // 单脸簇不继承名字，避免误占
      let bestOld = null, bs = -1;
      for (const op of oldPersons) {
        if (!op.name || !op.centroid) continue;
        const sim = cos(c.centroid, op.centroid);
        if (sim > bs) { bs = sim; bestOld = op; }
      }
      if (bestOld && bs >= T_ASSIGN && !usedPids.has(bestOld.pid)) { pid = bestOld.pid; name = bestOld.name; }
    }
    if (!pid) pid = newPid() + ci.toString(36);
    usedPids.add(pid);
    nextPersons.push({ pid, name, centroid: f32ToB64(c.centroid), k: c.members.length });
    for (const fc of c.members) fc.f.pid = pid;
  });
  persons.length = 0;
  nextPersons.forEach(x => persons.push(x));
  // 压缩特征文件：只保留现存条目
  const keep = new Set(catalog.list().filter(p => p.fd).map(p => p.id));
  facestore.compact(keep);
  catalog.flush(); deps.saveState();
  return { ok: true, persons: nextPersons.length, faces: faces.length };
}

function addMember(cluster, emb) {
  for (let i = 0; i < DIM; i++) cluster.centroid[i] += emb[i];
  normalize(cluster.centroid);
}
function recomputeCentroid(cluster) {
  const sum = new Float32Array(DIM);
  for (const m of cluster.members) for (let i = 0; i < DIM; i++) sum[i] += m.emb[i];
  normalize(sum);
  cluster.centroid = sum;
}

module.exports = {
  init, run, cancel, isBusy, status, pendingCount,
  listPersons, rename, mergePersons, deletePerson, assignFace, faceCrops, recluster,
};
