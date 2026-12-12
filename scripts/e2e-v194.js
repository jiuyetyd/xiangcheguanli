/* v1.9.4 隔离端到端测试：大图查看器缩放/平移 + 核心回归
 * 使用 dist/win-unpacked 新版本程序，独立 data-dir，绝不碰用户真实库。
 */
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_ROOT = path.join(ROOT, 'tmp-e2e-v194');
const MEDIA = path.join(TEST_ROOT, 'media');
const DATA = path.join(TEST_ROOT, 'data');
const FIX = path.join(__dirname, 'fixtures');
const PORT = 9336;
const APP = path.join(ROOT, 'dist', 'win-unpacked', '九爷相册管理.exe');

function setup() {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
  for (const d of [MEDIA, DATA]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(FIX, 'obama1.jpg'), path.join(MEDIA, 'p1.jpg'));
  fs.copyFileSync(path.join(FIX, 'obama2.jpg'), path.join(MEDIA, 'p2.jpg'));
  fs.writeFileSync(path.join(MEDIA, 'v1.mp4'), Buffer.from('fake mp4 for display test'));
  const p = (id, name, extra = {}) => ({
    id, path: path.join(MEDIA, name), name, size: fs.statSync(path.join(MEDIA, name)).size,
    mtime: Date.parse('2022-02-12T10:00:00+08:00'), date: Date.parse('2022-02-12T10:00:00+08:00'),
    dateSrc: 'fs', dateVer: 5, width: 1200, height: 800, root: MEDIA, hash: 'h_' + id, ...extra,
  });
  const photos = { p1: p('p1', 'p1.jpg'), p2: p('p2', 'p2.jpg'), v1: p('v1', 'v1.mp4', { kind: 'video', dur: 12 }) };
  fs.writeFileSync(path.join(DATA, 'catalog.json'), JSON.stringify({
    version: 2, folders: [MEDIA], photos, indexedAt: Date.now(), builtAt: Date.now(),
  }));
  fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({
    favorites: [], albums: [], trashed: [], folders: [MEDIA], tags: [], photoTags: {}, persons: [],
    settings: { theme: 'light', autoPlaySec: 3, thumbQuality: 'balanced' }, metaCache: {},
  }));
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function cdpConnect() {
  let target = null;
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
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
    const val = () => ev(`return document.querySelector('#vZoomVal')?.textContent;`);
    const tf = () => ev(`return document.querySelector('#vImg').style.transform;`);
    const openP1 = () => ev(`
      document.querySelector('.thumb[data-open="p1"]').click();
      await new Promise(r=>setTimeout(r,220)); return document.querySelector('#viewer').classList.contains('on');
    `);

    await ev(`
      for(let i=0;i<80 && document.querySelector('#cntAll')?.textContent!=='3';i++) await new Promise(r=>setTimeout(r,100));
      return document.querySelector('#cntAll')?.textContent;
    `);
    await check('初始载入 3 条索引', async () => await ev(`return document.querySelector('#cntAll')?.textContent==='3';`));

    await check('打开查看器：缩放控件可见且初始 100%', async () => {
      const ok = await openP1();
      const v = await val();
      const vis = await ev(`return getComputedStyle(document.querySelector('#zoomTools')).display!=='none';`);
      return ok && v === '100%' && vis;
    });

    await check('按钮放大/缩小：125% → 100%', async () => {
      const a = await ev(`document.querySelector('#vZoomIn').click(); return true;`);
      const v1 = await val(); await a;
      const v2 = await ev(`document.querySelector('#vZoomOut').click(); return document.querySelector('#vZoomVal').textContent;`);
      return v1 === '125%' && v2 === '100%';
    });

    await check('滚轮以光标为锚点放大（带平移）', async () => {
      const r = await ev(`
        const v=document.querySelector('#viewer');
        v.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,clientX:700,clientY:300,bubbles:true,cancelable:true}));
        await new Promise(r=>setTimeout(r,50));
        return { z:document.querySelector('#vZoomVal').textContent, t:document.querySelector('#vImg').style.transform };
      `);
      return r.z === '115%' && /translate\(-?\d/.test(r.t) && r.t.includes('scale(1.15)');
    });

    await check('放大后拖拽平移生效', async () => {
      const before = await tf();
      await ev(`
        const img=document.querySelector('#vImg');
        img.dispatchEvent(new MouseEvent('mousedown',{button:0,clientX:700,clientY:300,bubbles:true,cancelable:true}));
        window.dispatchEvent(new MouseEvent('mousemove',{clientX:790,clientY:360,bubbles:true}));
        window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
        return true;
      `);
      const after = await tf();
      return before !== after && /translate\(/.test(after);
    });

    await check('双击复位为适应窗口', async () => {
      await ev(`
        const img=document.querySelector('#vImg');
        img.dispatchEvent(new MouseEvent('dblclick',{clientX:500,clientY:400,bubbles:true,cancelable:true}));
        return true;
      `);
      return (await val()) === '100%' && !(await tf()).includes('scale(');
    });

    await check('1:1 原图按钮放大到上限', async () => {
      await ev(`document.querySelector('#vZoomOne').click(); return true;`);
      const v = await val();
      return parseInt(v) >= 200;
    });

    await check('比例按钮复位', async () => {
      await ev(`document.querySelector('#vZoomVal').click(); return true;`);
      return (await val()) === '100%';
    });

    await check('快捷键 + - 1 0', async () => {
      const key = (k) => ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},bubbles:true,cancelable:true})); return document.querySelector('#vZoomVal').textContent;`);
      const a = await key('+'), b = await key('-'), c = await key('1'), d = await key('0');
      return a === '125%' && b === '100%' && parseInt(c) >= 200 && d === '100%';
    });

    await check('切换照片后缩放复位', async () => {
      await ev(`document.querySelector('#vZoomIn').click(); document.querySelector('#vNext').click(); await new Promise(r=>setTimeout(r,180)); return true;`);
      return (await val()) === '100%' && (await ev(`return document.querySelector('#vTitle').textContent;`)) === 'p2.jpg';
    });

    await check('视频模式隐藏缩放控件', async () => {
      await ev(`document.querySelector('#vNext').click(); await new Promise(r=>setTimeout(r,220)); return true;`);
      return await ev(`return getComputedStyle(document.querySelector('#zoomTools')).display==='none';`);
    });

    await check('关闭查看器与照片页回归', async () => {
      await ev(`document.querySelector('#vClose').click(); await new Promise(r=>setTimeout(r,100)); return true;`);
      const closed = await ev(`return !document.querySelector('#viewer').classList.contains('on');`);
      const n = await ev(`document.querySelector('.nav-item[data-page="all"]').click(); await new Promise(r=>setTimeout(r,160)); return document.querySelectorAll('.thumb').length;`);
      return closed && n === 3;
    });

    cdp.ws.close();
  } finally {
    try { execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore' }); }
    catch (e) { try { proc.kill(); } catch (e2) {} }
    const failed = results.filter(r => !r.ok);
    console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
    if (failed.length) {
      console.log('\n进程输出：\n' + output.slice(-3000));
      process.exitCode = 1;
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
