/* v1.9.1 隔离端到端测试：高级筛选 + 快捷搜索 + 统计增强
 * 使用 dist/win-unpacked 里的新版本程序，独立 data-dir，绝不碰用户真实库。
 */
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_ROOT = path.join(ROOT, 'tmp-e2e-v191');
const MEDIA = path.join(TEST_ROOT, 'media');
const DATA = path.join(TEST_ROOT, 'data');
const ROOT_A = path.join(MEDIA, 'A');
const ROOT_B = path.join(MEDIA, 'B_2023');
const PORT = 9333;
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
    id,
    path: path.join(MEDIA, dir, name),
    name,
    size: 1024,
    mtime: Date.parse(date),
    date: Date.parse(date),
    dateSrc,
    dateVer: 5,
    width: 1200,
    height: 800,
    root: path.join(MEDIA, dir),
    hash: `h_${id}`,
    ...extra,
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
    favorites: ['p1', 'p3'],
    albums: [],
    trashed: [{
      id: 'tr1', name: '已删除的旧照片.jpg', path: path.join(MEDIA, 'A', '已删除的旧照片.jpg'),
      originalPath: path.join(MEDIA, 'A', '已删除的旧照片.jpg'),
      trashedPath: path.join(DATA, 'RecycleBin', '已删除的旧照片.jpg'),
      trashedAt: Date.now(), size: 2048, date: Date.now() - 86400000, dateSrc: 'fs', dateVer: 5,
    }],
    folders: [ROOT_A, ROOT_B],
    tags: [{ id: 't_family', name: '家人', color: '#0FB89A' }],
    photoTags: { p1: ['t_family'], p3: ['t_family'] },
    settings: { theme: 'light', autoPlaySec: 3, thumbQuality: 'balanced' },
    metaCache: {},
  }));
  try { fs.mkdirSync(path.join(DATA, 'RecycleBin'), { recursive: true }); } catch (e) {}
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
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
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
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP 超时：' + method)); }
    }, 15000);
  });
  const evaluate = async (body) => {
    const r = await send('Runtime.evaluate', {
      expression: `(async()=>{ ${body} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
    }
    return r.result.value;
  };
  return { ws, send, evaluate };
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
    const thumbCount = () => ev(`return document.querySelectorAll('.thumb').length;`);
    const reset = () => ev(`
      const c=document.querySelector('#filterClearAll'); if(c) c.click();
      await new Promise(r=>setTimeout(r,120)); return true;
    `);
    const panelFilter = (id, value) => ev(`
      document.querySelector('#btnFilter').click();
      const s=document.querySelector('${id}'); s.value='${value}';
      document.querySelector('#filterApply').click();
      await new Promise(r=>setTimeout(r,180)); return true;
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

    await check('初始载入 6 条索引', async () => await thumbCount() === 6);
    await check('高级筛选按钮存在', async () => await ev(`return !!document.querySelector('#btnFilter') && !!document.querySelector('#filterPanel');`));

    await check('按类型筛选：仅视频 = 1', async () => {
      await panelFilter('#fType', 'video');
      return await thumbCount() === 1;
    });
    await check('筛选条显示条件与结果数', async () => await ev(`
      const t=document.querySelector('.filter-bar')?.textContent||'';
      return t.includes('筛选出 1 张') && t.includes('文件类型');
    `));
    await reset();

    await check('按日期来源筛选：filename = 4', async () => {
      await panelFilter('#fSrc', 'filename');
      return await thumbCount() === 4;
    });
    await reset();

    await check('按日期范围筛选：2022 年 = 1', async () => {
      await ev(`document.querySelector('#btnFilter').click();`);
      await ev(`document.querySelector('#fFrom').value='2022-01-01'; document.querySelector('#fTo').value='2022-12-31'; document.querySelector('#filterApply').click();`);
      await sleep(200);
      return await thumbCount() === 1;
    });
    await reset();

    await check('按标签筛选：家人 = 2', async () => {
      await panelFilter('#fTag', 't_family');
      return await thumbCount() === 2;
    });
    await reset();

    await check('按文件夹筛选：B_2023 = 3', async () => {
      await ev(`document.querySelector('#btnFilter').click();`);
      await ev(`const s=document.querySelector('#fFolder'); const opt=[...s.options].find(o=>o.value.includes('B_2023')||o.textContent.includes('B_2023')); if(!opt) throw new Error('文件夹选项缺失: '+[...s.options].map(o=>o.value).join('|')); s.value=opt.value; document.querySelector('#filterApply').click();`);
      await sleep(200);
      return await thumbCount() === 3;
    });
    await reset();

    await check('快捷语法 folder:2023 = 3', async () => { await search('folder:2023'); return await thumbCount() === 3; });
    await check('快捷语法 src:exif = 1', async () => { await search('src:exif'); return await thumbCount() === 1; });
    await check('快捷语法 date:2013-04 = 1', async () => { await search('date:2013-04'); return await thumbCount() === 1; });
    await check('快捷语法 tag:家人 = 2', async () => { await search('tag:家人'); return await thumbCount() === 2; });
    await check('快捷语法 type:video = 1', async () => { await search('type:video'); return await thumbCount() === 1; });
    await check('快捷条件可一键清除', async () => {
      await ev(`const c=document.querySelector('#filterClearAll'); if(c)c.click();`);
      await sleep(150);
      return await thumbCount() === 6;
    });
    await check('自由文本仍按文件名搜索', async () => { await search('旅行'); return await thumbCount() === 1; });
    await reset();

    await check('统计页包含日期来源/文件夹占用/整理空间', async () => {
      await ev(`document.querySelector('.nav-item[data-page="stats"]').click(); await new Promise(r=>setTimeout(r,120)); return true;`);
      return await ev(`
        const t=document.querySelector('#content').textContent;
        return t.includes('拍摄日期来源') && t.includes('真实日期覆盖') && t.includes('来源文件夹占用') && t.includes('整理空间');
      `);
    });
    await check('统计页日期来源覆盖率正确（5/6=83%）', async () => await ev(`
      return document.querySelector('#content').textContent.includes('真实日期覆盖 83%');
    `));
    await check('统计页重复占用可见', async () => await ev(`
      const t=document.querySelector('#content').textContent;
      return t.includes('组完全相同') && t.includes('张重复可清理') && t.includes('重复占用空间');
    `));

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
