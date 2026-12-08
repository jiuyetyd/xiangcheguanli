/**
 * 相似照片扫描编排器 —— dHash 解码在工作窗口（隐藏 BrowserWindow）中进行。
 *
 * 为什么要分离：主进程用 nativeImage 解码时，个别畸形图片可让原生解码整体
 * 崩溃带走整个应用（实测 1.6.x 在 1,150 / 6,400 张两批上进程直接消失）。
 * 现在解码 + 聚类都在工作窗口的渲染进程里跑，崩溃只损失一个窗口：
 *   - 崩溃时在途批次的所有 id 记入 skipSet（本次不重试，避免反复带崩）；
 *   - 重建工作窗口后继续取下一批；
 *   - 连续崩溃 ≥5 次中止，返回已算完部分 + error:'解码异常中止'。
 *
 * 与 scanner.js 同一套约定：同一时刻只允许一个任务；可取消（token）；进度经 emitter 上报；
 * ph 写回经 main 注入的 sink（main 侧批量收集后 catalog.upsert + flush）。
 */

const MAX_FILE = 60 * 1024 * 1024;   // 大文件上限 60MB，超过跳过
const BATCH_SIZE = 8;                // 每批派发给工作窗口的张数
const MAX_CRASHES = 5;               // 连续崩溃上限：达到即中止

let emitter = () => {};
let sink = () => {};
let workerFactory = null;            // main 注入：() => { win }（窗口不存在时重建）
let active = null;

function setEmitter(fn) { emitter = typeof fn === 'function' ? fn : () => {}; }
function setSink(fn) { sink = typeof fn === 'function' ? fn : () => {}; }
function setWorkerFactory(fn) { workerFactory = typeof fn === 'function' ? fn : null; }
function isBusy() { return !!active; }

function cancel() {
  if (!active) return false;
  active.token.cancel = true;
  // 通知工作窗口丢弃在途解码（窗口可能已崩或不存在，忽略错误）
  const w = active.worker;
  try {
    if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) {
      w.webContents.send('sim-abort');
    }
  } catch (e) { /* 忽略 */ }
  return true;
}

/* ---------- main 侧事件入口（ipcMain 转发进来） ---------- */

/** 工作窗口回传批次/聚类结果（main 的 ipcMain.on('sim-result') 转发） */
function onWorkerResult(payload) {
  const a = active;
  if (!a || !a.onResult) return;
  a.onResult(payload);
}

/** 工作窗口渲染进程崩溃（main 的 'render-process-gone' 调用） */
function onWorkerGone() {
  const a = active;
  if (!a || !a.onGone) return;   // 空闲时崩溃：无需恢复，下次 run 会重建
  a.onGone();
}

/* ---------- 主流程 ---------- */

/**
 * @param {Array<{id,path,size,ph?}>} photos  ph 已存在的直接参与聚类，不再解码
 * @returns {Promise<{total,decoded,skipped,groups,cancelled,error?}>}
 */
async function run(photos) {
  if (active) return { busy: true };
  const token = { cancel: false };
  active = { token, startedAt: Date.now() };

  const total = Array.isArray(photos) ? photos.length : 0;
  let done = 0, decoded = 0, skipped = 0;
  const items = [];            // [{id, hex}]（去掉 'd1:' 前缀）
  const skipSet = new Set();   // 崩溃批次的 id：本次不重试
  const pending = new Map();   // batchId -> { ids:Set, resolve }
  let consecutiveCrashes = 0;
  let worker = null;
  let workerReady = null;      // 工作页面 did-finish-load 的 Promise：就绪前 send 会丢消息
  let batchSeq = 0;
  let clusterWaiter = null;    // 聚类结果的 Promise resolve

  const aborted = () => token.cancel || consecutiveCrashes >= MAX_CRASHES;

  function ensureWorker() {
    if (worker && !worker.isDestroyed() && worker.webContents && !worker.webContents.isDestroyed()) return worker;
    if (!workerFactory) throw new Error('工作窗口工厂未注入');
    const w = workerFactory();
    worker = (w && w.win) ? w.win : null;
    if (!worker || worker.isDestroyed()) { worker = null; throw new Error('工作窗口创建失败'); }
    workerReady = (w && w.ready) ? w.ready : Promise.resolve();
    return worker;
  }

  // 崩溃恢复：在途批全部记入 skipSet 并唤醒等待者，重建窗口后由主循环继续
  function handleGone() {
    worker = null;
    active.worker = null;
    for (const [bid, p] of pending) {
      for (const id of p.ids) skipSet.add(id);
      pending.delete(bid);
      p.resolve('crash');
    }
    if (clusterWaiter) { const r = clusterWaiter; clusterWaiter = null; r([]); }   // 聚类中崩溃：放弃聚类
    consecutiveCrashes++;
    if (consecutiveCrashes < MAX_CRASHES) {
      try { ensureWorker(); active.worker = worker; } catch (e) { consecutiveCrashes = MAX_CRASHES; }   // 重建失败也走中止
    }
  }

  function sendBatch(batch) {
    const bid = ++batchSeq;
    return new Promise((resolve) => {
      pending.set(bid, { ids: new Set(batch.map(x => x.id)), resolve });
      // 页面未加载完成前 webContents.send 会静默丢消息——先等 did-finish-load
      const ready = workerReady || Promise.resolve();
      ready.then(() => {
        if (token.cancel || aborted()) {   // 等待期间被取消/中止
          const p0 = pending.get(bid);
          if (p0) { for (const id of p0.ids) skipSet.add(id); pending.delete(bid); p0.resolve('cancel'); }
          return;
        }
        try {
          worker.webContents.send('sim-job', { batchId: bid, items: batch });
        } catch (e) {
          const p = pending.get(bid);
          if (p) {
            for (const id of p.ids) skipSet.add(id);
            pending.delete(bid);
            p.resolve('sendfail');
          }
        }
      }).catch(() => {
        const p = pending.get(bid);
        if (p) { for (const id of p.ids) skipSet.add(id); pending.delete(bid); p.resolve('readyfail'); }
      });
    });
  }

  function onResult(payload) {
    if (!payload) return;
    if (payload.cluster) {
      if (clusterWaiter) { const r = clusterWaiter; clusterWaiter = null; r(payload.groups || []); }
      return;
    }
    const p = pending.get(payload.batchId);
    if (!p) return;
    for (const d of payload.done || []) {
      if (p.ids.has(d.id) && typeof d.ph === 'string' && d.ph.length === 19 && d.ph.startsWith('d1:')) {
        sink(d.id, d.ph);
        items.push({ id: d.id, hex: d.ph.slice(3) });
        decoded++;
      }
    }
    for (const id of payload.skipped || []) {
      if (p.ids.has(id)) skipped++;
    }
    pending.delete(payload.batchId);
    p.resolve('ok');
    consecutiveCrashes = 0;   // 有一批成功跑完，“连续崩溃”计数清零
  }

  active.onResult = onResult;
  active.onGone = handleGone;
  active.worker = null;   // handleGone/cancel 里经 active.worker 访问

  // 预分类：已有 ph 的直接进聚类；超大文件直接跳过；其余排队解码
  const queue = [];
  for (const p of photos || []) {
    const ph = p.ph || '';
    if (ph.length === 19 && ph.startsWith('d1:')) {
      items.push({ id: p.id, hex: ph.slice(3) });
      done++;
      continue;
    }
    if (!p.size || p.size > MAX_FILE) { skipped++; done++; continue; }
    queue.push({ id: p.id, path: p.path, size: p.size });
  }

  try {
    ensureWorker();
    active.worker = worker;
    let i = 0;
    while (i < queue.length && !aborted()) {
      const batch = queue.slice(i, i + BATCH_SIZE);
      i += BATCH_SIZE;
      await sendBatch(batch);
      done += batch.length;
      if (token.cancel) { try { worker.webContents.send('sim-abort'); } catch (e) { /* 忽略 */ } }
      emitter('sim:progress', { done, total });
      await new Promise(r => setImmediate(r));   // 每批让出主线程，IPC 事件先处理
    }
    // 主循环正常退出（含取消/中止）后，还没派发的部分计入 skipped
    skipped += queue.length - Math.min(i, queue.length);
  } catch (e) {
    // 工作窗口创建失败（尚未派发任何批次）：剩余队列全部计入 skipped
    skipped += queue.length;
  }

  // 聚类：发给工作窗口执行（几千张的 O(n²) 比对别在主进程同步跑）
  // 注意 onResult 在聚类结束前必须保持挂载（'sim-result' 要经它唤醒 clusterWaiter）
  let groups = [];
  if (items.length > 1) {
    try {
      const w = ensureWorker();
      groups = await new Promise((resolve) => {
        clusterWaiter = resolve;
        (workerReady || Promise.resolve()).then(() => {
          try {
            if (token.cancel || aborted()) { clusterWaiter = null; resolve([]); return; }
            w.webContents.send('sim-job', { cluster: true, items });
          } catch (e) {
            clusterWaiter = null;
            resolve([]);
          }
        }).catch(() => { clusterWaiter = null; resolve([]); });
      });
    } catch (e) { groups = []; }   // 窗口不可用：放弃聚类，仍返回已算完的哈希
  }

  active.onResult = null;
  active.onGone = null;

  const payload = { total, decoded, skipped, groups, cancelled: token.cancel, at: Date.now() };
  if (consecutiveCrashes >= MAX_CRASHES) payload.error = '解码异常中止';
  active = null;
  emitter('sim:done', payload);
  return payload;
}

module.exports = {
  run, cancel, isBusy, setEmitter, setSink,
  setWorkerFactory, onWorkerResult, onWorkerGone,
};
