import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveLanguagePair } from '../src/lib/prompts.js';
import {
  pickMangaSurfaces,
  parseMangaRegions,
  expandBox,
  bubbleStyle,
  sampleBubble,
  fitMangaInk,
  prepareMangaRegion,
  layoutMangaPatch,
  mergeMangaRegions,
  mangaGlyphBox,
  fnv1a32,
  classifyMangaResult,
  mangaCacheSuffix,
  runMangaTranslation,
} from '../src/lib/manga.js';

function page(id, overrides = {}) {
  const width = overrides.width ?? 400;
  const height = overrides.height ?? 500;
  return {
    id,
    width,
    height,
    visibleWidth: overrides.visibleWidth ?? width,
    visibleHeight: overrides.visibleHeight ?? height,
    left: overrides.left ?? 0,
    top: overrides.top ?? 0,
    right: overrides.right ?? (overrides.left ?? 0) + width,
    bottom: overrides.bottom ?? (overrides.top ?? 0) + height,
  };
}

const DIALOGUE = {
  type: 'dialogue',
  text: 'こんにちは',
  translation: '你好',
  x: 0.5,
  y: 0.5,
  w: 0.2,
  h: 0.2,
};

test('pickMangaSurfaces 丢掉小图、露出来太少的图，重叠时留可见面积更大的', () => {
  const tiny = page('tiny', { width: 100, height: 100 });
  const hidden = page('hidden', { width: 400, height: 500, visibleWidth: 100, visibleHeight: 100 });
  const front = page('front');
  const behind = page('behind', { visibleWidth: 400, visibleHeight: 300 });
  const beside = page('beside', { left: 900, right: 1300 });
  assert.deepEqual(pickMangaSurfaces([tiny, hidden, behind, front, beside]), ['front', 'beside']);
});

test('parseMangaRegions 读代码围栏，丢掉拟声词、缺译文和画面外的框，并扩 2%', () => {
  const raw = '```json\n[{"type":"dialogue","text":"こんにちは","translation":"你好","x":0.5,"y":0.5,"w":0.2,"h":0.2},{"type":"sfx","text":"ドン","translation":"咚","x":0.1,"y":0.1,"w":0.2,"h":0.2},{"type":"narration","text":"旁白","translation":"","x":0.1,"y":0.1,"w":0.2,"h":0.2},{"type":"dialogue","text":"外","translation":"外","x":1.2,"y":0.2,"w":0.3,"h":0.2}]\n```';
  const parsed = parseMangaRegions(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.regions.length, 1);
  assert.equal(parsed.regions[0].translation, '你好');
  assert.ok(Math.abs(parsed.regions[0].x - expandBox(DIALOGUE).x) < 1e-9);
  assert.equal(parseMangaRegions('不是 JSON').ok, false);
  assert.equal(parseMangaRegions('{"type":"dialogue"}').ok, false);
});

test('expandBox 在画面边缘会被裁住', () => {
  const box = expandBox({ x: 0, y: 0, w: 0.2, h: 0.2 });
  assert.equal(box.x, 0);
  assert.equal(box.y, 0);
  assert.ok(box.w > 0.2 && box.w < 0.21);
});

test('bubbleStyle 按亮度选字色，sampleBubble 取到白底', () => {
  assert.equal(bubbleStyle([{ r: 250, g: 250, b: 250 }]).color, '#1a1a1a');
  assert.equal(bubbleStyle([{ r: 10, g: 10, b: 10 }]).color, '#ffffff');
  const data = new Uint8ClampedArray(20 * 20 * 4);
  data.fill(255);
  const style = sampleBubble({ data, width: 20, height: 20 }, { x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  assert.equal(style.background, '#ffffff');
  assert.equal(style.color, '#1a1a1a');
});

function solidImage(width, height, r, g, b) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return {
    data,
    width,
    height,
    set(x, y, pr, pg, pb) {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const index = (y * width + x) * 4;
      data[index] = pr;
      data[index + 1] = pg;
      data[index + 2] = pb;
    },
  };
}

test('sampleBubble 不把速度线的紫色当成纸色', () => {
  const image = solidImage(40, 40, 220, 180, 240);
  for (let y = 10; y < 30; y += 1) {
    for (let x = 10; x < 30; x += 1) image.set(x, y, 255, 255, 255);
  }
  const style = sampleBubble(image, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(style.background, '#ffffff');
  assert.equal(style.color, '#1a1a1a');
});

test('fitMangaInk 只框住气泡里的字，不带上速度线和黑边', () => {
  const image = solidImage(100, 120, 252, 250, 248);
  for (let y = 0; y < 120; y += 1) {
    image.set(2, y, 0, 0, 0);
    image.set(5, y, 0, 0, 0);
  }
  for (let y = 14; y <= 106; y += 1) {
    image.set(18, y, 0, 0, 0);
    image.set(19, y, 0, 0, 0);
    image.set(81, y, 0, 0, 0);
    image.set(82, y, 0, 0, 0);
  }
  for (let x = 18; x <= 82; x += 1) {
    image.set(x, 14, 0, 0, 0);
    image.set(x, 15, 0, 0, 0);
    image.set(x, 105, 0, 0, 0);
    image.set(x, 106, 0, 0, 0);
  }
  for (let y = 34; y <= 82; y += 1) {
    for (let x = 34; x <= 44; x += 1) image.set(x, y, 20, 20, 20);
    for (let x = 52; x <= 64; x += 1) image.set(x, y, 20, 20, 20);
  }
  const fitted = fitMangaInk(image, { x: 0, y: 0, w: 1, h: 1 });
  assert.ok(fitted, '应该找到气泡里的字');
  assert.equal(fitted.background, '#fcfaf8');
  assert.ok(fitted.x > 0.2, `左边不该含速度线 ${fitted.x}`);
  assert.ok(fitted.x + fitted.w < 0.85, `右边不该含气泡外 ${fitted.x + fitted.w}`);
  assert.ok(fitted.w > 0.4 && fitted.w < 0.72, `应该用上气泡内部的宽度 ${fitted.w}`);
  assert.ok(fitted.h > 0.45 && fitted.h < 0.85, `应该用上气泡内部的高度 ${fitted.h}`);
  assert.ok(fitted.x < 0.36 && fitted.x + fitted.w > 0.6, `没盖住文字 ${fitted.x},${fitted.w}`);
  const region = prepareMangaRegion(image, {
    type: 'dialogue',
    text: 'あ',
    translation: '啊',
    x: 0,
    y: 0,
    w: 1,
    h: 1,
  });
  assert.equal(region.tight, true);
  assert.ok(region.w > 0.4 && region.w < 0.72);
});

test('layoutMangaPatch 竖排按气泡分列并居中，不铺出文字框', () => {
  const patch = layoutMangaPatch({ width: 220, height: 280, text: '这个世界上没有任何人能阻止我' });
  assert.equal(patch.vertical, true);
  assert.ok(patch.width > 80 && patch.width <= 220, `列宽不像气泡里的字：${patch.width}`);
  assert.ok(patch.height <= 280);
  assert.ok(patch.offsetX >= 0 && patch.offsetX + patch.width <= 220.1);
  assert.ok(patch.offsetY >= 0 && patch.offsetY + patch.height <= 280.1);
  assert.ok(Math.abs(patch.offsetX - (220 - patch.width) / 2) < 1);
});

test('layoutMangaPatch 松散大框不铺满，收紧后的文字框整块盖住', () => {
  const loose = layoutMangaPatch({ width: 500, height: 800, text: '让我一次就好请' });
  assert.ok(loose.width < 320, `松散框仍然铺太宽 ${loose.width}`);
  assert.ok(loose.height < 500, `松散框仍然铺太高 ${loose.height}`);
  assert.ok(loose.offsetX > 40);
  const tight = layoutMangaPatch({ width: 120, height: 180, text: '你好世界今天', tight: true });
  assert.equal(tight.offsetX, 0);
  assert.equal(tight.offsetY, 0);
  assert.equal(tight.width, 120);
  assert.equal(tight.height, 180);
  assert.equal(tight.vertical, true);
  const first = mangaGlyphBox(tight, 0);
  const nextColumn = mangaGlyphBox(tight, tight.rows);
  assert.ok(Math.abs(first.left + first.width - tight.width) < 0.01);
  assert.equal(first.top, 0);
  assert.ok(nextColumn.left < first.left);
  assert.ok(Math.abs(tight.cellW - tight.cellH) < 0.01);
  assert.ok(tight.font < tight.cellW);
  const below = mangaGlyphBox(tight, 1);
  assert.ok(below.top >= first.top + first.height - 0.5);
});

test('layoutMangaPatch 长句按方格分列，相邻的字不重叠', () => {
  const patch = layoutMangaPatch({
    width: 160,
    height: 280,
    text: '成绩中上没有女朋友平本以及会过着平凡日子',
    tight: true,
  });
  assert.equal(patch.vertical, true);
  assert.ok(patch.cols >= 2, `长句应该分列 ${patch.cols}`);
  assert.ok(Math.abs(patch.cellW - patch.cellH) < 0.01);
  assert.ok(patch.font <= patch.cellW * 0.86 && patch.font >= patch.cellW * 0.7);
  const first = mangaGlyphBox(patch, 0);
  const second = mangaGlyphBox(patch, 1);
  assert.ok(second.top >= first.top + first.height - 0.5);
  assert.ok(first.left >= -0.5 && first.left + first.width <= patch.width + 0.5);
});

test('mergeMangaRegions 把叠在同一气泡上的框合成一块', () => {
  const merged = mergeMangaRegions([
    { type: 'dialogue', text: '右', translation: '右列', x: 0.4, y: 0.2, w: 0.4, h: 0.5, tight: true, background: '#ffffff', color: '#1a1a1a' },
    { type: 'dialogue', text: '左', translation: '左列', x: 0.42, y: 0.22, w: 0.36, h: 0.46, tight: true, background: '#ffffff', color: '#1a1a1a' },
    { type: 'narration', text: '旁白', translation: '旁白', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  ]);
  assert.equal(merged.length, 2);
  const dialogue = merged.find((region) => region.type === 'dialogue');
  assert.equal(dialogue.translation, '右列左列');
  assert.ok(dialogue.w > 0.3);
});

test('layoutMangaPatch 窄字列用更大的字，扁框横排且不超出原框', () => {
  const column = layoutMangaPatch({ width: 36, height: 220, text: '平川同学' });
  assert.equal(column.vertical, true);
  assert.ok(column.width <= 36);
  assert.ok(column.font > 24 && column.font < column.cellW);
  const line = layoutMangaPatch({ width: 280, height: 36, text: '原作说明' });
  assert.equal(line.vertical, false);
  assert.ok(line.height <= 36);
  assert.ok(line.width <= 280);
});

test('fnv1a32 符合公开测试向量', () => {
  const bytes = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0));
  assert.equal(fnv1a32(new Uint8Array()), '811c9dc5');
  assert.equal(fnv1a32(bytes('a')), 'e40c292c');
  assert.equal(fnv1a32(bytes('foobar')), 'bf9cf968');
});

test('classifyMangaResult 把拒绝、不支持看图、detail 和截断分开', () => {
  assert.equal(classifyMangaResult({ finishReason: 'content_filter' }).action, 'refused');
  assert.equal(classifyMangaResult({ refusal: 'blocked image' }).code, 'CONTENT_REFUSED');
  assert.equal(
    classifyMangaResult({ httpStatus: 400, bodyText: 'Content Exists Risk' }).action,
    'refused',
  );
  assert.equal(
    classifyMangaResult({ httpStatus: 400, bodyText: 'image_url is not supported' }).action,
    'unsupported',
  );
  assert.equal(
    classifyMangaResult({ httpStatus: 400, bodyText: 'unknown parameter detail' }).action,
    'retry-without-detail',
  );
  assert.equal(classifyMangaResult({ finishReason: 'length' }).action, 'truncated');
  assert.equal(classifyMangaResult({ httpStatus: 500, bodyText: 'bad gateway' }).action, 'error');
});

test('mangaCacheSuffix 与空文本下的语言解析一致', () => {
  for (const settings of [
    { sourceLang: 'auto', targetLang: 'zh' },
    { sourceLang: 'auto', targetLang: 'auto' },
    { sourceLang: 'ja', targetLang: 'zh' },
    { sourceLang: 'zh', targetLang: 'zh' },
    { sourceLang: 'en', targetLang: 'en' },
  ]) {
    const pair = resolveLanguagePair(settings, '');
    assert.equal(mangaCacheSuffix(settings), `${settings.sourceLang}>${pair.resolvedTarget}`);
  }
});

function validContent() {
  return JSON.stringify([
    DIALOGUE,
    { type: 'sfx', text: 'ドン', translation: '咚', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  ]);
}

test('runMangaTranslation 一次成功时丢掉拟声词', async () => {
  const calls = [];
  const result = await runMangaTranslation({
    dataUrl: 'data:image/jpeg;base64,abc',
    complete: async (opts) => {
      calls.push(opts);
      return { finishReason: 'stop', content: validContent(), usage: { total: 3 } };
    },
  });
  assert.equal(result.action, 'ok');
  assert.equal(result.regions.length, 1);
  assert.equal(result.regions[0].type, 'dialogue');
  assert.equal(result.requestCount, 1);
  assert.equal(calls.length, 1);
});

test('runMangaTranslation 截断后只用 8192 再试一次', async () => {
  const tokens = [];
  const result = await runMangaTranslation({
    complete: async (opts) => {
      tokens.push(opts.maxTokens);
      if (tokens.length === 1) return { finishReason: 'length', content: '' };
      return { finishReason: 'stop', content: validContent() };
    },
  });
  assert.deepEqual(tokens, [4096, 8192]);
  assert.equal(result.action, 'ok');
  const again = await runMangaTranslation({
    complete: async () => ({ finishReason: 'length', content: '' }),
  });
  assert.equal(again.action, 'truncated');
  assert.equal(again.requestCount, 2);
});

test('runMangaTranslation JSON 失败只追加一次更严的请求', async () => {
  const flags = [];
  const result = await runMangaTranslation({
    complete: async (opts) => {
      flags.push(opts.strict);
      if (!opts.strict) return { finishReason: 'stop', content: '看不懂' };
      return { finishReason: 'stop', content: validContent() };
    },
  });
  assert.deepEqual(flags, [false, true]);
  assert.equal(result.action, 'ok');
  const failed = await runMangaTranslation({
    complete: async () => ({ finishReason: 'stop', content: '还是不行' }),
  });
  assert.equal(failed.action, 'parse');
  assert.equal(failed.requestCount, 2);
  assert.equal(failed.message, '这一页没有识别成功');
});

test('runMangaTranslation 审核拒绝和不支持看图都不再重试', async () => {
  let calls = 0;
  const refused = await runMangaTranslation({
    complete: async () => {
      calls += 1;
      return { finishReason: 'content_filter', refusal: 'blocked', content: '' };
    },
  });
  assert.equal(calls, 1);
  assert.equal(refused.action, 'refused');
  assert.equal(refused.message, '这一页被模型服务商拒绝了，已跳过');

  calls = 0;
  const unsupported = await runMangaTranslation({
    complete: async () => {
      calls += 1;
      const err = new Error('image_url is not supported');
      err.code = 'HTTP_400';
      err.details = 'image_url is not supported by this model';
      throw err;
    },
  });
  assert.equal(calls, 1);
  assert.equal(unsupported.code, 'VISION_UNSUPPORTED');
});

test('runMangaTranslation 只有 detail 不被接受时才去掉它重试一次', async () => {
  const details = [];
  const result = await runMangaTranslation({
    complete: async (opts) => {
      details.push(opts.detail);
      if (opts.detail) {
        const err = new Error('unknown parameter detail');
        err.code = 'HTTP_400';
        err.details = 'unknown parameter detail';
        throw err;
      }
      return { finishReason: 'stop', content: validContent() };
    },
  });
  assert.deepEqual(details, ['high', undefined]);
  assert.equal(result.action, 'ok');
  assert.equal(result.requestCount, 2);
});
