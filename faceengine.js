/* faceengine.js — 人脸检测+识别引擎（onnxruntime 原生推理）
 * 检测: SCRFD det_500m（InsightFace buffalo_s）
 * 识别: ArcFace w600k_mbf（MobileFaceNet，512 维特征）
 * 全程本地离线。许可：InsightFace 模型为非商业研究许可，个人使用合规。
 * 图像解码/对齐等纯 JS 工具在 imgutil.js。
 */
const path = require('path');
const ort = require('onnxruntime-node');
const imgutil = require('./imgutil');

/* ---------- 常量 ---------- */
const DET_SIZE = 640;              // 检测输入边长
const STRIDES = [8, 16, 32];       // det_500m: 3 个输出层
const NUM_ANCHORS = 2;             // SCRFD 每格 2 个 anchor
const SCORE_TH = 0.5;              // 检测置信度阈值
const NMS_TH = 0.4;                // NMS IoU
const FACE_MAX = 12;               // 单图最多识别人脸
const MIN_FACE_PX = 20;            // 小于 20px 的脸忽略（噪点）

/* ---------- 会话 ---------- */
let detSes = null, recSes = null;
let modelsDir_ = 'models';

async function init(modelsDir) {
  if (modelsDir) modelsDir_ = modelsDir;
  if (!detSes) {
    detSes = await ort.InferenceSession.create(path.join(modelsDir_, 'det_500m.onnx'),
      { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
    recSes = await ort.InferenceSession.create(path.join(modelsDir_, 'w600k_mbf.onnx'),
      { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  }
}

function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = ix * iy;
  const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return ua > 0 ? inter / ua : 0;
}

function nms(cands) {
  cands.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const c of cands) {
    if (keep.every(k => iou(k, c) < NMS_TH)) keep.push(c);
    if (keep.length >= FACE_MAX) break;
  }
  return keep;
}

/* ---------- SCRFD 检测（输入 RGB 像素） ---------- */
async function detectFaces(rgb, w, h) {
  const scale = DET_SIZE / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * scale)), nh = Math.max(1, Math.round(h * scale));
  const small = imgutil.resizeRGB(rgb, w, h, nw, nh);
  // letterbox 到 640x640，填充 127.5
  const canvas = new Float32Array(3 * DET_SIZE * DET_SIZE).fill(127.5);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const s0 = (y * nw + x) * 3, d0 = (y * DET_SIZE + x) * 3;
    canvas[d0] = small[s0]; canvas[d0 + 1] = small[s0 + 1]; canvas[d0 + 2] = small[s0 + 2];
  }
  // NCHW + 归一化（(v-127.5)/128，RGB 通道序）
  const chw = new Float32Array(3 * DET_SIZE * DET_SIZE);
  const npx = DET_SIZE * DET_SIZE;
  for (let i = 0, j = 0; i < npx; i++, j += 3) {
    chw[i] = (canvas[j] - 127.5) / 128;
    chw[npx + i] = (canvas[j + 1] - 127.5) / 128;
    chw[2 * npx + i] = (canvas[j + 2] - 127.5) / 128;
  }
  const outs = await detSes.run({ 'input.1': new ort.Tensor('float32', chw, [1, 3, DET_SIZE, DET_SIZE]) });
  const names = detSes.outputNames; // [score8, score16, score32, bbox8, bbox16, bbox32, kps8, kps16, kps32]
  const cands = [];
  for (let si = 0; si < STRIDES.length; si++) {
    const stride = STRIDES[si];
    const gh = DET_SIZE / stride, gw = DET_SIZE / stride;
    const scoreArr = outs[names[si]].data;
    const bboxArr = outs[names[si + 3]].data;
    const kpsArr = outs[names[si + 6]].data;
    const A = gh * gw * NUM_ANCHORS;
    for (let a = 0; a < A; a++) {
      let sc = scoreArr[a];
      if (sc > 1 || sc < 0) sc = sigmoid(sc);   // 兼容 logits 导出
      if (sc < SCORE_TH) continue;
      const cell = Math.floor(a / NUM_ANCHORS);
      const cx = (cell % gw) * stride, cy = Math.floor(cell / gw) * stride;
      const b = a * 4, k = a * 10;
      const x1 = (cx - bboxArr[b] * stride) / scale, y1 = (cy - bboxArr[b + 1] * stride) / scale;
      const x2 = (cx + bboxArr[b + 2] * stride) / scale, y2 = (cy + bboxArr[b + 3] * stride) / scale;
      const kps = [];
      for (let p = 0; p < 5; p++) kps.push([(cx + kpsArr[k + p * 2] * stride) / scale, (cy + kpsArr[k + p * 2 + 1] * stride) / scale]);
      cands.push({ x1, y1, x2, y2, score: sc, kps });
    }
  }
  return nms(cands);
}

/* ---------- ArcFace 嵌入 ---------- */
async function embed(face112) {
  const chw = new Float32Array(3 * 112 * 112);
  const npx = 112 * 112;
  for (let i = 0, j = 0; i < npx; i++, j += 3) {
    chw[i] = (face112[j] - 127.5) / 127.5;
    chw[npx + i] = (face112[j + 1] - 127.5) / 127.5;
    chw[2 * npx + i] = (face112[j + 2] - 127.5) / 127.5;
  }
  const out = await recSes.run({ 'input.1': new ort.Tensor('float32', chw, [1, 3, 112, 112]) });
  const raw = out[recSes.outputNames[0]].data;
  let norm = 0;
  for (let i = 0; i < raw.length; i++) norm += raw[i] * raw[i];
  norm = Math.sqrt(norm) || 1;
  const v = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) v[i] = raw[i] / norm;
  return v;
}

function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/* ---------- 单图全流程（路径版） ---------- */
async function analyzeImage(fp, opts) {
  return analyzeBuffer(require('fs').readFileSync(fp), require('path').extname(fp).toLowerCase(), opts);
}

/* ---------- 单图全流程（Buffer 版，工作进程用） ---------- */
async function analyzeBuffer(buf, ext, { maxFaces = FACE_MAX, minScore = SCORE_TH, minPx = MIN_FACE_PX } = {}) {
  const { rgb, w, h } = imgutil.decodeBuffer(buf, ext);
  const faces = await detectFaces(rgb, w, h);
  const out = [];
  for (const f of faces) {
    if (f.score < minScore || out.length >= maxFaces) break;
    if (Math.min(f.x2 - f.x1, f.y2 - f.y1) < minPx) continue;
    const emb = await embed(imgutil.warpFace(rgb, w, h, f.kps));
    out.push({
      x: Math.max(0, Math.round(f.x1)), y: Math.max(0, Math.round(f.y1)),
      w: Math.max(1, Math.round(f.x2 - f.x1)), h: Math.max(1, Math.round(f.y2 - f.y1)),
      s: Math.round(f.score * 1000) / 1000, emb,
    });
  }
  return { w, h, faces: out };
}

module.exports = { init, detectFaces, embed, cosine, analyzeImage, analyzeBuffer };
