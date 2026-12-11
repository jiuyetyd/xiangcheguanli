/* facestore.js — 人脸 512 维特征向量二进制存储（faces.bin）
 * 记录格式: [u32 idLen][utf8 id][u32 n][n × 512 × float32 LE]
 * 追加写；重聚类时按保留 id 集合压缩重写（原子替换）。
 */
const fs = require('fs');
const path = require('path');

const DIM = 512;
let binPath = '';

function init(dataDir) {
  binPath = path.join(dataDir, 'faces.bin');
}

/** 追加一条记录，返回 {o: 文件内起始字节偏移, n: 张脸数} */
function append(id, embs) {
  if (!binPath) throw new Error('facestore 未初始化');
  const idBuf = Buffer.from(String(id), 'utf-8');
  const head = Buffer.alloc(8);
  head.writeUInt32LE(idBuf.length, 0);
  head.writeUInt32LE(embs.length, 4);
  const chunks = [head, idBuf];
  for (const e of embs) {
    const b = Buffer.alloc(DIM * 4);
    for (let i = 0; i < DIM; i++) b.writeFloatLE(e[i] || 0, i * 4);
    chunks.push(b);
  }
  let off = 0;
  try { off = fs.statSync(binPath).size; } catch (e) {}
  fs.appendFileSync(binPath, Buffer.concat(chunks));
  return { o: off, n: embs.length };
}

/** 读取某个偏移的 n 个向量 */
function readEmbs(o, n) {
  const fd = fs.openSync(binPath, 'r');
  try {
    const out = [];
    for (let k = 0; k < n; k++) {
      const b = Buffer.alloc(DIM * 4);
      fs.readSync(fd, b, 0, DIM * 4, o + k * DIM * 4);
      const f = new Float32Array(DIM);
      for (let i = 0; i < DIM; i++) f[i] = b.readFloatLE(i * 4);
      out.push(f);
    }
    return out;
  } finally { fs.closeSync(fd); }
}

/** 全量索引：Map(id -> {o, n})；同 id 重复记录取最后一条 */
function index() {
  const map = new Map();
  let buf;
  try { buf = fs.readFileSync(binPath); } catch (e) { return map; }
  let p = 0;
  while (p + 8 <= buf.length) {
    const idLen = buf.readUInt32LE(p); p += 4;
    const n = buf.readUInt32LE(p); p += 4;
    if (p + idLen > buf.length || idLen > 4096 || n > 64) break;
    const id = buf.toString('utf-8', p, p + idLen); p += idLen;
    const o = p;
    p += n * DIM * 4;
    if (p > buf.length) break;
    map.set(id, { o, n });
  }
  return map;
}

/** 压缩：只保留 keepIds 集合内的记录，原子替换，返回新索引 */
function compact(keepIds) {
  const keep = keepIds instanceof Set ? keepIds : new Set(keepIds);
  const idx = index();
  const tmp = binPath + '.tmp';
  const out = fs.openSync(tmp, 'w');
  try {
    let srcFd = null;
    for (const [id, rec] of idx) {
      if (!keep.has(id)) continue;
      const idBuf = Buffer.from(id, 'utf-8');
      const head = Buffer.alloc(8);
      head.writeUInt32LE(idBuf.length, 0);
      head.writeUInt32LE(rec.n, 4);
      const body = Buffer.alloc(rec.n * DIM * 4);
      if (!srcFd) srcFd = fs.openSync(binPath, 'r');
      fs.readSync(srcFd, body, 0, body.length, rec.o);
      fs.writeSync(out, head);
      fs.writeSync(out, idBuf);
      fs.writeSync(out, body);
    }
    if (srcFd !== null) fs.closeSync(srcFd);
  } finally { fs.closeSync(out); }
  fs.renameSync(tmp, binPath);
  return index();
}

function reset() { try { fs.unlinkSync(binPath); } catch (e) {} }

module.exports = { init, append, readEmbs, index, compact, reset, DIM };
