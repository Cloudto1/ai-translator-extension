/* 由 tools/bundle-content-libs.mjs 生成。改 src/lib 后请重新运行该脚本。 */
(() => {
  const remember = (() => {
/**
 * 实时页面里，同一句文案往往只改了数字。
 * 用骨架复用译文，避免每秒重新请求、原文闪一下。
 */

const NUMBER_RE = /\d+(?:[.,]\d+)?/g;

function numberSkeleton(text) {
  return String(text || '').replace(NUMBER_RE, '0').replace(/\s+/g, ' ').trim();
}

function numbersIn(text) {
  return [...String(text || '').matchAll(NUMBER_RE)].map((match) => match[0]);
}

/**
 * 把记住的译文里的数字换成这一次原文里的数字。
 * 两边数字个数不同就放弃，避免把「第4代」错套到别的句子上。
 */
function adaptRemembered(template, source) {
  const srcNums = numbersIn(source);
  const tplNums = numbersIn(template);
  if (srcNums.length !== tplNums.length) return '';
  let index = 0;
  return String(template).replace(NUMBER_RE, () => srcNums[index++]);
}

    return { numberSkeleton, adaptRemembered };
  })();
  const manga = (() => {
/**
 * 漫画翻译的纯逻辑。不依赖 DOM、chrome 或网络，方便单元测试。
 * 内容脚本会动态导入本文件，因此这里不能再 import 其他模块。
 */

const MANGA_LIMITS = Object.freeze({
  minArea: 120000,
  minShortSide: 280,
  minVisibleRatio: 0.4,
  overlapRatio: 0.6,
  minBox: 0.01,
  expandRatio: 0.02,
  luminanceSplit: 160,
  maxTokens: 4096,
  retryTokens: 8192,
  cachePages: 30,
});

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function overlapArea(a, b) {
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return width * height;
}

/**
 * 选出值得翻译的画面。
 * @param {Array<{id:string,width:number,height:number,visibleWidth:number,visibleHeight:number,left:number,top:number,right:number,bottom:number}>} candidates
 * @returns {string[]}
 */
function pickMangaSurfaces(candidates) {
  const qualified = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const width = finite(candidate?.width) ?? 0;
    const height = finite(candidate?.height) ?? 0;
    const area = width * height;
    const visibleWidth = Math.max(0, finite(candidate?.visibleWidth) ?? 0);
    const visibleHeight = Math.max(0, finite(candidate?.visibleHeight) ?? 0);
    const visible = visibleWidth * visibleHeight;
    if (area < MANGA_LIMITS.minArea) continue;
    if (Math.min(width, height) < MANGA_LIMITS.minShortSide) continue;
    if (visible / area < MANGA_LIMITS.minVisibleRatio) continue;
    qualified.push({ ...candidate, area, visible });
  }
  qualified.sort((a, b) => b.visible - a.visible || b.area - a.area);
  const kept = [];
  for (const candidate of qualified) {
    const covered = kept.some((other) => {
      const smaller = Math.min(candidate.area, other.area);
      return smaller > 0 && overlapArea(candidate, other) / smaller > MANGA_LIMITS.overlapRatio;
    });
    if (!covered) kept.push(candidate);
  }
  return kept.map((candidate) => candidate.id);
}

/** 把文字框向四边各扩 2%，再裁进画面。 */
function expandBox(box) {
  const dx = box.w * MANGA_LIMITS.expandRatio;
  const dy = box.h * MANGA_LIMITS.expandRatio;
  const x = Math.max(0, box.x - dx);
  const y = Math.max(0, box.y - dy);
  const right = Math.min(1, box.x + box.w + dx);
  const bottom = Math.min(1, box.y + box.h + dy);
  return { x, y, w: right - x, h: bottom - y };
}

function clampBox(item) {
  const x = finite(item?.x);
  const y = finite(item?.y);
  const w = finite(item?.w);
  const h = finite(item?.h);
  if (x == null || y == null || w == null || h == null) return null;
  if (w < MANGA_LIMITS.minBox || h < MANGA_LIMITS.minBox) return null;
  if (x >= 1 || y >= 1 || x + w <= 0 || y + h <= 0) return null;
  const left = Math.min(1, Math.max(0, x));
  const top = Math.min(1, Math.max(0, y));
  const right = Math.min(1, Math.max(0, x + w));
  const bottom = Math.min(1, Math.max(0, y + h));
  const width = right - left;
  const height = bottom - top;
  if (width < MANGA_LIMITS.minBox || height < MANGA_LIMITS.minBox) return null;
  return { x: left, y: top, w: width, h: height };
}

function extractJsonArray(raw) {
  const text = String(raw || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('[');
    const end = body.lastIndexOf(']');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** 流式输出到一半时，取出数组里已经写完整的条目，拼回一个 JSON 数组字符串 */
function completedMangaItems(raw) {
  const text = String(raw || '');
  const start = text.indexOf('[');
  if (start < 0) return '[]';
  const done = [];
  let depth = 0;
  let from = -1;
  let inString = false;
  let escaped = false;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) from = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && from >= 0) {
        done.push(text.slice(from, i + 1));
        from = -1;
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }
  return `[${done.join(',')}]`;
}

const SFX_LIMIT = 8;

/** 去掉标点、符号、数字后不剩字；o、O 常被当成画出来的眼睛，也不算字 */
function wordless(text) {
  return /^[oOｏＯ]*$/u.test(String(text).replace(/[\p{P}\p{S}\p{N}\p{Z}\s]/gu, ''));
}

/**
 * 解析模型输出。缺字段和落在画面外的框会被丢掉。对白、旁白的框会扩 2%。
 * 拟声词不擦字、不嵌字，单独放在 sfx 里：译文、一句解读和原来的框（不扩），页面上只贴一个小标注。
 * 模型没有真的翻译（译文和原文一样）的拟声词也丢掉。
 * 传了 boxes（本地检测出的编号文字框）时，带编号的条目一律用检测框的位置，不用模型估的坐标；
 * 没编号、但给了坐标的条目是模型补上的漏网文字，照旧按坐标处理。
 */
function parseMangaRegions(raw, { boxes = null } = {}) {
  const data = extractJsonArray(raw);
  if (!Array.isArray(data)) return { ok: false, reason: 'parse', regions: [], sfx: [] };
  const regions = [];
  const sfx = [];
  const used = new Set();
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    if (item.type !== 'dialogue' && item.type !== 'narration' && item.type !== 'sfx') continue;
    const text = String(item.text ?? '').trim();
    const translation = String(item.translation ?? '').trim();
    if (!text || !translation) continue;
    const id = Number(item.id);
    // 表情（o///o）、符号、光一串省略号：模型偶尔会「翻」成「脸红」之类，擦掉画就毁了；原样留着
    if (wordless(text)) {
      if (Number.isInteger(id) && id >= 1) used.add(id);
      continue;
    }
    const marked = boxes && Number.isInteger(id) && id >= 1 ? boxes[id - 1] : null;
    let box = null;
    let bubble = null;
    if (marked) {
      if (used.has(id)) continue;
      used.add(id);
      box = { x: marked.x0, y: marked.y0, w: marked.x1 - marked.x0, h: marked.y1 - marked.y0 };
      bubble = marked.bubble || null;
    } else {
      box = clampBox(item);
    }
    if (!box) continue;
    if (item.type === 'sfx') {
      if (translation === text || sfx.length >= SFX_LIMIT) continue;
      const note = String(item.note ?? '').trim().slice(0, 120);
      sfx.push({ type: 'sfx', text, translation: translation.slice(0, 24), note, ...box });
      continue;
    }
    const region = { type: item.type, text, translation, ...expandBox(box) };
    if (marked) region.detected = true;
    if (bubble) region.bubble = bubble;
    regions.push(region);
  }
  return { ok: true, regions, sfx };
}

function median(values) {
  const nums = values.filter((value) => Number.isFinite(value)).slice().sort((a, b) => a - b);
  if (!nums.length) return 255;
  const mid = Math.floor(nums.length / 2);
  if (nums.length % 2) return nums[mid];
  return Math.round((nums[mid - 1] + nums[mid]) / 2);
}

function hexByte(value) {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
}

function toHex(rgb) {
  return `#${hexByte(rgb.r)}${hexByte(rgb.g)}${hexByte(rgb.b)}`;
}

function clampInt(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function lumAt(data, i) {
  return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

function chromaAt(data, i) {
  return Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
}

function isPaper(data, i) {
  return lumAt(data, i) >= 180 && chromaAt(data, i) <= 56;
}

/** 渐变、浅色气泡下半截偏暗偏彩，严格的纸色认不全。 */
function isTintedPaper(data, i) {
  return lumAt(data, i) >= 150 && chromaAt(data, i) <= 90;
}

/** 紫色等彩色气泡：和采样底色接近的像素都算「纸」。 */
function makeColorFillTest(ref, tol = 72) {
  return (data, i) => {
    const dr = data[i] - ref.r;
    const dg = data[i + 1] - ref.g;
    const db = data[i + 2] - ref.b;
    return dr * dr + dg * dg + db * db <= tol * tol;
  };
}

/** 在文字框周围采气泡底色，避开墨和太暗的边。 */
function sampleFillColor(image, rect) {
  const { width: W, height: H, data } = image;
  const rs = [];
  const gs = [];
  const bs = [];
  const pad = Math.max(2, Math.round(Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0) * 0.08));
  const rings = [
    { x0: rect.x0, y0: Math.max(0, rect.y0 - pad), x1: rect.x1, y1: rect.y0 },
    { x0: rect.x0, y0: rect.y1, x1: rect.x1, y1: Math.min(H, rect.y1 + pad) },
    { x0: Math.max(0, rect.x0 - pad), y0: rect.y0, x1: rect.x0, y1: rect.y1 },
    { x0: rect.x1, y0: rect.y0, x1: Math.min(W, rect.x1 + pad), y1: rect.y1 },
  ];
  for (const ring of rings) {
    for (let y = ring.y0; y < ring.y1; y += 2) {
      for (let x = ring.x0; x < ring.x1; x += 2) {
        const i = (y * W + x) * 4;
        if (lumAt(data, i) < 80) continue;
        rs.push(data[i]);
        gs.push(data[i + 1]);
        bs.push(data[i + 2]);
      }
    }
  }
  if (rs.length < 6) return null;
  return { r: median(rs), g: median(gs), b: median(bs) };
}

/** 归一化的框换成像素框，右下边不含。 */
function pixelRect(image, box) {
  const W = image.width;
  const H = image.height;
  const x0 = clampInt(Math.floor(Number(box.x) * W), 0, W - 1);
  const y0 = clampInt(Math.floor(Number(box.y) * H), 0, H - 1);
  const x1 = clampInt(Math.ceil((Number(box.x) + Number(box.w)) * W), x0 + 1, W);
  const y1 = clampInt(Math.ceil((Number(box.y) + Number(box.h)) * H), y0 + 1, H);
  return { x0, y0, x1, y1 };
}

/**
 * 从文字框往外找包住它的气泡：一片连通的浅色纸，四周被线条围住。
 * 纸一直连到搜索窗边上（开放背景、画在画面上的字）就不算气泡，返回 null。
 * interior 是气泡内部（纸加上被纸围住的字），comp 只是纸。
 * 先按白纸找；找不到再放宽成浅色纸，渐变气泡才认得出来。
 * 连在一起的几个旁白框可能比搜索窗大，碰到窗边时先放大窗口再判断是不是漏出去了。
 */
function findMangaBubble(image, rect, { debug = false } = {}) {
  // 黑边有缝（压缩、尖角碰到页边）时纸会漏出去：把纸往里收几像素再连，缝就断了
  const most = Math.max(1, Math.round(Math.min(image.width, image.height) / 170));
  const closes = [...new Set([Math.ceil(most / 2), most])];
  const tests = [isPaper, isTintedPaper];
  const fill = sampleFillColor(image, rect);
  // 白纸、浅色纸都认不出时，按周围底色找彩色气泡（紫、粉、蓝）
  if (fill) {
    const chroma = Math.max(fill.r, fill.g, fill.b) - Math.min(fill.r, fill.g, fill.b);
    const light = 0.299 * fill.r + 0.587 * fill.g + 0.114 * fill.b;
    if (chroma > 28 || light < 200) tests.push(makeColorFillTest(fill));
  }
  const rectArea = (rect.x1 - rect.x0) * (rect.y1 - rect.y0);
  for (const test of tests) {
    const colored = test !== isPaper && test !== isTintedPaper;
    let found = findBubbleWith(image, rect, test, 0.6, 0);
    if (found === LEAK) found = findBubbleWith(image, rect, test, 1.6, 0);
    for (const reach of [0.6, 1.6]) {
      for (const close of closes) {
        if (found !== LEAK) break;
        found = findBubbleWith(image, rect, test, reach, close);
      }
    }
    // 框只框住大气泡的一小块时，窗口还要再大一档才装得下整只气泡
    if (found === LEAK) found = findBubbleWith(image, rect, test, 3.5, 0);
    if (!found || found === LEAK) continue;
    if (debug) {
      found.outline = [90, 130, 160, 190].map((t) => Number(outlineShare(image, found, t).toFixed(2)));
      found.area = found.w * found.h;
      return found;
    }
    // 按底色认出来的「气泡」要比文字框大不了太多，四周还要围着深色边线；
    // 否则那只是一整片底色（封面的米色背景、画面上的色块）
    if (colored && (found.w * found.h > rectArea * 5 || !hasOutline(image, found, 0.5))) continue;
    return found;
  }
  return null;
}

/** 这块「纸」的边缘有多少紧挨着深色边线。真气泡的黑边几乎一圈都有。 */
function outlineShare(image, bubble, darkBelow = 90) {
  const { width: W, data } = image;
  const { w, h, comp, x0, y0 } = bubble;
  let edge = 0;
  let dark = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const p = y * w + x;
      if (!comp[p]) continue;
      if (comp[p - 1] && comp[p + 1] && comp[p - w] && comp[p + w]) continue;
      edge += 1;
      let found = false;
      for (let dy = -3; dy <= 3 && !found; dy += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          const gx = x0 + x + dx;
          const gy = y0 + y + dy;
          if (gx < 0 || gy < 0 || gx >= W || gy >= image.height) continue;
          if (lumAt(data, (gy * W + gx) * 4) < darkBelow) {
            found = true;
            break;
          }
        }
      }
      if (found) dark += 1;
    }
  }
  return edge > 0 ? dark / edge : 0;
}

/** 气泡里被围住的「墨」有多少是彩色的。黑白的字几乎为 0；头发、粉色标题字、皮肤上的五官会很高。 */
function inkColorShare(image, bubble) {
  const { width: W, data } = image;
  const { w, h, comp, interior, x0, y0 } = bubble;
  let ink = 0;
  let colored = 0;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const p = y * w + x;
      if (!interior[p] || comp[p]) continue;
      ink += 1;
      if (chromaAt(data, ((y0 + y) * W + x0 + x) * 4) > 50) colored += 1;
    }
  }
  return ink ? colored / ink : 0;
}

function hasOutline(image, bubble, need = 0.5) {
  return outlineShare(image, bubble, 130) >= need;
}

const LEAK = Symbol('leak');

function erode(src, w, h, r) {
  const across = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = r; x < w - r; x += 1) {
      let ok = 1;
      for (let dx = -r; dx <= r; dx += 1) {
        if (!src[y * w + x + dx]) {
          ok = 0;
          break;
        }
      }
      across[y * w + x] = ok;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = r; y < h - r; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let ok = 1;
      for (let dy = -r; dy <= r; dy += 1) {
        if (!across[(y + dy) * w + x]) {
          ok = 0;
          break;
        }
      }
      out[y * w + x] = ok;
    }
  }
  return out;
}

function findBubbleWith(image, rect, paperTest, reach, close) {
  const { width: W, height: H, data } = image;
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  if (rw < 4 || rh < 4) return null;
  const pad = Math.round(Math.max(rw, rh) * reach) + 4;
  const wx0 = Math.max(0, rect.x0 - pad);
  const wy0 = Math.max(0, rect.y0 - pad);
  const wx1 = Math.min(W, rect.x1 + pad);
  const wy1 = Math.min(H, rect.y1 + pad);
  const ww = wx1 - wx0;
  const wh = wy1 - wy0;
  const paper = new Uint8Array(ww * wh);
  for (let y = 0; y < wh; y += 1) {
    let i = ((wy0 + y) * W + wx0) * 4;
    for (let x = 0; x < ww; x += 1, i += 4) {
      if (paperTest(data, i)) paper[y * ww + x] = 1;
    }
  }
  const linked = close ? erode(paper, ww, wh, close) : paper;
  const label = new Int32Array(ww * wh);
  const stack = new Int32Array(ww * wh);
  let best = null;
  let leakInside = 0;
  let id = 0;
  for (let y = rect.y0 - wy0; y < rect.y1 - wy0; y += 1) {
    for (let x = rect.x0 - wx0; x < rect.x1 - wx0; x += 1) {
      const start = y * ww + x;
      if (!linked[start] || label[start]) continue;
      id += 1;
      let top = 0;
      stack[top++] = start;
      label[start] = id;
      let count = 0;
      let inside = 0;
      let sumX = 0;
      let sumY = 0;
      let minX = ww;
      let minY = wh;
      let maxX = 0;
      let maxY = 0;
      while (top) {
        const p = stack[--top];
        const px = p % ww;
        const py = (p - px) / ww;
        count += 1;
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
        const gx = px + wx0;
        const gy = py + wy0;
        if (gx >= rect.x0 && gx < rect.x1 && gy >= rect.y0 && gy < rect.y1) inside += 1;
        if (px > 0 && linked[p - 1] && !label[p - 1]) {
          label[p - 1] = id;
          stack[top++] = p - 1;
        }
        if (px + 1 < ww && linked[p + 1] && !label[p + 1]) {
          label[p + 1] = id;
          stack[top++] = p + 1;
        }
        if (py > 0 && linked[p - ww] && !label[p - ww]) {
          label[p - ww] = id;
          stack[top++] = p - ww;
        }
        if (py + 1 < wh && linked[p + ww] && !label[p + ww]) {
          label[p + ww] = id;
          stack[top++] = p + ww;
        }
      }
      // 框跨过气泡外沿时，框里最大的一片纸可能是外面的白底；漏出去的跳过，继续看气泡本身
      const leaks = (minX <= close && wx0 > 0)
        || (minY <= close && wy0 > 0)
        || (maxX >= ww - 1 - close && wx1 < W)
        || (maxY >= wh - 1 - close && wy1 < H);
      if (leaks) {
        if (inside > leakInside) leakInside = inside;
        continue;
      }
      if (!best || inside > best.inside) best = { id, count, inside, sumX, sumY, minX, minY, maxX, maxY };
    }
  }
  const need = rw * rh * (close ? 0.04 : 0.12);
  if (!best || best.inside < need) return leakInside >= need ? LEAK : null;
  if (close) {
    // 收过的纸再放回原来的边，但只放 close 那么远，不会从缝里再漏出去
    const own = new Uint8Array(ww * wh);
    for (let i = 0; i < own.length; i += 1) own[i] = label[i] === best.id ? 1 : 0;
    const back = dilate(own, ww, wh, close);
    best = { ...best, id: -1, count: 0, sumX: 0, sumY: 0, minX: ww, minY: wh, maxX: 0, maxY: 0 };
    for (let i = 0; i < back.length; i += 1) {
      if (!back[i] || !paper[i]) continue;
      label[i] = -1;
      const px = i % ww;
      const py = (i - px) / ww;
      best.count += 1;
      best.sumX += px;
      best.sumY += py;
      if (px < best.minX) best.minX = px;
      if (py < best.minY) best.minY = py;
      if (px > best.maxX) best.maxX = px;
      if (py > best.maxY) best.maxY = py;
    }
  }
  const bw = best.maxX - best.minX + 1;
  const bh = best.maxY - best.minY + 1;
  // 放大窗口后，贴着图片边缘的白底、整格画面也围得住字，但比气泡大得多
  // 上限放得比较宽：真气泡有没有边线由 findMangaBubble 里的 hasOutline 把关
  if (bw * bh > W * H * 0.5 || (reach > 1 && bw * bh > rw * rh * 30)) return null;
  const comp = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y += 1) {
    const row = (y + best.minY) * ww + best.minX;
    for (let x = 0; x < bw; x += 1) {
      if (label[row + x] === best.id) comp[y * bw + x] = 1;
    }
  }
  const outside = new Uint8Array(bw * bh);
  let top = 0;
  const seed = (p) => {
    if (comp[p] || outside[p]) return;
    outside[p] = 1;
    stack[top++] = p;
  };
  for (let x = 0; x < bw; x += 1) {
    seed(x);
    seed((bh - 1) * bw + x);
  }
  for (let y = 0; y < bh; y += 1) {
    seed(y * bw);
    seed(y * bw + bw - 1);
  }
  while (top) {
    const p = stack[--top];
    const px = p % bw;
    const py = (p - px) / bw;
    if (px > 0) seed(p - 1);
    if (px + 1 < bw) seed(p + 1);
    if (py > 0) seed(p - bw);
    if (py + 1 < bh) seed(p + bw);
  }
  const interior = new Uint8Array(bw * bh);
  let ink = 0;
  for (let i = 0; i < interior.length; i += 1) {
    interior[i] = outside[i] ? 0 : 1;
    if (interior[i] && !comp[i]) ink += 1;
  }
  // 白字、白描边的字自己也围成一圈「纸」：里面没墨，或者纸还没墨多，都不是气泡
  if (ink < rw * rh * 0.01 || best.count < ink * 1.2) return null;
  // 模型的框可能比旁白框大，也可能只框住大气泡里的一部分，按两者中小的那个算覆盖
  const coverX = Math.max(0, Math.min(rect.x1, wx0 + best.maxX + 1) - Math.max(rect.x0, wx0 + best.minX));
  const coverY = Math.max(0, Math.min(rect.y1, wy0 + best.maxY + 1) - Math.max(rect.y0, wy0 + best.minY));
  // 框跨过气泡外沿时只盖住一半左右，门槛不能太高
  if (coverX * coverY < Math.min(rw * rh, bw * bh) * 0.35) return null;
  const rs = [];
  const gs = [];
  const bs = [];
  const stride = Math.max(1, Math.floor(best.count / 400));
  let seen = 0;
  for (let i = 0; i < comp.length; i += 1) {
    if (!comp[i]) continue;
    seen += 1;
    if (seen % stride) continue;
    const x = i % bw;
    const y = (i - x) / bw;
    const k = ((wy0 + best.minY + y) * W + wx0 + best.minX + x) * 4;
    rs.push(data[k]);
    gs.push(data[k + 1]);
    bs.push(data[k + 2]);
  }
  return {
    x0: wx0 + best.minX,
    y0: wy0 + best.minY,
    x1: wx0 + best.maxX + 1,
    y1: wy0 + best.maxY + 1,
    w: bw,
    h: bh,
    comp,
    interior,
    cx: wx0 + best.sumX / best.count,
    cy: wy0 + best.sumY / best.count,
    paper: { r: median(rs), g: median(gs), b: median(bs) },
  };
}

/**
 * 推拉插值补洞：已知像素逐级缩小取平均，再逐级放大填回未知处。
 * fill 为 1 的像素会被改写；known 为 0 的像素不参与取色。
 */
function pushPullFill(data, W, x0, y0, w, h, fill, known, fallback = { r: 255, g: 255, b: 255 }) {
  const levels = [];
  let lw = w;
  let lh = h;
  let col = new Float32Array(lw * lh * 3);
  let wt = new Float32Array(lw * lh);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = y * w + x;
      if (fill[p] || !known[p]) continue;
      const k = ((y0 + y) * W + x0 + x) * 4;
      col[p * 3] = data[k];
      col[p * 3 + 1] = data[k + 1];
      col[p * 3 + 2] = data[k + 2];
      wt[p] = 1;
    }
  }
  levels.push({ w: lw, h: lh, col, wt });
  while (lw > 1 || lh > 1) {
    const nw = Math.ceil(lw / 2);
    const nh = Math.ceil(lh / 2);
    const ncol = new Float32Array(nw * nh * 3);
    const nwt = new Float32Array(nw * nh);
    for (let y = 0; y < lh; y += 1) {
      for (let x = 0; x < lw; x += 1) {
        const p = y * lw + x;
        const a = wt[p];
        if (!a) continue;
        const q = (y >> 1) * nw + (x >> 1);
        ncol[q * 3] += col[p * 3] * a;
        ncol[q * 3 + 1] += col[p * 3 + 1] * a;
        ncol[q * 3 + 2] += col[p * 3 + 2] * a;
        nwt[q] += a;
      }
    }
    for (let q = 0; q < nw * nh; q += 1) {
      const a = nwt[q];
      if (!a) continue;
      ncol[q * 3] /= a;
      ncol[q * 3 + 1] /= a;
      ncol[q * 3 + 2] /= a;
      nwt[q] = Math.min(1, a);
    }
    lw = nw;
    lh = nh;
    col = ncol;
    wt = nwt;
    levels.push({ w: lw, h: lh, col, wt });
  }
  const last = levels[levels.length - 1];
  for (let q = 0; q < last.wt.length; q += 1) {
    if (last.wt[q]) continue;
    // 缺样本时用气泡纸色，不要填成白——紫色气泡会变成白斑
    last.col[q * 3] = fallback.r;
    last.col[q * 3 + 1] = fallback.g;
    last.col[q * 3 + 2] = fallback.b;
    last.wt[q] = 1;
  }
  for (let level = levels.length - 2; level >= 0; level -= 1) {
    const fine = levels[level];
    const coarse = levels[level + 1];
    for (let y = 0; y < fine.h; y += 1) {
      const sy = Math.max(0, Math.min(coarse.h - 1, (y + 0.5) / 2 - 0.5));
      const ya = Math.floor(sy);
      const yb = Math.min(coarse.h - 1, ya + 1);
      const fy = sy - ya;
      for (let x = 0; x < fine.w; x += 1) {
        const p = y * fine.w + x;
        const a = fine.wt[p];
        if (a >= 1) continue;
        const sx = Math.max(0, Math.min(coarse.w - 1, (x + 0.5) / 2 - 0.5));
        const xa = Math.floor(sx);
        const xb = Math.min(coarse.w - 1, xa + 1);
        const fx = sx - xa;
        for (let c = 0; c < 3; c += 1) {
          const v00 = coarse.col[(ya * coarse.w + xa) * 3 + c];
          const v01 = coarse.col[(ya * coarse.w + xb) * 3 + c];
          const v10 = coarse.col[(yb * coarse.w + xa) * 3 + c];
          const v11 = coarse.col[(yb * coarse.w + xb) * 3 + c];
          const v = (v00 * (1 - fx) + v01 * fx) * (1 - fy) + (v10 * (1 - fx) + v11 * fx) * fy;
          fine.col[p * 3 + c] = a * fine.col[p * 3 + c] + (1 - a) * v;
        }
        fine.wt[p] = 1;
      }
    }
  }
  const base = levels[0].col;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p = y * w + x;
      if (!fill[p]) continue;
      const k = ((y0 + y) * W + x0 + x) * 4;
      data[k] = base[p * 3];
      data[k + 1] = base[p * 3 + 1];
      data[k + 2] = base[p * 3 + 2];
    }
  }
}

function dilate(src, w, h, r) {
  const across = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!src[y * w + x]) continue;
      for (let dx = Math.max(0, x - r); dx <= Math.min(w - 1, x + r); dx += 1) across[y * w + dx] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!across[y * w + x]) continue;
      for (let dy = Math.max(0, y - r); dy <= Math.min(h - 1, y + r); dy += 1) out[dy * w + x] = 1;
    }
  }
  return out;
}

/** 8 连通地逐团走一遍 member 为真的像素，每团交给 visit。 */
function eachBlob(w, h, member, visit) {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const blob = new Int32Array(w * h);
  for (let start = 0; start < w * h; start += 1) {
    if (seen[start] || !member(start)) continue;
    let top = 0;
    let size = 0;
    stack[top++] = start;
    seen[start] = 1;
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    while (top) {
      const p = stack[--top];
      blob[size++] = p;
      const px = p % w;
      const py = (p - px) / w;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = py + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = px + dx;
          if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (seen[q] || !member(q)) continue;
          seen[q] = 1;
          stack[top++] = q;
        }
      }
    }
    visit({ minX, minY, maxX, maxY }, blob.subarray(0, size));
  }
}

/**
 * 擦掉气泡里被纸围住的笔画（含旁边的振假名），用气泡纸色补平。
 * 离文字框太远或几乎占满气泡的一团不动，那多半是画。
 * 擦过的地方并入 bubble.interior，排版时能用上。
 */
function eraseInBubble(out, image, bubble, rects) {
  const { width: W, height: H, data } = image;
  const { w, h, comp, interior } = bubble;
  // 只在文字框外再找几像素（振假名）。按整框的一半去找，会把网点、脸补成一块白。
  const near = rects.map((rect) => {
    const m = Math.min(10, Math.max(4, Math.round(Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0) * 0.2)));
    return {
      x0: rect.x0 - m - bubble.x0,
      y0: rect.y0 - m - bubble.y0,
      x1: rect.x1 + m - bubble.x0,
      y1: rect.y1 + m - bubble.y0,
    };
  });
  const keep = new Uint8Array(w * h);
  const mark = (pixels) => {
    for (let i = 0; i < pixels.length; i += 1) keep[pixels[i]] = 1;
  };
  eachBlob(w, h, (p) => interior[p] && !comp[p], (box, pixels) => {
    const bw = box.maxX - box.minX + 1;
    const bh = box.maxY - box.minY + 1;
    const huge = bw > w * 0.85 && bh > h * 0.85;
    // 比文字框还大的一团是网点或画面，不是字
    const oversized = rects.every((rect) => bw * bh > (rect.x1 - rect.x0) * (rect.y1 - rect.y0) * 1.6);
    const close = near.some((n) => box.minX < n.x1 && box.maxX >= n.x0 && box.minY < n.y1 && box.maxY >= n.y0);
    // 气泡内部、不贴外沿的字，不管模型框有没有罩住，都擦掉。否则译文居中之后，旁边还会留着原文。
    const inset = box.minX > 2 && box.maxX < w - 3 && box.minY > 2 && box.maxY < h - 3;
    const dot = Math.max(bw, bh) < 7;
    if (!huge && !dot && (close || (inset && !oversized) || (inset && bh > bw))) mark(pixels);
  });
  // 紧贴黑边的那列字，和黑边之间的白缝可能在找气泡时被收掉了，字就不算「被纸围住」。
  // 整团落在文字框附近、又不碰气泡外沿的深色笔画，也当成字擦掉。
  const tinted = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (isTintedPaper(data, ((bubble.y0 + y) * W + bubble.x0 + x) * 4)) tinted[y * w + x] = 1;
    }
  }
  const tight = rects.map((rect) => {
    const m = Math.round(Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0) * 0.12) + 2;
    return {
      x0: rect.x0 - m - bubble.x0,
      y0: rect.y0 - m - bubble.y0,
      x1: rect.x1 + m - bubble.x0,
      y1: rect.y1 + m - bubble.y0,
    };
  });
  // 每行气泡内部的左右端，用来排除气泡外面的速度线碎段
  const rowL = new Int32Array(h).fill(-1);
  const rowR = new Int32Array(h).fill(-1);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!interior[y * w + x]) continue;
      if (rowL[y] < 0) rowL[y] = x;
      rowR[y] = x;
    }
  }
  eachBlob(w, h, (p) => !tinted[p] && !keep[p], (box, pixels) => {
    if (box.minX === 0 || box.minY === 0 || box.maxX === w - 1 || box.maxY === h - 1) return;
    const inside = tight.some((n) => box.minX >= n.x0 && box.maxX < n.x1 && box.minY >= n.y0 && box.maxY < n.y1);
    if (!inside) return;
    const midY = (box.minY + box.maxY) >> 1;
    const midX = (box.minX + box.maxX) >> 1;
    if (rowL[midY] < 0 || midX < rowL[midY] || midX > rowR[midY]) return;
    mark(pixels);
  });
  // 字边的灰色毛边也算「纸」：字周围一圈整片重补，只从更外面的纸取色，否则补出来是一团灰。
  // 不按固定纸色挑干净像素，渐变气泡的深色那头也能补对。气泡黑边不在可补的范围里。
  const reach = Math.max(2, Math.round(Math.min(W, H) / 450));
  const grown = dilate(keep, w, h, reach * 3);
  // 取色只用离气泡黑边、离字都有一段距离，而且不比纸暗太多的像素：
  // 黑边旁、字边的灰边混进来，补出的一块就会比周围脏，看起来像一块半透明方块
  const edge = Math.max(2, reach + 1);
  const cleanPaper = erode(comp, w, h, edge);
  const paperLum = 0.299 * bubble.paper.r + 0.587 * bubble.paper.g + 0.114 * bubble.paper.b;
  const known = new Uint8Array(w * h);
  let knownCount = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      grown[i] = grown[i] && (interior[i] || keep[i] || tinted[i]) ? 1 : 0;
      if (!cleanPaper[i] || grown[i]) continue;
      // 白气泡里字边的浅灰也不拿来取色（否则补的地方是一块灰点）；渐变气泡的深浅差得多，放宽些
      if (lumAt(data, ((bubble.y0 + y) * W + bubble.x0 + x) * 4) < paperLum - (paperLum > 235 ? 10 : 40)) continue;
      known[i] = 1;
      knownCount += 1;
    }
  }
  if (knownCount < 16) {
    for (let i = 0; i < w * h; i += 1) known[i] = comp[i] && !grown[i] ? 1 : 0;
  }
  pushPullFill(out, W, bubble.x0, bubble.y0, w, h, grown, known, bubble.paper);
  for (let i = 0; i < w * h; i += 1) {
    if (grown[i]) interior[i] = 1;
  }
}

/**
 * 画面上的字没有气泡可依。只擦字的笔画（和四周亮度差得多、又细的东西），
 * 其余的画原样保留，不整块抹平，否则会把人物挡住。
 * 返回补过的范围、四周亮度，和笔画占框的比例（太低说明框里没有字）。
 */
function eraseFree(out, image, rect, chars = 4) {
  const W = image.width;
  const H = image.height;
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  const e = Math.round(Math.min(rw, rh) * 0.05) + 2;
  const mask = {
    x0: Math.max(0, rect.x0 - e),
    y0: Math.max(0, rect.y0 - e),
    x1: Math.min(W, rect.x1 + e),
    y1: Math.min(H, rect.y1 + e),
  };
  const ring = 8;
  const work = {
    x0: Math.max(0, mask.x0 - ring),
    y0: Math.max(0, mask.y0 - ring),
    x1: Math.min(W, mask.x1 + ring),
    y1: Math.min(H, mask.y1 + ring),
  };
  const w = work.x1 - work.x0;
  const h = work.y1 - work.y0;
  const lum = new Float32Array(w * h);
  const inMask = new Uint8Array(w * h);
  const ringLums = [];
  let maskPixels = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const gx = work.x0 + x;
      const gy = work.y0 + y;
      const v = lumAt(image.data, (gy * W + gx) * 4);
      lum[y * w + x] = v;
      if (gx >= mask.x0 && gx < mask.x1 && gy >= mask.y0 && gy < mask.y1) {
        inMask[y * w + x] = 1;
        maskPixels += 1;
      } else if ((x + y) % 2 === 0) {
        ringLums.push(v);
      }
    }
  }
  const ringLum = ringLums.length ? median(ringLums) : 255;
  // 和四周底色差得多的像素：字的笔画和它的描边
  const cand = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    if (inMask[i] && Math.abs(lum[i] - ringLum) > 55) cand[i] = 1;
  }
  // 笔画是细的；人脸、头发、衣服这种大块的不是字。做一次开运算，把粗块挑出来留下
  const glyph = Math.sqrt((rw * rh) / Math.max(1, chars));
  const half = clampInt(Math.ceil((glyph * 0.4) / 2), 2, Math.max(2, Math.floor(Math.min(w, h) / 3)));
  const thick = dilate(erode(cand, w, h, half), w, h, half);
  const thin = new Uint8Array(w * h);
  let strokePixels = 0;
  for (let i = 0; i < w * h; i += 1) {
    if (cand[i] && !thick[i]) {
      thin[i] = 1;
      strokePixels += 1;
    }
  }
  // 鲜艳的笔画占多少：黑白的字是旁白，鲜艳的彩色大字多半是标题、拟声词
  // 两个彩色指标：
  // colorful     整个框里高饱和（粉、紫、红）像素的占比，粉色标题字亮度和底色差不多，只能这样看；
  // candColorful 和底色反差大的像素里有彩色的占比，人物的皮肤、头发会让它很高。
  let colorful = 0;
  let candColorful = 0;
  let candPixels = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!inMask[i]) continue;
      const chroma = chromaAt(image.data, ((work.y0 + y) * W + work.x0 + x) * 4);
      if (chroma > 70) colorful += 1;
      if (cand[i]) {
        candPixels += 1;
        if (chroma > 50) candColorful += 1;
      }
    }
  }
  const fill = dilate(thin, w, h, 2);
  const known = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    if (!fill[i]) known[i] = 1;
    else if (!inMask[i]) fill[i] = 0;
  }
  const fallback = {
    r: Math.round(ringLum),
    g: Math.round(ringLum),
    b: Math.round(ringLum),
  };
  return {
    work,
    ringLum,
    ratio: strokePixels / Math.max(1, maskPixels),
    colorful: colorful / Math.max(1, maskPixels),
    candColorful: candColorful / Math.max(1, candPixels),
    /** 判断通过后才真正擦，不然擦了又不画，原画就白白被毁了 */
    commit() {
      if (strokePixels > 0) pushPullFill(out, W, work.x0, work.y0, w, h, fill, known, fallback);
    },
  };
}

/** 行距、字距（都是字号的倍数）。粗黑体行距太小，上下的字会贴在一起。 */
const LINE_GAP = 1.3;
const MANGA_TRACK = 0.05;
const CLOSE_PUNCT = new Set([...'，。、！？；：…‥—～）」』】》〉〕”’!?,.;:)]}~・ー々']);
/** 字形只占左半格的标点，行末可以半悬挂。省略号、感叹号、问号是满格的，不能悬挂。 */
const HANG_PUNCT = new Set([...'，。、；：,.;:']);
const OPEN_PUNCT = new Set([...'（「『【《〈〔“‘([{']);

/** 断行单位：一个汉字、一个英文词或数字。收尾标点粘在前一个，开头标点粘在后一个。 */
function mangaUnits(text) {
  const chars = [...String(text || '').replace(/\s+/g, ' ').trim()];
  const units = [];
  let prefix = '';
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === ' ') {
      if (units.length && !prefix) units[units.length - 1] += ' ';
      continue;
    }
    if (CLOSE_PUNCT.has(ch) && units.length && !prefix) {
      units[units.length - 1] += ch;
      continue;
    }
    if (OPEN_PUNCT.has(ch)) {
      prefix += ch;
      continue;
    }
    if (/[A-Za-z0-9]/.test(ch)) {
      let word = ch;
      while (i + 1 < chars.length && /[A-Za-z0-9'%.\-]/.test(chars[i + 1])) {
        word += chars[i + 1];
        i += 1;
      }
      units.push(prefix + word);
      prefix = '';
      continue;
    }
    units.push(prefix + ch);
    prefix = '';
  }
  if (prefix) {
    if (units.length) units[units.length - 1] += prefix;
    else units.push(prefix);
  }
  return units;
}

/** 以字号为 1 的宽度。内容脚本会换成真实的 measureText。 */
function defaultMangaMeasure(text) {
  let width = 0;
  for (const ch of String(text || '')) {
    if (ch === ' ') width += 0.3;
    else if (ch.codePointAt(0) < 0x80) width += /[A-Z0-9]/.test(ch) ? 0.62 : /[a-z]/.test(ch) ? 0.55 : 0.4;
    else width += 1;
  }
  return width;
}

function wrapUnits(units, full, trimmed, slots, font, cap) {
  const lines = [];
  let i = 0;
  for (const slot of slots) {
    if (i >= units.length) break;
    if (!slot) return null;
    const limit = Math.min(slot.R - slot.L, cap) / font + 1e-6;
    const start = i;
    let width = 0;
    let text = '';
    while (i < units.length) {
      if (width + trimmed[i] > limit) {
        if (i === start) return null;
        break;
      }
      width += full[i];
      text += units[i];
      i += 1;
    }
    lines.push({ text: text.trimEnd(), slot });
  }
  return i >= units.length ? lines : null;
}

const SENTENCE_END = new Set([...'，。！？；：、…‥,.;:!?']);

/** 把断行单位按短语分组：一组以逗号、句号、感叹号、省略号结尾。 */
function phraseGroups(units) {
  const groups = [];
  let current = [];
  units.forEach((unit, index) => {
    current.push(index);
    const chars = [...unit.trimEnd()];
    if (SENTENCE_END.has(chars[chars.length - 1])) {
      groups.push(current);
      current = [];
    }
  });
  if (current.length) groups.push(current);
  return groups;
}

/**
 * 按短语断行：一个短语放得进一行就整个放进去，不在短语中间断开。
 * 任何一个短语单独放不进一整行就返回 null，改用逐字断行。
 */
function wrapPhrases(units, full, trimmed, groups, slots, font, cap) {
  const lines = [];
  // 每个单位属于哪个短语，短语到哪里结束
  const groupEnd = new Int32Array(units.length);
  groups.forEach((group) => {
    for (const index of group) groupEnd[index] = group[group.length - 1];
  });
  let next = 0;
  for (const slot of slots) {
    if (next >= units.length) break;
    if (!slot) return null;
    const limit = Math.min(slot.R - slot.L, cap) / font + 1e-6;
    let text = '';
    let width = 0;
    while (next < units.length) {
      const end = groupEnd[next];
      // 这个短语剩下的部分
      let rest = 0;
      for (let i = next; i <= end; i += 1) rest += i === end ? trimmed[i] : full[i];
      if (width + rest <= limit) {
        for (let i = next; i <= end; i += 1) {
          text += units[i];
          width += full[i];
        }
        next = end + 1;
        continue;
      }
      // 本行已经有字：整个短语换到下一行。本行是空的但短语放不下：只好在短语里断
      if (text) break;
      while (next <= end && (!text || width + (next === end ? trimmed[next] : trimmed[next]) <= limit)) {
        text += units[next];
        width += full[next];
        next += 1;
      }
      break;
    }
    lines.push({ text: text.trimEnd(), slot });
  }
  return next >= units.length ? lines : null;
}

function placeSlots(area, font, n) {
  const lineH = font * LINE_GAP;
  const blockH = font + (n - 1) * lineH;
  const top = Math.max(area.top, Math.min(area.bottom - blockH, area.cy - blockH / 2));
  const slots = [];
  for (let i = 0; i < n; i += 1) {
    const y = top + i * lineH;
    const span = area.span(y, y + font);
    // 每行都绕同一条中轴居中，锯齿边的气泡也不会排得左右错落
    const half = span ? Math.min(area.cx - span.L, span.R - area.cx) : 0;
    slots.push(half * 2 >= font * 0.9 ? { L: area.cx - half, R: area.cx + half, y: y + font / 2 } : null);
  }
  return slots;
}

/**
 * 横排嵌字：在 area 里找最大的字号，按每一行实际可用的宽度断行，行居中。
 * area.span(y0, y1) 返回这几行都能用的左右边界；气泡是椭圆时，上下两行自然更短。
 */
function layoutMangaText({ area, text, measure = defaultMangaMeasure, minFont = 10, maxFont = 48 }) {
  const units = mangaUnits(text);
  if (!units.length) return null;
  const full = units.map((unit) => measure(unit));
  // 行末的逗号、句号字形只占左半格，可以半悬挂；省略号和感叹号按满格算
  const trimmed = units.map((unit) => {
    const chars = [...unit.trimEnd()];
    const last = chars[chars.length - 1];
    if (chars.length > 1 && HANG_PUNCT.has(last)) {
      return measure(chars.slice(0, -1).join('')) + measure(last) * 0.5;
    }
    return measure(chars.join(''));
  });
  const groups = phraseGroups(units);
  const attempt = (font, preferPhrases = false) => {
    const room = area.bottom - area.top;
    const maxLines = Math.max(1, Math.floor((room - font) / (font * LINE_GAP)) + 1);
    for (let n = 1; n <= maxLines; n += 1) {
      const slots = placeSlots(area, font, n);
      const phrased = groups.length > 1 && preferPhrases
        ? wrapPhrases(units, full, trimmed, groups, slots, font, Number.POSITIVE_INFINITY)
        : null;
      const lines = phrased || wrapUnits(units, full, trimmed, slots, font, Number.POSITIVE_INFINITY);
      if (!lines) continue;
      // 圆气泡顶上那行很窄，只塞得下一两个字时宁可缩小字号
      const widths = lines.map((line) => measure(line.text));
      if (lines.length > 1 && widths[0] < Math.max(...widths) * 0.6) continue;
      return { font, slots: slots.slice(0, lines.length), lines, phrased: Boolean(phrased) };
    }
    return null;
  };
  let lo = minFont;
  let hi = Math.max(minFont, maxFont);
  if (attempt(hi)) lo = hi;
  while (hi - lo > 0.5) {
    const mid = (lo + hi) / 2;
    if (attempt(mid)) lo = mid;
    else hi = mid;
  }
  let best = attempt(lo);
  if (!best) {
    const font = minFont;
    const span = area.span(area.cy - font / 2, area.cy + font / 2) || area.wide;
    const lines = [];
    let i = 0;
    while (i < units.length) {
      const limit = (span.R - span.L) / font + 1e-6;
      let width = 0;
      let text = '';
      const start = i;
      while (i < units.length && (i === start || width + trimmed[i] <= limit)) {
        width += full[i];
        text += units[i];
        i += 1;
      }
      lines.push(text.trimEnd());
    }
    const lineH = font * LINE_GAP;
    const top = area.cy - (font + (lines.length - 1) * lineH) / 2;
    return {
      font,
      overflow: true,
      lines: lines.map((line, index) => ({ text: line, x: (span.L + span.R) / 2, y: top + index * lineH + font / 2 })),
    };
  }
  // 行数不变，收窄行宽，让各行长短接近
  const balance = (layout) => {
    if (layout.phrased) return layout;
    const font = layout.font;
    const widest = Math.max(...layout.slots.map((slot) => slot.R - slot.L));
    let capLo = Math.max(...trimmed) * font;
    let capHi = widest;
    for (let k = 0; k < 12 && capHi - capLo > 0.5; k += 1) {
      const cap = (capLo + capHi) / 2;
      const lines = wrapUnits(units, full, trimmed, layout.slots, font, cap);
      if (lines && lines.length === layout.lines.length) capHi = cap;
      else capLo = cap;
    }
    const balanced = wrapUnits(units, full, trimmed, layout.slots, font, capHi);
    if (!balanced) return layout;
    const next = { ...layout, lines: balanced };
    return ragged(next) <= ragged(layout) ? next : layout;
  };
  // 除最后一行外，最短一行比最长一行少多少（按断行单位数）
  const ragged = (layout) => {
    // 按实际宽度算：「平……」只有一个断行单位，但有三格宽
    const widths = layout.lines.map((line) => measure(line.text));
    const most = Math.max(...widths);
    let rag = 0;
    for (let i = 0; i < widths.length - 1; i += 1) rag = Math.max(rag, 1 - widths[i] / most);
    // 最后一行只剩一个字（孤字）很难看
    const last = layout.lines[layout.lines.length - 1];
    if (layout.lines.length > 1 && mangaUnits(last.text).length === 1 && widths[widths.length - 1] <= 1.3 && most >= 3) {
      rag = Math.max(rag, 0.7);
    }
    return rag;
  };
  // 窄气泡用最大字号时常出现一行只剩一个字；稍小一点的字号排得更匀就用它
  // 断行点落在短语中间（不是逗号、句号、省略号之后）算一次「拆开短语」，每次扣一成
  const groupEnd = new Int32Array(units.length);
  groups.forEach((group) => {
    for (const index of group) groupEnd[index] = group[group.length - 1];
  });
  const brokenPhrases = (layout) => {
    let used = 0;
    let broken = 0;
    layout.lines.forEach((line, i) => {
      used += mangaUnits(line.text).length;
      if (i < layout.lines.length - 1 && used > 0 && used <= units.length && groupEnd[used - 1] !== used - 1) broken += 1;
    });
    return broken;
  };
  const score = (layout) => layout.font * (1 - 0.8 * ragged(layout)) * (1 - 0.1 * brokenPhrases(layout));
  best = balance(best);
  let bestScore = score(best);
  for (const ratio of [1, 0.96, 0.92, 0.88, 0.84, 0.8, 0.76, 0.72, 0.68, 0.64, 0.6]) {
    const font = lo * ratio;
    if (font < minFont) break;
    for (const preferPhrases of [true, false]) {
      if (ratio === 1 && !preferPhrases) continue;
      const candidate = attempt(font, preferPhrases);
      if (!candidate) continue;
      const balanced = balance(candidate);
      const value = score(balanced);
      if (value > bestScore) {
        best = balanced;
        bestScore = value;
      }
    }
  }
  // 行末悬挂的标点只有左半格有墨，居中时把整行往右挪半个悬挂量，墨才在中间
  const hang = (text) => {
    const chars = [...text];
    const last = chars[chars.length - 1];
    return chars.length > 1 && HANG_PUNCT.has(last) ? measure(last) * 0.5 * best.font : 0;
  };
  return {
    font: best.font,
    lines: best.lines.map((line) => ({
      text: line.text,
      x: (line.slot.L + line.slot.R) / 2 + hang(line.text) / 2,
      y: line.slot.y,
    })),
  };
}

/**
 * 气泡内部能排字的范围。win 把范围限制在某一块（阶梯形、两个椭圆连成的气泡里，
 * 每块文字只用自己的那一块）；anchor 是这块文字的中心，每行取包含它的那一段，
 * 整个范围只取从锚点往上下连续的行。
 */
/** 整块译文挪进气泡里，避免开头的字冒到白框外面。 */
function seatInside(area, layout) {
  const spots = layout.vertical ? layout.glyphs : layout.lines;
  if (!spots?.length) return layout;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const spot of spots) {
    minX = Math.min(minX, spot.x);
    maxX = Math.max(maxX, spot.x);
    minY = Math.min(minY, spot.y);
    maxY = Math.max(maxY, spot.y);
  }
  let dx = 0;
  let dy = 0;
  if (minX < area.wide.L) dx = area.wide.L - minX;
  else if (maxX > area.wide.R) dx = area.wide.R - maxX;
  if (minY < area.top) dy = area.top - minY;
  else if (maxY > area.bottom) dy = area.bottom - maxY;
  if (!dx && !dy) return layout;
  const move = (spot) => ({ ...spot, x: spot.x + dx, y: spot.y + dy });
  return {
    ...layout,
    glyphs: layout.glyphs ? layout.glyphs.map(move) : layout.glyphs,
    lines: layout.lines.map(move),
  };
}

function bubbleArea(bubble, win = null, anchor = null) {
  const { w, h, interior, x0, y0 } = bubble;
  const lx0 = win ? clampInt(Math.floor(win.L - x0), 0, w - 1) : 0;
  const lx1 = win ? clampInt(Math.ceil(win.R - x0), lx0 + 1, w) : w;
  const ly0 = win ? clampInt(Math.floor(win.top - y0), 0, h - 1) : 0;
  const ly1 = win ? clampInt(Math.ceil(win.bottom - y0), ly0 + 1, h) : h;
  const ax = clampInt(Math.round((anchor ? anchor.x : bubble.cx) - x0), 0, w - 1);
  const ay = clampInt(Math.round((anchor ? anchor.y : bubble.cy) - y0), 0, h - 1);
  const minRun = win ? 6 : 1;
  const left = new Int32Array(h).fill(-1);
  const right = new Int32Array(h).fill(-1);
  for (let y = ly0; y < ly1; y += 1) {
    let bestL = -1;
    let bestR = -1;
    let x = lx0;
    while (x < lx1) {
      if (!interior[y * w + x]) {
        x += 1;
        continue;
      }
      const runL = x;
      while (x < lx1 && interior[y * w + x]) x += 1;
      const runR = x - 1;
      if (runR - runL + 1 < minRun) continue;
      if (runL <= ax && ax <= runR) {
        bestL = runL;
        bestR = runR;
        break;
      }
      // 限定范围时必须是包含锚点的那一段，别的碎段是邻块或气泡外
      if (!win && (bestL < 0 || runR - runL > bestR - bestL)) {
        bestL = runL;
        bestR = runR;
      }
    }
    if (bestL < 0) continue;
    left[y] = bestL;
    right[y] = bestR;
  }
  // 从锚点所在的行往上下数连续的行
  let seed = ay;
  if (left[seed] < 0) {
    let step = 1;
    seed = -1;
    while (step < h && seed < 0) {
      if (ay - step >= 0 && left[ay - step] >= 0) seed = ay - step;
      else if (ay + step < h && left[ay + step] >= 0) seed = ay + step;
      step += 1;
    }
  }
  let first = seed;
  let last = seed;
  if (seed >= 0) {
    while (first > 0 && left[first - 1] >= 0) first -= 1;
    while (last + 1 < h && left[last + 1] >= 0) last += 1;
    for (let y = 0; y < h; y += 1) {
      if (y < first || y > last) {
        left[y] = -1;
        right[y] = -1;
      }
    }
  } else {
    first = 0;
    last = h - 1;
  }
  const pad = Math.max(2, Math.round(Math.min(w, h) * (win ? 0.03 : 0.05)));
  const padY = Math.ceil(pad / 2);
  let axis = 0;
  let rows = 0;
  const midTop = Math.round(first + (last - first) * 0.2);
  const midBottom = Math.round(first + (last - first) * 0.8);
  for (let y = midTop; y <= midBottom; y += 1) {
    if (left[y] < 0) continue;
    axis += (left[y] + right[y] + 1) / 2;
    rows += 1;
  }
  return {
    top: y0 + first + pad,
    bottom: y0 + last + 1 - pad,
    cy: win ? y0 + (first + last + 1) / 2 : bubble.cy,
    cx: x0 + (rows ? axis / rows : (lx0 + lx1) / 2),
    wide: win
      ? { L: x0 + lx0 + pad, R: x0 + lx1 - pad }
      : { L: x0 + pad, R: x0 + w - pad },
    span(ya, yb) {
      const a = clampInt(Math.floor(ya - y0) - padY, 0, h - 1);
      const b = clampInt(Math.ceil(yb - y0) + padY, 0, h - 1);
      const ls = [];
      const rs = [];
      for (let y = a; y <= b; y += 1) {
        if (left[y] < 0) return null;
        ls.push(left[y]);
        rs.push(right[y]);
      }
      // 锯齿气泡的尖角只占几行，按最窄那行算会一行只剩一个字；忽略最窄的一成
      ls.sort((p, q) => p - q);
      rs.sort((p, q) => p - q);
      const cut = Math.floor((ls.length - 1) * 0.9);
      let l = ls[cut];
      let r = rs[ls.length - 1 - cut];
      l += pad;
      r += 1 - pad;
      return r > l ? { L: x0 + l, R: x0 + r } : null;
    },
  };
}

/** 竖排时要横躺着画的符号（省略号、破折号、括号），和字号无关。 */
const VERTICAL_ROTATE = new Set([...'…‥—～~ー（）「」『』【】《》〈〉〔〕()[]{}“”‘’']);
/** 竖排时靠在格子右上角的标点。 */
const VERTICAL_CORNER = new Set([...'，。、,.']);

/**
 * 竖排嵌字：原文是竖排的，译文也竖着排，从右往左一列一列，每列自上而下。
 * 每一列能用多高，按这一列所在的位置在 area 里量（椭圆气泡里中间的列高、两边的列矮）。
 * 返回逐字的位置 glyphs，另外 lines 是每一列的文字和中心。放不下返回 null。
 */
function layoutMangaVertical({ area, text, minFont = 10, maxFont = 48 }) {
  const chars = [...String(text || '').replace(/\s+/g, '')];
  if (!chars.length) return null;
  const closing = (ch) => CLOSE_PUNCT.has(ch);
  const opening = (ch) => OPEN_PUNCT.has(ch);
  const colRange = (x, font) => {
    const step = Math.max(1, Math.round(font / 8));
    const slack = font * 0.12;
    const count = Math.max(1, Math.floor((area.bottom - area.top) / step));
    const ok = new Array(count).fill(false);
    for (let k = 0; k < count; k += 1) {
      const y = area.top + k * step;
      const span = area.span(y, y + step);
      ok[k] = Boolean(span) && span.L <= x - font / 2 + slack && span.R >= x + font / 2 - slack;
    }
    let seed = -1;
    const mid = Math.round((area.cy - area.top) / step);
    for (let d = 0; d < count && seed < 0; d += 1) {
      if (mid - d >= 0 && mid - d < count && ok[mid - d]) seed = mid - d;
      else if (mid + d >= 0 && mid + d < count && ok[mid + d]) seed = mid + d;
    }
    if (seed < 0) return null;
    let a = seed;
    let b = seed;
    while (a > 0 && ok[a - 1]) a -= 1;
    while (b + 1 < count && ok[b + 1]) b += 1;
    return { top: area.top + a * step, bottom: area.top + (b + 1) * step };
  };
  const attempt = (font) => {
    // 描边约 font×0.1~0.18，1.15 会糊成一块；1.32 留给描边和一点空隙
    const pitch = font * 1.32;
    // 列距同理：相邻两列各有一侧描边
    const colW = font * 1.48;
    const maxCols = Math.max(1, Math.floor((area.wide.R - area.wide.L) / colW) + 1);
    for (let n = 1; n <= Math.min(maxCols, chars.length); n += 1) {
      const xs = [];
      const ranges = [];
      let valid = true;
      for (let i = 0; i < n; i += 1) {
        const x = area.cx + ((n - 1) / 2 - i) * colW;
        const range = colRange(x, font);
        if (!range) {
          valid = false;
          break;
        }
        xs.push(x);
        ranges.push(range);
      }
      if (!valid) continue;
      const caps = ranges.map((range) => Math.max(0, Math.floor((range.bottom - range.top - font) / pitch) + 1));
      if (caps.some((cap) => cap < 1)) continue;
      if (caps.reduce((sum, cap) => sum + cap, 0) < chars.length) continue;
      // 每列字数从少往多试，找到最均匀又放得下的
      const lowest = Math.ceil(chars.length / n);
      for (let limit = lowest; limit <= Math.max(...caps); limit += 1) {
        const cols = [];
        let at = 0;
        for (let k = 0; k < n; k += 1) {
          const take = Math.min(caps[k], limit);
          cols.push(chars.slice(at, at + take));
          at += take;
        }
        if (at < chars.length) continue;
        // 禁则：列首不能是收尾标点、列尾不能是开头标点，把那个字挪到一起
        let fits = true;
        for (let k = 0; k < n - 1 && fits; k += 1) {
          for (let guard = 0; guard < 3; guard += 1) {
            const next = cols[k + 1];
            const last = cols[k][cols[k].length - 1];
            const bad = (next.length && closing(next[0])) || (opening(last) && cols[k].length > 1);
            if (!bad) break;
            if (cols[k].length <= 1 || next.length + 1 > caps[k + 1]) {
              fits = false;
              break;
            }
            next.unshift(cols[k].pop());
          }
        }
        if (!fits) continue;
        const used = cols.filter((col) => col.length);
        const offset = n - used.length;
        const lastCol = used[used.length - 1];
        const orphan = used.length > 1 && lastCol.length === 1 && Math.max(...used.map((col) => col.length)) >= 3;
        return { font, pitch, xs: xs.slice(offset), ranges: ranges.slice(offset), cols: used, orphan };
      }
    }
    return null;
  };
  let best = null;
  let bestScore = -Infinity;
  let first = 0;
  for (let font = maxFont; font >= minFont; font -= Math.max(0.5, font * 0.03)) {
    if (first && font < first * 0.75) break;
    const candidate = attempt(font);
    if (!candidate) continue;
    if (!first) first = font;
    // 贴近「最大可排」的八成：短句不撑满，描边也有余量；不低于下限
    const ideal = Math.max(minFont, first * 0.8);
    const closeness = 1 - Math.min(1, Math.abs(font - ideal) / Math.max(1, first * 0.35));
    const value = closeness * (candidate.orphan ? 0.7 : 1);
    if (value > bestScore) {
      best = candidate;
      bestScore = value;
    }
  }
  if (!best) return null;
  const { font, pitch, xs, ranges, cols } = best;
  const glyphs = [];
  const lines = [];
  // 方框里左右边界不随高度变，各列从顶线排齐。椭圆气泡仍绕竖向中线居中
  const probeTop = area.span(area.top + 1, area.top + 2);
  const probeBot = area.span(Math.max(area.top + 2, area.bottom - 3), area.bottom - 1);
  const flat = Boolean(area.flat) || (
    probeTop && probeBot
    && Math.abs(probeTop.L - probeBot.L) < 2
    && Math.abs(probeTop.R - probeBot.R) < 2
  );
  // 气泡里：各列顶线对齐，整块上下居中
  const tallest = font + (Math.max(...cols.map((col) => col.length)) - 1) * pitch;
  const blockTop = area.cy - tallest / 2;
  cols.forEach((col, k) => {
    const height = font + (col.length - 1) * pitch;
    const centered = Math.max(ranges[k].top, Math.min(ranges[k].bottom - height, area.cy - height / 2));
    const top = area.center
      ? Math.max(ranges[k].top, Math.min(ranges[k].bottom - height, blockTop))
      : flat ? ranges[k].top : centered;
    col.forEach((ch, j) => {
      let x = xs[k];
      let y = top + j * pitch + font / 2;
      if (VERTICAL_CORNER.has(ch)) {
        x += font * 0.5;
        y -= font * 0.5;
      }
      glyphs.push({ ch, x, y, rotate: VERTICAL_ROTATE.has(ch) });
    });
    lines.push({ text: col.join(''), x: xs[k], y: top + height / 2 });
  });
  return { font, vertical: true, glyphs, lines };
}

function boxArea(rect, W, H, grow) {
  const gx = Math.round((rect.x1 - rect.x0) * grow);
  const gy = Math.round((rect.y1 - rect.y0) * grow);
  const x0 = Math.max(0, rect.x0 - gx);
  const x1 = Math.min(W, rect.x1 + gx);
  const y0 = Math.max(0, rect.y0 - gy);
  const y1 = Math.min(H, rect.y1 + gy);
  const wide = { L: x0, R: x1 };
  // flat：左右边界不随高度变，是方框。竖排时各列从同一条顶线排起，避免长短不一显得歪
  return { top: y0, bottom: y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, wide, flat: true, span: () => wide };
}

/** 原文一个字大约多大：不超过一行（一列）的宽度。译文最多放大 grow 倍；译文更长时压低上限。 */
function fontRange(image, rect, text, grow, translation = '') {
  const count = (s) => Math.max(1, [...String(s || '').replace(/\s+/g, '')].length);
  const origChars = count(text);
  const chars = Math.max(origChars, count(translation));
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  const size = (n) => Math.min(Math.sqrt((rw * rh) / n), Math.min(rw, rh)) * 0.9;
  const origGlyph = size(origChars);
  const glyph = size(chars);
  const short = Math.min(image.width, image.height);
  // 下限跟原文走；上限在译文更长时按更长字数估，避免短原文配长译文仍用大号
  const minFont = Math.max(10, Math.min(Math.round(short / 42), Math.round(origGlyph * 0.8)));
  const maxFont = Math.max(minFont, Math.min(Math.round(glyph * grow), Math.round(short * 0.07)));
  return { minFont, maxFont };
}

function unionRect(rects) {
  return {
    x0: Math.min(...rects.map((r) => r.x0)),
    y0: Math.min(...rects.map((r) => r.y0)),
    x1: Math.max(...rects.map((r) => r.x1)),
    y1: Math.max(...rects.map((r) => r.y1)),
  };
}

/** 左右挨着、上下大半重合的框是同一段话的几列；同一只气泡里的其他框各排各的。 */
function columnClusters(members) {
  const sideBySide = (a, b) => {
    const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const shorter = Math.min(a.y1 - a.y0, b.y1 - b.y0);
    const gap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
    const narrower = Math.min(a.x1 - a.x0, b.x1 - b.x0);
    return overlapY >= shorter * 0.6 && gap <= narrower * 0.6;
  };
  const clusters = [];
  for (const member of members) {
    const host = clusters.find((cluster) => cluster.some((other) => sideBySide(other.rect, member.rect)));
    if (host) host.push(member);
    else clusters.push([member]);
  }
  return clusters;
}

/**
 * 同一只气泡里有几块文字（阶梯形旁白框、上下两个椭圆连成的气泡）时，
 * 给每块划一个窗口：和别的块在中线处分开，其余一直到气泡边。
 */
function clusterWindow(bubble, rects, index) {
  const a = rects[index];
  const win = { L: bubble.x0, R: bubble.x1, top: bubble.y0, bottom: bubble.y1 };
  const aw = a.x1 - a.x0;
  const ah = a.y1 - a.y0;
  for (let j = 0; j < rects.length; j += 1) {
    if (j === index) continue;
    const b = rects[j];
    const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const narrow = Math.min(aw, b.x1 - b.x0);
    const short = Math.min(ah, b.y1 - b.y0);
    const bx = (b.x0 + b.x1) / 2;
    const by = (b.y0 + b.y1) / 2;
    // 阶梯形旁白框是斜着挨着的（左右、上下都几乎不重叠）：按上下分，
    // 各块往左右都能用到气泡边，否则上面那块会被挤成一条窄缝
    if (overlapY <= short * 0.3) {
      if (by < (a.y0 + a.y1) / 2) win.top = Math.max(win.top, (a.y0 + b.y1) / 2);
      else win.bottom = Math.min(win.bottom, (a.y1 + b.y0) / 2);
    } else if (overlapX <= narrow * 0.3) {
      if (bx < (a.x0 + a.x1) / 2) win.L = Math.max(win.L, (a.x0 + b.x1) / 2);
      else win.R = Math.min(win.R, (a.x1 + b.x0) / 2);
    }
  }
  return win;
}

/** 气泡内部只取这块框附近的部分。 */
function clipArea(area, rect) {
  const gx = (rect.x1 - rect.x0) * 0.08;
  const gy = (rect.y1 - rect.y0) * 0.08;
  const L = Math.max(area.wide.L, rect.x0 - gx);
  const R = Math.min(area.wide.R, rect.x1 + gx);
  const top = Math.max(area.top, rect.y0 - gy);
  const bottom = Math.min(area.bottom, rect.y1 + gy);
  return {
    top,
    bottom,
    cx: (L + R) / 2,
    cy: (top + bottom) / 2,
    wide: { L, R },
    span(ya, yb) {
      const span = area.span(ya, yb);
      if (!span) return null;
      const l = Math.max(span.L, L);
      const r = Math.min(span.R, R);
      return r > l ? { L: l, R: r } : null;
    },
  };
}

/** 两只气泡连着一条细脖子时，返回脖子的位置和上半截面积占比。尖角、尾巴不算。 */
function bubbleNeck(bubble) {
  const { w, h, interior, y0 } = bubble;
  const width = new Int32Array(h);
  const prefix = new Int32Array(h + 1);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (interior[y * w + x]) width[y] += 1;
    }
    prefix[y + 1] = prefix[y] + width[y];
  }
  if (prefix[h] < 40) return null;
  let maxW = 0;
  for (let y = 0; y < h; y += 1) if (width[y] > maxW) maxW = width[y];
  let best = null;
  let y = 0;
  while (y < h) {
    if (width[y] <= 0 || width[y] > maxW * 0.45) {
      y += 1;
      continue;
    }
    const start = y;
    let band = 0;
    while (y < h && width[y] > 0 && width[y] <= maxW * 0.45) {
      if (width[y] > band) band = width[y];
      y += 1;
    }
    const end = y;
    if (end - start < 2) continue;
    const aboveFrom = Math.max(0, start - 10);
    const belowTo = Math.min(h, end + 10);
    if (start - aboveFrom < 6 || belowTo - end < 6) continue;
    const wa = (prefix[start] - prefix[aboveFrom]) / (start - aboveFrom);
    const wb = (prefix[belowTo] - prefix[end]) / (belowTo - end);
    const wide = Math.min(wa, wb);
    if (wide < 10 || band > wide * 0.45) continue;
    const share = prefix[start] / prefix[h];
    if (share < 0.18 || share > 0.82) continue;
    if (!best || band < best.band) best = { y: y0 + Math.floor((start + end) / 2), share, band };
  }
  return best;
}

/** 按句号、叹号切开，选和上下两截面积最接近的那一刀。对不上就不拆。 */
function splitBubbleText(text, topShare) {
  const parts = String(text).split(/(?<=[。！？!?])/u).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const total = [...String(text).replace(/\s+/g, '')].length;
  if (total < 4) return null;
  let acc = '';
  let best = null;
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc += parts[i];
    const ratio = [...acc.replace(/\s+/g, '')].length / total;
    const score = Math.abs(ratio - topShare);
    if (!best || score < best.score) best = { score, top: acc, bottom: parts.slice(i + 1).join('') };
  }
  if (!best || best.score > 0.28) return null;
  if ([...best.top].length < 2 || [...best.bottom].length < 2) return null;
  return best;
}

function sliceArea(area, top, bottom) {
  const y0 = Math.max(area.top, top);
  const y1 = Math.min(area.bottom, bottom);
  const mid = (y0 + y1) / 2;
  const band = area.span(mid - 1, mid + 1) || area.wide;
  return {
    top: y0,
    bottom: y1,
    cy: mid,
    cx: (band.L + band.R) / 2,
    wide: band,
    span(ya, yb) {
      if (ya < y0 - 0.5 || yb > y1 + 0.5) return null;
      const span = area.span(ya, yb);
      if (!span) return null;
      const L = Math.max(span.L, band.L);
      const R = Math.min(span.R, band.R);
      return R > L ? { L, R } : null;
    },
  };
}

function sameBubble(a, b) {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 && inter / union > 0.8;
}

/**
 * 模型给画面上的字画的框常偏一截。在附近找一簇大小相近、笔画细的小块墨，把框吸过去。
 * 找不到像字的一簇，或者那一簇连着大片排线，就用原框。
 */
function snapFreeRect(image, rect) {
  const { width: W, height: H, data } = image;
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  const short = Math.min(rw, rh);
  if (short < 6) return rect;
  const grow = Math.round(Math.max(rw, rh) * 0.5);
  const wx0 = Math.max(0, rect.x0 - grow);
  const wy0 = Math.max(0, rect.y0 - grow);
  const wx1 = Math.min(W, rect.x1 + grow);
  const wy1 = Math.min(H, rect.y1 + grow);
  const ww = wx1 - wx0;
  const wh = wy1 - wy0;
  const lum = new Float32Array(ww * wh);
  const samples = [];
  for (let y = 0; y < wh; y += 1) {
    for (let x = 0; x < ww; x += 1) {
      const v = lumAt(data, ((wy0 + y) * W + wx0 + x) * 4);
      lum[y * ww + x] = v;
      if ((x + y) % 5 === 0) samples.push(v);
    }
  }
  const med = median(samples);
  const darkInk = med >= 110;
  const ink = (p) => (darkInk ? lum[p] < Math.min(120, med - 70) : lum[p] > Math.max(170, med + 70));
  const comps = [];
  let tooMany = false;
  eachBlob(ww, wh, ink, (box, pixels) => {
    if (tooMany) return;
    const bw = box.maxX - box.minX + 1;
    const bh = box.maxY - box.minY + 1;
    const size = Math.max(bw, bh);
    if (size > short * 0.9 || size < Math.max(3, short * 0.04)) return;
    if (pixels.length / (bw * bh) > 0.75 && size > 4) return;
    comps.push({ x0: box.minX + wx0, y0: box.minY + wy0, x1: box.maxX + 1 + wx0, y1: box.maxY + 1 + wy0, size });
    if (comps.length > 1500) tooMany = true;
  });
  if (tooMany || comps.length < 4) return rect;
  const sizes = comps.map((c) => c.size).sort((a, b) => a - b);
  const link = Math.max(3, sizes[sizes.length >> 1]);
  const parent = comps.map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let i = 0; i < comps.length; i += 1) {
    for (let j = i + 1; j < comps.length; j += 1) {
      const a = comps[i];
      const b = comps[j];
      const gx = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
      const gy = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
      if (gx <= link && gy <= link) parent[find(i)] = find(j);
    }
  }
  const ex = rw * 0.4;
  const ey = rh * 0.4;
  const clusters = new Map();
  for (let i = 0; i < comps.length; i += 1) {
    const root = find(i);
    const c = comps[i];
    const cluster = clusters.get(root) || { count: 0, score: 0, x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
    cluster.count += 1;
    const cx = (c.x0 + c.x1) / 2;
    const cy = (c.y0 + c.y1) / 2;
    if (cx >= rect.x0 - ex && cx <= rect.x1 + ex && cy >= rect.y0 - ey && cy <= rect.y1 + ey) cluster.score += 1;
    cluster.x0 = Math.min(cluster.x0, c.x0);
    cluster.y0 = Math.min(cluster.y0, c.y0);
    cluster.x1 = Math.max(cluster.x1, c.x1);
    cluster.y1 = Math.max(cluster.y1, c.y1);
    clusters.set(root, cluster);
  }
  let best = null;
  for (const cluster of clusters.values()) {
    if (cluster.count < 4 || cluster.score < 3) continue;
    if (!best || cluster.score > best.score) best = cluster;
  }
  if (!best) return rect;
  // 画得满的地方（封面、头发、排线）会连成一大片，吸过去反而擦坏画：差太多就信原框
  const area = (best.x1 - best.x0) * (best.y1 - best.y0);
  if (area > rw * rh * 2 || area < rw * rh * 0.08) return rect;
  const ox = Math.max(0, Math.min(best.x1, rect.x1) - Math.max(best.x0, rect.x0));
  const oy = Math.max(0, Math.min(best.y1, rect.y1) - Math.max(best.y0, rect.y0));
  if (ox * oy < area * 0.3) return rect;
  return {
    x0: Math.max(0, best.x0 - 2),
    y0: Math.max(0, best.y0 - 2),
    x1: Math.min(W, best.x1 + 2),
    y1: Math.min(H, best.y1 + 2),
  };
}

/**
 * 封面大标题、书封竖排 logo：没有气泡又又高又宽，擦了只会毁画。
 * 对白气泡再大也要翻；署名、旁白小字列也不算装饰。
 */
function isDecorativeRegion(type, rect, W, H) {
  if (type === 'dialogue') return false;
  const area = (rect.x1 - rect.x0) * (rect.y1 - rect.y0);
  const page = W * H;
  const rw = (rect.x1 - rect.x0) / W;
  const rh = (rect.y1 - rect.y0) / H;
  // 又高又宽才像整页标题；窄竖列多半是署名或旁白
  return area / page > 0.08 || (rh > 0.55 && rw > 0.14) || (rw > 0.3 && rh > 0.3);
}

/**
 * 模型的框经常把整格都圈进来。文字是框里那些中等大小、挤在一起的笔画，
 * 网点是散开的小点，脸和色块是占了大半框的一团。排字和擦字都只用文字那一团的外接矩形。
 */
function tightTextRect(image, rect) {
  const { width: W, height: H, data } = image;
  const x0 = Math.max(0, rect.x0);
  const y0 = Math.max(0, rect.y0);
  const x1 = Math.min(W, rect.x1);
  const y1 = Math.min(H, rect.y1);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 12 || h < 12) return rect;
  const lum = new Float32Array(w * h);
  const edge = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const value = lumAt(data, ((y0 + y) * W + x0 + x) * 4);
      lum[y * w + x] = value;
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) edge.push(value);
    }
  }
  if (!edge.length) return rect;
  const outer = median(edge);
  const inset = Math.max(3, Math.round(Math.min(w, h) * 0.05));
  const thick = 2;
  const ix0 = Math.min(inset, Math.floor((w - thick) / 2));
  const iy0 = Math.min(inset, Math.floor((h - thick) / 2));
  const ix1 = w - ix0;
  const iy1 = h - iy0;
  const innerVals = [];
  for (let y = iy0; y < iy1; y += 2) {
    for (let t = 0; t < thick; t += 1) {
      innerVals.push(lum[y * w + ix0 + t]);
      innerVals.push(lum[y * w + ix1 - 1 - t]);
    }
  }
  for (let x = ix0; x < ix1; x += 2) {
    for (let t = 0; t < thick; t += 1) {
      innerVals.push(lum[(iy0 + t) * w + x]);
      innerVals.push(lum[(iy1 - 1 - t) * w + x]);
    }
  }
  const inner = innerVals.length ? median(innerVals) : outer;
  // 外圈常常是气泡黑边。边和里面差一截时，按里面的纸认字，黑边不是底色。
  const paper = Math.abs(outer - inner) > 40 ? inner : outer;
  const gather = (dark, level) => {
    const found = [];
    eachBlob(w, h, (p) => (dark ? lum[p] < level - 40 : lum[p] > level + 40), (box, pixels) => {
      const bw = box.maxX - box.minX + 1;
      const bh = box.maxY - box.minY + 1;
    if (bw < 2 || bh < 2 || pixels.length < 12) return;
    // 又高又窄的是竖排的一列字，不能因为占了框的两成就丢掉。又宽又大的才是色块、黑边。
    if (bw * bh > w * h * 0.22 && (bw > bh * 0.5 || bw * bh > w * h * 0.55)) return;
      found.push({
        x0: box.minX,
        y0: box.minY,
        x1: box.maxX + 1,
        y1: box.maxY + 1,
        n: pixels.length,
      });
    });
    return found;
  };
  let parts = gather(paper >= 100, paper);
  if (parts.length < 1) parts = gather(paper < 100, paper >= 100 ? 30 : 225);
  if (parts.length < 1) return rect;
  parts.sort((a, b) => b.n - a.n);
  const parent = parts.map((_, index) => index);
  const find = (i) => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    parent[i] = root;
    return root;
  };
  const near = (a, b) => {
    const gapX = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
    const gapY = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
    const reach = Math.max(8, Math.min(a.x1 - a.x0, a.y1 - a.y0, b.x1 - b.x0, b.y1 - b.y0));
    return gapX <= reach && gapY <= reach;
  };
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i + 1; j < parts.length; j += 1) {
      if (near(parts[i], parts[j])) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  for (let i = 0; i < parts.length; i += 1) {
    const root = find(i);
    const group = groups.get(root) || { n: 0, x0: parts[i].x0, y0: parts[i].y0, x1: parts[i].x1, y1: parts[i].y1 };
    group.n += parts[i].n;
    group.x0 = Math.min(group.x0, parts[i].x0);
    group.y0 = Math.min(group.y0, parts[i].y0);
    group.x1 = Math.max(group.x1, parts[i].x1);
    group.y1 = Math.max(group.y1, parts[i].y1);
    groups.set(root, group);
  }
  let best = null;
  for (const group of groups.values()) {
    const gw = group.x1 - group.x0;
    const gh = group.y1 - group.y0;
    // 沿边围满整框的是气泡黑边，不是字
    if (gw * gh > w * h * 0.85) continue;
    if (!best || group.n > best.n) best = group;
  }
  if (!best) return rect;
  const pad = 3;
  const tight = {
    x0: Math.max(0, x0 + best.x0 - pad),
    y0: Math.max(0, y0 + best.y0 - pad),
    x1: Math.min(W, x0 + best.x1 + pad),
    y1: Math.min(H, y0 + best.y1 + pad),
  };
  const full = w * h;
  const area = (tight.x1 - tight.x0) * (tight.y1 - tight.y0);
  if (area < 16 || area > full * 0.85) return rect;
  return tight;
}

/**
 * 跟具体哪部漫画无关的规则：
 * 1. 排字和擦字只用笔画挤在一起的那一块，不用模型画大的整格。框偏了的，把同一列字补全。
 * 2. 擦字不超出文字框外几像素，比文字框还大的一团不擦。
 * 3. 拟声词标注宁可藏起来，也不能压住已经嵌上的译文，也不能坐进对白白框。
 * 4. 字列又高又窄就是竖排。外框是气泡黑边时按框里的纸认字，不要把竖列铺成横排。
 * 5. 译文不能小到看不清。字号至少是页面短边的 1/42，并且不低于 14，框太小也不许再缩小。
 * 6. 译文排在气泡正中。气泡里的原字都擦掉，不留在译文旁边。
 *
 * 整页嵌字方案：先在整页副本上擦字，再给每块算横排的行。
 * 返回擦好的像素 data 和每块要画的行；画字和裁贴片由内容脚本做。
 * measure(text) 返回字号为 1 时的宽度。
 */
/**
 * 模型常把一句竖排只框住右半边，或把后半句的框标到空白处。
 * 按列把字补回各自的框：和框在水平方向对齐的整列算这一句；空框则吸到最近那一列。
 * 没有框认领的字列不动，避免把模型没译的句子擦掉。
 */
function coverVerticalColumns(image, regions) {
  const list = regions.filter(Boolean);
  if (!list.length) return [];
  const rects = list.map((region) => pixelRect(image, region));
  const columns = [];
  const remember = (col) => {
    const ixOf = (other) => Math.min(other.x1, col.x1) - Math.max(other.x0, col.x0);
    const same = columns.findIndex((other) => ixOf(other) > Math.min(other.x1 - other.x0, col.x1 - col.x0) * 0.5
      && Math.min(other.y1, col.y1) > Math.max(other.y0, col.y0));
    if (same < 0) {
      columns.push(col);
      return;
    }
    const prev = columns[same];
    if ((col.y1 - col.y0) > (prev.y1 - prev.y0)) columns[same] = col;
  };
  rects.forEach((rect) => {
    findTextColumns(image, rect).forEach(remember);
  });
  const owner = columns.map(() => -1);
  const scoreOf = (rect, col) => {
    const ix = Math.min(rect.x1, col.x1) - Math.max(rect.x0, col.x0);
    const iy = Math.min(rect.y1, col.y1) - Math.max(rect.y0, col.y0);
    return ix > 0 && iy > 0 ? ix * iy : 0;
  };
  rects.forEach((rect, index) => {
    columns.forEach((col, k) => {
      const score = scoreOf(rect, col);
      if (score < (col.x1 - col.x0) * (col.y1 - col.y0) * 0.2) return;
      if (owner[k] < 0 || score > scoreOf(rects[owner[k]], col)) owner[k] = index;
    });
  });
  list.forEach((region, index) => {
    if (owner.includes(index)) return;
    const rect = rects[index];
    const inset = {
      x0: rect.x0 + 2,
      y0: rect.y0 + 3,
      x1: rect.x1 - 2,
      y1: Math.max(rect.y0 + 4, rect.y1 - 2),
    };
    // 框里只有气泡黑边、没有字：多半标到了空白上，接到正下方那一列
    if (inkFraction(image, inset.x1 > inset.x0 ? inset : rect) >= 0.04) return;
    let best = -1;
    columns.forEach((col, k) => {
      if (owner[k] >= 0) return;
      const ix = Math.min(rect.x1, col.x1) - Math.max(rect.x0, col.x0);
      const minW = Math.min(rect.x1 - rect.x0, col.x1 - col.x0);
      const gapY = Math.max(rect.y0, col.y0) - Math.min(rect.y1, col.y1);
      const aligned = ix >= minW * 0.4 && gapY <= Math.max(12, (col.y1 - col.y0) * 0.3);
      if (!aligned) return;
      if (best < 0 || gapY < (Math.max(rect.y0, columns[best].y0) - Math.min(rect.y1, columns[best].y1))) best = k;
    });
    if (best >= 0) owner[best] = index;
  });
  return list.map((region, index) => {
    const owned = columns.filter((_, k) => owner[k] === index);
    const rect = rects[index];
    if (!owned.length) return { region, raw: rect };
    const inset = {
      x0: rect.x0 + 2,
      y0: rect.y0 + 3,
      x1: rect.x1 - 2,
      y1: Math.max(rect.y0 + 4, rect.y1 - 2),
    };
    const sparse = inkFraction(image, inset.x1 > inset.x0 ? inset : rect) < 0.04;
    const seed = sparse ? owned : [rect, ...owned];
    return { region, raw: unionRect(seed) };
  });
}

/** 窗口里堆成竖列的笔画。横排的字、网点、比字列宽得多的一块都不算。 */
function findTextColumns(image, rect) {
  const { width: W, height: H, data } = image;
  const rw = rect.x1 - rect.x0;
  const rh = Math.max(8, rect.y1 - rect.y0);
  const mx = Math.max(36, Math.round(rh * 0.8));
  const my = Math.max(28, Math.round(rh * 0.45));
  const x0 = Math.max(0, rect.x0 - mx);
  const y0 = Math.max(0, rect.y0 - my);
  const x1 = Math.min(W, rect.x1 + mx);
  const y1 = Math.min(H, rect.y1 + my);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 4 || h < 4) return [];
  const lum = new Float32Array(w * h);
  const samples = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const v = lumAt(data, ((y0 + y) * W + x0 + x) * 4);
      lum[y * w + x] = v;
      if ((x + y) % 4 === 0) samples.push(v);
    }
  }
  const med = median(samples);
  const dark = med >= 100;
  const parts = [];
  eachBlob(w, h, (p) => (dark ? lum[p] < med - 40 : lum[p] > med + 40), (box, pixels) => {
    const bw = box.maxX - box.minX + 1;
    const bh = box.maxY - box.minY + 1;
    if (pixels.length < 10 || bw > rh * 0.7 || bh > rh * 1.4) return;
    parts.push({
      x0: box.minX + x0,
      y0: box.minY + y0,
      x1: box.maxX + 1 + x0,
      y1: box.maxY + 1 + y0,
    });
  });
  const parent = parts.map((_, i) => i);
  const find = (i) => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    parent[i] = root;
    return root;
  };
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i + 1; j < parts.length; j += 1) {
      const a = parts[i];
      const b = parts[j];
      const gapX = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
      const gapY = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
      if (gapX <= 4 && gapY <= 8) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  parts.forEach((part, i) => {
    const root = find(i);
    const group = groups.get(root) || { ...part };
    group.x0 = Math.min(group.x0, part.x0);
    group.y0 = Math.min(group.y0, part.y0);
    group.x1 = Math.max(group.x1, part.x1);
    group.y1 = Math.max(group.y1, part.y1);
    groups.set(root, group);
  });
  const columns = [];
  for (const group of groups.values()) {
    const bw = group.x1 - group.x0;
    const bh = group.y1 - group.y0;
    if (bh < 18 || bh < bw * 1.4 || bw > bh * 0.55) continue;
    columns.push(group);
  }
  return columns;
}

function inkFraction(image, rect) {
  const { width: W, data } = image;
  let ink = 0;
  let seen = 0;
  for (let y = rect.y0; y < rect.y1; y += 2) {
    for (let x = rect.x0; x < rect.x1; x += 2) {
      seen += 1;
      if (lumAt(data, (y * W + x) * 4) < 90) ink += 1;
    }
  }
  return seen ? ink / seen : 0;
}

/**
 * 气泡里的字就算被标成拟声词，也要嵌进去。真正的拟声词画在气泡外面。
 */
function claimBalloonSfx(image, regions, sfx) {
  const kept = [];
  const extra = [];
  for (const item of sfx || []) {
    if (!item?.translation) {
      kept.push(item);
      continue;
    }
    const rect = pixelRect(image, item);
    const bubble = findMangaBubble(image, rect);
    const cx = Math.round((rect.x0 + rect.x1) / 2) - (bubble ? bubble.x0 : 0);
    const cy = Math.round((rect.y0 + rect.y1) / 2) - (bubble ? bubble.y0 : 0);
    const inside = Boolean(
      bubble
      && cx >= 0 && cy >= 0 && cx < bubble.w && cy < bubble.h
      && bubble.interior[cy * bubble.w + cx],
    );
    if (!inside) {
      kept.push(item);
      continue;
    }
    extra.push({
      type: 'dialogue',
      text: item.text,
      translation: item.translation,
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
    });
  }
  return { regions: [...(regions || []), ...extra], sfx: kept };
}

/**
 * 检测模型找出的字：已经确定是字，不再按「细笔画」去猜，粗体字、片假名、注音一起擦。
 * 框四边外扩一些包住注音。框外一圈底色差不多一样（白气泡、灰气泡、白底）时，框里整块涂成底色；
 * 底下是画（网点、背景）时，只擦和底色反差大的像素，用四周的颜色补。
 * 底色一样时，从框边伸进来的线（气泡轮廓、人物的线）连着框外，不是字，保留。
 */
function eraseDetected(out, image, rect, clip = null, chars = 0) {
  const W = image.width;
  const H = image.height;
  const data = image.data;
  const pad = Math.max(4, Math.round(Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0) * 0.15));
  const lim = clip || { x0: 0, y0: 0, x1: W, y1: H };
  const mask = {
    x0: Math.max(lim.x0, rect.x0 - pad),
    y0: Math.max(lim.y0, rect.y0 - pad),
    x1: Math.min(lim.x1, rect.x1 + pad),
    y1: Math.min(lim.y1, rect.y1 + pad),
  };
  const ring = Math.max(4, Math.round(pad / 2));
  const work = {
    x0: Math.max(0, mask.x0 - ring),
    y0: Math.max(0, mask.y0 - ring),
    x1: Math.min(W, mask.x1 + ring),
    y1: Math.min(H, mask.y1 + ring),
  };
  const w = work.x1 - work.x0;
  const h = work.y1 - work.y0;
  const inMask = (x, y) => x >= mask.x0 && x < mask.x1 && y >= mask.y0 && y < mask.y1;
  const rs = [];
  const gs = [];
  const bs = [];
  const ls = [];
  for (let y = work.y0; y < work.y1; y += 1) {
    for (let x = work.x0; x < work.x1; x += 1) {
      if (inMask(x, y)) continue;
      const i = (y * W + x) * 4;
      rs.push(data[i]);
      gs.push(data[i + 1]);
      bs.push(data[i + 2]);
      ls.push(lumAt(data, i));
    }
  }
  let bg = rs.length
    ? { r: Math.round(median(rs)), g: Math.round(median(gs)), b: Math.round(median(bs)) }
    : { r: 255, g: 255, b: 255 };
  let flat;
  if (clip) {
    // 气泡里的字：贴着轮廓时外圈一半是气泡外的画，靠不住。框里纸占大头，取框里最多的那种颜色当纸色
    const bins = new Array(32).fill(null).map(() => ({ n: 0, r: 0, g: 0, b: 0 }));
    for (let y = mask.y0; y < mask.y1; y += 1) {
      for (let x = mask.x0; x < mask.x1; x += 1) {
        const i = (y * W + x) * 4;
        const bin = bins[Math.min(31, Math.floor(lumAt(data, i) / 8))];
        bin.n += 1;
        bin.r += data[i];
        bin.g += data[i + 1];
        bin.b += data[i + 2];
      }
    }
    const top = bins.reduce((a, b) => (b.n > a.n ? b : a));
    if (top.n) bg = { r: Math.round(top.r / top.n), g: Math.round(top.g / top.n), b: Math.round(top.b / top.n) };
    flat = true;
  } else {
    const ringLum = 0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b;
    // 外圈过半是同一种底色就算纯色底；渐变、网点到不了一半
    flat = ls.filter((v) => Math.abs(v - ringLum) <= 28).length / Math.max(1, ls.length) >= 0.5;
  }
  let bgLum = 0.299 * bg.r + 0.587 * bg.g + 0.114 * bg.b;

  // 每个像素只和附近一圈的底色比：渐变气泡、明暗交界上，整块一个底色会把底当成字，或把字当成底
  // 窗口约一个半字宽：粗体字一个字格里墨也到不了一半
  // 几列字并排时短边不止一个字宽，按字数估字格；窗口太大跟不上陡的渐变
  const side = Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0);
  const glyph = chars ? Math.min(side, Math.sqrt(((rect.x1 - rect.x0) * (rect.y1 - rect.y0)) / chars)) : side;
  const radius = clampInt(Math.round(glyph * 0.75), 6, 48);
  // 气泡的外接框四角在气泡外：渐变气泡的底色只看内切椭圆里的，轮廓和外面的画也不擦
  const inOval = clip
    ? (x, y) => {
      const dx = (x + 0.5 - (clip.x0 + clip.x1) / 2) / Math.max(1, (clip.x1 - clip.x0) / 2);
      const dy = (y + 0.5 - (clip.y0 + clip.y1) / 2) / Math.max(1, (clip.y1 - clip.y0) / 2);
      return dx * dx + dy * dy <= 0.9;
    }
    : () => true;
  const local = localMedianLum(data, W, work, radius, clip ? inOval : null);
  if (flat) {
    let near = 0;
    let total = 0;
    for (let y = mask.y0; y < mask.y1; y += 1) {
      for (let x = mask.x0; x < mask.x1; x += 1) {
        total += 1;
        if (Math.abs(local[(y - work.y0) * w + (x - work.x0)] - bgLum) <= 20) near += 1;
      }
    }
    flat = near / Math.max(1, total) >= 0.9;
  }

  // 框里和底色反差大的像素；从框边连进来的那些是框外的线，留着
  const ink = new Uint8Array(w * h);
  for (let y = mask.y0; y < mask.y1; y += 1) {
    for (let x = mask.x0; x < mask.x1; x += 1) {
      if (Math.abs(lumAt(data, (y * W + x) * 4) - bgLum) > 40) ink[(y - work.y0) * w + (x - work.x0)] = 1;
    }
  }
  const keep = new Uint8Array(w * h);
  const stack = [];
  const seed = (x, y) => {
    const i = (y - work.y0) * w + (x - work.x0);
    if (ink[i] && !keep[i]) {
      keep[i] = 1;
      stack.push(i);
    }
  };
  for (let x = mask.x0; x < mask.x1; x += 1) {
    seed(x, mask.y0);
    seed(x, mask.y1 - 1);
  }
  for (let y = mask.y0; y < mask.y1; y += 1) {
    seed(mask.x0, y);
    seed(mask.x1 - 1, y);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = (i % w) + work.x0;
    const y = Math.floor(i / w) + work.y0;
    if (x > mask.x0) seed(x - 1, y);
    if (x < mask.x1 - 1) seed(x + 1, y);
    if (y > mask.y0) seed(x, y - 1);
    if (y < mask.y1 - 1) seed(x, y + 1);
  }

  if (flat) {
    for (let y = mask.y0; y < mask.y1; y += 1) {
      for (let x = mask.x0; x < mask.x1; x += 1) {
        if (keep[(y - work.y0) * w + (x - work.x0)]) continue;
        const o = (y * W + x) * 4;
        out[o] = bg.r;
        out[o + 1] = bg.g;
        out[o + 2] = bg.b;
      }
    }
  } else {
    // 底色不匀（渐变、网点）：只擦和附近底色反差大的笔画，用紧挨着的底补，不整块挖空，免得糊成一团
    const stroke = new Uint8Array(w * h);
    for (let y = mask.y0; y < mask.y1; y += 1) {
      for (let x = mask.x0; x < mask.x1; x += 1) {
        const p = (y - work.y0) * w + (x - work.x0);
        if (Math.abs(lumAt(data, (y * W + x) * 4) - local[p]) > 36) stroke[p] = 1;
      }
    }
    // 白字的黑描边和深底差不多亮，扩几像素连描边一起擦
    const grown = dilate(stroke, w, h, Math.max(2, Math.round(pad / 4)));
    const known = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (grown[i] && (!inMask(x + work.x0, y + work.y0) || !inOval(x + work.x0, y + work.y0))) grown[i] = 0;
        if (!grown[i]) known[i] = 1;
      }
    }
    pushPullFill(out, W, work.x0, work.y0, w, h, grown, known, bg);
    let sum = 0;
    let n = 0;
    for (let y = mask.y0; y < mask.y1; y += 1) {
      for (let x = mask.x0; x < mask.x1; x += 1) {
        sum += local[(y - work.y0) * w + (x - work.x0)];
        n += 1;
      }
    }
    bgLum = n ? sum / n : bgLum;
    return { work: mask, bg, bgLum, hole: { x0: work.x0, y0: work.y0, w, h, mask: grown } };
  }
  return { work: mask, bg, bgLum, hole: null };
}

/**
 * 修复模型的输入：洞四周留一圈画面当参照。rgb 按通道分平面排；mask 0 = 要补，255 = 保留。
 * 洞里一个要补的像素都没有时返回 null。
 */
function inpaintCrop(plan, hole) {
  const W = plan.width;
  const H = plan.height;
  const data = plan.data;
  const m = Math.max(24, Math.round(Math.max(hole.w, hole.h) * 0.5));
  const x0 = Math.max(0, hole.x0 - m);
  const y0 = Math.max(0, hole.y0 - m);
  const width = Math.min(W, hole.x0 + hole.w + m) - x0;
  const height = Math.min(H, hole.y0 + hole.h + m) - y0;
  const n = width * height;
  const rgb = new Uint8Array(3 * n);
  const mask = new Uint8Array(n).fill(255);
  let erase = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const o = ((y0 + y) * W + x0 + x) * 4;
      rgb[i] = data[o];
      rgb[n + i] = data[o + 1];
      rgb[2 * n + i] = data[o + 2];
      const hx = x0 + x - hole.x0;
      const hy = y0 + y - hole.y0;
      if (hx >= 0 && hy >= 0 && hx < hole.w && hy < hole.h && hole.mask[hy * hole.w + hx]) {
        mask[i] = 0;
        erase += 1;
      }
    }
  }
  return erase ? { x0, y0, width, height, rgb, mask } : null;
}

/** 把修复结果贴回洞里，只动要补的像素 */
function applyInpaint(plan, crop, result) {
  const { x0, y0, width, height, rgb, mask } = crop;
  const n = width * height;
  if (!result || result.length !== 3 * n) return false;
  // 模型见过的多是彩色照片，会给黑白画凭空补出颜色；四周是灰的就只取亮度
  let chroma = 0;
  let known = 0;
  for (let i = 0; i < n; i += 1) {
    if (!mask[i]) continue;
    chroma += Math.abs(rgb[i] - rgb[n + i]) + Math.abs(rgb[n + i] - rgb[2 * n + i]);
    known += 1;
  }
  const gray = chroma / Math.max(1, known) < 12;
  const data = plan.data;
  for (let i = 0; i < n; i += 1) {
    if (mask[i]) continue;
    const o = ((y0 + Math.floor(i / width)) * plan.width + x0 + (i % width)) * 4;
    if (gray) {
      const l = Math.round(0.299 * result[i] + 0.587 * result[n + i] + 0.114 * result[2 * n + i]);
      data[o] = l;
      data[o + 1] = l;
      data[o + 2] = l;
    } else {
      data[o] = result[i];
      data[o + 1] = result[n + i];
      data[o + 2] = result[2 * n + i];
    }
  }
  return true;
}

/** 扩展消息只能传 JSON，像素用 base64 带过去 */
function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function base64ToBytes(text) {
  const s = atob(String(text || ''));
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/** 每个像素附近 radius 范围里亮度的中位数。隔几格算一次、双线性插回，字占不到一半时就是底色。 */
function localMedianLum(data, W, work, radius, inside = null) {
  const w = work.x1 - work.x0;
  const h = work.y1 - work.y0;
  const step = Math.max(2, Math.round(radius / 2));
  const gw = Math.ceil(w / step) + 1;
  const gh = Math.ceil(h / step) + 1;
  const grid = new Float32Array(gw * gh);
  const hist = new Int32Array(256);
  for (let gy = 0; gy < gh; gy += 1) {
    for (let gx = 0; gx < gw; gx += 1) {
      const cx = work.x0 + Math.min(w - 1, gx * step);
      const cy = work.y0 + Math.min(h - 1, gy * step);
      let n = 0;
      // 只数 inside 里的；窗口整个落在外面时退回全数
      for (const only of inside ? [inside, null] : [null]) {
        hist.fill(0);
        for (let y = Math.max(work.y0, cy - radius); y < Math.min(work.y1, cy + radius + 1); y += 1) {
          for (let x = Math.max(work.x0, cx - radius); x < Math.min(work.x1, cx + radius + 1); x += 1) {
            if (only && !only(x, y)) continue;
            hist[Math.round(lumAt(data, (y * W + x) * 4))] += 1;
            n += 1;
          }
        }
        if (n) break;
      }
      let acc = 0;
      let v = 0;
      while (v < 255 && acc + hist[v] <= n / 2) {
        acc += hist[v];
        v += 1;
      }
      grid[gy * gw + gx] = v;
    }
  }
  const outLum = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const sy = y / step;
    const ya = Math.min(gh - 1, Math.floor(sy));
    const yb = Math.min(gh - 1, ya + 1);
    const fy = sy - ya;
    for (let x = 0; x < w; x += 1) {
      const sx = x / step;
      const xa = Math.min(gw - 1, Math.floor(sx));
      const xb = Math.min(gw - 1, xa + 1);
      const fx = sx - xa;
      const top = grid[ya * gw + xa] * (1 - fx) + grid[ya * gw + xb] * fx;
      const bottom = grid[yb * gw + xa] * (1 - fx) + grid[yb * gw + xb] * fx;
      outLum[y * w + x] = top * (1 - fy) + bottom * fy;
    }
  }
  return outLum;
}

/** 检测出的字一段一块：擦掉原文，有气泡就借气泡内圈排字 */
function planDetectedBlocks(image, out, regions, holes = []) {
  const W = image.width;
  const H = image.height;
  const blocks = [];
  for (const region of regions) {
    const rect = pixelRect(image, region);
    if (rect.x1 - rect.x0 < 2 || rect.y1 - rect.y0 < 2) continue;
    const b = region.bubble;
    const bubble = b && {
      x0: Math.round(b.x0 * W),
      y0: Math.round(b.y0 * H),
      x1: Math.round(b.x1 * W),
      y1: Math.round(b.y1 * H),
    };
    const inset = (box, share) => {
      const dx = Math.round((box.x1 - box.x0) * share);
      const dy = Math.round((box.y1 - box.y0) * share);
      return { x0: box.x0 + dx, y0: box.y0 + dy, x1: box.x1 - dx, y1: box.y1 - dy };
    };
    const erased = eraseDetected(out, image, rect, bubble ? inset(bubble, 0.03) : null, [...String(region.text || '').replace(/\s/g, '')].length);
    if (erased.hole) holes.push(erased.hole);
    let area;
    if (bubble) {
      // 椭圆气泡的内接矩形大约每边缩 15%；原文那块一定能放字，并进来
      const room = unionRect([inset(bubble, 0.15), rect]);
      const edge = inset(bubble, 0.06);
      area = {
        ...boxArea({
          x0: Math.max(room.x0, edge.x0),
          y0: Math.max(room.y0, edge.y0),
          x1: Math.min(room.x1, edge.x1),
          y1: Math.min(room.y1, edge.y1),
        }, W, H, 0),
        center: true,
      };
    } else {
      area = boxArea(erased.work, W, H, 0.04);
    }
    const style = erased.bgLum < 110
      ? { fill: '#ffffff', stroke: '#111111', ratio: 0.18 }
      : { fill: '#141414', stroke: toHex(erased.bg), ratio: bubble ? 0.1 : 0.18 };
    blocks.push({
      members: [{ region, rect }],
      rect,
      grow: 1,
      area,
      patch: erased.work,
      style,
    });
  }
  // 排字范围不能伸进别的字块：相邻气泡、气泡外的独白挨得近时，译文会叠到一起
  for (const block of blocks) {
    block.area = avoidRects(block.area, block.rect, blocks.filter((other) => other !== block).map((other) => other.rect));
  }
  return blocks;
}

/**
 * 从排字范围里切掉别的字块：别的块在自己哪一侧，就把那一侧的边界收到它外面。
 * 最多切到自己的原文框边上，原文那块总是留着。
 */
function avoidRects(area, own, others) {
  let L = area.wide.L;
  let R = area.wide.R;
  let top = area.top;
  let bottom = area.bottom;
  const gap = 3;
  for (const o of others) {
    if (o.x1 <= L || o.x0 >= R || o.y1 <= top || o.y0 >= bottom) continue;
    const cuts = [];
    if (o.x1 <= own.x0 + 2) cuts.push(['L', o.x1 + gap, own.x0 - (o.x1 + gap)]);
    if (o.x0 >= own.x1 - 2) cuts.push(['R', o.x0 - gap, (o.x0 - gap) - own.x1]);
    if (o.y1 <= own.y0 + 2) cuts.push(['top', o.y1 + gap, own.y0 - (o.y1 + gap)]);
    if (o.y0 >= own.y1 - 2) cuts.push(['bottom', o.y0 - gap, (o.y0 - gap) - own.y1]);
    if (!cuts.length) {
      // 原文框本身交叠（双联气泡里斜着挨着的两句）：顺着交叠窄的方向从中间分开。
      // 大半重合的多半是同一处字检测了两次，不切
      const ox = Math.min(own.x1, o.x1) - Math.max(own.x0, o.x0);
      const oy = Math.min(own.y1, o.y1) - Math.max(own.y0, o.y0);
      const share = Math.min(
        ox / Math.max(1, Math.min(own.x1 - own.x0, o.x1 - o.x0)),
        oy / Math.max(1, Math.min(own.y1 - own.y0, o.y1 - o.y0)),
      );
      if (share >= 0.5) continue;
      const dx = (o.x0 + o.x1 - own.x0 - own.x1) / 2;
      const dy = (o.y0 + o.y1 - own.y0 - own.y1) / 2;
      if (ox / Math.max(1, Math.abs(dx)) <= oy / Math.max(1, Math.abs(dy))) {
        if (dx < 0) L = Math.max(L, (own.x0 + o.x1 + gap) / 2);
        else R = Math.min(R, (o.x0 + own.x1 - gap) / 2);
      } else if (dy < 0) {
        top = Math.max(top, (own.y0 + o.y1 + gap) / 2);
      } else {
        bottom = Math.min(bottom, (o.y0 + own.y1 - gap) / 2);
      }
      continue;
    }
    // 切掉损失最少的那一侧（留给自己的余量最大）
    const [side, at] = cuts.sort((a, b) => b[2] - a[2])[0];
    if (side === 'L') L = Math.max(L, Math.min(at, own.x0));
    else if (side === 'R') R = Math.min(R, Math.max(at, own.x1));
    else if (side === 'top') top = Math.max(top, Math.min(at, own.y0));
    else bottom = Math.min(bottom, Math.max(at, own.y1));
  }
  if (L === area.wide.L && R === area.wide.R && top === area.top && bottom === area.bottom) return area;
  if (R - L < 4 || bottom - top < 4) return area;
  const wide = { L, R };
  return {
    ...area,
    top,
    bottom,
    cx: (L + R) / 2,
    cy: (top + bottom) / 2,
    wide,
    span: (y0, y1) => {
      if (y1 <= top || y0 >= bottom) return null;
      const s = area.span(Math.max(y0, top), Math.min(y1, bottom));
      if (!s) return null;
      const l = Math.max(s.L, L);
      const r = Math.min(s.R, R);
      return r > l ? { L: l, R: r } : null;
    },
  };
}

function planMangaPage(image, regions, { measure: baseMeasure = defaultMangaMeasure } = {}) {
  const W = image.width;
  const H = image.height;
  // 字距算进宽度，画的时候 ctx.letterSpacing 用同样的 MANGA_TRACK
  const measure = (text) => baseMeasure(text) + MANGA_TRACK * [...String(text || '')].length;
  const out = new Uint8ClampedArray(image.data);
  const groups = [];
  const detected = regions.filter((region) => region?.detected && region.translation);
  const guessed = regions.filter((region) => !region?.detected);
  // 擦字后底下是画、只能插值补的地方；调用方可以另用修复模型补得更自然
  const holes = [];
  const blocks = planDetectedBlocks(image, out, detected, holes);
  for (const { region, raw } of coverVerticalColumns(image, mergeMangaRegions(guessed))) {
    const rect = tightTextRect(image, raw);
    // 字列把框填满时，框里没有纸，四周扩几像素才能看到包着它的气泡
    const probe = {
      x0: Math.max(0, rect.x0 - 6),
      y0: Math.max(0, rect.y0 - 6),
      x1: Math.min(W, rect.x1 + 6),
      y1: Math.min(H, rect.y1 + 6),
    };
    let bubble = findMangaBubble(image, probe);
    // 旁白认出的「气泡」里围着彩色的东西（封面白底里的头发和标题字、脸上的五官），
    // 那不是旁白框，当作画面上的字处理
    if (bubble && region.type !== 'dialogue' && inkColorShare(image, bubble) > 0.3) bubble = null;
    const owner = bubble && groups.find((group) => group.bubble && sameBubble(group.bubble, bubble));
    if (owner) owner.members.push({ region, rect, raw });
    else groups.push({ bubble, members: [{ region, rect, raw }] });
  }
  for (const group of groups) {
    const members = group.members.slice().sort((a, b) => b.rect.x1 - a.rect.x1 || a.rect.y0 - b.rect.y0);
    if (!group.bubble) {
      const rect = snapFreeRect(image, unionRect(members.map((m) => m.rect)));
      // 大标题、书封、广告字：不擦不画，留给原画。对白即使很大也要翻。
      if (isDecorativeRegion(members[0].region.type, rect, W, H)) continue;
      const chars = members.map((m) => m.region.text).join('').length;
      const erased = eraseFree(out, image, rect, chars);
      // 旁白的框里找不到像笔画的东西，多半是模型把框画到人物脸上、封面上去了；
      // 笔画是鲜艳彩色的，多半是标题、拟声词这类艺术字。两种都不画，免得糊一块。对白不能漏。
      const isDialogue = members[0].region.type === 'dialogue';
      if (!isDialogue && (erased.ratio < 0.08 || erased.colorful > 0.05 || erased.candColorful > 0.3)) continue;
      let freeArea = boxArea(rect, W, H, 0.06);
      const hint = members[0].region.bubble;
      if (hint && isDialogue) {
        // 检测模型认出了气泡，只是底不是纯白（灰底、半透明、带网点）：借气泡内圈排字，不挤在原文那一小块里
        const bx0 = hint.x0 * W;
        const by0 = hint.y0 * H;
        const bw = (hint.x1 - hint.x0) * W;
        const bh = (hint.y1 - hint.y0) * H;
        const inner = {
          x0: Math.round(bx0 + bw * 0.15),
          y0: Math.round(by0 + bh * 0.15),
          x1: Math.round(bx0 + bw * 0.85),
          y1: Math.round(by0 + bh * 0.85),
        };
        if (inner.x1 > inner.x0 && inner.y1 > inner.y0) freeArea = boxArea(unionRect([rect, inner]), W, H, 0);
      }
      // 原文是大字、译文却只能排得很小（竖排的大标语、广告字），擦了换成小字更难看：保留原样
      if (!isDialogue) {
        const translation = members.map((m) => m.region.translation).join('');
        const text = members.map((m) => m.region.text).join('');
        const { minFont, maxFont } = fontRange(image, rect, text, 1.1);
        const tryLayout = layoutMangaText({ area: freeArea, text: translation, measure, minFont, maxFont });
        const source = members[0].raw || rect;
        const glyph = Math.min(Math.sqrt(((source.x1 - source.x0) * (source.y1 - source.y0)) / Math.max(1, chars)), Math.min(source.x1 - source.x0, source.y1 - source.y0));
        const bigLettering = glyph > Math.min(W, H) * 0.04;
        if (!tryLayout || (bigLettering && tryLayout.font < glyph * 0.5)) continue;
      }
      erased.commit();
      blocks.push({
        members,
        rect,
        grow: 1,
        area: freeArea,
        patch: erased.work,
        style: erased.ringLum < 110
          ? { fill: '#ffffff', stroke: '#111111', ratio: 0.18 }
          : { fill: '#141414', stroke: '#ffffff', ratio: 0.18 },
      });
      continue;
    }
    const bubble = group.bubble;
    const neck = members[0].region.type === 'dialogue' ? bubbleNeck(bubble) : null;
    // 认出白框就排进白框。模型框常把旁边的网点一起圈进来，按那个框排字会落到框外，网点也擦不干净。
    eraseInBubble(out, image, bubble, members.flatMap((m) => (m.raw ? [m.rect, m.raw] : [m.rect])));
    const whole = bubbleArea(bubble);
    const light = 0.299 * bubble.paper.r + 0.587 * bubble.paper.g + 0.114 * bubble.paper.b;
    const style = { fill: light > 140 ? '#141414' : '#ffffff', stroke: toHex(bubble.paper), ratio: 0.1 };
    const patch = { x0: bubble.x0, y0: bubble.y0, x1: bubble.x1, y1: bubble.y1 };
    const clusters = columnClusters(members);
    // 只有真正左右分列、互不重叠的才分开排；上下拆开的框合成一段，否则译文会叠在一起
    const disjoint = clusters.length > 1 && clusters.every((cluster, i) => (
      clusters.every((other, j) => {
        if (i >= j) return true;
        const a = unionRect(cluster.map((m) => m.rect));
        const b = unionRect(other.map((m) => m.rect));
        const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
        const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
        return ix * iy < Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0)) * 0.15;
      })
    ));
    if (!disjoint) {
      const translation = members.map((m) => m.region.translation).join('');
      const split = neck && splitBubbleText(translation, neck.share);
      if (split) {
        const rect = unionRect(members.map((m) => m.rect));
        const piece = (text, area) => ({
          members: [{ region: { ...members[0].region, text, translation: text } }],
          rect,
          grow: 1.05,
          area,
          patch,
          style,
        });
        blocks.push(piece(split.top, sliceArea(whole, bubble.y0, neck.y)));
        blocks.push(piece(split.bottom, sliceArea(whole, neck.y, bubble.y1)));
        continue;
      }
      blocks.push({
        members,
        rect: unionRect(members.map((m) => m.rect)),
        grow: 1.05,
        area: whole,
        patch,
        style,
      });
      continue;
    }
    const rects = clusters.map((cluster) => unionRect(cluster.map((m) => m.rect)));
    clusters.forEach((cluster, index) => {
      const rect = rects[index];
      const win = clusterWindow(bubble, rects, index);
      const anchor = { x: (rect.x0 + rect.x1) / 2, y: (rect.y0 + rect.y1) / 2 };
      const own = bubbleArea(bubble, win, anchor);
      const usable = own.bottom - own.top > (rect.y1 - rect.y0) * 0.4 && own.wide.R - own.wide.L > (rect.x1 - rect.x0) * 0.4;
      blocks.push({ members: cluster, rect, grow: 1.05, area: usable ? own : clipArea(whole, rect), patch, style });
    });
  }
  const layoutBlock = ({ members, rect, grow, area }, cap = Infinity) => {
    const text = members.map((m) => m.region.text).join('');
    const translation = members.map((m) => m.region.translation).join('');
    const range = fontRange(image, rect, text, grow, translation);
    const maxFont = Math.max(range.minFont, Math.min(range.maxFont, cap));
    // 原文竖排，译文也竖排。字列又高又窄的是竖排；日文（有假名）除了一长条横行，几乎都是竖排，
    // 几列并排的竖排字整体是扁的，不能按宽高比当成横排。
    const rw = rect.x1 - rect.x0;
    const rh = rect.y1 - rect.y0;
    const wantVertical = rh >= rw * 1.15 || (/[\u3040-\u30ff]/.test(text) && rw < rh * 2);
    // 排不下时再放宽一档字号下限，仍不行才让横排溢出
    for (const minFont of [range.minFont, Math.max(9, Math.round(range.minFont * 0.75))]) {
      const vertical = wantVertical ? layoutMangaVertical({ area, text: translation, minFont, maxFont }) : null;
      if (vertical) return seatInside(area, vertical);
      const flat = layoutMangaText({ area, text: translation, measure, minFont, maxFont });
      if (flat && (!flat.overflow || minFont !== range.minFont)) return seatInside(area, flat);
    }
    return null;
  };
  const textRectsOf = (layout, spill) => (layout.vertical
    ? layout.glyphs.map((glyph) => ({
      x0: Math.floor(glyph.x - layout.font * 0.6 - spill),
      y0: Math.floor(glyph.y - layout.font * 0.6 - spill),
      x1: Math.ceil(glyph.x + layout.font * 0.6 + spill),
      y1: Math.ceil(glyph.y + layout.font * 0.6 + spill),
    }))
    : layout.lines.map((line) => {
      const half = (measure(line.text) * layout.font) / 2;
      return {
        x0: Math.floor(line.x - half - spill),
        y0: Math.floor(line.y - layout.font * 0.6 - spill),
        x1: Math.ceil(line.x + half + spill),
        y1: Math.ceil(line.y + layout.font * 0.6 + spill),
      };
    }));
  const placed = blocks.map((block) => ({ block, layout: layoutBlock(block) })).filter((p) => p.layout);
  // 同一页的字号应该差不多：个别块比大多数大出一截（画面上的独白、框估大了）时压回来
  if (placed.length >= 3) {
    const cap = median(placed.map((p) => p.layout.font)) * 1.25;
    for (const p of placed) {
      if (p.layout.font > cap) p.layout = layoutBlock(p.block, cap) || p.layout;
    }
  }
  // 还叠在一起的两块，字大的那块缩小重排
  const hits = (a, b) => a.some((r) => b.some((s) => Math.min(r.x1, s.x1) > Math.max(r.x0, s.x0) && Math.min(r.y1, s.y1) > Math.max(r.y0, s.y0)));
  for (let round = 0; round < 4; round += 1) {
    let changed = false;
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        if (!hits(textRectsOf(placed[i].layout, 0), textRectsOf(placed[j].layout, 0))) continue;
        const big = placed[i].layout.font >= placed[j].layout.font ? placed[i] : placed[j];
        const next = layoutBlock(big.block, big.layout.font * 0.85);
        if (next && next.font < big.layout.font) {
          big.layout = next;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  const items = [];
  for (const { block: { members, patch, style }, layout } of placed) {
    const translation = members.map((m) => m.region.translation).join('');
    const strokeWidth = Math.max(1.5, layout.font * style.ratio);
    const textRects = textRectsOf(layout, strokeWidth + 2);
    const bound = unionRect([patch, ...textRects]);
    items.push({
      type: members[0].region.type,
      translation,
      rect: {
        x0: clampInt(bound.x0, 0, W - 1),
        y0: clampInt(bound.y0, 0, H - 1),
        x1: clampInt(bound.x1, 1, W),
        y1: clampInt(bound.y1, 1, H),
      },
      font: layout.font,
      track: layout.font * MANGA_TRACK,
      vertical: Boolean(layout.vertical),
      glyphs: layout.glyphs || null,
      lines: layout.lines,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth,
    });
  }
  return { width: W, height: H, data: out, items, holes };
}

function regionArea(region) {
  return Math.max(0, Number(region?.w) || 0) * Math.max(0, Number(region?.h) || 0);
}

function overlapRatio(a, b) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  const area = Math.max(0, right - left) * Math.max(0, bottom - top);
  return area / Math.max(1e-6, Math.min(regionArea(a), regionArea(b)));
}

function joinRegions(a, b) {
  const aRight = a.x + a.w;
  const bRight = b.x + b.w;
  const first = aRight > bRight + 0.01 || (Math.abs(aRight - bRight) <= 0.01 && a.y <= b.y) ? a : b;
  const second = first === a ? b : a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    ...first,
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
    text: `${first.text}${second.text}`,
    translation: `${first.translation}${second.translation}`,
  };
}

/** 左右挨着或上下紧挨、面积接近的框，也当成同一段。对白气泡贴在一起仍是两句话。 */
function nearRegions(a, b) {
  if (overlapRatio(a, b) >= 0.55) return true;
  if (a.type === 'dialogue' || b.type === 'dialogue') return false;
  const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const shorter = Math.min(a.h, b.h);
  const narrower = Math.min(a.w, b.w);
  const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
  const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
  // 同一段旁白被拆成的几块贴得很近；隔着一段距离的是各自独立的文字
  const sideBySide = overlapY >= shorter * 0.55 && gapX <= narrower * 0.2;
  const stacked = overlapX >= narrower * 0.55 && gapY <= shorter * 0.2;
  return sideBySide || stacked;
}

/** 叠在一起或紧挨着的框合成一块，按从右往左阅读。 */
function mergeMangaRegions(regions) {
  const items = (Array.isArray(regions) ? regions : []).filter((region) => region && region.translation);
  const used = new Set();
  const merged = [];
  for (let i = 0; i < items.length; i += 1) {
    if (used.has(i)) continue;
    let current = items[i];
    used.add(i);
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < items.length; j += 1) {
        if (used.has(j) || items[j].type !== current.type) continue;
        if (!nearRegions(current, items[j])) continue;
        current = joinRegions(current, items[j]);
        used.add(j);
        grew = true;
      }
    }
    merged.push(current);
  }
  return merged;
}

/**
 * 拟声词胶囊的位置。四边都会压住译文或超出页面时返回 hidden，不许盖住字。
 * 坐标和 sfx、obstacles 用同一套（页面像素或视口像素都可以）。
 */
function chooseSfxAnchor({ sfx, tagW, tagH, obstacles = [], bounds = null }) {
  const gap = 4;
  const candidates = [
    { left: (sfx.left + sfx.right - tagW) / 2, top: sfx.bottom + gap, up: false },
    { left: (sfx.left + sfx.right - tagW) / 2, top: sfx.top - tagH - gap, up: true },
    { left: sfx.right + gap, top: (sfx.top + sfx.bottom - tagH) / 2, up: false },
    { left: sfx.left - tagW - gap, top: (sfx.top + sfx.bottom - tagH) / 2, up: false },
  ];
  const blocked = (left, top) => {
    const box = { left, top, right: left + tagW, bottom: top + tagH };
    if (bounds && (box.left < bounds.left || box.top < bounds.top || box.right > bounds.right || box.bottom > bounds.bottom)) {
      return true;
    }
    return obstacles.some((obstacle) => (
      box.left < obstacle.right - 2 && box.right > obstacle.left + 2
      && box.top < obstacle.bottom - 2 && box.bottom > obstacle.top + 2
    ));
  };
  const place = candidates.find((candidate) => !blocked(candidate.left, candidate.top));
  if (!place) return { hidden: true };
  return { hidden: false, left: place.left, top: place.top, up: place.up };
}

/** FNV-1a 32 位，返回 8 位十六进制。 */
function fnv1a32(bytes) {
  let hash = 2166136261;
  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  for (let i = 0; i < data.length; i += 1) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 把模型响应分成：通过、拒绝、去掉 detail 重试、不支持看图、截断、其他错误。
 */
function classifyMangaResult({
  httpStatus = 0,
  bodyText = '',
  finishReason = '',
  refusal = '',
  content = '',
} = {}) {
  const body = String(bodyText || '');
  const lower = body.toLowerCase();
  const refusalText = String(refusal || '').trim();
  const status = Number(httpStatus) || 0;
  const refused =
    finishReason === 'content_filter' ||
    refusalText !== '' ||
    (status === 400 && /content[_\s-]?filter|content exists risk|content moderation|blocked by content/.test(lower));
  if (refused) {
    return { action: 'refused', code: 'CONTENT_REFUSED', message: '这一页被模型服务商拒绝了，已跳过' };
  }
  if (
    status === 400 &&
    /\bdetail\b/i.test(body) &&
    !/image_url|invalid image|does not support image|image input|multimodal/.test(lower)
  ) {
    return { action: 'retry-without-detail', code: 'DETAIL_UNSUPPORTED', message: '' };
  }
  if (
    status === 400 &&
    /image_url|invalid image|does not support image|image input|multimodal|expected a string/.test(lower)
  ) {
    return {
      action: 'unsupported',
      code: 'VISION_UNSUPPORTED',
      message: '当前模型不支持看图，请换一个支持图片的模型。',
    };
  }
  if (finishReason === 'length') {
    return { action: 'truncated', code: 'TRUNCATED', message: '这一页对白太多，结果被截断' };
  }
  if (status >= 400) {
    return {
      action: 'error',
      code: `HTTP_${status}`,
      message: body.slice(0, 180) || `请求失败（HTTP ${status}）`,
    };
  }
  return { action: 'ok', code: '', message: '', content: String(content || '') };
}

/**
 * 缓存键的语言部分。漫画请求没有样本文本，auto 目标语言按空文本解析，结果是中文；
 * 源语言和目标语言被设成同一种时，反向到另一种（中文对英文，其他对英文）。
 */
function mangaCacheSuffix(settings) {
  const source = settings?.sourceLang || 'auto';
  const target = settings?.targetLang || 'zh';
  if (source !== 'auto' && source === target) return `${source}>${source === 'en' ? 'zh' : 'en'}`;
  if (target === 'auto') return `${source}>zh`;
  return `${source}>${target}`;
}

const MANGA_SCHEDULE = Object.freeze({ settleMs: 500, maxInflight: 2 });

/**
 * 跟随翻页时，决定这一轮发哪些请求、取消哪些。
 * pages 是屏幕上各画面现在显示的页：{ key, since, cached }，since 是这一页开始显示的时刻。
 * inflight 是还没回来的请求：{ key, startedAt }。
 * 停够 settleMs 的页才发，快速翻过去的页不发。
 * 同时在跑的请求超过 maxInflight 时，先取消最早的、已经不在屏幕上的页；正在显示的页不取消。
 * wakeIn 是最近一页停够还要等多久，没有等待中的页时为 null。
 */
function planMangaRequests({
  pages = [],
  inflight = [],
  now = 0,
  settleMs = MANGA_SCHEDULE.settleMs,
  maxInflight = MANGA_SCHEDULE.maxInflight,
} = {}) {
  const running = new Set(inflight.map((item) => item.key));
  const shown = new Set(pages.map((page) => page.key));
  const ready = [];
  let wakeIn = null;
  const seen = new Set();
  for (const page of pages) {
    if (seen.has(page.key)) continue;
    seen.add(page.key);
    if (page.cached || running.has(page.key)) continue;
    const wait = page.since + settleMs - now;
    if (wait <= 0) ready.push(page.key);
    else wakeIn = wakeIn == null ? wait : Math.min(wakeIn, wait);
  }
  const stale = inflight
    .filter((item) => !shown.has(item.key))
    .sort((a, b) => a.startedAt - b.startedAt);
  const abort = [];
  let busy = inflight.length;
  while (busy + ready.length > maxInflight && stale.length) {
    abort.push(stale.shift().key);
    busy -= 1;
  }
  return { start: ready.slice(0, Math.max(0, maxInflight - busy)), abort, wakeIn };
}

function outcome(action, extra) {
  return {
    action,
    code: extra.code || '',
    message: extra.message || '',
    regions: extra.regions || [],
    sfx: extra.sfx || [],
    usage: extra.usage || null,
    requestCount: extra.requestCount,
    sourceLang: extra.sourceLang,
    targetLang: extra.targetLang,
  };
}

/**
 * 编排一页看图。complete 负责真正发请求。
 * 截断、JSON 不完整、detail 不被接受，三种重试不会叠加，总共最多两次。
 * 有编号框时位置不靠模型，传了 onPartial 就流式接收，每写完一条就把已有的条目交出去先画。
 */
async function runMangaTranslation({ dataUrl, boxes = null, sourceLang = 'auto', targetLang = 'zh', complete, onPartial = null }) {
  const state = { detail: 'high', strict: false, maxTokens: MANGA_LIMITS.maxTokens, attempt: 0 };
  let usage = null;
  while (state.attempt < 2) {
    state.attempt += 1;
    let result;
    let shown = 0;
    const onDelta = boxes && onPartial
      ? (delta, full) => {
        if (!String(delta).includes('}')) return;
        const parsed = parseMangaRegions(completedMangaItems(full), { boxes });
        const count = parsed.regions.length + parsed.sfx.length;
        if (count <= shown) return;
        shown = count;
        onPartial({ regions: parsed.regions, sfx: parsed.sfx });
      }
      : undefined;
    try {
      result = await complete({
        dataUrl,
        boxes,
        sourceLang,
        targetLang,
        detail: state.detail || undefined,
        strict: state.strict,
        maxTokens: state.maxTokens,
        onDelta,
      });
    } catch (err) {
      const code = String(err?.code || '');
      const status = code.startsWith('HTTP_') ? Number(code.slice(5)) : 0;
      const classified = classifyMangaResult({
        httpStatus: status,
        bodyText: String(err?.details || err?.message || ''),
      });
      if (classified.action === 'retry-without-detail' && state.detail && state.attempt < 2) {
        state.detail = '';
        continue;
      }
      if (classified.action === 'refused' || classified.action === 'unsupported') {
        return outcome(classified.action, { ...classified, usage, requestCount: state.attempt, sourceLang, targetLang });
      }
      return outcome('error', {
        code: code || 'ERROR',
        message: err?.message || '请求失败',
        usage,
        requestCount: state.attempt,
        sourceLang,
        targetLang,
      });
    }

    usage = result?.usage || usage;
    const classified = classifyMangaResult({
      finishReason: result?.finishReason || '',
      refusal: result?.refusal || '',
      content: result?.content || '',
    });
    if (classified.action === 'refused') {
      return outcome('refused', { ...classified, usage, requestCount: state.attempt, sourceLang, targetLang });
    }
    if (classified.action === 'truncated') {
      if (state.maxTokens < MANGA_LIMITS.retryTokens && state.attempt < 2) {
        state.maxTokens = MANGA_LIMITS.retryTokens;
        continue;
      }
      return outcome('truncated', {
        code: 'TRUNCATED',
        message: '这一页对白太多，结果被截断',
        usage,
        requestCount: state.attempt,
        sourceLang,
        targetLang,
      });
    }
    const parsed = parseMangaRegions(result?.content || '', { boxes });
    if (!parsed.ok) {
      if (!state.strict && (result?.finishReason || 'stop') === 'stop' && state.attempt < 2) {
        state.strict = true;
        continue;
      }
      return outcome('parse', {
        code: 'PARSE_ERROR',
        message: '这一页没有识别成功',
        usage,
        requestCount: state.attempt,
        sourceLang,
        targetLang,
      });
    }
    return outcome('ok', {
      regions: parsed.regions,
      sfx: parsed.sfx,
      usage,
      requestCount: state.attempt,
      sourceLang,
      targetLang,
    });
  }
  return outcome('error', {
    code: 'TOO_MANY',
    message: '请求次数异常',
    requestCount: state.attempt,
    sourceLang,
    targetLang,
  });
}

    return { runMangaTranslation, pickMangaSurfaces, expandBox, completedMangaItems, parseMangaRegions, pixelRect, findMangaBubble, outlineShare, mangaUnits, defaultMangaMeasure, layoutMangaText, layoutMangaVertical, claimBalloonSfx, inpaintCrop, applyInpaint, bytesToBase64, base64ToBytes, planMangaPage, mergeMangaRegions, chooseSfxAnchor, fnv1a32, classifyMangaResult, mangaCacheSuffix, planMangaRequests, MANGA_LIMITS, MANGA_TRACK, MANGA_SCHEDULE };
  })();
  globalThis.__AIT_LIBS__ = { remember, manga };
})();
