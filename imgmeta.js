/** 图片元数据：只读文件头取尺寸 + 轻度指纹，不解码整图；视频只解析容器元信息 */
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

/** 视频扩展名白名单（与 scanner.IMG_EXT 并列进扫描范围） */
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.avi', '.mkv', '.wmv', '.3gp', '.webm', '.flv']);

/** 只读文件头解析图片尺寸 */
function parseDims(buf) {
  if (!buf || buf.length < 24) return null;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4D && buf.length >= 26) {
    const w = Math.abs(buf.readInt32LE(18));
    const h = Math.abs(buf.readInt32LE(22));
    if (w && h) return { width: w, height: h };
  }
  // WebP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const fmt = buf.toString('ascii', 12, 16);
    if (fmt === 'VP8X' && buf.length >= 30) {
      return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
    if (fmt === 'VP8 ' && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (fmt === 'VP8L' && buf.length >= 25) {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3FFF) + 1, height: ((b >> 14) & 0x3FFF) + 1 };
    }
  }
  // JPEG：顺序扫 SOFn 段
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xFF) { off++; continue; }
      const marker = buf[off + 1];
      if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { off += 2; continue; }
      if (marker === 0xD9 || marker === 0xDA) break;
      const len = buf.readUInt16BE(off + 2);
      if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
        return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
      }
      off += 2 + len;
    }
  }
  return null;
}

/**
 * MP4/MOV 容器元信息：在缓冲区里找 'mvhd'（时长）与 'tkhd'（显示宽高）box。
 * 缓冲区通常只是文件头/尾各 64KB，moov 可能被截断，能拿到多少算多少。
 * 返回 { dur: 秒(浮点，未知 0), width, height: 像素（未知 0） }
 */
function parseMp4Meta(buf) {
  const out = { dur: 0, width: 0, height: 0 };
  if (!buf || buf.length < 16) return out;

  /* 在缓冲区里按 box 结构定位类型串（size@-4 | type@0 | ...），
     校验 size 合法性，避免把媒体数据里碰巧出现的 "mvhd" 字样误当 box */
  const findBox = (type) => {
    const needle = Buffer.from(type, 'ascii');
    let from = 0;
    for (;;) {
      const i = buf.indexOf(needle, from);
      if (i < 4) return -1;
      const size = buf.readUInt32BE(i - 4);
      // size 至少 8，且不能越过缓冲区（size==0 表示延伸到文件尾，仅在末尾缓冲可接受）
      if (size >= 8 && (i - 4 + size <= buf.length || size === 0)) return i;
      from = i + 1;
    }
  };

  /* mvhd：version@type+4。v0：timescale@version+12、duration@version+16（各 4 字节）
     v1：creation/modification 各 8 字节，timescale@version+20、duration@version+24（各 8 字节，用 Number 近似，超 2^53 秒不现实） */
  const mvhd = findBox('mvhd');
  if (mvhd >= 0) {
    const v = buf[mvhd + 4];
    try {
      if (v === 1) {
        const timescale = buf.readUInt32BE(mvhd + 4 + 20) || 0;
        const hi = buf.readUInt32BE(mvhd + 4 + 24);
        const lo = buf.readUInt32BE(mvhd + 4 + 28);
        const duration = hi * 4294967296 + lo;
        if (timescale > 0 && duration > 0) out.dur = duration / timescale;
      } else {
        const timescale = buf.readUInt32BE(mvhd + 4 + 12);
        const duration = buf.readUInt32BE(mvhd + 4 + 16);
        if (timescale > 0 && duration > 0) out.dur = duration / timescale;
      }
      // 明显异常值（负数不可能，read 无符号；超 24h 视为解析错位）
      if (out.dur > 86400 || !isFinite(out.dur)) out.dur = 0;
    } catch (e) { out.dur = 0; }
  }

  /* tkhd：width/height 是 box 末尾 8 字节（各 4 字节，16.16 定点），v0/v1 通用 */
  const tkhd = findBox('tkhd');
  if (tkhd >= 0) {
    try {
      const size = buf.readUInt32BE(tkhd - 4);
      const end = size === 0 ? buf.length : tkhd - 4 + size;
      if (end >= tkhd + 12 && end <= buf.length) {
        const w = buf.readUInt32BE(end - 8) / 65536;
        const h = buf.readUInt32BE(end - 4) / 65536;
        if (w > 0 && h > 0) { out.width = Math.round(w); out.height = Math.round(h); }
      }
    } catch (e) {}
  }
  return out;
}

async function readDims(fp) {
  let fh = null;
  try {
    fh = await fsp.open(fp, 'r');
    const buf = Buffer.allocUnsafe(65536);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const d = parseDims(buf.subarray(0, bytesRead));
    if (d && d.width > 0 && d.height > 0) return d;
  } catch (e) {
  } finally {
    if (fh) try { await fh.close(); } catch (e) {}
  }
  return { width: 0, height: 0 };
}

/** 一次读取文件头尾，同时得到尺寸 + 内容指纹（新增/改动的文件才调用） */
async function indexFile(fp, size) {
  const res = { hash: '', width: 0, height: 0, dur: 0 };
  let fh = null;
  try {
    fh = await fsp.open(fp, 'r');
    /* 视频头尾窗口加宽到 1MB：大视频的 moov（含 mvhd/tkhd）动辄几百 KB，
       64KB 窗口会整个漏掉 box 开头导致时长/宽高解析为 0（v1.8.1 修复） */
    const isVideo = VIDEO_EXT.has(path.extname(fp).toLowerCase());
    const WIN = isVideo && size > 1048576 ? 1048576 : 65536;
    const head = Buffer.allocUnsafe(WIN);
    const headRead = (await fh.read(head, 0, head.length, 0)).bytesRead;
    const dims = parseDims(head.subarray(0, headRead));
    if (dims) { res.width = dims.width; res.height = dims.height; }

    let tail = null, tailRead = 0;
    if (size > WIN) {
      tail = Buffer.allocUnsafe(WIN);
      tailRead = (await fh.read(tail, 0, tail.length, size - WIN)).bytesRead;
    }

    /* 视频：moov 可能在头也可能在尾（流式写入的 mp4 常在尾部），头尾各试一次，能拿到多少算多少 */
    if (VIDEO_EXT.has(path.extname(fp).toLowerCase())) {
      const headMeta = parseMp4Meta(head.subarray(0, headRead));
      res.dur = headMeta.dur || 0;
      if (!res.width) { res.width = headMeta.width; res.height = headMeta.height; }
      if ((!res.dur || !res.width) && tailRead > 0) {
        const tailMeta = parseMp4Meta(tail.subarray(0, tailRead));
        if (!res.dur) res.dur = tailMeta.dur || 0;
        if (!res.width) { res.width = tailMeta.width; res.height = tailMeta.height; }
      }
    }

    const h = crypto.createHash('sha1');
    h.update(String(size));
    h.update(head.subarray(0, headRead));
    if (tailRead > 0) h.update(tail.subarray(0, tailRead));
    res.hash = 's1:' + h.digest('hex');
  } catch (e) {
    res.hash = 'x' + crypto.createHash('md5').update(fp).digest('hex');
  } finally {
    if (fh) try { await fh.close(); } catch (e) {}
  }
  return res;
}

/** EXIF 精简读取（拍摄时间/相机型号），仅解析 JPEG 的 TIFF 段 */
function readExifLite(filePath) {
  const fs = require('fs');
  const out = {};
  try {
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    if (head[0] !== 0xFF || head[1] !== 0xD8) return out;
    let off = 2;
    while (off + 4 < n) {
      if (head[off] !== 0xFF) { off++; continue; }
      const marker = head[off + 1];
      if (marker === 0xDA || marker === 0xD9) break;
      const segLen = head.readUInt16BE(off + 2);
      if (marker === 0xE1 && head.toString('ascii', off + 4, off + 10) === 'Exif\0\0') {
        const tiff = off + 10;
        const le = head.readUInt16BE(tiff) === 0x4949;
        const rd16 = (p) => le ? head.readUInt16LE(p) : head.readUInt16BE(p);
        const rd32 = (p) => le ? head.readUInt32LE(p) : head.readUInt32BE(p);
        if (rd16(tiff + 2) !== 0x2A) break;
        const ifd0 = tiff + rd32(tiff + 4);
        const cnt = rd16(ifd0);
        for (let i = 0; i < cnt && ifd0 + 2 + i * 12 + 12 <= n; i++) {
          const e = ifd0 + 2 + i * 12;
          const tag = rd16(e), num = rd32(e + 4);
          const str = () => {
            const sOff = tiff + rd32(e + 8);
            let s = ''; for (let k = 0; k < num - 1 && sOff + k < n; k++) s += String.fromCharCode(head[sOff + k]);
            return s.trim();
          };
          if (tag === 0x010F) out.make = str();
          else if (tag === 0x0110) out.model = str();
          else if (tag === 0x0132) out.dateTime = str();
          else if (tag === 0x0112) out.orientation = rd16(e + 8);
          else if (tag === 0x8825) {
            const exifIfd = tiff + rd32(e + 8);
            const ec = rd16(exifIfd);
            for (let j = 0; j < ec && exifIfd + 2 + j * 12 + 12 <= n; j++) {
              const ee = exifIfd + 2 + j * 12;
              if (rd16(ee) === 0x9003) {
                const sOff = tiff + rd32(ee + 8);
                let s = ''; for (let k = 0; k < 19 && sOff + k < n; k++) s += String.fromCharCode(head[sOff + k]);
                out.dateTaken = s.trim();
              }
            }
          }
        }
        break;
      }
      off += 2 + segLen;
    }
  } catch (e) {}
  return out;
}

module.exports = { parseDims, parseMp4Meta, readDims, indexFile, readExifLite, VIDEO_EXT };
