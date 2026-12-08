/**
 * simcore.js 纯 Node 自测（不依赖 Electron，不出窗口）
 * 用例：
 *   1. 渐变 9×8 RGBA 的 dHash 输出 19 字符 'd1:' + 16 位 hex；
 *   2. 同一渐变加轻微噪声后 dHash 汉明距离 ≤ 6（理想为 0）；
 *   3. cluster：{a,b}（距离 2）分一组，{c}（距 a 20）不并入；多簇按 size 降序。
 * 运行：node scripts/test-simcore.js
 */
'use strict';
const assert = require('assert');
const simcore = require('../simcore');

/* ---- 用例 1+2：dHash ---- */
// 渐变图：r 随列递增，g 随行递增（保证行内相邻灰度严格递增，dHash 位全 1）
function makeRGBA(noise) {
  const w = 9, h = 8;
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 42;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff - 0.5) * 2; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i]     = Math.min(255, Math.max(0, x * 28 + (noise ? Math.round(rand() * 5) : 0)));
      data[i + 1] = Math.min(255, Math.max(0, y * 36 + (noise ? Math.round(rand() * 5) : 0)));
      data[i + 2] = 128 + (noise ? Math.round(rand() * 5) : 0);
      data[i + 3] = 255;
    }
  }
  return { data, w, h };
}

const clean = makeRGBA(false);
const noisy = makeRGBA(true);
const ph1 = simcore.dHashFromRGBA(clean.data, clean.w, clean.h);
const ph2 = simcore.dHashFromRGBA(noisy.data, noisy.w, noisy.h);

assert.ok(typeof ph1 === 'string' && ph1.length === 19, `dHash 输出长度应为 19，实际 ${ph1 && ph1.length}`);
assert.ok(ph1.startsWith('d1:'), `dHash 输出应以 d1: 开头，实际 ${JSON.stringify(ph1)}`);
assert.ok(/^d1:[0-9a-f]{16}$/.test(ph1), `dHash 输出应为 16 位 hex，实际 ${JSON.stringify(ph1)}`);
assert.ok(/^d1:[0-9a-f]{16}$/.test(ph2), '噪声图输出同样应为合法 d1: 格式');
const dist = simcore.hamming(ph1.slice(3), ph2.slice(3));
assert.ok(dist <= 6, `渐变与轻微噪声的汉明距离应 ≤6，实际 ${dist}`);
console.log(`[1] dHash 格式 OK：${ph1}`);
console.log(`[2] 渐变 vs 噪声 hamming=${dist}（≤6）OK`);

// 已知答案校验：全递增渐变的行内相邻比较应产生全 1 位 → hex 全 f
assert.strictEqual(ph1, 'd1:ffffffffffffffff', `递增渐变期望 d1:ffffffffffffffff，实际 ${ph1}`);

// hexToPair / popcount 抽查
assert.strictEqual(simcore.hexToPair('0123456789abcdef')[0], 0x01234567);
assert.strictEqual(simcore.hexToPair('0123456789abcdef')[1], 0x89abcdef);
assert.strictEqual(simcore.popcount(0xffffffff >>> 0), 32);
assert.strictEqual(simcore.popcount(0x80000000 >>> 0), 1);
assert.strictEqual(simcore.hamming('0000000000000000', '0000000000000003'), 2);
console.log('[extra] hexToPair / popcount / hamming 抽查 OK');

/* ---- 用例 3：cluster ---- */
// a=全0；b 距 a 为 2；c 距 a 为 20（距 b 22）；d,e,f 与 a,b 同簇（验证 size 降序）
const hexA = '0000000000000000';
const hexB = '0000000000000003';                                  // dist(a,b)=2
const hexC = '00000fffff000000';                                  // dist(a,c)=20
const hexD = '000000000000000c';                                  // dist(a,d)=2
const hexE = '0000000000000030';                                  // dist(a,e)=2
assert.strictEqual(simcore.hamming(hexA, hexB), 2);
assert.strictEqual(simcore.hamming(hexA, hexC), 20);

const groups = simcore.cluster([
  { id: 'a', hex: hexA }, { id: 'b', hex: hexB }, { id: 'c', hex: hexC },
  { id: 'd', hex: hexD }, { id: 'e', hex: hexE }, { id: 'f', hex: hexA },
]);
// 期望：{a,b,d,e,f}（5 个，距离均 ≤6）一组；{c}（距最近 20）size<2 被过滤
assert.deepStrictEqual(groups, [['a', 'b', 'd', 'e', 'f']], `cluster 结果不符：${JSON.stringify(groups)}`);
console.log(`[3] cluster OK：${JSON.stringify(groups)}（c 距离 20 未并入，size<2 簇已过滤）`);

// 空输入 / 单元素
assert.deepStrictEqual(simcore.cluster([]), []);
assert.deepStrictEqual(simcore.cluster([{ id: 'x', hex: hexA }]), []);
console.log('[extra] cluster 边界（空 / 单元素）OK');

console.log('\n全部通过 ✓');
