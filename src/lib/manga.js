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

/** 由一组 RGB 样本得到气泡底色和字色。 */
export function bubbleStyle(samples) {
  const points = (Array.isArray(samples) ? samples : [])
    .map((sample) => {
      if (Array.isArray(sample)) return { r: Number(sample[0]), g: Number(sample[1]), b: Number(sample[2]) };
      return { r: Number(sample?.r), g: Number(sample?.g), b: Number(sample?.b) };
    })
    .filter((sample) => [sample.r, sample.g, sample.b].every(Number.isFinite));
  if (!points.length) return { background: '#ffffff', color: '#1a1a1a' };
  const r = median(points.map((sample) => sample.r));
  const g = median(points.map((sample) => sample.g));
  const b = median(points.map((sample) => sample.b));
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return {
    background: `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`,
    color: luminance > MANGA_LIMITS.luminanceSplit ? '#1a1a1a' : '#ffffff',
  };
}

function pixelAt(image, x, y) {
  const index = (y * image.width + x) * 4;
  return { r: image.data[index], g: image.data[index + 1], b: image.data[index + 2] };
}

function luminanceOf(pixel) {
  return 0.299 * pixel.r + 0.587 * pixel.g + 0.114 * pixel.b;
}

function chromaOf(pixel) {
  return Math.max(pixel.r, pixel.g, pixel.b) - Math.min(pixel.r, pixel.g, pixel.b);
}

/**
 * 取文字框内部的纸色，避开气泡黑边。样本不够时再看中心。
 * image.data 是 RGBA，长度至少 width * height * 4。
 */
export function sampleBubble(image, box) {
  const width = image?.width || 0;
  const height = image?.height || 0;
  if (!width || !height || !image?.data) return bubbleStyle([]);
  const x0 = Math.min(width - 1, Math.max(0, Math.floor(box.x * width)));
  const y0 = Math.min(height - 1, Math.max(0, Math.floor(box.y * height)));
  const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((box.x + box.w) * width)));
  const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((box.y + box.h) * height)));
  const samples = [];
  const left = x0 + Math.max(1, Math.floor((x1 - x0) * 0.2));
  const right = x1 - Math.max(1, Math.floor((x1 - x0) * 0.2));
  const top = y0 + Math.max(1, Math.floor((y1 - y0) * 0.2));
  const bottom = y1 - Math.max(1, Math.floor((y1 - y0) * 0.2));
  if (right >= left && bottom >= top) {
    const stepX = Math.max(1, Math.floor((right - left) / 6));
    const stepY = Math.max(1, Math.floor((bottom - top) / 6));
    for (let y = top; y <= bottom; y += stepY) {
      for (let x = left; x <= right; x += stepX) {
        if (x >= 0 && y >= 0 && x < width && y < height) samples.push(pixelAt(image, x, y));
      }
    }
  }
  if (samples.length < 8) {
    const cx = Math.min(width - 1, Math.max(0, Math.floor((x0 + x1) / 2)));
    const cy = Math.min(height - 1, Math.max(0, Math.floor((y0 + y1) / 2)));
    for (let y = cy - 1; y <= cy + 1; y += 1) {
      for (let x = cx - 1; x <= cx + 1; x += 1) {
        if (x >= 0 && y >= 0 && x < width && y < height) samples.push(pixelAt(image, x, y));
      }
    }
  }
  const paper = samples.filter((sample) => luminanceOf(sample) >= 196 && chromaOf(sample) <= 36);
  const bright = samples.filter((sample) => luminanceOf(sample) >= 176);
  return bubbleStyle(paper.length ? paper : bright.length ? bright : samples);
}

function boxPixels(image, box) {
  const width = image?.width || 0;
  const height = image?.height || 0;
  if (!width || !height || !image?.data || !box) return null;
  const x0 = Math.min(width - 1, Math.max(0, Math.floor(Number(box.x) * width)));
  const y0 = Math.min(height - 1, Math.max(0, Math.floor(Number(box.y) * height)));
  const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((Number(box.x) + Number(box.w)) * width)));
  const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((Number(box.y) + Number(box.h)) * height)));
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  return { width, height, x0, y0, x1, y1 };
}

/**
 * 把模型给的大框收成气泡里面的原文字。
 * 只认「白纸上的一簇墨」，速度线和气泡黑边留在外面。收不准则返回 null。
 */
export function fitMangaInk(image, box) {
  const area = boxPixels(image, box);
  if (!area) return null;
  const { width, height, x0, y0, x1, y1 } = area;
  const bw = x1 - x0;
  const bh = y1 - y0;
  const step = bw * bh > 1500000 ? 2 : 1;
  const cols = Math.ceil(bw / step);
  const rows = Math.ceil(bh / step);
  const paper = new Uint8Array(cols * rows);
  const ink = new Uint8Array(cols * rows);
  const at = (gx, gy) => gy * cols + gx;
  for (let gy = 0; gy < rows; gy += 1) {
    const y = Math.min(height - 1, y0 + gy * step);
    for (let gx = 0; gx < cols; gx += 1) {
      const x = Math.min(width - 1, x0 + gx * step);
      const pixel = pixelAt(image, x, y);
      const index = at(gx, gy);
      const light = luminanceOf(pixel);
      if (light >= 196 && chromaOf(pixel) <= 40) paper[index] = 1;
      else if (light <= 96) ink[index] = 1;
    }
  }
  const linked = new Uint8Array(paper);
  for (let gy = 0; gy < rows; gy += 1) {
    for (let gx = 0; gx < cols; gx += 1) {
      const index = at(gx, gy);
      if (paper[index] || ink[index]) continue;
      if (
        (gx > 0 && paper[index - 1]) ||
        (gx + 1 < cols && paper[index + 1]) ||
        (gy > 0 && paper[index - cols]) ||
        (gy + 1 < rows && paper[index + cols])
      ) linked[index] = 1;
    }
  }
  const comp = new Int16Array(cols * rows);
  comp.fill(-1);
  const components = [];
  const stack = [];
  for (let start = 0; start < linked.length; start += 1) {
    if (!linked[start] || comp[start] !== -1) continue;
    const id = components.length;
    let minX = cols;
    let minY = rows;
    let maxX = 0;
    let maxY = 0;
    let count = 0;
    stack.push(start);
    comp[start] = id;
    while (stack.length) {
      const index = stack.pop();
      const gx = index % cols;
      const gy = (index - gx) / cols;
      count += 1;
      if (gx < minX) minX = gx;
      if (gy < minY) minY = gy;
      if (gx > maxX) maxX = gx;
      if (gy > maxY) maxY = gy;
      if (gx > 0 && linked[index - 1] && comp[index - 1] === -1) {
        comp[index - 1] = id;
        stack.push(index - 1);
      }
      if (gx + 1 < cols && linked[index + 1] && comp[index + 1] === -1) {
        comp[index + 1] = id;
        stack.push(index + 1);
      }
      if (gy > 0 && linked[index - cols] && comp[index - cols] === -1) {
        comp[index - cols] = id;
        stack.push(index - cols);
      }
      if (gy + 1 < rows && linked[index + cols] && comp[index + cols] === -1) {
        comp[index + cols] = id;
        stack.push(index + cols);
      }
    }
    components.push({ id, minX, minY, maxX, maxY, count });
  }
  let best = null;
  for (const item of components) {
    if (item.maxX - item.minX < 3 || item.maxY - item.minY < 3) continue;
    const minX = item.minX + 1;
    const maxX = item.maxX - 1;
    const minY = item.minY + 1;
    const maxY = item.maxY - 1;
    if (maxX - minX < 2 || maxY - minY < 2) continue;
    let interior = 0;
    let dense = 0;
    let inkMinX = cols;
    let inkMinY = rows;
    let inkMaxX = -1;
    let inkMaxY = -1;
    for (let gy = minY; gy <= maxY; gy += 1) {
      for (let gx = minX; gx <= maxX; gx += 1) {
        const index = at(gx, gy);
        if (!ink[index]) continue;
        let touch = false;
        for (let dy = -1; dy <= 1 && !touch; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
            if (comp[at(nx, ny)] === item.id) {
              touch = true;
              break;
            }
          }
        }
        if (!touch) continue;
        interior += 1;
        if (gx < inkMinX) inkMinX = gx;
        if (gy < inkMinY) inkMinY = gy;
        if (gx > inkMaxX) inkMaxX = gx;
        if (gy > inkMaxY) inkMaxY = gy;
        let neighbors = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!dx && !dy) continue;
            const nx = gx + dx;
            const ny = gy + dy;
            if (nx < minX || ny < minY || nx > maxX || ny > maxY) continue;
            if (ink[at(nx, ny)]) neighbors += 1;
          }
        }
        if (neighbors >= 2) dense += 1;
      }
    }
    if (interior < 6 || inkMaxX < 0) continue;
    const weight = dense >= 4 ? dense : interior;
    const span = (inkMaxX - inkMinX + 1) * (inkMaxY - inkMinY + 1);
    const score = (weight * weight) / span;
    if (!best || score > best.score) {
      best = { score, inkMinX, inkMinY, inkMaxX, inkMaxY, minX, minY, maxX, maxY, id: item.id };
    }
  }
  if (!best) return null;
  // 排进气泡内部，而不是原文字那一小簇。中文是方块字，塞进窄日文列里会叠成一坨。
  const spanX = Math.max(1, best.maxX - best.minX);
  const spanY = Math.max(1, best.maxY - best.minY);
  const insetX = Math.max(1, Math.round(spanX * 0.07));
  const insetY = Math.max(1, Math.round(spanY * 0.06));
  let left = Math.min(best.minX + insetX, best.inkMinX);
  let top = Math.min(best.minY + insetY, best.inkMinY);
  let right = Math.max(best.maxX - insetX, best.inkMaxX);
  let bottom = Math.max(best.maxY - insetY, best.inkMaxY);
  left = Math.max(left, best.minX);
  top = Math.max(top, best.minY);
  right = Math.min(right, best.maxX);
  bottom = Math.min(bottom, best.maxY);
  if (right - left < 2 || bottom - top < 2) return null;
  const px = x0 + left * step;
  const py = y0 + top * step;
  const pw = Math.max(step, (right - left + 1) * step);
  const ph = Math.max(step, (bottom - top + 1) * step);
  const fitted = {
    x: px / width,
    y: py / height,
    w: Math.min(1 - px / width, pw / width),
    h: Math.min(1 - py / height, ph / height),
  };
  if (fitted.w < 0.012 || fitted.h < 0.012 || fitted.w * fitted.h > 0.42) return null;
  const samples = [];
  const jumpX = Math.max(1, Math.floor((best.maxX - best.minX) / 5));
  const jumpY = Math.max(1, Math.floor((best.maxY - best.minY) / 5));
  for (let gy = best.minY; gy <= best.maxY && samples.length < 24; gy += jumpY) {
    for (let gx = best.minX; gx <= best.maxX && samples.length < 24; gx += jumpX) {
      if (comp[at(gx, gy)] !== best.id) continue;
      samples.push(pixelAt(image, Math.min(width - 1, x0 + gx * step), Math.min(height - 1, y0 + gy * step)));
    }
  }
  const style = bubbleStyle(samples);
  return { ...fitted, background: style.background, color: style.color };
}

/** 能收成原文字就用那一块，并标成 tight，外面只铺这一块。 */
export function prepareMangaRegion(image, region) {
  const fitted = fitMangaInk(image, region);
  if (fitted) {
    return {
      ...region,
      x: fitted.x,
      y: fitted.y,
      w: fitted.w,
      h: fitted.h,
      tight: true,
      background: fitted.background,
      color: fitted.color,
    };
  }
  return { ...region, tight: false, ...sampleBubble(image, region) };
}

function squareGrid({ chars, boxW, boxH, vertical, pitchCap }) {
  let best = null;
  const maxTracks = Math.min(vertical ? 6 : 4, chars);
  for (let tracks = 1; tracks <= maxTracks; tracks += 1) {
    const along = Math.ceil(chars / tracks);
    const cell = Math.min(
      pitchCap,
      vertical ? boxW / tracks : boxW / along,
      vertical ? boxH / along : boxH / tracks,
    );
    const area = cell * cell * tracks * along;
    if (!best || cell > best.cell + 0.01 || (Math.abs(cell - best.cell) <= 0.01 && area < best.area)) {
      best = {
        cell,
        area,
        tracks,
        cols: vertical ? tracks : along,
        rows: vertical ? along : tracks,
      };
    }
  }
  return best;
}

/**
 * 竖排从右往左分列。字格是正方形，字号小于格子，避免笔画叠在一起。
 * tight 时整块铺在气泡内部，字居中；否则只在框中央排一块。
 */
export function layoutMangaPatch({ width, height, text, tight = false }) {
  const boxW = Math.max(1, Number(width) || 1);
  const boxH = Math.max(1, Number(height) || 1);
  const chars = Math.max(1, [...String(text || '').replace(/\s+/g, '')].length);
  const vertical = boxH >= boxW * 0.75;
  const columnLike = boxW <= boxH * 0.45;
  const useFull = tight || (vertical && columnLike);
  const innerW = useFull ? boxW : boxW * (vertical ? 0.84 : 0.9);
  const innerH = useFull ? boxH : boxH * (vertical ? 0.84 : 0.9);
  const pitchCap = useFull ? Number.POSITIVE_INFINITY : Math.min(56, vertical ? boxW * 0.42 : boxH * 0.8);
  const grid = squareGrid({ chars, boxW: innerW, boxH: innerH, vertical, pitchCap });
  const cell = Math.max(1, grid.cell);
  const font = cell * 0.82;
  const gridW = cell * grid.cols;
  const gridH = cell * grid.rows;
  if (tight) {
    return {
      vertical,
      cols: grid.cols,
      rows: grid.rows,
      offsetX: 0,
      offsetY: 0,
      width: boxW,
      height: boxH,
      cellW: cell,
      cellH: cell,
      originX: (boxW - gridW) / 2,
      originY: (boxH - gridH) / 2,
      font,
    };
  }
  const patchW = Math.min(boxW, gridW);
  const patchH = Math.min(boxH, gridH);
  return {
    vertical,
    cols: grid.cols,
    rows: grid.rows,
    offsetX: (boxW - patchW) / 2,
    offsetY: (boxH - patchH) / 2,
    width: patchW,
    height: patchH,
    cellW: cell,
    cellH: cell,
    originX: 0,
    originY: 0,
    font,
  };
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
    tight: Boolean(a.tight || b.tight),
    background: a.background || b.background,
    color: a.color || b.color,
  };
}

/** 叠在同一只气泡上的框合成一块，按从右往左阅读。 */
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

/** 第 index 个字在补丁里的位置。竖排从右往左、从上往下。 */
export function mangaGlyphBox(layout, index) {
  const i = Math.max(0, Number(index) || 0);
  const originX = Number(layout?.originX) || 0;
  const originY = Number(layout?.originY) || 0;
  const cellW = layout?.cellW || 0;
  const cellH = layout?.cellH || 0;
  if (layout?.vertical) {
    const col = Math.floor(i / layout.rows);
    const row = i % layout.rows;
    const gridW = cellW * layout.cols;
    return {
      left: originX + gridW - (col + 1) * cellW,
      top: originY + row * cellH,
      width: cellW,
      height: cellH,
    };
  }
  const col = i % layout.cols;
  const row = Math.floor(i / layout.cols);
  return {
    left: originX + col * cellW,
    top: originY + row * cellH,
    width: cellW,
    height: cellH,
  };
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
