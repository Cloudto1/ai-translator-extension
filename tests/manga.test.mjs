import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveLanguagePair } from '../src/lib/prompts.js';
import {
  pickMangaSurfaces,
  parseMangaRegions,
  expandBox,
  bubbleStyle,
  sampleBubble,
  layoutMangaPatch,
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

test('layoutMangaPatch 竖排只占字列，宽气泡右侧留白', () => {
  const patch = layoutMangaPatch({ width: 420, height: 640, text: '请让我做一次就好' });
  assert.equal(patch.vertical, true);
  assert.ok(patch.width < 80, `色块太宽 ${patch.width}`);
  assert.ok(patch.offsetX > 300, `竖排应靠右，offsetX=${patch.offsetX}`);
  assert.equal(patch.height, 640);
});

test('layoutMangaPatch 窄字列铺满该列，扁框横排且不超出原框', () => {
  const column = layoutMangaPatch({ width: 36, height: 220, text: '平川同学' });
  assert.equal(column.vertical, true);
  assert.ok(column.width <= 36);
  assert.ok(column.offsetX < 8);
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
