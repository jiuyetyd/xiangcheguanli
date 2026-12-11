/* faceworker.js — 人脸识别工作进程（Electron utilityProcess，纯 Node 环境）
 * 主进程发缩略图路径（800px PNG，已含方向矫正），本进程做检测+对齐+嵌入。
 * 坐标即缩略图像素空间，主进程侧用同一缩略图做裁剪展示，无需换算。
 */
const path = require('path');

let fe = null;          // faceengine（init 后加载，避免启动即占内存）
let abortFlag = false;

function post(msg) { try { process.parentPort.postMessage(msg); } catch (e) { /* ignore */ } }

process.parentPort.on('message', async (e) => {
  const msg = e.data || {};
  if (msg.type === 'init') {
    try {
      fe = require(path.join(__dirname, 'faceengine'));
      await fe.init(msg.modelsDir);
      post({ type: 'ready' });
    } catch (err) {
      post({ type: 'init-error', error: String(err && err.message || err) });
    }
    return;
  }
  if (msg.type === 'abort') { abortFlag = true; return; }
  if (msg.type === 'analyze') {
    const items = [];
    const skipped = [];
    for (const it of msg.batch || []) {
      if (abortFlag) { skipped.push(it.id); continue; }
      try {
        // it.src: 800px 缩略图 PNG 路径（已含方向矫正），坐标即缩略图像素空间
        const r = await fe.analyzeImage(it.src, { maxFaces: msg.maxFaces || 12 });
        // 特征向量转 base64 传输（utilityProcess 大负载消息不可靠）
        const faces = r.faces.map(f => ({
          x: f.x, y: f.y, w: f.w, h: f.h, s: f.s,
          emb: Buffer.from(f.emb.buffer, f.emb.byteOffset, f.emb.byteLength).toString('base64'),
        }));
        items.push({ id: it.id, w: r.w, h: r.h, faces });
      } catch (err) {
        skipped.push(it.id);
      }
    }
    post({ type: 'result', batchId: msg.batchId, items, skipped });
    if (abortFlag) { post({ type: 'aborted' }); abortFlag = false; }
  }
});
