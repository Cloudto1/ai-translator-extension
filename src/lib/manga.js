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

/**
 * 取文字框内侧 1 像素那一圈的中位色。样本少于 8 个时改取中心 3×3。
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
  const left = x0 + 1;
  const right = x1 - 2;
  const top = y0 + 1;
  const bottom = y1 - 2;
  if (right >= left && bottom >= top && left < width && top < height) {
    for (let x = left; x <= right; x += 1) {
      samples.push(pixelAt(image, x, top));
      if (bottom !== top) samples.push(pixelAt(image, x, bottom));
    }
    for (let y = top + 1; y <= bottom - 1; y += 1) {
      samples.push(pixelAt(image, left, y));
      if (right !== left) samples.push(pixelAt(image, right, y));
    }
  }
  if (samples.length < 8) {
    samples.length = 0;
    const cx = Math.min(width - 1, Math.max(0, Math.floor((x0 + x1) / 2)));
    const cy = Math.min(height - 1, Math.max(0, Math.floor((y0 + y1) / 2)));
    for (let y = cy - 1; y <= cy + 1; y += 1) {
      for (let x = cx - 1; x <= cx + 1; x += 1) {
        if (x >= 0 && y >= 0 && x < width && y < height) samples.push(pixelAt(image, x, y));
      }
    }
  }
  return bubbleStyle(samples);
}

/**
 * 译文色块只包住字。竖排靠文字框右侧排成字列，横排在框内居中。
 * width / height 是模型给出的文字框在屏幕上的像素尺寸。
 */
export function layoutMangaPatch({ width, height, text }) {
  const boxW = Math.max(1, Number(width) || 1);
  const boxH = Math.max(1, Number(height) || 1);
  const chars = Math.max(1, [...String(text || '').replace(/\s+/g, '')].length);
  const vertical = boxH >= boxW * 0.85;
  if (vertical) {
    const columnLike = boxW <= boxH * 0.45;
    let cols = 1;
    if (!columnLike && chars > Math.floor(boxH / 18)) {
      cols = Math.min(3, Math.ceil(chars / Math.max(1, Math.floor(boxH / 18))));
    }
    const rows = Math.ceil(chars / cols);
    const font = Math.max(13, Math.min(32, boxH / rows, boxW / cols));
    const patchW = Math.min(boxW, Math.ceil(font * cols + 2));
    return {
      vertical: true,
      offsetX: boxW - patchW,
      offsetY: 0,
      width: patchW,
      height: boxH,
      font,
    };
  }
  const font = Math.max(12, Math.min(22, boxH * 0.72, boxW / Math.min(chars, 16)));
  const perLine = Math.max(1, Math.floor((boxW - 2) / font));
  const lines = Math.ceil(chars / perLine);
  const patchW = Math.min(boxW, Math.ceil(font * Math.min(chars, perLine) + 4));
  const patchH = Math.min(boxH, Math.ceil(font * lines * 1.15 + 2));
  return {
    vertical: false,
    offsetX: (boxW - patchW) / 2,
    offsetY: (boxH - patchH) / 2,
    width: patchW,
    height: patchH,
    font,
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
