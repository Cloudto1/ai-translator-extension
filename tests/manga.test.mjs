import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveLanguagePair } from '../src/lib/prompts.js';
import {
  pickMangaSurfaces,
  parseMangaRegions,
  expandBox,
  pixelRect,
  findMangaBubble,
  planMangaPage,
  mangaUnits,
  defaultMangaMeasure,
  layoutMangaText,
  mergeMangaRegions,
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
    fill(x0, y0, x1, y1, pr, pg, pb) {
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) this.set(x, y, pr, pg, pb);
      }
    },
  };
}

function lumOf(data, width, x, y) {
  const i = (y * width + x) * 4;
  return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

/** 灰网点底、左边有速度线，中间一只黑边白气泡，里面两列字和一列振假名。 */
function bubblePage() {
  const image = solidImage(160, 200, 120, 120, 120);
  for (let y = 0; y < 200; y += 1) {
    image.set(6, y, 10, 10, 10);
    image.set(12, y, 10, 10, 10);
  }
  image.fill(30, 20, 130, 180, 0, 0, 0);
  image.fill(32, 22, 128, 178, 255, 255, 255);
  image.fill(64, 50, 67, 150, 205, 205, 205);
  image.fill(70, 50, 80, 150, 15, 15, 15);
  image.fill(90, 50, 100, 150, 15, 15, 15);
  image.fill(104, 60, 107, 72, 15, 15, 15);
  return image;
}

const BUBBLE_BOX = { x: 68 / 160, y: 48 / 200, w: 34 / 160, h: 104 / 200 };

test('findMangaBubble 找到包住文字的气泡，速度线和灰底不算', () => {
  const image = bubblePage();
  const bubble = findMangaBubble(image, pixelRect(image, BUBBLE_BOX));
  assert.ok(bubble, '应该找到气泡');
  assert.equal(bubble.x0, 32);
  assert.equal(bubble.x1, 128);
  assert.equal(bubble.y0, 22);
  assert.equal(bubble.y1, 178);
  assert.deepEqual(bubble.paper, { r: 255, g: 255, b: 255 });
  const at = (x, y) => bubble.interior[(y - bubble.y0) * bubble.w + (x - bubble.x0)];
  assert.equal(at(75, 100), 1, '字在气泡内部');
  assert.equal(bubble.comp[(100 - bubble.y0) * bubble.w + (75 - bubble.x0)], 0, '字不是纸');
});

test('findMangaBubble 画面上的字没有气泡', () => {
  const image = solidImage(160, 200, 255, 255, 255);
  image.fill(70, 50, 80, 150, 15, 15, 15);
  assert.equal(findMangaBubble(image, pixelRect(image, BUBBLE_BOX)), null);
});

test('planMangaPage 擦掉气泡里的字和振假名，黑边和速度线不动，译文横排在气泡里', () => {
  const image = bubblePage();
  const plan = planMangaPage(image, [
    { type: 'dialogue', text: 'この世界で俺を止める者はいない', translation: '这个世界上没有任何人能阻止我！', ...BUBBLE_BOX },
  ]);
  assert.equal(plan.items.length, 1);
  const [item] = plan.items;
  assert.ok(lumOf(plan.data, 160, 75, 100) > 245, '原文字还在');
  assert.ok(lumOf(plan.data, 160, 105, 65) > 245, '振假名还在');
  assert.ok(lumOf(plan.data, 160, 65, 100) > 245, '字边的灰毛边还在');
  assert.ok(lumOf(plan.data, 160, 30, 100) < 20, '气泡黑边被擦了');
  assert.ok(lumOf(plan.data, 160, 6, 100) < 20, '速度线被擦了');
  assert.ok(lumOf(plan.data, 160, 20, 100) < 140, '气泡外的灰底被改了');
  assert.ok(item.rect.x0 >= 30 && item.rect.x1 <= 130, `贴片超出气泡 ${JSON.stringify(item.rect)}`);
  assert.equal(item.fill, '#141414');
  assert.ok(item.lines.length >= 2, '长句应该分行');
  assert.equal(item.lines.map((line) => line.text).join(''), '这个世界上没有任何人能阻止我！');
  for (const line of item.lines) {
    const half = (defaultMangaMeasure(line.text) * item.font) / 2;
    assert.ok(line.x - half >= 32 && line.x + half <= 128, `行超出气泡 ${line.text}`);
    assert.ok(line.y - item.font / 2 >= 22 && line.y + item.font / 2 <= 178);
    assert.ok(!/^[，。！？、…]/.test(line.text), `标点出现在行首 ${line.text}`);
  }
  for (let i = 1; i < item.lines.length; i += 1) {
    assert.ok(item.lines[i].y - item.lines[i - 1].y >= item.font, '行与行叠在一起');
  }
});

test('planMangaPage 同一只气泡里的两个框合成一块，从右往左读', () => {
  const image = bubblePage();
  const plan = planMangaPage(image, [
    { type: 'dialogue', text: '左', translation: '后半句', x: 68 / 160, y: 48 / 200, w: 14 / 160, h: 104 / 200 },
    { type: 'dialogue', text: '右', translation: '前半句', x: 88 / 160, y: 48 / 200, w: 14 / 160, h: 104 / 200 },
  ]);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].translation, '前半句后半句');
});

test('planMangaPage 画面上的字用四周的画补平，不铺白块，译文带反色描边', () => {
  const image = solidImage(200, 200, 0, 0, 0);
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x < 200; x += 1) image.set(x, y, 30 + Math.round(x / 3), 30 + Math.round(x / 3), 40 + Math.round(x / 3));
  }
  image.fill(90, 60, 110, 140, 255, 255, 255);
  const plan = planMangaPage(image, [
    { type: 'narration', text: '地上波で', translation: '地上波', x: 0.44, y: 0.29, w: 0.12, h: 0.42 },
  ]);
  assert.equal(plan.items.length, 1);
  const center = lumOf(plan.data, 200, 100, 100);
  assert.ok(center > 40 && center < 110, `补出来的不像四周的画 ${center}`);
  assert.equal(plan.items[0].fill, '#ffffff');
  assert.equal(plan.items[0].stroke, '#111111');
});

test('mangaUnits 收尾标点跟前字，开头标点跟后字，英文数字不拆', () => {
  assert.deepEqual(mangaUnits('「你好」，OK 123！'), ['「你', '好」，', 'OK ', '123！']);
  assert.deepEqual(mangaUnits('……啊'), ['……', '啊']);
});

test('layoutMangaText 按椭圆每行的宽度断行，上下行更短，都居中', () => {
  const cx = 100;
  const cy = 100;
  const rx = 80;
  const ry = 90;
  const area = {
    top: cy - ry,
    bottom: cy + ry,
    cy,
    wide: { L: cx - rx, R: cx + rx },
    span(y0, y1) {
      const edge = Math.max(Math.abs(y0 - cy), Math.abs(y1 - cy));
      if (edge >= ry) return null;
      const half = rx * Math.sqrt(1 - (edge / ry) ** 2);
      return { L: cx - half, R: cx + half };
    },
  };
  const text = '这个世界上没有任何人能够阻止我前进的脚步！';
  const layout = layoutMangaText({ area, text, minFont: 10, maxFont: 40 });
  assert.ok(layout.lines.length >= 3);
  assert.equal(layout.lines.map((line) => line.text).join(''), text);
  for (const line of layout.lines) {
    const span = area.span(line.y - layout.font / 2, line.y + layout.font / 2);
    const width = defaultMangaMeasure(line.text) * layout.font;
    assert.ok(span, '行落在气泡外');
    assert.ok(width <= span.R - span.L + 0.5, `行太宽 ${line.text}`);
    assert.ok(Math.abs(line.x - cx) < 0.5, '行没有居中');
  }
});

test('mergeMangaRegions 把叠在一起的框合成一块', () => {
  const merged = mergeMangaRegions([
    { type: 'dialogue', text: '右', translation: '右列', x: 0.4, y: 0.2, w: 0.4, h: 0.5 },
    { type: 'dialogue', text: '左', translation: '左列', x: 0.42, y: 0.22, w: 0.36, h: 0.46 },
    { type: 'narration', text: '旁白', translation: '旁白', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  ]);
  assert.equal(merged.length, 2);
  const dialogue = merged.find((region) => region.type === 'dialogue');
  assert.equal(dialogue.translation, '右列左列');
  assert.ok(dialogue.w > 0.3);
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
