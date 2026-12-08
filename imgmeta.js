/** 图片元数据：只读文件头取尺寸 + 轻度指纹，不解码整图 */
const fsp = require('fs').promises;
const crypto = require('crypto');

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
  const res = { hash: '', width: 0, height: 0 };
  let fh = null;
  try {
    fh = await fsp.open(fp, 'r');
    const head = Buffer.allocUnsafe(65536);
    const headRead = (await fh.read(head, 0, head.length, 0)).bytesRead;
    const dims = parseDims(head.subarray(0, headRead));
    if (dims) { res.width = dims.width; res.height = dims.height; }

    const h = crypto.createHash('sha1');
    h.update(String(size));
    h.update(head.subarray(0, headRead));
    if (size > 65536) {
      const tail = Buffer.allocUnsafe(65536);
      const tailRead = (await fh.read(tail, 0, tail.length, Math.max(0, size - 65536))).bytesRead;
      h.update(tail.subarray(0, tailRead));
    }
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

module.exports = { parseDims, readDims, indexFile, readExifLite };
