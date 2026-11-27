/**
 * 漫画翻译的纯逻辑。不依赖 DOM、chrome 或网络，方便单元测试。
 * 内容脚本会动态导入本文件，因此这里不能再 import 其他模块。
 */

export const MANGA_LIMITS = Object.freeze({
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
export function pickMangaSurfaces(candidates) {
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
export function expandBox(box) {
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

/** 解析模型输出。拟声词、缺字段和落在画面外的框会被丢掉。合法框会扩 2%。 */
export function parseMangaRegions(raw) {
  const data = extractJsonArray(raw);
  if (!Array.isArray(data)) return { ok: false, reason: 'parse', regions: [] };
  const regions = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'sfx') continue;
    if (item.type !== 'dialogue' && item.type !== 'narration') continue;
    const text = String(item.text ?? '').trim();
    const translation = String(item.translation ?? '').trim();
    if (!text || !translation) continue;
    const box = clampBox(item);
    if (!box) continue;
    regions.push({ type: item.type, text, translation, ...expandBox(box) });
  }
  return { ok: true, regions };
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

/** 归一化的框换成像素框，右下边不含。 */
export function pixelRect(image, box) {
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
 */
export function findMangaBubble(image, rect) {
  const { width: W, height: H, data } = image;
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  if (rw < 4 || rh < 4) return null;
  const pad = Math.round(Math.max(rw, rh) * 0.6) + 4;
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
      if (isPaper(data, i)) paper[y * ww + x] = 1;
    }
  }
  const label = new Int32Array(ww * wh);
  const stack = new Int32Array(ww * wh);
  let best = null;
  let id = 0;
  for (let y = rect.y0 - wy0; y < rect.y1 - wy0; y += 1) {
    for (let x = rect.x0 - wx0; x < rect.x1 - wx0; x += 1) {
      const start = y * ww + x;
      if (!paper[start] || label[start]) continue;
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
        if (px > 0 && paper[p - 1] && !label[p - 1]) {
          label[p - 1] = id;
          stack[top++] = p - 1;
        }
        if (px + 1 < ww && paper[p + 1] && !label[p + 1]) {
          label[p + 1] = id;
          stack[top++] = p + 1;
        }
        if (py > 0 && paper[p - ww] && !label[p - ww]) {
          label[p - ww] = id;
          stack[top++] = p - ww;
        }
        if (py + 1 < wh && paper[p + ww] && !label[p + ww]) {
          label[p + ww] = id;
          stack[top++] = p + ww;
        }
      }
      if (!best || inside > best.inside) best = { id, count, inside, sumX, sumY, minX, minY, maxX, maxY };
    }
  }
  if (!best || best.inside < rw * rh * 0.12) return null;
  const leak = (best.minX === 0 && wx0 > 0)
    || (best.minY === 0 && wy0 > 0)
    || (best.maxX === ww - 1 && wx1 < W)
    || (best.maxY === wh - 1 && wy1 < H);
  if (leak) return null;
  const bw = best.maxX - best.minX + 1;
  const bh = best.maxY - best.minY + 1;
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
  // 白字、白描边的字自己也围成一圈「纸」：里面没墨，或者墨和纸差不多多，都不是气泡
  if (ink < rw * rh * 0.01 || best.count < ink * 2) return null;
  const coverX = Math.max(0, Math.min(rect.x1, wx0 + best.maxX + 1) - Math.max(rect.x0, wx0 + best.minX));
  const coverY = Math.max(0, Math.min(rect.y1, wy0 + best.maxY + 1) - Math.max(rect.y0, wy0 + best.minY));
  if (coverX * coverY < rw * rh * 0.6) return null;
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
function pushPullFill(data, W, x0, y0, w, h, fill, known) {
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
    last.col[q * 3] = 255;
    last.col[q * 3 + 1] = 255;
    last.col[q * 3 + 2] = 255;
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

/**
 * 擦掉气泡里被纸围住的笔画（含旁边的振假名），用气泡纸色补平。
 * 离文字框太远或几乎占满气泡的一团不动，那多半是画。
 */
function eraseInBubble(out, image, bubble, rects) {
  const { width: W, height: H } = image;
  const { w, h, comp, interior } = bubble;
  const near = rects.map((rect) => {
    const m = Math.round(Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0) * 0.35) + 3;
    return {
      x0: rect.x0 - m - bubble.x0,
      y0: rect.y0 - m - bubble.y0,
      x1: rect.x1 + m - bubble.x0,
      y1: rect.y1 + m - bubble.y0,
    };
  });
  const keep = new Uint8Array(w * h);
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const blob = new Int32Array(w * h);
  for (let start = 0; start < w * h; start += 1) {
    if (seen[start] || !interior[start] || comp[start]) continue;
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
          if (seen[q] || !interior[q] || comp[q]) continue;
          seen[q] = 1;
          stack[top++] = q;
        }
      }
    }
    const huge = maxX - minX + 1 > w * 0.85 && maxY - minY + 1 > h * 0.85;
    const close = near.some((n) => minX < n.x1 && maxX >= n.x0 && minY < n.y1 && maxY >= n.y0);
    if (huge || !close) continue;
    for (let i = 0; i < size; i += 1) keep[blob[i]] = 1;
  }
  // 字边的灰色毛边也算「纸」：毛边不拿来取色，离字近的一并擦掉，否则补出来是一团灰
  const reach = Math.max(3, Math.round(Math.min(W, H) / 300));
  const grown = dilate(keep, w, h, reach);
  const halo = dilate(keep, w, h, reach * 3);
  const paperLum = 0.299 * bubble.paper.r + 0.587 * bubble.paper.g + 0.114 * bubble.paper.b;
  const known = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const clean = lumAt(image.data, ((bubble.y0 + y) * W + bubble.x0 + x) * 4) >= paperLum - 18;
      grown[i] = interior[i] && (grown[i] || (halo[i] && !clean)) ? 1 : 0;
      known[i] = comp[i] && !grown[i] && clean ? 1 : 0;
    }
  }
  pushPullFill(out, W, bubble.x0, bubble.y0, w, h, grown, known);
}

/** 画面上的字没有气泡可依，整块框用四周的画补平。返回补过的范围和四周亮度。 */
function eraseFree(out, image, rect) {
  const W = image.width;
  const H = image.height;
  const e = Math.round(Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0) * 0.06) + 2;
  const mask = {
    x0: Math.max(0, rect.x0 - e),
    y0: Math.max(0, rect.y0 - e),
    x1: Math.min(W, rect.x1 + e),
    y1: Math.min(H, rect.y1 + e),
  };
  const ring = 6;
  const work = {
    x0: Math.max(0, mask.x0 - ring),
    y0: Math.max(0, mask.y0 - ring),
    x1: Math.min(W, mask.x1 + ring),
    y1: Math.min(H, mask.y1 + ring),
  };
  const w = work.x1 - work.x0;
  const h = work.y1 - work.y0;
  const fill = new Uint8Array(w * h);
  const known = new Uint8Array(w * h);
  const lums = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const gx = work.x0 + x;
      const gy = work.y0 + y;
      const inMask = gx >= mask.x0 && gx < mask.x1 && gy >= mask.y0 && gy < mask.y1;
      if (inMask) {
        fill[y * w + x] = 1;
      } else {
        known[y * w + x] = 1;
        if ((x + y) % 3 === 0) lums.push(lumAt(image.data, (gy * W + gx) * 4));
      }
    }
  }
  pushPullFill(out, W, work.x0, work.y0, w, h, fill, known);
  return { work, ringLum: lums.length ? median(lums) : 255 };
}

const LINE_GAP = 1.18;
const CLOSE_PUNCT = new Set([...'，。、！？；：…‥—～）」』】》〉〕”’!?,.;:)]}~・ー々']);
const OPEN_PUNCT = new Set([...'（「『【《〈〔“‘([{']);

/** 断行单位：一个汉字、一个英文词或数字。收尾标点粘在前一个，开头标点粘在后一个。 */
export function mangaUnits(text) {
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
export function defaultMangaMeasure(text) {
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

function placeSlots(area, font, n) {
  const lineH = font * LINE_GAP;
  const blockH = font + (n - 1) * lineH;
  const top = Math.max(area.top, Math.min(area.bottom - blockH, area.cy - blockH / 2));
  const slots = [];
  for (let i = 0; i < n; i += 1) {
    const y = top + i * lineH;
    const span = area.span(y, y + font);
    slots.push(span && span.R - span.L >= font * 0.9 ? { L: span.L, R: span.R, y: y + font / 2 } : null);
  }
  return slots;
}

/**
 * 横排嵌字：在 area 里找最大的字号，按每一行实际可用的宽度断行，行居中。
 * area.span(y0, y1) 返回这几行都能用的左右边界；气泡是椭圆时，上下两行自然更短。
 */
export function layoutMangaText({ area, text, measure = defaultMangaMeasure, minFont = 10, maxFont = 48 }) {
  const units = mangaUnits(text);
  if (!units.length) return null;
  const full = units.map((unit) => measure(unit));
  const trimmed = units.map((unit) => measure(unit.trimEnd()));
  const attempt = (font) => {
    const room = area.bottom - area.top;
    const maxLines = Math.max(1, Math.floor((room - font) / (font * LINE_GAP)) + 1);
    for (let n = 1; n <= maxLines; n += 1) {
      const slots = placeSlots(area, font, n);
      const lines = wrapUnits(units, full, trimmed, slots, font, Number.POSITIVE_INFINITY);
      if (!lines) continue;
      // 圆气泡顶上那行很窄，只塞得下一两个字时宁可缩小字号
      const widths = lines.map((line) => measure(line.text));
      if (lines.length > 1 && widths[0] < Math.max(...widths) * 0.6) continue;
      return { font, slots: slots.slice(0, lines.length), lines };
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
      lines: lines.map((line, index) => ({ text: line, x: (span.L + span.R) / 2, y: top + index * lineH + font / 2 })),
    };
  }
  // 行数不变，收窄行宽，让各行长短接近
  const font = best.font;
  const widest = Math.max(...best.slots.map((slot) => slot.R - slot.L));
  let capLo = Math.max(...trimmed) * font;
  let capHi = widest;
  for (let k = 0; k < 12 && capHi - capLo > 0.5; k += 1) {
    const cap = (capLo + capHi) / 2;
    const lines = wrapUnits(units, full, trimmed, best.slots, font, cap);
    if (lines && lines.length === best.lines.length) capHi = cap;
    else capLo = cap;
  }
  const balanced = wrapUnits(units, full, trimmed, best.slots, font, capHi);
  if (balanced) best = { ...best, lines: balanced };
  return {
    font,
    lines: best.lines.map((line) => ({
      text: line.text,
      x: (line.slot.L + line.slot.R) / 2,
      y: line.slot.y,
    })),
  };
}

function bubbleArea(bubble) {
  const { w, h, interior, x0, y0 } = bubble;
  const cx = clampInt(Math.round(bubble.cx - x0), 0, w - 1);
  const left = new Int32Array(h).fill(-1);
  const right = new Int32Array(h).fill(-1);
  let first = -1;
  let last = -1;
  for (let y = 0; y < h; y += 1) {
    let bestL = -1;
    let bestR = -1;
    let x = 0;
    while (x < w) {
      if (!interior[y * w + x]) {
        x += 1;
        continue;
      }
      const runL = x;
      while (x < w && interior[y * w + x]) x += 1;
      const runR = x - 1;
      if (runL <= cx && cx <= runR) {
        bestL = runL;
        bestR = runR;
        break;
      }
      if (bestL < 0 || runR - runL > bestR - bestL) {
        bestL = runL;
        bestR = runR;
      }
    }
    if (bestL < 0) continue;
    left[y] = bestL;
    right[y] = bestR;
    if (first < 0) first = y;
    last = y;
  }
  const pad = Math.max(2, Math.round(Math.min(w, h) * 0.05));
  const padY = Math.ceil(pad / 2);
  return {
    top: y0 + first + pad,
    bottom: y0 + last + 1 - pad,
    cy: bubble.cy,
    wide: { L: x0 + pad, R: x0 + w - pad },
    span(ya, yb) {
      const a = clampInt(Math.floor(ya - y0) - padY, 0, h - 1);
      const b = clampInt(Math.ceil(yb - y0) + padY, 0, h - 1);
      let l = -Infinity;
      let r = Infinity;
      for (let y = a; y <= b; y += 1) {
        if (left[y] < 0) return null;
        if (left[y] > l) l = left[y];
        if (right[y] < r) r = right[y];
      }
      l += pad;
      r += 1 - pad;
      return r > l ? { L: x0 + l, R: x0 + r } : null;
    },
  };
}

function boxArea(rect, W, H, grow) {
  const gx = Math.round((rect.x1 - rect.x0) * grow);
  const gy = Math.round((rect.y1 - rect.y0) * grow);
  const x0 = Math.max(0, rect.x0 - gx);
  const x1 = Math.min(W, rect.x1 + gx);
  const y0 = Math.max(0, rect.y0 - gy);
  const y1 = Math.min(H, rect.y1 + gy);
  const wide = { L: x0, R: x1 };
  return { top: y0, bottom: y1, cy: (y0 + y1) / 2, wide, span: () => wide };
}

/** 原文一个字大约多大：不超过一行（一列）的宽度。译文最多放大 grow 倍。 */
function fontRange(image, rect, text, grow) {
  const chars = Math.max(1, [...String(text || '').replace(/\s+/g, '')].length);
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  const glyph = Math.min(Math.sqrt((rw * rh) / chars), Math.min(rw, rh)) * 0.9;
  const short = Math.min(image.width, image.height);
  const minFont = Math.max(9, Math.round(short / 90));
  const maxFont = Math.max(minFont, Math.min(Math.round(glyph * grow), Math.round(short * 0.12)));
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

function sameBubble(a, b) {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  const union = (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter;
  return union > 0 && inter / union > 0.8;
}

/**
 * 整页嵌字方案：先在整页副本上擦字，再给每块算横排的行。
 * 返回擦好的像素 data 和每块要画的行；画字和裁贴片由内容脚本做。
 * measure(text) 返回字号为 1 时的宽度。
 */
export function planMangaPage(image, regions, { measure = defaultMangaMeasure } = {}) {
  const W = image.width;
  const H = image.height;
  const out = new Uint8ClampedArray(image.data);
  const groups = [];
  for (const region of mergeMangaRegions(regions)) {
    const rect = pixelRect(image, region);
    const bubble = findMangaBubble(image, rect);
    const owner = bubble && groups.find((group) => group.bubble && sameBubble(group.bubble, bubble));
    if (owner) owner.members.push({ region, rect });
    else groups.push({ bubble, members: [{ region, rect }] });
  }
  const items = [];
  for (const group of groups) {
    const members = group.members.slice().sort((a, b) => b.rect.x1 - a.rect.x1 || a.rect.y0 - b.rect.y0);
    const text = members.map((m) => m.region.text).join('');
    const translation = members.map((m) => m.region.translation).join('');
    const rect = unionRect(members.map((m) => m.rect));
    const { minFont, maxFont } = fontRange(image, rect, text, group.bubble ? 1.35 : 1.1);
    let area;
    let patch;
    let style;
    if (group.bubble) {
      const bubble = group.bubble;
      eraseInBubble(out, image, bubble, members.map((m) => m.rect));
      area = bubbleArea(bubble);
      patch = { x0: bubble.x0, y0: bubble.y0, x1: bubble.x1, y1: bubble.y1 };
      const light = 0.299 * bubble.paper.r + 0.587 * bubble.paper.g + 0.114 * bubble.paper.b;
      style = { fill: light > 140 ? '#141414' : '#ffffff', stroke: toHex(bubble.paper), ratio: 0.1 };
    } else {
      const erased = eraseFree(out, image, rect);
      area = boxArea(rect, W, H, 0.12);
      patch = erased.work;
      style = erased.ringLum < 110
        ? { fill: '#ffffff', stroke: '#111111', ratio: 0.18 }
        : { fill: '#141414', stroke: '#ffffff', ratio: 0.18 };
    }
    const layout = layoutMangaText({ area, text: translation, measure, minFont, maxFont });
    if (!layout) continue;
    const strokeWidth = Math.max(1.5, layout.font * style.ratio);
    const spill = strokeWidth + 2;
    const textRects = layout.lines.map((line) => {
      const half = (measure(line.text) * layout.font) / 2;
      return {
        x0: Math.floor(line.x - half - spill),
        y0: Math.floor(line.y - layout.font * 0.6 - spill),
        x1: Math.ceil(line.x + half + spill),
        y1: Math.ceil(line.y + layout.font * 0.6 + spill),
      };
    });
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
      lines: layout.lines,
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth,
    });
  }
  return { width: W, height: H, data: out, items };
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

/** 叠在一起的框合成一块，按从右往左阅读。 */
export function mergeMangaRegions(regions) {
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
        if (overlapRatio(current, items[j]) < 0.55) continue;
        current = joinRegions(current, items[j]);
        used.add(j);
        grew = true;
      }
    }
    merged.push(current);
  }
  return merged;
}

/** FNV-1a 32 位，返回 8 位十六进制。 */
export function fnv1a32(bytes) {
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
export function classifyMangaResult({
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
export function mangaCacheSuffix(settings) {
  const source = settings?.sourceLang || 'auto';
  const target = settings?.targetLang || 'zh';
  if (source !== 'auto' && source === target) return `${source}>${source === 'en' ? 'zh' : 'en'}`;
  if (target === 'auto') return `${source}>zh`;
  return `${source}>${target}`;
}

function outcome(action, extra) {
  return {
    action,
    code: extra.code || '',
    message: extra.message || '',
    regions: extra.regions || [],
    usage: extra.usage || null,
    requestCount: extra.requestCount,
    sourceLang: extra.sourceLang,
    targetLang: extra.targetLang,
  };
}

/**
 * 编排一页看图。complete 负责真正发请求。
 * 截断、JSON 不完整、detail 不被接受，三种重试不会叠加，总共最多两次。
 */
export async function runMangaTranslation({ dataUrl, sourceLang = 'auto', targetLang = 'zh', complete }) {
  const state = { detail: 'high', strict: false, maxTokens: MANGA_LIMITS.maxTokens, attempt: 0 };
  let usage = null;
  while (state.attempt < 2) {
    state.attempt += 1;
    let result;
    try {
      result = await complete({
        dataUrl,
        sourceLang,
        targetLang,
        detail: state.detail || undefined,
        strict: state.strict,
        maxTokens: state.maxTokens,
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
    const parsed = parseMangaRegions(result?.content || '');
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
