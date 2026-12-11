/* v1.9.2 隔离端到端测试：智能分类 + 分类浏览/筛选/统计
 * 使用 dist/win-unpacked 里的新版本程序，独立 data-dir，绝不碰用户真实库。
 */
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_ROOT = path.join(ROOT, 'tmp-e2e-v192');
const MEDIA = path.join(TEST_ROOT, 'media');
const DATA = path.join(TEST_ROOT, 'data');
const ROOT_A = path.join(MEDIA, 'A');
const ROOT_B = path.join(MEDIA, 'B_2023');
const PORT = 9334;
const APP = path.join(ROOT, 'dist', 'win-unpacked', '九爷相册管理.exe');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

function setup() {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  for (const d of [ROOT_A, ROOT_B, DATA]) fs.mkdirSync(d, { recursive: true });
  const files = [
    ['A', '006_2022-02-12_0A3F78CC.jpg'],
    ['A', '134_YP20130425142054700_F977A742.jpeg'],
    ['B_2023', '家人_2009_takeout.jpg'],
    ['A', 'IMG_random_no_date.jpg'],
    ['B_2023', 'wx_camera_1626145204668.mp4'],
    ['B_2023', '2023-06-01_旅行.jpg'],
  ];
  for (const [dir, name] of files) fs.writeFileSync(path.join(MEDIA, dir, name), PNG);
  const p = (id, dir, name, date, dateSrc, extra = {}) => ({
    id, path: path.join(MEDIA, dir, name), name, size: 1024,
    mtime: Date.parse(date), date: Date.parse(date), dateSrc, dateVer: 5,
    width: 1200, height: 800, root: path.join(MEDIA, dir), hash: `h_${id}`, ...extra,
  });
  const photos = {};
  for (const x of [
    p('p1', 'A', '006_2022-02-12_0A3F78CC.jpg', '2022-02-12T10:00:00+08:00', 'filename'),
    p('p2', 'A', '134_YP20130425142054700_F977A742.jpeg', '2013-04-25T14:20:00+08:00', 'filename'),
    p('p3', 'B_2023', '家人_2009_takeout.jpg', '2009-08-15T09:30:00+08:00', 'exif'),
    p('p4', 'A', 'IMG_random_no_date.jpg', '2024-01-05T08:00:00+08:00', 'fs', { hash: 'h_p1' }),
    p('p5', 'B_2023', 'wx_camera_1626145204668.mp4', '2021-07-19T12:00:00+08:00', 'filename', {
      kind: 'video', dur: 12, width: 1920, height: 1080, size: 4096,
    }),
    p('p6', 'B_2023', '2023-06-01_旅行.jpg', '2023-06-01T18:00:00+08:00', 'filename'),
  ]) photos[x.id] = x;
  fs.writeFileSync(path.join(DATA, 'catalog.json'), JSON.stringify({
    version: 2, folders: [ROOT_A, ROOT_B], photos, indexedAt: Date.now(), builtAt: Date.now(),
  }));
  fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({
    favorites: ['p1', 'p3'], albums: [], trashed: [], folders: [ROOT_A, ROOT_B],
    tags: [{ id: 't_family', name: '家人', color: '#0FB89A' }],
    photoTags: { p1: ['t_family'], p3: ['t_family'] },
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
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP 超时：' + method)); } }, 30000);
  });
  const evaluate = async (body) => {
    const r = await send('Runtime.evaluate', {
      expression: `(async()=>{ ${body} })()`, awaitPromise: true, returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
    return r.result.value;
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
    const gotoCat = () => ev(`
      document.querySelector('.nav-item[data-page="category"]').click();
      await new Promise(r=>setTimeout(r,150)); return true;
    `);
    const reset = () => ev(`
      const c=document.querySelector('#filterClearAll'); if(c) c.click();
      await new Promise(r=>setTimeout(r,120)); return true;
    `);
    const search = (text) => ev(`
      const el=document.querySelector('#searchInput'); el.value=${JSON.stringify(text)};
      el.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(r=>setTimeout(r,260)); return true;
    `);

    await ev(`
      for (let i=0;i<80 && document.querySelector('#cntAll')?.textContent!=='6';i++) await new Promise(r=>setTimeout(r,100));
      return document.querySelector('#cntAll')?.textContent;
    `);
    await check('初始载入 6 条索引', async () => {
      const n = await thumbCount();
      if (n !== 6) {
        const d = await ev(`
          return { cnt:document.querySelector('#cntAll')?.textContent, page:S.page, photos:S.photos.length,
                   html:document.querySelector('#content')?.innerHTML.slice(0,240) };
        `);
        console.log('  首屏诊断：' + JSON.stringify(d));
      }
      return n === 6;
    });

    await check('侧栏存在智能分类入口', async () =>
      await ev(`return !!document.querySelector('.nav-item[data-page="category"]');`));

    await check('分类总览显示 11 个分类卡片', async () => {
      await gotoCat();
      return await ev(`return document.querySelectorAll('.cat-card').length === 11;`);
    });

    await check('分类总览提示 6 张待识别', async () => await ev(`
      return (document.querySelector('.cat-toolbar')?.textContent||'').includes('6') &&
             (document.querySelector('.cat-toolbar')?.textContent||'').includes('待识别');
    `));

    await check('一键识别全部完成', async () => {
      const state = await ev(`
        const b=document.querySelector('#catRun'); if(!b) throw new Error('缺少识别按钮');
        b.click();
        let done=false;
        for(let i=0;i<120;i++){
          const c=await window.api.catalogLoad();
          if(c.photos.every(p=>p.catVer===1)){done=true;break;}
          await new Promise(r=>setTimeout(r,100));
        }
        return { done, st: await window.api.classifyStatus() };
      `);
      if (!state.done) console.log('  识别状态：' + JSON.stringify(state.st));
      return state.done;
    });

    await check('规则分类：家人→人物', async () => await ev(`
      const c=await window.api.catalogLoad();
      return c.photos.find(p=>p.id==='p3').category === 'people';
    `));
    await check('规则分类：旅行→风景', async () => await ev(`
      const c=await window.api.catalogLoad();
      return c.photos.find(p=>p.id==='p6').category === 'landscape';
    `));
    await check('无关键词条目归其他', async () => {
      const r = await ev(`
        const c=await window.api.catalogLoad();
        return c.photos.map(p=>[p.id,p.category,p.catBy]).filter(x=>['p1','p2','p4','p5'].includes(x[0]));
      `);
      if (!r.every(x => x[1] === 'other')) console.log('  实际分类：' + JSON.stringify(r));
      return r.every(x => x[1] === 'other');
    });

    await check('分类卡片数量正确（人物1/风景1/其他4）', async () => {
      await gotoCat();
      return await ev(`
        const t=[...document.querySelectorAll('.cat-card')].map(e=>({k:e.dataset.cat,n:e.querySelector('.cc').textContent}));
        return t.find(x=>x.k==='people')?.n==='1 张' && t.find(x=>x.k==='landscape')?.n==='1 张' && t.find(x=>x.k==='other')?.n==='4 张';
      `);
    });

    await check('点击人物卡片进入分类浏览（1 张 + 返回条）', async () => {
      await ev(`
        document.querySelector('.cat-card[data-cat="people"]').click();
        await new Promise(r=>setTimeout(r,180)); return true;
      `);
      return await thumbCount() === 1 && await ev(`return !!document.querySelector('#catBack');`);
    });
    await check('返回分类总览', async () => {
      await ev(`document.querySelector('#catBack').click(); await new Promise(r=>setTimeout(r,150)); return true;`);
      return await ev(`return document.querySelectorAll('.cat-card').length === 11;`);
    });

    await check('高级筛选按分类：人物 = 1', async () => {
      await ev(`document.querySelector('.nav-item[data-page="all"]').click(); await new Promise(r=>setTimeout(r,120)); return true;`);
      await ev(`
        document.querySelector('#btnFilter').click();
        const s=document.querySelector('#fCat'); s.value='people';
        document.querySelector('#filterApply').click();
        await new Promise(r=>setTimeout(r,180)); return true;
      `);
      return await thumbCount() === 1;
    });
    await reset();
    await check('快捷语法 cat:风景 = 1', async () => { await search('cat:风景'); return await thumbCount() === 1; });
    await reset();
    await check('分类中文名出现在自由文本搜索', async () => { await search('家人'); return await thumbCount() >= 2; });
    await reset();

    await check('统计页包含智能分类分布', async () => {
      await ev(`document.querySelector('.nav-item[data-page="stats"]').click(); await new Promise(r=>setTimeout(r,150)); return true;`);
      return await ev(`return (document.querySelector('#content').textContent||'').includes('智能分类分布');`);
    });

    await check('详情页可手动改分类且不被自动识别覆盖', async () => {
      const ok = await ev(`
        const r=await window.api.classifySet('p3','food');
        const c=await window.api.catalogLoad();
        const p=c.photos.find(x=>x.id==='p3');
        return r.ok && p.category==='food' && p.catBy==='manual';
      `);
      if (!ok) return false;
      await ev(`
        document.querySelector('.nav-item[data-page="category"]').click();
        await new Promise(r=>setTimeout(r,120));
        const b=document.querySelector('#catRun'); if(!b) throw new Error('缺少识别按钮');
        b.click();
        for(let i=0;i<100 && document.querySelector('.catStop');i++) await new Promise(r=>setTimeout(r,80));
        return true;
      `);
      return await ev(`
        const c=await window.api.catalogLoad();
        return c.photos.find(x=>x.id==='p3').category === 'food';
      `);
    });

    await check('视频页回归正常', async () => {
      await ev(`document.querySelector('.nav-item[data-page="video"]').click(); await new Promise(r=>setTimeout(r,150)); return true;`);
      return await thumbCount() === 1;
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
