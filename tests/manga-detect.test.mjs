import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { toDetectorInput, readDetections, orderTextBoxes, DETECT_SIZE } from '../src/lib/manga-detect.js';
import { parseMangaRegions, runMangaTranslation } from '../src/lib/manga.js';
import { buildMangaMessages } from '../src/lib/prompts.js';

test('检测模型文件完整，和来源记录的 SHA-256 一致', () => {
  const model = readFileSync(new URL('../vendor/manga-detector/detector-v4-s_int8.onnx', import.meta.url));
  const notice = readFileSync(new URL('../vendor/NOTICE.md', import.meta.url), 'utf8');
  const hash = createHash('sha256').update(model).digest('hex').toUpperCase();
  assert.ok(notice.includes(hash), `NOTICE 里没有 ${hash}`);
});

test('检测输入：缩到 640×640，按 CHW 排列，只除以 255', () => {
  const W = 4;
  const H = 2;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i += 1) rgba.set([255, 0, 51, 255], i * 4);
  const input = toDetectorInput(rgba, W, H);
  const plane = DETECT_SIZE * DETECT_SIZE;
  assert.equal(input.length, 3 * plane);
  assert.equal(input[0], 1);
  assert.equal(input[plane + 123], 0);
  assert.ok(Math.abs(input[2 * plane + 999] - 0.2) < 1e-6);
});

test('检测输出：分数低的丢掉，同类重叠框只留分数高的，坐标换成 0~1', () => {
  const dets = readDetections(
    {
      labels: BigInt64Array.from([1n, 1n, 0n, 2n, 7n]),
      boxes: Float32Array.from([
        100, 100, 200, 300,
        105, 105, 205, 295,
        80, 80, 240, 340,
        10, 10, 60, 30,
        0, 0, 50, 50,
      ]),
      scores: Float32Array.from([0.9, 0.8, 0.95, 0.3, 0.99]),
    },
    1000,
    500,
  );
  assert.deepEqual(dets.map((d) => d.kind), ['bubble', 'text_bubble']);
  assert.equal(dets[1].score.toFixed(1), '0.9');
  assert.deepEqual([dets[1].x0, dets[1].y0, dets[1].x1, dets[1].y1], [0.1, 0.2, 0.2, 0.6]);
});

test('文字框编号：挂上包住它的气泡；跨页图右页先读，同一行从右到左', () => {
  const box = (kind, x0, y0, x1, y1) => ({ kind, score: 0.9, x0, y0, x1, y1 });
  const ordered = orderTextBoxes(
    [
      box('text_bubble', 0.1, 0.1, 0.15, 0.3),
      box('text_bubble', 0.3, 0.12, 0.35, 0.3),
      box('text_free', 0.6, 0.5, 0.7, 0.6),
      box('text_bubble', 0.8, 0.1, 0.85, 0.3),
      box('bubble', 0.78, 0.05, 0.9, 0.35),
    ],
    { spread: true },
  );
  assert.deepEqual(ordered.map((b) => [b.id, b.x0]), [[1, 0.8], [2, 0.6], [3, 0.3], [4, 0.1]]);
  assert.deepEqual(ordered[0].bubble, { x0: 0.78, y0: 0.05, x1: 0.9, y1: 0.35 });
  assert.equal(ordered[1].bubble, null);
});

test('文字框编号：同一个气泡里挨着的几块字合成一个框', () => {
  const box = (kind, x0, y0, x1, y1) => ({ kind, score: 0.9, x0, y0, x1, y1 });
  const ordered = orderTextBoxes([
    box('bubble', 0.5, 0.1, 0.8, 0.5),
    box('text_bubble', 0.67, 0.15, 0.72, 0.4),
    box('text_bubble', 0.6, 0.2, 0.65, 0.45),
    box('text_free', 0.1, 0.1, 0.2, 0.2),
  ]);
  assert.equal(ordered.length, 2);
  const merged = ordered.find((b) => b.bubble);
  assert.deepEqual([merged.x0, merged.y0, merged.x1, merged.y1], [0.6, 0.15, 0.72, 0.45]);
});

test('文字框编号：气泡框里离得远的几块字是几个气泡，各排各的、不挂气泡', () => {
  const box = (kind, x0, y0, x1, y1) => ({ kind, score: 0.9, x0, y0, x1, y1 });
  const ordered = orderTextBoxes([
    box('bubble', 0.3, 0.1, 0.8, 0.5),
    box('text_bubble', 0.7, 0.15, 0.75, 0.4),
    box('text_bubble', 0.35, 0.2, 0.4, 0.45),
  ]);
  assert.equal(ordered.length, 2);
  assert.ok(ordered.every((b) => b.bubble === null));
});

const BOXES = [
  { id: 1, kind: 'text_bubble', x0: 0.5, y0: 0.1, x1: 0.6, y1: 0.4, bubble: { x0: 0.45, y0: 0.05, x1: 0.65, y1: 0.45 } },
  { id: 2, kind: 'text_free', x0: 0.1, y0: 0.6, x1: 0.2, y1: 0.7, bubble: null },
  { id: 3, kind: 'text_free', x0: 0.3, y0: 0.6, x1: 0.4, y1: 0.7, bubble: null },
];

test('按编号解析：位置用检测框，不用模型给的坐标；skip、重复编号丢掉', () => {
  const raw = JSON.stringify([
    { id: 1, type: 'dialogue', text: 'ちょっと', translation: '等一下', x: 0.9, y: 0.9, w: 0.05, h: 0.05 },
    { id: 1, type: 'dialogue', text: '重复', translation: '重复' },
    { id: 2, type: 'skip', text: '', translation: '' },
    { id: 3, type: 'sfx', text: 'ドン', translation: '咚', note: '重物落地' },
    { id: 0, type: 'narration', text: '漏网', translation: '漏网的字', x: 0.7, y: 0.8, w: 0.1, h: 0.1 },
    { id: 9, type: 'dialogue', text: '没有这个框', translation: '没有坐标' },
  ]);
  const parsed = parseMangaRegions(raw, { boxes: BOXES });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.regions.length, 2);
  const [first, extra] = parsed.regions;
  assert.equal(first.translation, '等一下');
  assert.equal(first.detected, true);
  assert.deepEqual(first.bubble, BOXES[0].bubble);
  assert.ok(Math.abs(first.x - 0.498) < 1e-9 && Math.abs(first.w - 0.104) < 1e-9);
  assert.equal(extra.translation, '漏网的字');
  assert.equal(extra.detected, undefined);
  assert.equal(parsed.sfx.length, 1);
  assert.equal(parsed.sfx[0].x, 0.3);
});

test('编号提示词：说明有几个框，要求按号返回，不要求估坐标', () => {
  const messages = buildMangaMessages({ dataUrl: 'data:image/jpeg;base64,AA', boxes: BOXES, targetLang: 'zh' });
  const system = messages[0].content;
  assert.match(system, /3 red boxes/);
  assert.match(system, /"id":1/);
  assert.doesNotMatch(system, /Bound only the original glyphs/);
  const ask = messages[1].content[0].text;
  assert.match(ask, /^Translate the text in boxes 1 to 3\./);
  assert.match(ask, /\n1: 50, 10, 60, 40\n2: 10, 60, 20, 70\n3: 30, 60, 40, 70$/);
  const plain = buildMangaMessages({ dataUrl: 'data:image/jpeg;base64,AA', targetLang: 'zh' });
  assert.match(plain[0].content, /Bound only the original glyphs/);
});

test('看图编排把编号框传给请求和解析', async () => {
  const seen = [];
  const outcome = await runMangaTranslation({
    dataUrl: 'data:image/jpeg;base64,AA',
    boxes: BOXES,
    complete: async (opts) => {
      seen.push(opts.boxes);
      return { content: '[{"id":2,"type":"narration","text":"名前","translation":"名字"}]', finishReason: 'stop' };
    },
  });
  assert.equal(seen[0], BOXES);
  assert.equal(outcome.action, 'ok');
  assert.equal(outcome.regions[0].detected, true);
});
