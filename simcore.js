/**
 * 相似照片扫描 —— 纯逻辑核心（无 Electron 依赖）
 * 同时被两处使用：
 *   1. 工作窗口（浏览器环境，挂到 window.simcore）—— dHash 计算 + 聚类
 *   2. 测试脚本（Node 环境，module.exports）—— 单元自测
 * dHash 与 hamming 的位运算、'd1:' + 16hex 编码格式沿用 1.6.x 主进程实现，
 * 保证旧索引里已缓存的 ph 直接兼容，不需要重算。
 */
(function (global) {
  'use strict';

  const MAX_DIST = 6;   // 汉明距离阈值：≤6 判为相似

  /* ---------- dHash：RGBA 像素（canvas getImageData 格式）→ 'd1:' + 16hex ---------- */

  // RGBA 灰度：r=+0, g=+1, b=+2（与旧版 BGRA 位图的通道偏移不同，勿混用）
  function dHashFromRGBA(data, w, h) {
    if (!data || w < 9 || h < 8) return null;
    const stride = w * 4;
    const gray = (x, y) => {
      const i = y * stride + x * 4;
      return (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
    };
    const bits = new Array(64);
    let k = 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        bits[k++] = gray(x + 1, y) > gray(x, y) ? 1 : 0;   // 9×8 逐行比较相邻灰度
      }
    }
    let hex = '';
    for (let i = 0; i < 64; i += 4) {
      hex += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
    }
    return 'd1:' + hex;
  }

  /* ---------- 汉明距离（32bit 分段 popcount，避免 BigInt） ---------- */

  // 16 位 hex → [高 32bit, 低 32bit]
  function hexToPair(hex) {
    return [parseInt(hex.slice(0, 8), 16), parseInt(hex.slice(8, 16), 16)];
  }

  function popcount(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0F0F0F0F;
    return (x * 0x01010101) >>> 24;
  }

  function hamming(a, b) {
    const pa = hexToPair(a), pb = hexToPair(b);
    return popcount((pa[0] ^ pb[0]) >>> 0) + popcount((pa[1] ^ pb[1]) >>> 0);
  }

  /* ---------- 聚类（并查集，O(n²) 比对在调用方保证不在主进程跑） ---------- */

  /**
   * @param {Array<{id, hex}>} items
   * @returns {Array<Array>} size≥2 的簇，按簇大小降序
   */
  function cluster(items) {
    const n = items.length;
    const parent = new Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const pairs = items.map(it => hexToPair(it.hex));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (popcount((pairs[i][0] ^ pairs[j][0]) >>> 0) + popcount((pairs[i][1] ^ pairs[j][1]) >>> 0) <= MAX_DIST) {
          const ri = find(i), rj = find(j);
          if (ri !== rj) parent[ri] = rj;
        }
      }
    }
    const map = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (!map.has(r)) map.set(r, []);
      map.get(r).push(items[i].id);
    }
    const groups = [...map.values()].filter(g => g.length >= 2);
    groups.sort((a, b) => b.length - a.length);   // 每簇按 size 降序
    return groups;
  }

  const api = { MAX_DIST, dHashFromRGBA, hexToPair, popcount, hamming, cluster };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.simcore = api;
})(typeof window !== 'undefined' ? window : globalThis);
