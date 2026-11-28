/**
 * 提示词构造与目标语言推断。纯函数，便于单元测试。
 */

import { LANGUAGE_NAMES } from './config.js';

/** 统计文本语言倾向，用于 auto 模式判断。 */
export function detectLanguage(text) {
  const sample = String(text || '').slice(0, 4000);
  const cjk = (sample.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const kana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (sample.match(/[\uac00-\ud7af]/g) || []).length;
  const latin = (sample.match(/[A-Za-z]/g) || []).length;
  if (kana > 2) return 'ja';
  if (hangul > 2) return 'ko';
  if (cjk >= 2 && cjk * 2 >= latin) return 'zh';
  if (latin >= 2) return 'en';
  return 'unknown';
}

/**
 * 解析目标语言。auto 表示「中英互译」：中文内容翻成英文，非中文内容翻成中文。
 */
export function resolveTargetLang(targetLang, sampleText) {
  if (targetLang && targetLang !== 'auto' && LANGUAGE_NAMES[targetLang]) return targetLang;
  const detected = detectLanguage(sampleText);
  if (detected === 'zh') return 'en';
  // 页面是英文/日文/韩文/未知时，统一翻译为中文，符合中文用户习惯
  return 'zh';
}

export function langName(code) {
  return LANGUAGE_NAMES[code] || code || 'English';
}

/** 生成「源语言 -> 目标语言」的提示句。 */
export function languageHint(sourceLang, targetLang) {
  const target = langName(targetLang);
  if (!sourceLang || sourceLang === 'auto') {
    return `Detect the source language automatically, then translate into ${target}.`;
  }
  return `The text is in ${langName(sourceLang)}. Translate it into ${target}.`;
}

/**
 * 解析实际生效的语言对。
 * - 源语言为 auto 时交给模型识别；
 * - 目标语言为 auto 时按中 ⇄ 英 互译推断；
 * - 源语言与目标语言被设置成同一种语言时自动反向翻译，避免出现「中文译成中文」。
 */
export function resolveLanguagePair(settings, sampleText) {
  const configuredSource = settings?.sourceLang && settings.sourceLang !== 'auto' ? settings.sourceLang : 'auto';
  const configuredTarget = settings?.targetLang || 'auto';

  let target = configuredTarget;
  let swapped = false;
  if (configuredSource !== 'auto' && configuredSource === configuredTarget) {
    target = configuredSource === 'en' ? 'zh' : 'en';
    swapped = true;
  }

  return {
    sourceLang: configuredSource,
    targetLang: target,
    resolvedSource: configuredSource === 'auto' ? detectLanguage(sampleText) : configuredSource,
    resolvedTarget: resolveTargetLang(target, sampleText),
    swapped,
  };
}

/**
 * 划词/单条文本翻译。
 * @param {boolean} strong 用于「模型把整句当专有名词原样返回」时的重试，措辞更强硬
 */
export function buildTranslateMessages(text, targetLang, { strong = false, sourceLang = 'auto' } = {}) {
  const target = langName(targetLang);
  const rules = [
    `You are a professional translator. ${languageHint(sourceLang, targetLang)}`,
    'Rules:',
    '1. Output ONLY the translation, no explanations, notes, quotes or markdown fences.',
    '2. Keep the original meaning, tone and formatting (line breaks, list markers).',
    '3. Never translate code, URLs, emails, file paths, numbers, IDs, brand names, or placeholders such as {name} and %s.',
    `4. If the text is already in ${target}, return it unchanged.`,
    '5. Preserve the original punctuation style as much as possible.',
  ];
  if (strong) {
    rules.push(
      `6. A previous attempt returned the text unchanged, which is wrong. You MUST translate it into ${target} now.`,
      '7. Translate every translatable word, including labels, headings, legal notices such as copyright lines, and generic nouns.',
      '8. Only keep personal names, company names and product names in their original form.',
    );
  }
  return [
    { role: 'system', content: rules.join('\n') },
    { role: 'user', content: String(text) },
  ];
}

/** 批量翻译（全页面），要求返回 JSON 数组，保证顺序与数量一致。 */
export function buildBatchTranslateMessages(texts, targetLang, { sourceLang = 'auto' } = {}) {
  const target = langName(targetLang);
  const n = texts.length;
  const items = texts.map((t, i) => `[${i}] ${t}`).join('\n');
  return [
    {
      role: 'system',
      content: [
        `You are a professional translation engine. ${languageHint(sourceLang, targetLang)}`,
        'Rules:',
        `1. Output ONLY a JSON array of ${n} strings, for example ["translation of item 0","translation of item 1"].`,
        `2. The array MUST contain exactly ${n} items, in the same order as the input.`,
        '3. Do not merge or split items. Do not add explanations, notes or markdown fences.',
        '4. Keep code, URLs, emails, numbers, IDs and brand names unchanged.',
        `5. If an item is already in ${target}, output it unchanged.`,
        '6. Escape newlines inside a string as \\n, and escape double quotes as \\".',
      ].join('\n'),
    },
    { role: 'user', content: `Items:\n${items}\n\nReturn the JSON array now.` },
  ];
}

/**
 * 漫画页看图。dataUrl 由调用方填入，detail 为空时不传该字段。
 */
/** 文字框已经由本地模型找好、画上红框和号码。模型只按号读字、翻译、分类，不用估坐标。 */
function numberedMangaRules(target, count, sourceLang, targetLang) {
  return [
    `You read one manga page image and translate its dialogue and narration into ${target}.`,
    languageHint(sourceLang, targetLang),
    `The page has ${count} red boxes, each labelled with a red number tag. Each box marks one block of text. The red boxes and tags are not part of the artwork; ignore them when reading.`,
    'Return ONLY a JSON array, one item per numbered box, in number order. Do not describe the artwork.',
    'Each item is {"id":1,"type":"dialogue"|"narration"|"sfx"|"skip","text":"original text in that box","translation":"translated","note":""}.',
    'Read every column or line inside the box, including the last one. Ignore the small furigana (ruby) beside the main text.',
    'Several boxes can belong to one sentence spread over balloons. Translate each box on its own part so that, read in number order, the translations form the whole sentence. Use the whole page as context.',
    'dialogue is text in a speech balloon. narration is a caption box or plain text on the artwork, such as asides and name labels. sfx is sound-effect lettering drawn on the artwork.',
    `For sfx, translation is a short natural ${target} onomatopoeia (a few characters) and note is one short sentence in ${target} explaining the sound.`,
    'Use type "skip" with empty text for a box that holds no readable words: drawn faces or eyes, symbols, hearts, scribbles, a series title logo, page number, watermark, credits or advertisement.',
    'Check each number tag carefully against the box position list in the user message, so that every translation goes to the box that really holds that text.',
    'If clear dialogue or narration has no red box at all, add it with "id":0 and its position as fractions of the image: "x","y","w","h" (origin top-left).',
  ];
}

export function buildMangaMessages({ dataUrl, boxes = null, targetLang, sourceLang = 'auto', strict = false, detail = 'high' } = {}) {
  const target = langName(targetLang);
  const image = { url: String(dataUrl || '') };
  if (detail) image.detail = detail;
  const rules = boxes?.length ? numberedMangaRules(target, boxes.length, sourceLang, targetLang) : [
    `You read one manga page image and translate its dialogue and narration into ${target}.`,
    languageHint(sourceLang, targetLang),
    'Return ONLY a JSON array. Do not describe the artwork.',
    'Each item is {"type":"dialogue"|"narration"|"sfx","text":"original","translation":"translated","note":"","x":0,"y":0,"w":0,"h":0}. note is only used by sfx items.',
    'x, y, w and h are fractions of the image width and height, origin at the top-left.',
    'Bound only the original glyphs inside the balloon, including the small ruby (furigana) beside them. Leave the balloon outline and the artwork outside the box.',
    'Return one item per balloon. Vertical dialogue is usually two or three columns read right to left; w is the width of those columns together, h is their height.',
    'Every speech balloon is dialogue, even when it holds only one character, an ellipsis, a stutter, or a name. Its box must cover every vertical column in that balloon, rightmost to leftmost, plus the furigana beside them. Do not return only the right-hand columns, and do not skip the rest of the sentence.',
    'A name label or short caption in ordinary type on the artwork, such as a classmate\'s name under a character, is narration. Translate it. Do not skip it as decoration.',
    'dialogue is a speech bubble. narration is a caption box or plain text written on the artwork, such as asides, credits and name labels. sfx is only sound-effect lettering drawn on the artwork outside balloons, such as ドカン！ or シーン… Words inside a balloon are dialogue, never sfx.',
    `Translate dialogue and narration. For sfx, translation is a short natural ${target} onomatopoeia or expression of the same feeling (a few characters, keep the punctuation), and note is one short sentence in ${target} explaining the sound or the Japanese cultural background. Return at most 8 sfx, only the clear and important ones. Never use sfx for the series title logo or other decorative lettering.`,
    'Skip UI chrome, page numbers and watermarks.',
    'Skip the series title logo, anything printed on a book cover shown inside the page, advertisements, release dates, volume numbers, purchase buttons and big decorative lettering on the artwork.',
    'One balloon or caption box must be exactly one item. Do not split one balloon into several boxes.',
    'If the page has no dialogue or narration, return [].',
  ];
  if (strict) rules.push('Your previous reply was not a JSON array. Reply with ONLY the JSON array.');
  const pct = (v) => Math.round(v * 100);
  const ask = boxes?.length
    ? [
      `Translate the text in boxes 1 to ${boxes.length}.`,
      'Box positions in percent of the image (left, top, right, bottom):',
      ...boxes.map((box, i) => `${i + 1}: ${pct(box.x0)}, ${pct(box.y0)}, ${pct(box.x1)}, ${pct(box.y1)}`),
    ].join('\n')
    : 'Translate this manga page.';
  return [
    { role: 'system', content: rules.join('\n') },
    {
      role: 'user',
      content: [
        { type: 'text', text: strict ? 'Reply with ONLY the JSON array.' : ask },
        { type: 'image_url', image_url: image },
      ],
    },
  ];
}

/** 网页总结 */
export function buildSummaryMessages({ title, url, text, targetLang, length = 'medium' }) {
  const target = langName(targetLang);
  const detail = {
    short: '3-4 bullet points in about 120 words',
    medium: 'a one-sentence summary, then 4-6 bullet points, in about 300 words',
    detailed: 'a one-sentence summary, then 6-10 bullet points grouped under 2-3 sub-headings, in about 600 words',
  }[length] || 'a one-sentence summary, then 4-6 bullet points, in about 300 words';

  return [
    {
      role: 'system',
      content: [
        `You are an expert reader that writes accurate, well-structured summaries of web pages in ${target}.`,
        'Rules:',
        '1. Base your summary ONLY on the provided content. Never invent facts, numbers or names.',
        '2. If the content is too short or meaningless, say so honestly in one sentence.',
        '3. Use plain text with a short heading line and "- " bullet points. Do not use markdown tables or code fences.',
        '4. Do not repeat the page title as a heading; write a real summary.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `Page title: ${title || '(unknown)'}`,
        `Page URL: ${url || '(unknown)'}`,
        '',
        'Page content:',
        '-----',
        String(text || '').slice(0, 60000),
        '-----',
        '',
        `Write the summary in ${target}: ${detail}.`,
      ].join('\n'),
    },
  ];
}
