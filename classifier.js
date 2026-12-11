/**
 * 智能分类引擎 —— 离线、零模型依赖
 * 规则层：文件名 + 所在文件夹路径的中文/英文关键词（权重高、最准）
 * 画面层：Electron nativeImage 缩成 40×40 取 BGRA 像素，统计肤色 / 天空 / 植被 /
 *         暖色 / 白底 比例，做轻量启发式判断（无需下载模型，不联网）
 * 两层加权取最高分；都没命中归「其他」。视频只走规则层。
 *
 * 分类结果写进 catalog 条目的 category / catBy / catVer，手动改分类用 catBy='manual'。
 */
const path = require('path');

let electron = null;
try { electron = require('electron'); } catch (e) { /* 非 Electron 环境下退化为纯规则分类 */ }

const CAT_VER = 1;

/** 分类体系：key / 显示名 / 短说明 / 单色（供界面卡片使用） */
const CATEGORIES = [
  { key: 'people',     label: '人物',   desc: '人像 · 自拍 · 合影 · 全家福', color: '#e879a6' },
  { key: 'landscape',  label: '风景',   desc: '山水 · 旅行 · 天空 · 日落',   color: '#3fa9d8' },
  { key: 'animal',     label: '动物',   desc: '猫狗 · 宠物 · 鸟兽鱼虫',       color: '#e0a458' },
  { key: 'plant',      label: '花草',   desc: '花卉 · 绿植 · 树木 · 盆栽',   color: '#52b788' },
  { key: 'food',       label: '美食',   desc: '餐饮 · 蛋糕 · 烧烤 · 咖啡',   color: '#e07a5f' },
  { key: 'building',   label: '建筑',   desc: '楼房 · 街景 · 古建 · 桥梁',   color: '#8d99ae' },
  { key: 'vehicle',    label: '交通',   desc: '汽车 · 摩托 · 火车 · 飞机',   color: '#6c7ae0' },
  { key: 'object',     label: '物品',   desc: '数码 · 首饰 · 玩具 · 日常物', color: '#b08bb5' },
  { key: 'document',   label: '文档',   desc: '票据 · 证件 · 合同 · 扫描件', color: '#7d8790' },
  { key: 'screenshot', label: '截图',   desc: '屏幕截图 · 聊天记录 · 界面', color: '#5c6bc0' },
  { key: 'other',      label: '其他',   desc: '暂未能自动归类的内容',       color: '#9aa0a6' },
];
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map(c => [c.key, c.label]));
const CATEGORY_COLOR = Object.fromEntries(CATEGORIES.map(c => [c.key, c.color]));
const KNOWN_KEYS = new Set(CATEGORIES.map(c => c.key));

/* 规则词库：文件名命中 ×6，父文件夹命中 ×4。长词命中给 2 分，短词 1 分。 */
const RULES = {
  people: [
    '人像','人物','自拍','合影','合照','全家福','家人','亲人','爱人','女友','男友','女儿','儿子',
    '父母','爸妈','兄弟','姐妹','证件照','写真','头像','宝宝','宝贝','闺蜜',
    '同学','同事','朋友','婚纱','婚礼','结婚','订婚','毕业','亲子','写真集','自拍照',
    'portrait','selfie','family','wedding','bride','groom','people','face','groupphoto','baby',
  ],
  landscape: [
    '风景','风光','山水','旅游','旅行','出游','景区','海边','沙滩','日落','日出','晚霞','朝霞',
    '雪山','草原','森林','湖泊','瀑布','古镇','夜景','星空','云海','蓝天','大自然',
    'landscape','scenery','travel','sunset','sunrise','beach','mountain','sky','nature','trip',
  ],
  animal: [
    '猫','狗','宠物','动物','小鸟','鸟儿','鱼缸','金鱼','乌龟','兔子','小狗','小猫','喵','汪',
    '动物园','熊猫','老虎','狮子','cat','dog','pet','animal','bird','fish','rabbit','zoo','puppy','kitten',
  ],
  plant: [
    '花','草','植物','绿植','盆栽','树木','树叶','樱花','荷花','玫瑰','向日葵','多肉','兰花','茉莉',
    '花园','花海','flower','plant','tree','rose','lotus','sakura','garden','green',
  ],
  food: [
    '美食','食物','餐饮','吃饭','火锅','烧烤','蛋糕','咖啡','面包','奶茶','甜品','早餐','午餐','晚餐',
    '夜宵','下厨','菜品','料理','寿司','披萨','炸鸡','food','cake','coffee','dinner','lunch','breakfast',
    'pizza','sushi','dessert','bbq','bread','milktea',
  ],
  building: [
    '建筑','大楼','高楼','房子','楼房','小区','工地','施工','桥梁','古建','寺庙','城堡','酒店','办公楼',
    '街景','老街','厂房','室内','装修','architecture','building','bridge','temple','hotel','street','house',
  ],
  vehicle: [
    '汽车','车子','自驾','开车','摩托','电动车','自行车','火车','高铁','飞机','航班','地铁','公交','轮船',
    '越野','赛车','车展','car','auto','bike','bicycle','motor','train','plane','flight','metro','bus','ship','vehicle',
  ],
  object: [
    '手机','电脑','笔记本','平板','相机','手表','首饰','项链','戒指','耳环','包包','鞋子','衣服','玩具',
    '数码','耳机','键盘','鼠标','家具','书桌','台灯','产品','开箱','物件','物品',
    'phone','iphone','macbook','laptop','camera','watch','jewelry','shoes','bag','toy','gadget','product',
  ],
  document: [
    '文档','文件','发票','合同','证件','身份证','户口本','营业执照','成绩单','保单','票据','收据','账单',
    '说明书','证书','驾照','银行卡','病历','报告单','扫描件','截图件','document','invoice','receipt','contract',
    'idcard','scan','certificate','report','ticket','bill',
  ],
  screenshot: [
    '截图','屏幕','截屏','聊天记录','界面','录屏封面','屏幕快照','screenshot','screen','capture','snap',
  ],
};

/** 中文词较短，1 字也算命中；英文单词要求边界，避免 "art" 命中 "chart" */
function hit(word, text) {
  if (/^[a-z]+$/.test(word)) return new RegExp('(^|[^a-z])' + word + '([^a-z]|$)').test(text);
  return text.includes(word);
}
function ruleScores(text) {
  /* 剥离常见设备/导出前缀，避免 wx_camera_xxx 误命中「camera」把微信视频归成物品 */
  const low = String(text || '').toLowerCase()
    .replace(/wx[_-]?camera|mmexport|微信导出|img[_-]|dsc[_-]|photo[_-]|pic[_-]/g, ' ');
  const out = {};
  for (const key of Object.keys(RULES)) {
    let s = 0;
    for (const w of RULES[key]) if (hit(w, low)) s += w.length >= 4 ? 2 : 1;
    out[key] = Math.min(12, s);
  }
  return out;
}

/** 用 nativeImage 读 40×40 缩略图像素，统计几类颜色占比；失败返回 null */
function visualFeatures(fp) {
  if (!electron || !electron.nativeImage) return null;
  try {
    const img = electron.nativeImage.createFromPath(fp);
    if (!img || img.isEmpty()) return null;
    const small = img.resize({ width: 40, height: 40, quality: 'good' });
    const bmp = small.toBitmap();
    const n = bmp.length / 4;
    if (!n) return null;
    let skin = 0, sky = 0, green = 0, warm = 0, white = 0, dark = 0, satSum = 0, skyTop = 0;
    let opaque = 0;
    const buckets = new Set();
    for (let i = 0, y = 0; i < bmp.length; i += 4, y++) {
      const b = bmp[i], g = bmp[i + 1], r = bmp[i + 2];
      if (bmp[i + 3] > 250) opaque++;
      buckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const v = mx / 255, sat = mx ? (mx - mn) / mx : 0;
      satSum += sat;
      if (r > 95 && g > 40 && b > 20 && r > g && r > b && (r - g) > 12 && sat > 0.12) skin++;
      if (b > 125 && b > r * 1.06 && b >= g * 1.01 && v > 0.45) { sky++; if (y < n * 0.45) skyTop++; }
      if (g > 55 && g > r * 1.07 && g > b * 1.04) green++;
      if (r > 115 && r > g * 1.16 && g > b * 1.06) warm++;
      if (sat < 0.09 && v > 0.86) white++;
      if (v < 0.12) dark++;
    }
    /* 纯色 / 大面积透明图（测试占位图、空白图、单色背景）放大后只有 1~2 种色块，
       颜色统计毫无意义，反而会把白底误判成蓝天。 diversity 不足时直接跳过视觉层 */
    if (opaque / n < 0.9 || buckets.size < 3) return null;
    return {
      n, skin: skin / n, sky: sky / n, skyTop: skyTop / n, green: green / n,
      warm: warm / n, white: white / n, dark: dark / n, sat: satSum / n,
    };
  } catch (e) {
    return null;
  }
}

/** 画面特征 → 各分类加分（只对内容特征明显的类别给分） */
function visualScores(f, entry) {
  const s = {};
  const set = (k, v) => { s[k] = (s[k] || 0) + v; };
  const skin = f.skin, sky = f.sky, green = f.green, warm = f.warm, white = f.white;
  if (skin > 0.12) set('people', 5);
  else if (skin > 0.055) set('people', 2.5);
  if (sky + green > 0.34) set('landscape', 4);
  else if (sky > 0.12 && f.skyTop > 0.06) set('landscape', 2.5);
  if (green > 0.3) set('plant', 3.5);
  if (green > 0.32 && sky < 0.08) set('plant', 2.5);
  if (warm > 0.2) set('food', 2.5);
  if (white > 0.55 && f.sat < 0.13) set('document', 4);
  // 屏幕截图常为高对比白底 + 深色文字块，且接近 16:9 / 16:10
  const w = entry.width || 0, h = entry.height || 0;
  const ratio = w && h ? w / h : 0;
  if ((ratio > 1.45 && ratio < 1.95) && (white + f.dark > 0.5) && f.sat < 0.28) set('screenshot', 1.5);
  return s;
}

/**
 * 对单个文件分类。
 * @param {string} fp 绝对路径
 * @param {Object} entry 已索引条目（可选）：{ width, height, kind }
 * @returns {Promise<{cat:string, by:string, score:number, scores:Object}>}
 */
async function classify(fp, entry = {}) {
  const scores = {};
  const add = (src, mul) => {
    for (const [k, v] of Object.entries(src)) scores[k] = (scores[k] || 0) + v * mul;
  };
  add(ruleScores(path.basename(fp)), 6);
  add(ruleScores(path.dirname(fp)), 4);

  let visualUsed = false;
  if (entry.kind !== 'video') {
    const f = visualFeatures(fp);
    if (f) {
      visualUsed = true;
      add(visualScores(f, entry), 1);
    }
  }

  let best = 'other', bestScore = 0;
  for (const [k, v] of Object.entries(scores)) {
    if (k !== 'other' && v > bestScore) { best = k; bestScore = v; }
  }
  const ruleHit = Object.entries(ruleScores(path.basename(fp) + ' ' + path.dirname(fp)))
    .some(([k, v]) => k !== 'other' && v > 0);
  const by = best === 'other' ? 'none' : (visualUsed ? (ruleHit ? 'mixed' : 'visual') : 'rule');
  return { cat: KNOWN_KEYS.has(best) ? best : 'other', by, score: bestScore, scores };
}

/** 同步纯规则分类（无 Electron 环境 / 快速预分类用） */
function classifyByRule(fp, entry = {}) {
  const scores = {};
  const add = (src, mul) => { for (const [k, v] of Object.entries(src)) scores[k] = (scores[k] || 0) + v * mul; };
  add(ruleScores(path.basename(fp)), 6);
  add(ruleScores(path.dirname(fp)), 4);
  let best = 'other', bestScore = 0;
  for (const [k, v] of Object.entries(scores)) if (k !== 'other' && v > bestScore) { best = k; bestScore = v; }
  return { cat: best, by: bestScore ? 'rule' : 'none', score: bestScore, scores };
}

module.exports = {
  CAT_VER, CATEGORIES, CATEGORY_LABEL, CATEGORY_COLOR, KNOWN_KEYS,
  classify, classifyByRule, ruleScores, visualFeatures, visualScores,
};
