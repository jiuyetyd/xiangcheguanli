/* imgutil.js — 纯 JS 图像工具（JPEG/PNG 解码、EXIF 方向、缩放、五点对齐裁剪、PNG 编码）
 * 不依赖 onnxruntime，主进程与工作进程都可安全 require。
 */
const fs = require('fs');
const path = require('path');
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');

/* ---------- EXIF 方向 ---------- */
function readOrientation(buf) {
  try {
    let i = 2;
    while (i < buf.length - 4) {
      if (buf[i] !== 0xFF) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (marker === 0xE1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\u0000\u0000') {
        const tiff = i + 10;
        const le = buf.readUInt16LE(tiff) === 0x4949;
        const rd = le ? buf.readUInt16LE.bind(buf) : buf.readUInt16BE.bind(buf);
        const ifd = tiff + rd(tiff + 2);
        const n = rd(ifd);
        for (let k = 0; k < n; k++) {
          const e = ifd + 2 + k * 12;
          if (rd(e) === 0x0112) return rd(e + 8) || 1;
        }
        return 1;
      }
      if (marker === 0xDA) break;
      i += 2 + len;
    }
  } catch (e) { /* ignore */ }
  return 1;
}

/* ---------- 解码为 RGB（JPEG 含方向矫正；PNG 原样）。Buffer 版供工作进程用 ---------- */
function decodeBuffer(buf, ext) {
  const isPng = String(ext || '').toLowerCase() === '.png';
  let w, h, rgba;
  if (isPng) {
    const png = PNG.sync.read(buf);
    ({ width: w, height: h, data: rgba } = png);
    return toRGB(rgba, w, h);
  }
  const img = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 2048 });
  ({ width: w, height: h, data: rgba } = img);
  const o = readOrientation(buf);
  if (o >= 5) { // 需要旋转 90°（6=顺时针, 8=逆时针）或 180°
    const W = h, H = w;
    const swapped = new Uint8Array(W * H * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      let dx, dy;
      if (o === 6) { dx = W - 1 - y; dy = x; }
      else if (o === 8) { dx = y; dy = H - 1 - x; }
      else { dx = W - 1 - x; dy = H - 1 - y; }
      const d = (dy * W + dx) * 4;
      swapped[d] = rgba[s]; swapped[d + 1] = rgba[s + 1]; swapped[d + 2] = rgba[s + 2]; swapped[d + 3] = 255;
    }
    rgba = swapped; w = W; h = H;
  }
  return toRGB(rgba, w, h);
}

function toRGB(rgba, w, h) {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0, k = 0; i < w * h; i++, j += 4, k += 3) {
    rgb[k] = rgba[j]; rgb[k + 1] = rgba[j + 1]; rgb[k + 2] = rgba[j + 2];
  }
  return { rgb, w, h };
}

function decodeImage(fp) {
  return decodeBuffer(fs.readFileSync(fp), path.extname(fp).toLowerCase());
}

/* ---------- 双线性缩放（RGB） ---------- */
function resizeRGB(rgb, sw, sh, dw, dh) {
  const out = new Uint8Array(dw * dh * 3);
  const xr = sw / dw, yr = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(yr * (y + 0.5) - 0.5, sh - 1), y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(y0 + 1, sh - 1), fy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(xr * (x + 0.5) - 0.5, sw - 1), x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(x0 + 1, sw - 1), fx = sx - x0;
      const p00 = (y0 * sw + x0) * 3, p01 = (y0 * sw + x1) * 3, p10 = (y1 * sw + x0) * 3, p11 = (y1 * sw + x1) * 3;
      const d = (y * dw + x) * 3;
      for (let c = 0; c < 3; c++) {
        out[d + c] = (rgb[p00 + c] * (1 - fx) * (1 - fy) + rgb[p01 + c] * fx * (1 - fy) +
          rgb[p10 + c] * (1 - fx) * fy + rgb[p11 + c] * fx * fy) | 0;
      }
    }
  }
  return out;
}

/* ---------- 五点相似变换（复数域最小二乘，Umeyama 无反射版） ---------- */
const ARC_DST = [                  // ArcFace 112x112 五点模板（双眼/鼻/嘴角）
  [38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
  [41.5493, 92.3655], [70.7299, 92.2041],
];

function estimateSim(src, dst) {
  const n = src.length;
  let ar = 0, ai = 0, br = 0, bi = 0;
  for (let i = 0; i < n; i++) { ar += src[i][0]; ai += src[i][1]; br += dst[i][0]; bi += dst[i][1]; }
  ar /= n; ai /= n; br /= n; bi /= n;
  let numR = 0, numI = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const a = src[i][0] - ar, b = src[i][1] - ai;
    const c = dst[i][0] - br, d = dst[i][1] - bi;
    numR += a * c + b * d;   // conj(a)·(b) 实部
    numI += a * d - b * c;   // conj(a)·(b) 虚部
    den += a * a + b * b;
  }
  const s = den > 1e-9 ? { re: numR / den, im: numI / den } : { re: 1, im: 0 };
  return { s, t: { re: br - (s.re * ar - s.im * ai), im: bi - (s.re * ai + s.im * ar) } };
}

/** 按 5 点把人脸对齐裁剪成 112x112，返回 Float32 RGB */
function warpFace(rgb, w, h, kps) {
  const sim = estimateSim(kps, ARC_DST);
  const den = sim.s.re * sim.s.re + sim.s.im * sim.s.im;
  const sr = sim.s.re / den, si = -sim.s.im / den;   // 逆变换系数
  const tr = sim.t.re, ti = sim.t.im;
  const out = new Float32Array(112 * 112 * 3);
  for (let y = 0; y < 112; y++) for (let x = 0; x < 112; x++) {
    const dx = x - tr, dy = y - ti;
    const sx = sr * dx - si * dy, sy = si * dx + sr * dy;
    const d = (y * 112 + x) * 3;
    if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) continue;
    const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
    const p00 = (y0 * w + x0) * 3, p01 = p00 + 3, p10 = p00 + w * 3, p11 = p10 + 3;
    for (let c = 0; c < 3; c++) {
      out[d + c] = rgb[p00 + c] * (1 - fx) * (1 - fy) + rgb[p01 + c] * fx * (1 - fy) +
        rgb[p10 + c] * (1 - fx) * fy + rgb[p11 + c] * fx * fy;
    }
  }
  return out;
}

/* ---------- 人脸区域 PNG 缩略（详情页裁剪展示） ---------- */
function cropPNG(rgb, w, h, box, maxSide = 96) {
  const cw = Math.min(w, Math.max(8, box.w)), ch = Math.min(h, Math.max(8, box.h));
  let dw = Math.round(cw * maxSide / Math.max(cw, ch)), dh = Math.round(ch * maxSide / Math.max(cw, ch));
  dw = Math.max(8, Math.min(maxSide, dw)); dh = Math.max(8, Math.min(maxSide, dh));
  const out = new Uint8Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const sx = box.x + (x + 0.5) * cw / dw - 0.5, sy = box.y + (y + 0.5) * ch / dh - 0.5;
    const x0 = Math.max(0, Math.min(w - 1, sx | 0)), y0 = Math.max(0, Math.min(h - 1, sy | 0));
    const d = (y * dw + x) * 3, s = (y0 * w + x0) * 3;
    out[d] = rgb[s]; out[d + 1] = rgb[s + 1]; out[d + 2] = rgb[s + 2];
  }
  const png = new PNG({ width: dw, height: dh });
  png.data = Buffer.from(out);
  return PNG.sync.write(png);
}

module.exports = { decodeBuffer, decodeImage, resizeRGB, estimateSim, warpFace, cropPNG, readOrientation, ARC_DST };
