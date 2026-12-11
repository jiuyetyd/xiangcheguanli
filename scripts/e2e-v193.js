/* v1.9.3 隔离端到端测试：人脸识别人物聚类 + 人物相册 + 详情归组
 * 使用 dist/win-unpacked 新版本程序，独立 data-dir，绝不碰用户真实库。
 */
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_ROOT = path.join(ROOT, 'tmp-e2e-v193');
const MEDIA = path.join(TEST_ROOT, 'media');
const DATA = path.join(TEST_ROOT, 'data');
const ROOT_A = path.join(MEDIA, 'A');
const ROOT_B = path.join(MEDIA, 'B_2023');
const FIX = path.join(__dirname, 'fixtures');
const PORT = 9335;
const APP = path.join(ROOT, 'dist', 'win-unpacked', '九爷相册管理.exe');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

function setup() {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  for (const d of [ROOT_A, ROOT_B, DATA]) fs.mkdirSync(d, { recursive: true });
  const files = [
    [ROOT_A, 'obama1.jpg', path.join(FIX, 'obama1.jpg')],
    [ROOT_A, 'obama2.jpg', path.join(FIX, 'obama2.jpg')],
    [ROOT_B, 'michelle.jpg', path.join(FIX, 'michelle.jpg')],
    [ROOT_B, 'family.jpg', path.join(FIX, 'family.jpg')],
  ];
  for (const [dir, name, src] of files) fs.copyFileSync(src, path.join(dir, name));
  fs.writeFileSync(path.join(ROOT_A, 'IMG_blank1.png'), PNG);
  fs.writeFileSync(path.join(ROOT_B, 'IMG_blank2.png'), PNG);
  const p = (id, dir, name, date, dateSrc, extra = {}) => ({
    id, path: path.join(dir, name), name, size: fs.statSync(path.join(dir, name)).size,
    mtime: Date.parse(date), date: Date.parse(date), dateSrc, dateVer: 5,
    width: 1200, height: 800, root: dir, hash: `h_${id}`, ...extra,
  });
  const photos = {};
  for (const x of [
    p('p1', ROOT_A, 'obama1.jpg', '2020-01-01T10:00:00+08:00', 'fs'),
    p('p2', ROOT_A, 'obama2.jpg', '2020-01-02T10:00:00+08:00', 'fs'),
    p('p3', ROOT_B, 'michelle.jpg', '2020-01-03T10:00:00+08:00', 'fs'),
    p('p4', ROOT_B, 'family.jpg', '2020-01-04T10:00:00+08:00', 'fs'),
    p('p5', ROOT_A, 'IMG_blank1.png', '2020-01-05T10:00:00+08:00', 'fs'),
    p('p6', ROOT_B, 'IMG_blank2.png', '2020-01-06T10:00:00+08:00', 'fs'),
  ]) photos[x.id] = x;
  fs.writeFileSync(path.join(DATA, 'catalog.json'), JSON.stringify({
    version: 2, folders: [ROOT_A, ROOT_B], photos, indexedAt: Date.now(), builtAt: Date.now(),
  }));
  fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({
    favorites: [], albums: [], trashed: [], folders: [ROOT_A, ROOT_B],
    tags: [], photoTags: {}, persons: [],
    settings: { theme: 'light', autoPlaySec: 3, thumbQuality: 'balanced' }, metaCache: {},
  }));
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function cdpConnect() {
  let target = null;
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      target = list.find(t => t.type === 'page' && /index\.html/.test(t.url || ''));
      if (target && target.webSocketDebuggerUrl) break;
    } catch (e) {}
    await sleep(200);
  }
  if (!target) throw new Error('未找到主窗口 CDP 目标');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP 超时：' + method)); } }, 60000);
  });
  const evaluate = async (body) => {
    for (let t = 0; t < 10; t++) {
      try {
        const r = await send('Runtime.evaluate', {
          expression: `(async()=>{ ${body} })()`, awaitPromise: true, returnByValue: true,
        });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
        return r.result.value;
      } catch (e) {
        if (/context was destroyed|Cannot find context|target closed/i.test(String(e && e.message))) { await sleep(300); continue; }
        throw e;
      }
    }
    throw new Error('evaluate 重试耗尽');
  };
  return { ws, evaluate };
}

async function main() {
  setup();
  if (!fs.existsSync(APP)) throw new Error('缺少测试程序：' + APP);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = spawn(APP, [`--remote-debugging-port=${PORT}`, `--data-dir=${DATA}`], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  proc.stdout.on('data', d => { output += d.toString(); });
  proc.stderr.on('data', d => { output += d.toString(); });
  const results = [];
  const check = async (name, fn) => {
    try {
      const ok = await fn();
      results.push({ name, ok });
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
    } catch (e) {
      results.push({ name, ok: false, error: String(e && e.message || e) });
      console.log(`FAIL  ${name}  ${e && e.message || e}`);
    }
  };

  try {
    const cdp = await cdpConnect();
    const ev = cdp.evaluate;
    const thumbCount = () => ev(`
      await new Promise(r=>setTimeout(r,120));
      return document.querySelectorAll('.thumb').length;
    `);
    const gotoPeople = () => ev(`
      document.querySelector('.nav-item[data-page="people"]').click();
      await new Promise(r=>setTimeout(r,150)); return true;
    `);

    await ev(`
      for (let i=0;i<80 && document.querySelector('#cntAll')?.textContent!=='6';i++) await new Promise(r=>setTimeout(r,100));
      return document.querySelector('#cntAll')?.textContent;
    `);
    await check('初始载入 6 条索引', async () => (await thumbCount()) === 6);

    await check('人物页入口与工具条存在', async () => {
      await gotoPeople();
      const t = await ev(`return { nav: !!document.querySelector('.nav-item[data-page="people"]'), bar: (document.querySelector('.cat-toolbar')||{}).textContent || null };`);
      if (!t.bar || !t.bar.includes('待识别')) console.log('  工具条：' + JSON.stringify(t));
      return !!t.bar && t.bar.includes('待识别');
    });

    // 启动 4.5s 后会自动触发人脸识别；在 Node 侧轮询，避免单次 evaluate 超时
    await check('人脸识别自动完成（4 张照片 7 张脸）', async () => {
      let st = null;
      for (let i = 0; i < 150; i++) {
        st = await ev(`return await window.api.faceStatus();`);
        if (!st.running && st.pending === 0 && st.faces >= 7) break;
        if (!st.running && st.pending > 0) await ev(`return await window.api.faceRun({});`);
        await sleep(1200);
      }
      if (!st || st.faces !== 7) console.log('  识别状态：' + JSON.stringify(st));
      return !!st && st.faces === 7 && st.pending === 0;
    });

    await check('人物数量 ≥2 且拓扑正确（有人物 ≥3 张与 ≥2 张）', async () => {
      const r = await ev(`
        const l=(await window.api.faceList()).persons;
        return { n:l.length, counts:l.map(x=>x.count), pids:l.map(x=>x.pid) };
      `);
      if (!(r.n >= 2 && r.counts.some(c => c >= 3) && r.counts.some(c => c >= 2))) {
        console.log('  人物：' + JSON.stringify(r));
      }
      return r.n >= 2 && r.counts.some(c => c >= 3) && r.counts.some(c => c >= 2);
    });

    await check('人物卡片渲染（≥2 张卡）', async () => {
      await gotoPeople();
      return await ev(`return document.querySelectorAll('.person').length >= 2;`);
    });

    await check('点击人物卡进入浏览（数量一致 + 返回条 + 操作条）', async () => {
      return await ev(`
        const cards=[...document.querySelectorAll('.person')];
        const target=cards.find(c=>parseInt(c.querySelector('.ct').textContent)>=3)||cards[0];
        const expect=parseInt(target.querySelector('.ct').textContent);
        target.click();
        await new Promise(r=>setTimeout(r,220));
        const shown=document.querySelectorAll('.thumb').length;
        return { ok: shown===expect && !!document.querySelector('#personBack') && !!document.querySelector('.person-actions'), expect, shown };
      `).then(r => { if (!r.ok) console.log('  期望 ' + r.expect + ' 实际 ' + r.shown); return r.ok; });
    });

    await check('重命名人物生效', async () => {
      return await ev(`
        const l=(await window.api.faceList()).persons;
        const big=l.find(x=>x.count>=3)||l[0];
        const r=await window.api.faceRename(big.pid,'奥巴马');
        const l2=(await window.api.faceList()).persons;
        const p2=l2.find(x=>x.pid===big.pid);
        document.querySelector('.nav-item[data-page="people"]').click();
        await new Promise(r2=>setTimeout(r2,160));
        return { ok: r.ok && !!p2 && p2.name==='奥巴马' && document.body.textContent.includes('奥巴马'), name: p2 && p2.name };
      `).then(r => { if (!r.ok) console.log('  重命名：' + JSON.stringify(r)); return r.ok; });
    });

    await check('详情页显示人脸裁剪图与归组下拉', async () => {
      return await ev(`
        document.querySelector('.nav-item[data-page="all"]').click();
        await new Promise(r=>setTimeout(r,160));
        const el=document.querySelector('.thumb[data-open="p1"]');
        if(!el) return false;
        el.click();
        await new Promise(r=>setTimeout(r,200));
        document.querySelector('#vInfo').click();
        await new Promise(r=>setTimeout(r,300));
        let ok=false;
        for(let i=0;i<50;i++){
          const img=document.querySelector('#detailFaces img');
          const sel=document.querySelector('#detailFaces select');
          if(img&&sel){ok=true;break;}
          await new Promise(r=>setTimeout(r,200));
        }
        const dc=document.querySelector('#detailClose'); if(dc) dc.click();
        const vc=document.querySelector('#vClose'); if(vc) vc.click();
        return ok;
      `);
    });

    const newPid = await ev(`
      const r=await window.api.faceAssign('p3',0,'__new__');
      return { ok: r.ok, pid: r.pid || null, err: r.error || null };
    `).then(r => { if (!r.ok) console.log('  归组：' + JSON.stringify(r)); return r.ok ? r.pid : null; });
    await check('详情页手动归组：新建人物成功', async () => {
      if (!newPid) return false;
      return await ev(`
        const l=(await window.api.faceList()).persons;
        const np=l.find(x=>x.pid===${JSON.stringify(newPid)});
        return !!np && np.count===1;
      `);
    });

    await check('合并人物：新人物并入米歇尔组', async () => {
      if (!newPid) return false;
      return await ev(`
        const l=(await window.api.faceList()).persons;
        const target=l.find(x=>x.name!=='奥巴马'&&x.pid!==${JSON.stringify(newPid)}&&x.count>=1);
        if(!target) return { ok:false, why:'no-target' };
        const r=await window.api.faceMerge(target.pid,${JSON.stringify(newPid)});
        const l2=(await window.api.faceList()).persons;
        return { ok: r.ok && !l2.find(x=>x.pid===${JSON.stringify(newPid)}) && l2.find(x=>x.pid===target.pid).count===target.count+1, counts: l2.map(x=>x.count) };
      `).then(r => { if (!r.ok) console.log('  合并：' + JSON.stringify(r)); return r.ok; });
    });

    await check('删除人物：解除关联且照片保留', async () => {
      return await ev(`
        const l=(await window.api.faceList()).persons;
        const victim=l.find(x=>x.name!=='奥巴马');
        if(!victim) return { ok:false, why:'no-victim' };
        const r=await window.api.faceDelete(victim.pid);
        const l2=(await window.api.faceList()).persons;
        const c=await window.api.catalogLoad();
        const linked=c.photos.filter(p=>(p.faces||[]).some(f=>f.pid===victim.pid)).length;
        return { ok: r.ok && !l2.find(x=>x.pid===victim.pid) && linked===0 && c.photos.length===6 };
      `).then(r => { if (!r.ok) console.log('  删除：' + JSON.stringify(r)); return r.ok; });
    });

    await check('统计页人物面板', async () => {
      await ev(`document.querySelector('.nav-item[data-page="stats"]').click(); await new Promise(r=>setTimeout(r,150)); return true;`);
      return await ev(`return (document.querySelector('#content').textContent||'').includes('人物（人脸识别）');`);
    });

    await check('全部照片页回归（6 张）', async () => {
      await ev(`document.querySelector('.nav-item[data-page="all"]').click(); await new Promise(r=>setTimeout(r,160)); return true;`);
      return (await thumbCount()) === 6;
    });

    await check('视频页回归正常（无视频=空）', async () => {
      await ev(`document.querySelector('.nav-item[data-page="video"]').click(); await new Promise(r=>setTimeout(r,150)); return true;`);
      return (await thumbCount()) === 0;
    });

    cdp.ws.close();
  } finally {
    try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore' }); }
    catch (e) { try { proc.kill(); } catch (e2) {} }
    const failed = results.filter(r => !r.ok);
    console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
    if (failed.length) {
      console.log('\n进程输出：\n' + output.slice(-4000));
      process.exitCode = 1;
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
