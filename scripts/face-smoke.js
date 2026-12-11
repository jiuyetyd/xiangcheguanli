/* face-smoke.js — faceengine 冒烟测试（纯 Node，无需 Electron） */
const path = require('path');
const fe = require('../faceengine');

const FIX = path.join(__dirname, 'fixtures');
const IMG = ['obama1.jpg', 'obama2.jpg', 'michelle.jpg', 'family.jpg'];

(async () => {
  console.log('[init]');
  const t0 = Date.now();
  await fe.init(path.join(__dirname, '..', 'models'));
  console.log('init', Date.now() - t0, 'ms');

  const results = {};
  for (const name of IMG) {
    const t = Date.now();
    const r = await fe.analyzeImage(path.join(FIX, name));
    results[name] = r;
    console.log(`\n${name}  ${r.w}x${r.h}  faces=${r.faces.length}  ${Date.now() - t}ms`);
    r.faces.forEach((f, i) => console.log(`  face${i}: box(${f.x},${f.y},${f.w},${f.h}) score=${f.s}`));
  }

  const e = (n, i) => results[n + '.jpg'].faces[i].emb;
  const c = (a, b, la, lb) => console.log(`cos(${la}, ${lb}) = ${fe.cosine(a, b).toFixed(4)}`);

  console.log('\n--- 相似度矩阵 ---');
  c(e('obama1', 0), e('obama2', 0), 'obama1', 'obama2');      // 同人 期望 >0.5
  c(e('obama1', 0), e('michelle', 0), 'obama1', 'michelle');  // 异人 期望 <0.35
  c(e('obama2', 0), e('michelle', 0), 'obama2', 'michelle');  // 异人 期望 <0.35
  // family 里找奥巴马（与 obama1 最高相似的脸）
  const fam = results['family.jpg'].faces.map((f, i) => ({ i, sim: fe.cosine(f.emb, e('obama1', 0)) })).sort((a, b) => b.sim - a.sim);
  console.log('family 与 obama1 最相似 face:', fam[0].i, fam[0].sim.toFixed(4), '| 次高:', fam[1].i, fam[1].sim.toFixed(4));
})().catch(e => { console.error('FAIL:', e); process.exit(1); });
