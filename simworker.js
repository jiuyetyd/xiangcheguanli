/**
 * 相似扫描工作窗口脚本：图片解码 + dHash 计算都在这里（浏览器环境）进行。
 * 关键意义：Chromium 对个别畸形图片的原生解码可能整体崩溃渲染进程——
 * 崩溃只带走这个隐藏窗口，主进程照常存活，simscan 重建窗口后继续扫。
 */
(function () {
  'use strict';
  const bridge = window.simBridge;
  if (!bridge || !window.simcore) return;

  /* Windows 裸路径转 file:// URL（与 renderer.js 的 fileUrl 同款实现：
     encodeURI 不转义 # 和 ?，需手动补） */
  function fileUrlOf(p) {
    let u = String(p).replace(/\\/g, '/');
    if (!/^file:/.test(u)) u = 'file:///' + u.replace(/^\/+/, '');
    return encodeURI(u).replace(/#/g, '%23').replace(/\?/g, '%3F');
  }

  // 在途任务的 id 集合：abort 时清空，解码完成回传前检查（被清空即丢弃结果）
  let inflight = new Set();

  function decodeOne(item) {
    return new Promise((resolve) => {
      const img = new Image();
      let settled = false;
      const finish = (ph) => {
        if (settled) return;
        settled = true;
        img.src = '';   // 失败/完成的 img 置空释放引用
        resolve(ph);
      };
      img.onerror = () => finish(null);
      img.src = fileUrlOf(item.path);
      img.decode().then(() => {
        try {
          const c = document.createElement('canvas');
          c.width = 9; c.height = 8;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 9, 8);
          const px = ctx.getImageData(0, 0, 9, 8);
          finish(window.simcore.dHashFromRGBA(px.data, 9, 8));
        } catch (e) {
          finish(null);
        }
      }).catch(() => finish(null));
    });
  }

  bridge.onJob(async (job) => {
    // 聚类任务：全部解码完成后主进程把 items 发来执行 cluster（避免主进程同步跑 O(n²) 比对）
    if (job.cluster) {
      let groups = [];
      try { groups = window.simcore.cluster(job.items || []); } catch (e) { groups = []; }
      bridge.sendResult({ cluster: true, groups });
      return;
    }
    // 解码批次：{batchId, items:[{id,path,size}]}
    inflight = new Set((job.items || []).map(x => x.id));
    const done = [], skipped = [];
    for (const it of job.items || []) {
      if (!inflight.size) break;              // 收到 abort：丢弃在途
      const ph = await decodeOne(it);
      if (!inflight.size) break;              // 解码期间被 abort：结果丢弃
      if (ph) done.push({ id: it.id, ph }); else skipped.push(it.id);
    }
    if (inflight.size) {
      bridge.sendResult({ batchId: job.batchId, done, skipped });
    }
  });

  bridge.onAbort(() => { inflight.clear(); });
})();
