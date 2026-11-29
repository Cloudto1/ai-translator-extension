import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveLanguagePair, buildMangaMessages } from '../src/lib/prompts.js';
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
  layoutMangaVertical,
  mergeMangaRegions,
  chooseSfxAnchor,
  claimBalloonSfx,
  fnv1a32,
  classifyMangaResult,
  mangaCacheSuffix,
  runMangaTranslation,
  planMangaRequests,
  inpaintCrop,
  applyInpaint,
  bytesToBase64,
  base64ToBytes,
} from '../src/lib/manga.js';

test('跟随调度：刚停下的页先等一会，停够了才发请求', () => {
  const pages = [{ key: 'p2', since: 1000 }];
  const early = planMangaRequests({ pages, inflight: [], now: 1200, settleMs: 500 });
  assert.deepEqual(early.start, []);
  assert.equal(early.wakeIn, 300);
  const late = planMangaRequests({ pages, inflight: [], now: 1500, settleMs: 500 });
  assert.deepEqual(late.start, ['p2']);
  assert.equal(late.wakeIn, null);
});

test('跟随调度：旧页的请求不挡新页，名额不够时先取消早已翻走的页', () => {
  const inflight = [
    { key: 'p1', startedAt: 100 },
    { key: 'p3', startedAt: 300 },
  ];
  const plan = planMangaRequests({
    pages: [{ key: 'p5', since: 0 }],
    inflight,
    now: 5000,
    settleMs: 500,
    maxInflight: 2,
  });
  assert.deepEqual(plan.start, ['p5']);
  assert.deepEqual(plan.abort, ['p1']);
});

test('跟随调度：名额没满时旧页继续跑完，结果留着翻回来用', () => {
  const plan = planMangaRequests({
    pages: [{ key: 'p2', since: 0 }],
    inflight: [{ key: 'p1', startedAt: 100 }],
    now: 5000,
    settleMs: 500,
    maxInflight: 2,
  });
  assert.deepEqual(plan.start, ['p2']);
  assert.deepEqual(plan.abort, []);
});

test('跟随调度：正在显示的页不被取消；已在请求或已有结果的页不重复发', () => {
  const plan = planMangaRequests({
    pages: [
      { key: 'a', since: 0 },
      { key: 'b', since: 0, cached: true },
      { key: 'c', since: 0 },
      { key: 'a', since: 0 },
    ],
    inflight: [{ key: 'a', startedAt: 1 }, { key: 'x', startedAt: 2 }],
    now: 5000,
    settleMs: 500,
    maxInflight: 2,
  });
  assert.deepEqual(plan.abort, ['x']);
  assert.deepEqual(plan.start, ['c']);
});

test('跟随调度：显示中的页都在请求、名额已满时，新页等下一轮', () => {
  const plan = planMangaRequests({
    pages: [{ key: 'a', since: 0 }, { key: 'b', since: 0 }, { key: 'c', since: 0 }],
    inflight: [{ key: 'a', startedAt: 1 }, { key: 'b', startedAt: 2 }],
    now: 5000,
    settleMs: 500,
    maxInflight: 2,
  });
  assert.deepEqual(plan.abort, []);
  assert.deepEqual(plan.start, []);
});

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

test('parseMangaRegions 原文没有字的框（画出来的表情、符号、光省略号）原样留着，不擦不画', () => {
  const boxes = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: n, x0: 0.1 * n, y0: 0.1, x1: 0.1 * n + 0.05, y1: 0.2 }));
  const raw = JSON.stringify([
    { id: 1, type: 'dialogue', text: 'o///o', translation: '脸红' },
    { id: 2, type: 'sfx', text: '0///0', translation: '脸红', note: '害羞' },
    { id: 3, type: 'dialogue', text: '……', translation: '……' },
    { id: 4, type: 'dialogue', text: '♡！？', translation: '♡！？' },
    { id: 5, type: 'dialogue', text: '12人……', translation: '12个人……' },
    { id: 6, type: 'dialogue', text: 'え', translation: '诶' },
    { id: 7, type: 'dialogue', text: 'OK', translation: '好的' },
  ]);
  const parsed = parseMangaRegions(raw, { boxes });
  assert.deepEqual(parsed.regions.map((r) => r.translation), ['12个人……', '诶', '好的']);
  assert.equal(parsed.sfx.length, 0);
});

test('parseMangaRegions 拟声词单独放进 sfx：带译文和解读，不扩框；没翻译的、缺字段的丢掉', () => {
  const raw = JSON.stringify([
    { type: 'dialogue', text: 'こんにちは', translation: '你好', x: 0.5, y: 0.5, w: 0.2, h: 0.2 },
    { type: 'sfx', text: 'ドカン！', translation: '轰！', note: '爆炸或重物撞击的巨响', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
    { type: 'sfx', text: 'シーン…', translation: 'シーン…', x: 0.4, y: 0.1, w: 0.2, h: 0.2 },
    { type: 'sfx', text: 'ガーン', translation: '', x: 0.4, y: 0.1, w: 0.2, h: 0.2 },
    { type: 'sfx', text: 'ズキュン', translation: '心动', x: 1.4, y: 0.1, w: 0.2, h: 0.2 },
    { type: 'sfx', text: 'ドキ', translation: '怦怦', x: 0.7, y: 0.7, w: 0.1, h: 0.1 },
  ]);
  const parsed = parseMangaRegions(raw);
  assert.equal(parsed.regions.length, 1);
  assert.equal(parsed.sfx.length, 2);
  assert.deepEqual(
    { text: parsed.sfx[0].text, translation: parsed.sfx[0].translation, note: parsed.sfx[0].note },
    { text: 'ドカン！', translation: '轰！', note: '爆炸或重物撞击的巨响' },
  );
  assert.ok(Math.abs(parsed.sfx[0].x - 0.1) < 1e-9 && Math.abs(parsed.sfx[0].w - 0.2) < 1e-9, 'sfx 的框不该被扩');
  assert.equal(parsed.sfx[1].note, '');
  const many = JSON.stringify(Array.from({ length: 12 }, (_, i) => ({
    type: 'sfx', text: `ド${i}`, translation: `咚${i}`, x: 0.1, y: 0.1, w: 0.1, h: 0.1,
  })));
  assert.equal(parseMangaRegions(many).sfx.length, 8);
});

test('buildMangaMessages 要求拟声词译成目标语言并给一句解读', () => {
  const system = buildMangaMessages({ dataUrl: 'data:image/jpeg;base64,abc', targetLang: 'zh' })[0].content;
  assert.match(system, /sfx/);
  assert.match(system, /note/);
  assert.match(system, /onomatopoeia/);
  assert.match(system, /every vertical column/i);
  assert.match(system, /name label/i);
});

test('parseMangaRegions 读代码围栏，丢掉缺译文和画面外的框，并扩 2%', () => {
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

/** 画一个像「田」字的细笔画方块字，笔画 3 像素 */
function glyphAt(image, x, y, size, v) {
  const s = 3;
  image.fill(x, y, x + size, y + s, v, v, v);
  image.fill(x, y + size - s, x + size, y + size, v, v, v);
  image.fill(x, y + Math.floor(size / 2) - 1, x + size, y + Math.floor(size / 2) + 2, v, v, v);
  image.fill(x, y, x + s, y + size, v, v, v);
  image.fill(x + size - s, y, x + size, y + size, v, v, v);
  image.fill(x + Math.floor(size / 2) - 1, y, x + Math.floor(size / 2) + 2, y + size, v, v, v);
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

test('findMangaBubble 框跨过气泡外沿、框里外面白底更多时，仍找到气泡', () => {
  const image = solidImage(400, 400, 255, 255, 255);
  image.fill(128, 98, 232, 262, 0, 0, 0);
  image.fill(130, 100, 230, 260, 255, 255, 255);
  image.fill(150, 130, 160, 230, 15, 15, 15);
  const rect = pixelRect(image, { x: 90 / 400, y: 120 / 400, w: 80 / 400, h: 120 / 400 });
  const bubble = findMangaBubble(image, rect);
  assert.ok(bubble, '外面的白底漏出去后应该改看气泡本身');
  assert.equal(bubble.x0, 130);
  assert.equal(bubble.x1, 230);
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
  // 原文框又高又窄 = 竖排，译文也竖排：从右往左一列一列，每列自上而下
  assert.equal(item.vertical, true);
  assert.ok(item.lines.length >= 2, '长句应该分列');
  assert.equal(item.lines.map((line) => line.text).join(''), '这个世界上没有任何人能阻止我！');
  for (const glyph of item.glyphs) {
    assert.ok(glyph.x - item.font / 2 >= 32 && glyph.x + item.font / 2 <= 128 + item.font * 0.5, `字超出气泡 ${glyph.ch}`);
    assert.ok(glyph.y - item.font / 2 >= 22 && glyph.y + item.font / 2 <= 178, `字超出气泡 ${glyph.ch}`);
  }
  for (const line of item.lines) {
    assert.ok(!/^[，。！？、…]/.test(line.text), `标点出现在列首 ${line.text}`);
  }
  for (let i = 1; i < item.lines.length; i += 1) {
    assert.ok(item.lines[i - 1].x - item.lines[i].x >= item.font, '列与列叠在一起（顺序应从右往左）');
  }
});

test('方框里的竖排各列从同一条顶线排起', () => {
  const wide = { L: 20, R: 160 };
  const area = {
    top: 10, bottom: 220, cx: 90, cy: 115, wide, flat: true, span: () => wide,
  };
  const layout = layoutMangaVertical({
    area,
    text: '这样啊在这个世界里被用眼光看待的是男人所以才会有点退缩吧',
    minFont: 12,
    maxFont: 22,
  });
  assert.ok(layout.vertical);
  assert.ok(layout.lines.length >= 2);
  const tops = layout.lines.map((line) => {
    const column = layout.glyphs.filter((glyph) => Math.abs(glyph.x - line.x) < 0.5 && !'，。、'.includes(glyph.ch));
    return Math.min(...column.map((glyph) => glyph.y));
  });
  assert.ok(Math.max(...tops) - Math.min(...tops) < 1.5, `列首高低不一 ${tops.join(',')}`);
});

test('layoutMangaVertical 竖排从右往左，省略号横躺，逗号靠右上，列首不是标点', () => {
  const area = {
    top: 10, bottom: 130, cx: 60, cy: 70, wide: { L: 10, R: 110 }, span: () => ({ L: 10, R: 110 }),
  };
  const layout = layoutMangaVertical({ area, text: '这是……什么，真的吗？', minFont: 9, maxFont: 30 });
  assert.ok(layout.vertical);
  assert.equal(layout.glyphs.map((glyph) => glyph.ch).join(''), '这是……什么，真的吗？');
  assert.ok(layout.glyphs.filter((glyph) => glyph.ch === '…').every((glyph) => glyph.rotate), '省略号没有横躺');
  const comma = layout.glyphs.find((glyph) => glyph.ch === '，');
  const before = layout.glyphs[layout.glyphs.indexOf(comma) - 1];
  assert.ok(comma.x > before.x, '逗号应该靠在格子右上');
  for (const line of layout.lines) assert.ok(!/^[，。！？、…]/.test(line.text), `列首是标点 ${line.text}`);
  for (let i = 1; i < layout.lines.length; i += 1) assert.ok(layout.lines[i].x < layout.lines[i - 1].x);
  for (const glyph of layout.glyphs) {
    assert.ok(glyph.y - layout.font / 2 >= 10 - 1e-6 && glyph.y + layout.font / 2 <= 130 + 1e-6);
  }
});

test('竖排在最大字号偏大时取略小一档留白，不盲目撑满', () => {
  const area = {
    top: 0, bottom: 300, cx: 50, cy: 150, wide: { L: 0, R: 100 }, span: () => ({ L: 0, R: 100 }),
  };
  const layout = layoutMangaVertical({
    area,
    text: '是我奇怪吗……？',
    minFont: 10,
    maxFont: 50,
  });
  assert.ok(layout?.vertical);
  // 旧评分会贴近能塞下的最大号（约 48）；应落在最大可排字号的八成左右
  assert.ok(layout.font <= 42, `字号过大 ${layout.font}`);
  assert.ok(layout.font >= 28, `字号过小 ${layout.font}`);
});

test('渐变气泡里的字整句擦掉，下半截灰底上的字也不留', () => {
  const image = solidImage(200, 300, 120, 120, 120);
  image.fill(40, 20, 160, 280, 0, 0, 0);
  // 气泡上白下灰
  for (let y = 22; y < 278; y += 1) {
    const v = Math.round(255 - ((y - 22) / 256) * 90);
    image.fill(42, y, 158, y + 1, v, v, v);
  }
  for (const top of [60, 90, 170, 200]) glyphAt(image, 90, top, 18, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue', text: '血出てる', translation: '出血了', detected: true,
    x: 86 / 200, y: 56 / 300, w: 24 / 200, h: 188 / 300,
    bubble: { x0: 42 / 200, y0: 22 / 300, x1: 158 / 200, y1: 278 / 300 },
  }]);
  assert.equal(plan.items.length, 1);
  for (const y of [69, 99, 179, 209]) {
    const before = lumOf(image.data, 200, 70, y);
    const after = lumOf(plan.data, 200, 99, y);
    assert.ok(Math.abs(after - before) < 25, `y=${y} 字没擦干净或底色不对：${after.toFixed(0)}，旁边底色 ${before.toFixed(0)}`);
  }
});

test('上白下黑的椭圆渐变气泡：只擦两列字，气泡轮廓和底下的黑留着', () => {
  const image = solidImage(200, 300, 255, 255, 255);
  const oval = (x, y) => ((x + 0.5 - 100) / 60) ** 2 + ((y + 0.5 - 150) / 120) ** 2;
  for (let y = 0; y < 300; y += 1) {
    for (let x = 0; x < 200; x += 1) {
      const d = oval(x, y);
      if (d <= 1) {
        const v = Math.round(250 - ((y - 30) / 240) * 220);
        image.set(x, y, v, v, v);
      } else if (d <= 1.12) {
        image.set(x, y, 0, 0, 0);
      }
    }
  }
  for (const x of [78, 104]) {
    for (const top of [60, 90]) glyphAt(image, x, top, 18, 0);
    for (const top of [180, 210]) glyphAt(image, x, top, 18, 255);
  }
  const plan = planMangaPage(image, [{
    type: 'dialogue', text: 'みえを\nはりました', translation: '是在逞强吧', detected: true,
    x: 74 / 200, y: 56 / 300, w: 52 / 200, h: 176 / 300,
    bubble: { x0: 40 / 200, y0: 30 / 300, x1: 160 / 200, y1: 270 / 300 },
  }]);
  assert.equal(plan.items.length, 1);
  for (const [x, y] of [[87, 69], [113, 99], [87, 189], [113, 219]]) {
    const before = lumOf(image.data, 200, 100, y);
    const after = lumOf(plan.data, 200, x, y);
    assert.ok(Math.abs(after - before) < 30, `(${x},${y}) 字没擦干净或底色不对：${after.toFixed(0)}，旁边底色 ${before.toFixed(0)}`);
  }
  // 原文框加边距伸到了椭圆外，那里的轮廓不能当字擦掉
  let outline = 0;
  let kept = 0;
  for (let y = 48; y < 60; y += 1) {
    for (let x = 66; x < 134; x += 1) {
      const d = oval(x, y);
      if (d <= 1 || d > 1.12) continue;
      outline += 1;
      if (lumOf(plan.data, 200, x, y) < 60) kept += 1;
    }
  }
  assert.ok(outline >= 5 && kept / outline > 0.9, `气泡轮廓被擦掉了 ${kept}/${outline}`);
  for (const y of [240, 248]) {
    const before = lumOf(image.data, 200, 100, y);
    const after = lumOf(plan.data, 200, 100, y);
    assert.ok(after < before + 25, `y=${y} 气泡下半截的黑被补亮了：${after.toFixed(0)}，原来 ${before.toFixed(0)}`);
  }
});

test('深色画面上的白字擦掉后补成深色，不被旁边的白边糊成灰', () => {
  const image = solidImage(200, 300, 255, 255, 255);
  // 左边是上浅下深的深色渐变画面，文字框右边紧贴着白色格子边
  for (let y = 0; y < 300; y += 1) {
    const v = Math.round(100 - (y / 300) * 85);
    image.fill(0, y, 131, y + 1, v, v, v);
  }
  for (const top of [80, 110, 140, 170]) glyphAt(image, 108, top, 18, 250);
  const plan = planMangaPage(image, [{
    type: 'dialogue', text: '言えない', translation: '说不出口', detected: true,
    x: 104 / 200, y: 74 / 300, w: 26 / 200, h: 120 / 300,
  }]);
  for (const y of [89, 119, 149, 179]) {
    const around = lumOf(image.data, 200, 95, y);
    // 紧贴白边的最后几像素难免混一点；字的主体要补成深色
    for (let x = 104; x <= 120; x += 1) {
      const after = lumOf(plan.data, 200, x, y);
      assert.ok(after < around + 35, `(${x},${y}) 补出来太亮（糊成灰）：${after.toFixed(0)}，旁边 ${around.toFixed(0)}`);
    }
  }
});

test('底下是画的字留出补图的洞：只含擦掉的笔画，裁块带一圈画面；纯色底不出洞', () => {
  const image = solidImage(200, 300, 255, 255, 255);
  for (let y = 0; y < 300; y += 1) {
    const v = Math.round(100 - (y / 300) * 85);
    image.fill(0, y, 131, y + 1, v, v, v);
  }
  for (const top of [80, 110, 140, 170]) glyphAt(image, 108, top, 18, 250);
  const region = {
    type: 'dialogue', text: '言えない', translation: '说不出口', detected: true,
    x: 104 / 200, y: 74 / 300, w: 26 / 200, h: 120 / 300,
  };
  const plan = planMangaPage(image, [region]);
  assert.equal(plan.holes.length, 1);
  const crop = inpaintCrop(plan, plan.holes[0]);
  assert.ok(crop.x0 < 104 && crop.y0 < 74 && crop.x0 + crop.width > 130 && crop.y0 + crop.height > 194);
  // 笔画在洞里，文字框外的画面不在
  const at = (x, y) => crop.mask[(y - crop.y0) * crop.width + (x - crop.x0)];
  assert.equal(at(109, 89), 0);
  assert.equal(at(60, 150), 255);

  const flat = solidImage(200, 300, 255, 255, 255);
  for (const top of [80, 110, 140, 170]) glyphAt(flat, 108, top, 18, 0);
  assert.equal(planMangaPage(flat, [region]).holes.length, 0);
});

test('补图结果只贴进洞里；四周是黑白画时去掉模型补出的颜色', () => {
  const plan = { width: 4, height: 1, data: new Uint8ClampedArray(16).fill(100), items: [], holes: [] };
  const hole = { x0: 1, y0: 0, w: 2, h: 1, mask: Uint8Array.from([1, 0]) };
  const crop = inpaintCrop(plan, hole);
  assert.deepEqual([crop.x0, crop.width, crop.height], [0, 4, 1]);
  assert.deepEqual([...crop.mask], [255, 0, 255, 255]);
  // 模型在洞里补了橙色，洞外也改了
  const result = Uint8Array.from([9, 230, 9, 9, 9, 120, 9, 9, 9, 20, 9, 9]);
  assert.equal(applyInpaint(plan, crop, result), true);
  const px = (x) => [...plan.data.slice(x * 4, x * 4 + 3)];
  assert.deepEqual(px(0), [100, 100, 100]);
  assert.deepEqual(px(2), [100, 100, 100]);
  const l = Math.round(0.299 * 230 + 0.587 * 120 + 0.114 * 20);
  assert.deepEqual(px(1), [l, l, l]);

  // 彩色画面保留模型给的颜色
  const color = { width: 2, height: 1, data: Uint8ClampedArray.from([200, 40, 40, 255, 0, 0, 0, 255]), items: [], holes: [] };
  const c = inpaintCrop(color, { x0: 1, y0: 0, w: 1, h: 1, mask: Uint8Array.from([1]) });
  applyInpaint(color, c, Uint8Array.from([0, 190, 0, 50, 0, 60]));
  assert.deepEqual([...color.data.slice(4, 7)], [190, 50, 60]);
  // 尺寸对不上的结果不贴
  assert.equal(applyInpaint(color, c, new Uint8Array(3)), false);
});

test('像素 base64 往返不变', () => {
  const bytes = new Uint8Array(100003);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 37) & 255;
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});

test('气泡里的竖排译文上下居中，不贴着顶', () => {
  const image = solidImage(200, 300, 120, 120, 120);
  image.fill(40, 20, 160, 280, 0, 0, 0);
  image.fill(42, 22, 158, 278, 255, 255, 255);
  image.fill(94, 130, 106, 170, 15, 15, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue', text: 'え', translation: '诶', detected: true,
    x: 90 / 200, y: 126 / 300, w: 20 / 200, h: 48 / 300,
    bubble: { x0: 42 / 200, y0: 22 / 300, x1: 158 / 200, y1: 278 / 300 },
  }]);
  const [item] = plan.items;
  const spots = item.vertical ? item.glyphs : item.lines;
  const ys = spots.map((s) => s.y);
  const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
  assert.ok(Math.abs(mid - 150) < 15, `没居中：中心 y=${mid.toFixed(0)}，气泡中心 150`);
});

test('检测气泡里的短对白字号贴近原文，不因放大系数撑满大气泡', () => {
  const W = 1400;
  const H = 900;
  const image = solidImage(W, H, 40, 40, 40);
  image.fill(900, 200, 1200, 700, 0, 0, 0);
  image.fill(910, 210, 1190, 690, 255, 255, 255);
  image.fill(1020, 280, 1080, 580, 15, 15, 15);
  const rect = { x0: 1020, y0: 280, x1: 1080, y1: 580 };
  const text = '俺が変なのか……？';
  const translation = '是我奇怪吗……？';
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text,
    translation,
    detected: true,
    x: rect.x0 / W,
    y: rect.y0 / H,
    w: (rect.x1 - rect.x0) / W,
    h: (rect.y1 - rect.y0) / H,
    bubble: { x0: 910 / W, y0: 210 / H, x1: 1190 / W, y1: 690 / H },
  }]);
  assert.equal(plan.items.length, 1);
  const chars = Math.max(
    [...text.replace(/\s+/g, '')].length,
    [...translation.replace(/\s+/g, '')].length,
  );
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  const glyph = Math.min(Math.sqrt((rw * rh) / chars), Math.min(rw, rh)) * 0.9;
  // 旧逻辑 grow=1.2 会到约 48；应不超过原文字号
  assert.ok(plan.items[0].font <= glyph * 1.02 + 0.5, `字号过大 ${plan.items[0].font}，原文约 ${glyph.toFixed(1)}`);
});

test('竖排列距要留出两侧描边，相邻两列不能压在一起', () => {
  // 画面独白描边约 font×0.18，两列各一侧加起来 0.36，列距至少约 1.45
  const area = {
    top: 0, bottom: 200, cx: 100, cy: 100, wide: { L: 0, R: 200 }, span: () => ({ L: 0, R: 200 }),
  };
  const layout = layoutMangaVertical({
    area,
    text: '竟然说梦到外滨小姐的色情梦境而惊醒！！',
    minFont: 12,
    maxFont: 30,
  });
  assert.ok(layout?.vertical);
  assert.ok(layout.lines.length >= 2, '应分成多列');
  for (let i = 1; i < layout.lines.length; i += 1) {
    const gap = (layout.lines[i - 1].x - layout.lines[i].x) / layout.font;
    assert.ok(gap >= 1.45 - 1e-6, `列距过紧 ${gap.toFixed(3)}`);
  }
});

test('竖排字距要留出描边空隙，同一列正文字不能叠在一起', () => {
  // 描边约 font×0.18，pitch 至少约 1.28 才不会糊成一块
  const area = {
    top: 10, bottom: 420, cx: 80, cy: 215, wide: { L: 20, R: 140 }, span: () => ({ L: 20, R: 140 }),
  };
  const layout = layoutMangaVertical({
    area,
    text: '糟了要是不适应这个世界的话会交不到朋友的',
    minFont: 12,
    maxFont: 36,
  });
  assert.ok(layout?.vertical);
  const corner = new Set('，。、！？');
  const columns = new Map();
  for (const glyph of layout.glyphs) {
    if (corner.has(glyph.ch)) continue;
    const key = Math.round(glyph.x);
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(glyph);
  }
  let checked = 0;
  for (const col of columns.values()) {
    col.sort((a, b) => a.y - b.y);
    for (let i = 1; i < col.length; i += 1) {
      const pitch = (col[i].y - col[i - 1].y) / layout.font;
      assert.ok(pitch >= 1.28 - 1e-6, `字距过紧 ${pitch.toFixed(3)}（${col[i - 1].ch}${col[i].ch}）`);
      checked += 1;
    }
  }
  assert.ok(checked >= 8, '应检查到足够多的正文字距');
});

test('planMangaPage 原文是横排的（框又扁又宽），译文仍横排', () => {
  const image = solidImage(200, 120, 255, 255, 255);
  image.fill(30, 50, 170, 54, 20, 20, 20);
  const plan = planMangaPage(image, [
    { type: 'dialogue', text: 'こんにちは', translation: '你好啊朋友们', x: 30 / 200, y: 44 / 120, w: 140 / 200, h: 22 / 120 },
  ]);
  for (const item of plan.items) assert.equal(item.vertical, false);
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

test('planMangaPage 同一气泡里上下拆开的框合成一段，不叠字', () => {
  const image = bubblePage();
  const plan = planMangaPage(image, [
    { type: 'narration', text: '上', translation: '成绩中上', x: 70 / 160, y: 40 / 200, w: 40 / 160, h: 40 / 200 },
    { type: 'narration', text: '下', translation: '没有女朋友', x: 70 / 160, y: 90 / 200, w: 40 / 160, h: 50 / 200 },
  ]);
  assert.ok(plan.items.length >= 1);
  // 无论合成一段还是各排各的，上下两块的字都不能叠在一起
  const boxes = plan.items.flatMap((item) => (item.vertical
    ? item.glyphs.map((glyph) => ({ x0: glyph.x - item.font * 0.4, x1: glyph.x + item.font * 0.4, y0: glyph.y - item.font * 0.4, y1: glyph.y + item.font * 0.4, key: glyph.ch }))
    : item.lines.map((line) => {
      const half = (defaultMangaMeasure(line.text) * item.font) / 2;
      return { x0: line.x - half, x1: line.x + half, y0: line.y - item.font * 0.4, y1: line.y + item.font * 0.4, key: line.text };
    })));
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
      assert.ok(!overlap, `两处字叠在一起 ${a.key}/${b.key}`);
    }
  }
});

function assertNoTextOverlap(plan) {
  const boxes = plan.items.flatMap((item, n) => (item.vertical
    ? item.glyphs.map((glyph) => ({ x0: glyph.x - item.font * 0.4, x1: glyph.x + item.font * 0.4, y0: glyph.y - item.font * 0.4, y1: glyph.y + item.font * 0.4, key: glyph.ch, n }))
    : item.lines.map((line) => {
      const half = (defaultMangaMeasure(line.text) * item.font) / 2;
      return { x0: line.x - half, x1: line.x + half, y0: line.y - item.font * 0.4, y1: line.y + item.font * 0.4, key: line.text, n };
    })));
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.n === b.n) continue;
      const overlap = Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
      assert.ok(!overlap, `两处字叠在一起 ${a.key}/${b.key}`);
    }
  }
}

test('双联气泡里斜着挨在一起、框有一点交叠的两句话，各排各的不叠字', () => {
  const W = 300;
  const H = 300;
  const image = solidImage(W, H, 120, 120, 120);
  image.fill(38, 28, 282, 282, 0, 0, 0);
  image.fill(40, 30, 280, 280, 255, 255, 255);
  // 右上一句、左下一句，原文都是竖排；两个框在角上交叠几像素
  for (const [x, y] of [[180, 56], [180, 80], [180, 104], [180, 128], [156, 56], [156, 80], [156, 104]]) glyphAt(image, x, y, 18, 0);
  for (const [x, y] of [[132, 146], [132, 170], [132, 194], [132, 218], [108, 146], [108, 170], [108, 194]]) glyphAt(image, x, y, 18, 0);
  const bubble = { x0: 40 / W, y0: 30 / H, x1: 280 / W, y1: 280 / H };
  const plan = planMangaPage(image, [
    {
      type: 'dialogue', text: 'でも意外', translation: '不过再意外啊，外滨同学看起来像是很习惯和男人相处的样子。', detected: true,
      x: 152 / W, y: 52 / H, w: 50 / W, h: 102 / H, bubble,
    },
    {
      type: 'dialogue', text: '放課後', translation: '放学后竟然一个人待在那里。', detected: true,
      x: 104 / W, y: 142 / H, w: 52 / W, h: 100 / H, bubble,
    },
  ]);
  assert.equal(plan.items.length, 2);
  assertNoTextOverlap(plan);
});

test('planMangaPage 鲜艳彩色的画面大字（标题、拟声词）不擦也不画', () => {
  const image = solidImage(200, 300, 235, 235, 235);
  image.fill(90, 60, 94, 200, 230, 40, 120);
  image.fill(104, 60, 108, 200, 230, 40, 120);
  const plan = planMangaPage(image, [
    { type: 'narration', text: '純情ギャル', translation: '纯情辣妹', x: 0.4, y: 0.18, w: 0.18, h: 0.5 },
  ]);
  assert.equal(plan.items.length, 0);
  assert.ok(lumOf(plan.data, 200, 92, 100) < 150, '彩色的字被擦掉了');
});

test('planMangaPage 紫色气泡擦字后仍是紫色，不填白斑', () => {
  const image = solidImage(160, 200, 40, 40, 40);
  image.fill(30, 20, 130, 180, 0, 0, 0);
  image.fill(32, 22, 128, 178, 200, 170, 230);
  image.fill(70, 50, 80, 150, 20, 20, 20);
  image.fill(90, 50, 100, 150, 20, 20, 20);
  image.fill(104, 60, 107, 72, 20, 20, 20);
  const plan = planMangaPage(image, [
    { type: 'dialogue', text: '一回でいい', translation: '请让我做一次就好！', ...BUBBLE_BOX },
  ]);
  assert.equal(plan.items.length, 1);
  const i = ((100) * 160 + 75) * 4;
  assert.ok(plan.data[i] > 150 && plan.data[i + 2] > plan.data[i], `紫色被填白了 ${plan.data[i]},${plan.data[i + 1]},${plan.data[i + 2]}`);
  assert.ok(lumOf(plan.data, 160, 105, 65) > 160, '振假名还在');
});

test('planMangaPage 跳过大面积没有气泡的装饰字', () => {
  const image = solidImage(200, 300, 80, 60, 50);
  for (let y = 20; y < 280; y += 1) {
    for (let x = 140; x < 170; x += 1) image.set(x, y, 10, 10, 10);
  }
  const plan = planMangaPage(image, [
    { type: 'narration', text: '最新刊', translation: '最新卷发售!!', x: 0.68, y: 0.05, w: 0.18, h: 0.85 },
  ]);
  assert.equal(plan.items.length, 0);
  assert.ok(lumOf(plan.data, 200, 100, 150) < 100, '装饰字下的画被擦了');
});

test('planMangaPage 大气泡对白即使没认出气泡也要翻，署名窄列也要翻', () => {
  const image = solidImage(200, 300, 200, 190, 180);
  image.fill(110, 40, 114, 220, 20, 20, 20);
  image.fill(124, 40, 128, 220, 20, 20, 20);
  const dialogue = planMangaPage(image, [
    { type: 'dialogue', text: '一回でいいから', translation: '请让我做一次就好！', x: 0.5, y: 0.1, w: 0.4, h: 0.65 },
  ]);
  assert.equal(dialogue.items.length, 1);
  assert.equal(dialogue.items[0].translation, '请让我做一次就好！');
  const wide = solidImage(600, 900, 200, 190, 180);
  wide.fill(40, 100, 43, 300, 15, 15, 15);
  wide.fill(48, 100, 51, 300, 15, 15, 15);
  const credit = planMangaPage(wide, [
    { type: 'narration', text: '原作', translation: '原作：水トみう', x: 36 / 600, y: 96 / 900, w: 20 / 600, h: 210 / 900 },
  ]);
  assert.equal(credit.items.length, 1);
});

test('planMangaPage 原文是大字、译文只能排得很小的画面大字保留原样', () => {
  const image = solidImage(600, 900, 200, 190, 180);
  // 一条 40 宽的竖排大字，原文字很大；译文太长，排下来会小得多
  image.fill(500, 60, 506, 800, 15, 15, 15);
  image.fill(520, 60, 526, 800, 15, 15, 15);
  const plan = planMangaPage(image, [
    { type: 'narration', text: '最新刊発売', translation: '最新卷发售发售日二零二六年十一月四日'.repeat(4), x: 490 / 600, y: 50 / 900, w: 45 / 600, h: 760 / 900 },
  ]);
  assert.equal(plan.items.length, 0);
  assert.ok(lumOf(plan.data, 600, 502, 400) < 100, '大字被擦掉了');
});

test('planMangaPage 框里没有笔画的画面文字不画，免得糊在人物脸上', () => {
  const image = solidImage(200, 300, 200, 190, 180);
  const plan = planMangaPage(image, [
    { type: 'narration', text: '原作', translation: '原作：水トみう', x: 0.3, y: 0.3, w: 0.2, h: 0.2 },
  ]);
  assert.equal(plan.items.length, 0);
});

test('省略号不悬挂，整行都落在气泡里', () => {
  const area = { top: 0, bottom: 300, cx: 80, cy: 150, wide: { L: 0, R: 160 }, span: () => ({ L: 0, R: 160 }) };
  const layout = layoutMangaText({ area, text: '平……平川同学……', minFont: 10, maxFont: 60 });
  for (const line of layout.lines) {
    const width = defaultMangaMeasure(line.text) * layout.font;
    assert.ok(line.x - width / 2 >= -0.5 && line.x + width / 2 <= 160.5, `行超出范围 ${line.text}`);
  }
});

test('阶梯形旁白框：每块文字用自己的那一块，字号够大、在框中间', () => {
  // 右上一块（x 100-140, y 20-80），左下一块（x 60-100, y 70-140），接缝处连通
  const image = solidImage(200, 160, 120, 120, 120);
  image.fill(100, 20, 142, 82, 0, 0, 0);
  image.fill(102, 22, 140, 80, 255, 255, 255);
  image.fill(58, 70, 102, 142, 0, 0, 0);
  image.fill(60, 72, 100, 140, 255, 255, 255);
  image.fill(102, 72, 140, 80, 255, 255, 255);
  // 上块两列竖排原文、下块三列
  image.fill(114, 30, 117, 72, 20, 20, 20);
  image.fill(124, 30, 127, 72, 20, 20, 20);
  image.fill(66, 80, 69, 132, 20, 20, 20);
  image.fill(76, 80, 79, 132, 20, 20, 20);
  image.fill(86, 80, 89, 132, 20, 20, 20);
  const rect = (x0, y0, x1, y1) => ({ x: x0 / 200, y: y0 / 160, w: (x1 - x0) / 200, h: (y1 - y0) / 160 });
  const plan = planMangaPage(image, [
    { type: 'narration', text: '成績は中の上', translation: '成绩中上没有女朋友', ...rect(112, 28, 130, 74) },
    { type: 'narration', text: '本当は…', translation: '本以为会过着平凡而无变化的日子', ...rect(64, 78, 92, 134) },
  ]);
  assert.equal(plan.items.length, 2);
  const upper = plan.items.find((item) => item.translation.startsWith('成绩'));
  const lower = plan.items.find((item) => item.translation.startsWith('本以为'));
  assert.ok(upper.font >= 9, `上块字太小 ${upper.font}`);
  // 原文是竖排的，译文也竖排：按每个字的位置看是否在自己那一块的中间
  const spots = (item) => (item.vertical ? item.glyphs : item.lines);
  const ys = spots(upper).map((spot) => spot.y);
  const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
  assert.ok(Math.abs(mid - 51) < 12, `上块没在框中间 ${mid}`);
  const xs = spots(upper).map((spot) => spot.x);
  const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
  assert.ok(Math.abs(midX - 121) < 10, `上块没在框中间 ${midX}`);
  for (const spot of spots(lower)) assert.ok(spot.x < 102 + lower.font * 0.5, `下块的字跑到上块去了 ${spot.x}`);
});

test('planMangaPage 画面上的字用四周的画补平，不铺白块，译文带反色描边', () => {
  const image = solidImage(200, 200, 0, 0, 0);
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x < 200; x += 1) image.set(x, y, 30 + Math.round(x / 3), 30 + Math.round(x / 3), 40 + Math.round(x / 3));
  }
  image.fill(92, 60, 96, 140, 255, 255, 255);
  image.fill(101, 60, 105, 140, 255, 255, 255);
  const plan = planMangaPage(image, [
    { type: 'narration', text: '地上波で', translation: '地上波', x: 0.44, y: 0.29, w: 0.12, h: 0.42 },
  ]);
  assert.equal(plan.items.length, 1);
  const stroke = lumOf(plan.data, 200, 94, 100);
  assert.ok(stroke > 40 && stroke < 110, `笔画没擦干净，补出来的不像四周的画 ${stroke}`);
  // 只擦笔画：笔画以外的画原样保留，不整块抹平，否则会把人物挡住
  const keptLum = lumOf(plan.data, 200, 98, 100);
  assert.ok(Math.abs(keptLum - lumOf(image.data, 200, 98, 100)) < 1, '笔画以外的画被改了');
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
    cx,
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
    // 只有行末的逗号、句号半悬挂（只占左半格）；省略号、感叹号按满格算
    const hanging = /[，。、；：]$/.test(line.text) && line.text.length > 1;
    const width = defaultMangaMeasure(line.text) * layout.font - (hanging ? defaultMangaMeasure('，') * 0.5 * layout.font : 0);
    const shift = hanging ? (defaultMangaMeasure('，') * 0.5 * layout.font) / 2 : 0;
    assert.ok(span, '行落在气泡外');
    assert.ok(width <= span.R - span.L + 0.5, `行太宽 ${line.text}`);
    assert.ok(Math.abs(line.x - shift - cx) < 0.5, '行没有居中');
  }
});

test('mergeMangaRegions 把叠在一起或紧挨着的框合成一块', () => {
  const merged = mergeMangaRegions([
    { type: 'dialogue', text: '右', translation: '右列', x: 0.4, y: 0.2, w: 0.4, h: 0.5 },
    { type: 'dialogue', text: '左', translation: '左列', x: 0.42, y: 0.22, w: 0.36, h: 0.46 },
    { type: 'narration', text: '旁白', translation: '旁白', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
  ]);
  assert.equal(merged.length, 2);
  const dialogue = merged.find((region) => region.type === 'dialogue');
  assert.equal(dialogue.translation, '右列左列');
  assert.ok(dialogue.w > 0.3);
  const stacked = mergeMangaRegions([
    { type: 'narration', text: '上', translation: '成绩中上', x: 0.3, y: 0.2, w: 0.2, h: 0.15 },
    { type: 'narration', text: '下', translation: '没有女朋友', x: 0.3, y: 0.36, w: 0.2, h: 0.18 },
  ]);
  assert.equal(stacked.length, 1);
  assert.equal(stacked[0].translation, '成绩中上没有女朋友');
  const balloons = mergeMangaRegions([
    { type: 'dialogue', text: '上', translation: '刚阳！', x: 0.2, y: 0.2, w: 0.25, h: 0.18 },
    { type: 'dialogue', text: '下', translation: '也不能让其他人受害', x: 0.2, y: 0.4, w: 0.25, h: 0.2 },
  ]);
  assert.equal(balloons.length, 2);
});

test('细脖子连着的两只对白气泡按句子拆开，不再排成一段', () => {
  const image = solidImage(160, 220, 120, 120, 120);
  image.fill(48, 16, 112, 72, 0, 0, 0);
  image.fill(70, 64, 90, 94, 0, 0, 0);
  image.fill(36, 84, 124, 200, 0, 0, 0);
  image.fill(50, 18, 110, 68, 255, 255, 255);
  image.fill(74, 62, 86, 96, 255, 255, 255);
  image.fill(40, 90, 120, 198, 255, 255, 255);
  image.fill(70, 36, 74, 58, 15, 15, 15);
  image.fill(70, 110, 74, 170, 15, 15, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text: '剛陽！その後は先生に報告した方がいい。それに他の人を被害に遭わせるわけにもいかない。',
    translation: '刚阳！之后最好向老师报告一下。也不能让其他人受害。',
    x: 30 / 160,
    y: 12 / 220,
    w: 100 / 160,
    h: 192 / 220,
  }]);
  assert.equal(plan.items.length, 2, plan.items.map((item) => item.translation).join(' | '));
  const upper = plan.items.find((item) => item.translation.includes('刚阳'));
  const lower = plan.items.find((item) => item.translation.includes('受害'));
  assert.ok(upper && lower);
  const topOf = (item) => Math.min(...(item.vertical ? item.glyphs : item.lines).map((spot) => spot.y));
  assert.ok(topOf(upper) < topOf(lower), '短句应该在上面那只气泡');
});

test('对白在白框里时，译文排进白框，框外的网点不动', () => {
  const image = solidImage(220, 180, 200, 200, 200);
  for (let y = 8; y < 170; y += 4) {
    for (let x = 8; x < 210; x += 4) image.set(x, y, 120, 120, 120);
  }
  image.fill(130, 24, 200, 156, 0, 0, 0);
  image.fill(133, 27, 197, 153, 255, 255, 255);
  for (let i = 0; i < 6; i += 1) image.fill(158, 40 + i * 16, 170, 52 + i * 16, 15, 15, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text: '質問攻めにもあったし',
    translation: '还被连番追问了',
    x: 16 / 220,
    y: 12 / 180,
    w: 190 / 220,
    h: 156 / 180,
  }]);
  assert.equal(plan.items.length, 1);
  const [item] = plan.items;
  const spots = item.glyphs || item.lines;
  for (const spot of spots) {
    assert.ok(spot.x > 133 && spot.x < 197, `译文不在白框里 ${spot.x}`);
    assert.ok(spot.y > 27 && spot.y < 153, `译文不在白框里 ${spot.y}`);
  }
  assert.ok(lumOf(plan.data, 220, 164, 46) > 200, '白框里的原字还在');
  assert.ok(Math.abs(lumOf(plan.data, 220, 40, 40) - lumOf(image.data, 220, 40, 40)) < 3, '白框外的网点被擦了');
});

test('模型框住气泡黑边时，里面的竖列仍竖排，拟声词胶囊不能坐进白框', () => {
  const image = solidImage(480, 520, 140, 140, 140);
  image.fill(80, 80, 400, 420, 0, 0, 0);
  image.fill(86, 86, 394, 414, 255, 255, 255);
  image.fill(200, 120, 214, 360, 15, 15, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text: 'その後は先生に報告した方がいい',
    translation: '刚阳！之后最好还是向老师报告一下。而且也不能让其他人再受害了。',
    x: 80 / 480,
    y: 80 / 520,
    w: 320 / 480,
    h: 340 / 520,
  }]);
  assert.equal(plan.items.length, 1);
  const [item] = plan.items;
  assert.equal(item.vertical, true);
  assert.ok(item.lines[0].text.startsWith('刚阳'), item.lines.map((line) => line.text).join('|'));
  const xs = item.glyphs.map((glyph) => glyph.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) < 150, `竖列被铺成横排 ${Math.max(...xs) - Math.min(...xs)}`);
  for (const glyph of item.glyphs) {
    assert.ok(glyph.x > 86 && glyph.x < 394, `字出了白框 ${glyph.ch} ${glyph.x}`);
    assert.ok(glyph.y > 86 && glyph.y < 414, `字出了白框 ${glyph.ch} ${glyph.y}`);
  }
  // 贴片要盖住整只白框，胶囊才不会坐进框顶的空白
  assert.ok(item.rect.y0 <= 90 && item.rect.x0 <= 90, `贴片没盖住白框 ${JSON.stringify(item.rect)}`);
  const place = chooseSfxAnchor({
    sfx: { left: 120, top: 96, right: 168, bottom: 118 },
    tagW: 64,
    tagH: 22,
    obstacles: [{ left: item.rect.x0, top: item.rect.y0, right: item.rect.x1, bottom: item.rect.y1 }],
    bounds: { left: 0, top: 0, right: 480, bottom: 520 },
  });
  if (!place.hidden) {
    const box = { left: place.left, top: place.top, right: place.left + 64, bottom: place.top + 22 };
    const hits = box.left < 394 && box.right > 86 && box.top < 414 && box.bottom > 86;
    assert.equal(hits, false, `拟声词胶囊坐进了白框 ${JSON.stringify(place)}`);
  }
});

test('框偏到空白处时，译文补到同一列字上，旁边另一只气泡不动', () => {
  const image = solidImage(360, 200, 140, 140, 140);
  image.fill(16, 16, 180, 184, 0, 0, 0);
  image.fill(20, 20, 176, 180, 255, 255, 255);
  image.fill(40, 40, 52, 150, 15, 15, 15);
  image.fill(120, 40, 132, 150, 15, 15, 15);
  image.fill(230, 16, 340, 184, 0, 0, 0);
  image.fill(234, 20, 336, 180, 255, 255, 255);
  image.fill(270, 40, 282, 150, 15, 15, 15);
  const plan = planMangaPage(image, [
    {
      type: 'dialogue',
      text: '報告しておいた方がいいよ',
      translation: '向老师报告一下',
      x: 116 / 360,
      y: 36 / 200,
      w: 24 / 360,
      h: 120 / 200,
    },
    {
      type: 'dialogue',
      text: '他に被害者が出てもいけないし',
      translation: '不能再害人',
      x: 36 / 360,
      y: 18 / 200,
      w: 22 / 360,
      h: 14 / 200,
    },
  ]);
  assert.ok(lumOf(plan.data, 360, 46, 80) > 200, '偏框那一列的原字还在');
  assert.ok(lumOf(plan.data, 360, 126, 80) > 200, '右列的原字还在');
  assert.ok(lumOf(plan.data, 360, 276, 80) < 80, '另一只气泡的字被擦了');
  const text = plan.items.map((item) => item.translation).join('');
  assert.ok(text.includes('不能再害人'), text);
  assert.ok(text.includes('向老师报告一下'), text);
});

test('气泡里的字被标成拟声词时仍然嵌进去', () => {
  const image = solidImage(180, 160, 140, 140, 140);
  image.fill(30, 20, 150, 140, 0, 0, 0);
  image.fill(34, 24, 146, 136, 255, 255, 255);
  image.fill(80, 40, 92, 110, 15, 15, 15);
  const sfx = {
    type: 'sfx',
    text: '平川くん!?',
    translation: '平川同学!?',
    x: 76 / 180,
    y: 36 / 160,
    w: 20 / 180,
    h: 80 / 160,
  };
  const claimed = claimBalloonSfx(image, [], [sfx]);
  assert.equal(claimed.sfx.length, 0);
  assert.equal(claimed.regions[0].type, 'dialogue');
  const plan = planMangaPage(image, claimed.regions);
  assert.equal(plan.items.length, 1);
  assert.ok(lumOf(plan.data, 180, 86, 70) > 200, '气泡里的原字还在');
  const outside = {
    type: 'sfx', text: 'ドン', translation: '咚', x: 4 / 180, y: 4 / 160, w: 16 / 180, h: 20 / 160,
  };
  const kept = claimBalloonSfx(image, [], [outside]);
  assert.equal(kept.sfx.length, 1);
  assert.equal(kept.regions.length, 0);
});

test('模型把整格都框进来时，译文仍留在字上，旁边的色块不被涂白', () => {
  const image = solidImage(220, 200, 150, 150, 150);
  for (let y = 16; y < 180; y += 4) {
    for (let x = 16; x < 200; x += 4) image.fill(x, y, x + 1, y + 1, 90, 90, 90);
  }
  image.fill(24, 40, 78, 110, 170, 170, 170);
  for (let i = 0; i < 6; i += 1) image.fill(150, 36 + i * 18, 162, 50 + i * 18, 15, 15, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text: '質問攻めにもあったし',
    translation: '也被追问了',
    x: 12 / 220,
    y: 16 / 200,
    w: 190 / 220,
    h: 170 / 200,
  }]);
  assert.equal(plan.items.length, 1);
  for (const glyph of plan.items[0].glyphs || plan.items[0].lines) {
    assert.ok(glyph.x > 130 && glyph.x < 180, `译文离开了字列 ${glyph.x}`);
  }
  assert.ok(Math.abs(lumOf(plan.data, 220, 40, 70) - 170) < 8, '字旁边的色块被涂白了');
  assert.ok(Math.abs(lumOf(plan.data, 220, 20, 20) - lumOf(image.data, 220, 20, 20)) < 3, '远处的网点被改了');
});

test('气泡里的译文排在正中，框外的字列也擦掉', () => {
  const image = solidImage(520, 400, 140, 140, 140);
  image.fill(40, 20, 320, 200, 0, 0, 0);
  image.fill(46, 26, 314, 194, 255, 255, 255);
  image.fill(232, 50, 236, 170, 15, 15, 15);
  image.fill(266, 50, 270, 170, 15, 15, 15);
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text: 'されたら',
    translation: '啊就像了那群色色的事情之后',
    x: 226 / 520,
    y: 46 / 400,
    w: 22 / 520,
    h: 128 / 400,
  }]);
  assert.equal(plan.items.length, 1);
  assert.ok(lumOf(plan.data, 520, 234, 90) > 200, '框住的那列还在');
  assert.ok(lumOf(plan.data, 520, 268, 90) > 200, '旁边那列原文还在');
  const spots = plan.items[0].glyphs || plan.items[0].lines;
  const midX = spots.reduce((sum, spot) => sum + spot.x, 0) / spots.length;
  assert.ok(Math.abs(midX - 180) < 36, `译文不在气泡中间 ${midX}`);
  for (const spot of spots) {
    assert.ok(spot.x > 46 && spot.x < 314, `字不在白框里 ${spot.x}`);
    assert.ok(spot.y > 26 && spot.y < 194, `字冒出白框 ${spot.ch || spot.text} ${spot.y}`);
  }
});

test('译文再挤也不能小于页面短边的四十二分之一', () => {
  const image = solidImage(840, 1100, 150, 150, 150);
  image.fill(80, 80, 150, 200, 20, 20, 20);
  const plan = planMangaPage(image, [{
    type: 'dialogue',
    text: 'あ',
    translation: '这句话如果为了塞进小框而缩小，就会小到看不清',
    x: 70 / 840,
    y: 70 / 1100,
    w: 90 / 840,
    h: 140 / 1100,
  }]);
  const floor = Math.max(14, Math.round(840 / 42));
  assert.ok(plan.items.length >= 1);
  for (const item of plan.items) {
    assert.ok(item.font >= floor - 0.5, `字号太小 ${item.font}，下限 ${floor}`);
  }
});

test('拟声词标注四边都会挡住译文时就藏起来', () => {
  const text = { left: 0, top: 30, right: 200, bottom: 120 };
  const placed = chooseSfxAnchor({
    sfx: { left: 70, top: 40, right: 110, bottom: 70 },
    tagW: 80,
    tagH: 24,
    obstacles: [text],
    bounds: { left: 0, top: 0, right: 200, bottom: 160 },
  });
  if (!placed.hidden) {
    const box = { left: placed.left, top: placed.top, right: placed.left + 80, bottom: placed.top + 24 };
    const hits = box.left < text.right && box.right > text.left && box.top < text.bottom && box.bottom > text.top;
    assert.equal(hits, false);
  }
  const covered = chooseSfxAnchor({
    sfx: { left: 40, top: 40, right: 80, bottom: 70 },
    tagW: 90,
    tagH: 30,
    obstacles: [{ left: 0, top: 0, right: 160, bottom: 140 }],
    bounds: { left: 0, top: 0, right: 160, bottom: 140 },
  });
  assert.equal(covered.hidden, true);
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

test('runMangaTranslation 一次成功时拟声词不进对白，单独放进 sfx', async () => {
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
  assert.equal(result.sfx.length, 1);
  assert.equal(result.sfx[0].translation, '咚');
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
