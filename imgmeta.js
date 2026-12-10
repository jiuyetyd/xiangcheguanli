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
      /* creation_time：自 1904-01-01 UTC 起的秒数。手机/微信录制的视频普遍有值，
         可作为拍摄时间（v1.8.7 起）。v0 为 4 字节 @type+8，v1 为 8 字节 @type+8 */
      let created = 0;
      if (v === 1) {
        created = buf.readUInt32BE(mvhd + 8) * 4294967296 + buf.readUInt32BE(mvhd + 12);
      } else {
        created = buf.readUInt32BE(mvhd + 8);
      }
      if (created > 0) {
        const cms = (created - 2082844800) * 1000;   // 1904 epoch → 1970 epoch（mp4 秒比 unix 秒大，要减）
        if (cms > Date.UTC(1990, 0, 1) && cms < Date.UTC(2100, 0, 1)) out.created = cms;
      }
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

/** 解析 JPEG 缓冲区里的 EXIF 精简信息（拍摄时间/相机型号），供同步/异步两个入口复用 */
function parseExifLiteBuf(head, n) {
  const out = {};
  try {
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
          else if (tag === 0x8769) {
            /* Exif SubIFD：DateTimeOriginal(0x9003) 在这里（原代码误用 0x8825 GPS IFD，
               导致拍摄时间从未被真正读到，v1.8.7 修复） */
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

/** EXIF 精简读取（拍摄时间/相机型号），仅解析 JPEG 的 TIFF 段（同步版，详情页用） */
function readExifLite(filePath) {
  const fs = require('fs');
  let head = null, n = 0;
  try {
    const fd = fs.openSync(filePath, 'r');
    head = Buffer.alloc(256 * 1024);
    n = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
  } catch (e) { return {}; }
  return parseExifLiteBuf(head, n);
}

/** EXIF 精简读取（异步版，扫描并发池里用，不卡事件循环） */
async function readExifLiteAsync(filePath) {
  let fh = null;
  try {
    fh = await fsp.open(filePath, 'r');
    const head = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    return parseExifLiteBuf(head, bytesRead);
  } catch (e) {
    return {};
  } finally {
    if (fh) try { await fh.close(); } catch (e) {}
  }
}

/* ============ 拍摄日期识别（v1.8.7） ============
 * 转存/复制的文件其文件系统时间往往是落盘时间（如 006_2022-02-12_0A3F78CC.mp4
 * 显示 2026-10-28），不能当拍摄日期。识别优先级：
 *   照片 EXIF 拍摄时间 → 文件名日期 → 视频 mvhd 创建时间 →（调用方兜底文件时间） */

/** 校验并构造日期毫秒值；不存在的日期（如 2 月 31 日）返回 0 */
function mkDate(y, mo, d, h, mi, s) {
  y = +y; mo = +mo; d = +d; h = +(h || 0); mi = +(mi || 0); s = +(s || 0);
  if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
  if (h > 23 || mi > 59 || s > 59) return 0;
  const dt = new Date(y, mo - 1, d, h, mi, s);
  // 2 月 31 日这类日期会被 JS 顺延到下个月，反向校验拦掉
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return 0;
  return dt.getTime();
}

/* 带分隔日期：2022-02-12 / 2022_2_12 / 2022年2月12日 / 2022.02.12，可带时间 19-54-03 / 19:54 / 10_30_59 / 10时30分 */
const FILENAME_YMDS = /(\d{4})[-_.年\/](\d{1,2})[-_.月\/](\d{1,2})日?号?(?:[^0-9]{1,4}(\d{1,2})[:：时._-](\d{1,2})(?:[:：分._-](\d{1,2}))?)?/;
/* 紧凑日期：20220212 / IMG_20220304_123456 / WX20220212-103059 / 20220212103059（日期与时间间可空格）；
 * 时间后可带毫秒尾巴：YP20130425142054700（17位=日期+时间+3位毫秒）、20130425142054.7（点分隔1-3位）；
 * 日期后也可带 1-3 位序号尾巴：20120329244（QQ空间导出「日期+序号」11位）。
 * 订单号常见的 12/13/15/16/18 位仍被数字边界拦下 */
const FILENAME_COMPACT = /(?:^|[^0-9])(\d{4})(\d{2})(\d{2})(?:(?:[_.T\- ]?(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3})|(\d{3}))?)|(\d{1,3}))?(?![0-9])/;
/* 微信导出图的毫秒时间戳命名：mmexport1644644400000.jpg（值域限 2000~2038，避免撞订单号） */
const FILENAME_MSTS = /(?:mmexport|微信导出)[_-]?(\d{13})(?![0-9])/i;
/* 裸 13 位毫秒时间戳：1626145204668.jpeg / wx_camera_1563333707521.mp4（微信系缓存/拍摄命名）。
 * 值域上限 2027：以「2012」开头的 13 位会被误解码成 2033 年（未来日期），必须拦掉 */
const FILENAME_EPOCH13 = /(?:^|[^0-9])(\d{13})(?![0-9])/;
const EPOCH13_MIN = Date.UTC(2000, 0, 1);
const EPOCH13_MAX = Date.UTC(2027, 11, 31);

/** 从文件名解析拍摄日期，毫秒；识别不了返回 0 */
function parseFilenameDate(name) {
  if (!name) return 0;
  // 全角数字归一化（２０２２ → 2022），兼容部分 APP 的全角命名
  const stem = String(name).replace(/\.[^.]+$/, '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  let m = FILENAME_YMDS.exec(stem);
  if (m) {
    const ms = mkDate(m[1], m[2], m[3], m[4], m[5], m[6]);
    if (ms) return ms;
  }
  m = FILENAME_COMPACT.exec(stem);
  if (m) {
    const ms = mkDate(m[1], m[2], m[3], m[4], m[5], m[6]);
    if (ms) return ms;
  }
  m = FILENAME_MSTS.exec(stem);
  if (m) {
    const ms = +m[1];
    if (ms >= Date.UTC(2000, 0, 1) && ms <= Date.UTC(2038, 0, 1)) return ms;
  }
  m = FILENAME_EPOCH13.exec(stem);
  if (m) {
    const ms = +m[1];
    if (ms >= EPOCH13_MIN && ms <= EPOCH13_MAX) return ms;
  }
  return 0;
}

/** EXIF 时间串（"2022:02:12 19:54:03" 或 ISO 风格）→ 毫秒 */
function parseExifDateStr(s) {
  if (!s) return 0;
  const m = /^(\d{4})[:\-/.](\d{1,2})[:\-/.](\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/.exec(String(s).trim());
  if (m) {
    const ms = mkDate(m[1], m[2], m[3], m[4], m[5], m[6]);
    if (ms) return ms;
  }
  return parseFilenameDate(String(s));
}

/** 读视频头（必要时尾）解析 mvhd 创建时间，毫秒；解析不出返回 0 */
async function readMp4Created(fp) {
  let fh = null;
  try {
    let size = 0;
    try { size = (await fsp.stat(fp)).size || 0; } catch (e) {}
    const WIN = size > 1048576 ? 1048576 : 65536;   // 与 indexFile 的视频窗口策略一致
    fh = await fsp.open(fp, 'r');
    const head = Buffer.allocUnsafe(WIN);
    const headRead = (await fh.read(head, 0, head.length, 0)).bytesRead;
    let meta = parseMp4Meta(head.subarray(0, headRead));
    if (meta.created) return meta.created;
    if (size > WIN) {
      const tail = Buffer.allocUnsafe(WIN);
      const tailRead = (await fh.read(tail, 0, tail.length, size - WIN)).bytesRead;
      meta = parseMp4Meta(tail.subarray(0, tailRead));
      if (meta.created) return meta.created;
    }
  } catch (e) {
  } finally {
    if (fh) try { await fh.close(); } catch (e) {}
  }
  return 0;
}

/** 综合判定拍摄日期。返回 { ms, src: 'exif'|'filename'|'media' }；全识别不出返回 null */
async function computeShotDate(fp, isVideo) {
  try {
    if (!isVideo) {
      const ex = await readExifLiteAsync(fp);
      const t = ex.dateTaken || ex.dateTime;
      if (t) {
        const ms = parseExifDateStr(t);
        if (ms) return { ms, src: 'exif' };
      }
    }
    const fn = parseFilenameDate(path.basename(fp));
    if (fn) return { ms: fn, src: 'filename' };
    if (isVideo) {
      const ms = await readMp4Created(fp);
      if (ms) return { ms, src: 'media' };
    }
  } catch (e) {}
  return null;
}

module.exports = { parseDims, parseMp4Meta, readDims, indexFile, readExifLite, readExifLiteAsync, parseFilenameDate, parseExifDateStr, readMp4Created, computeShotDate, VIDEO_EXT };
