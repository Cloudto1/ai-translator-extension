import test from 'node:test';
import assert from 'node:assert/strict';
import { numberSkeleton, adaptRemembered } from '../src/lib/remember.js';

test('数字变化后仍能套用同一句译文', () => {
  assert.equal(numberSkeleton('to GPU 5.9 MB/s'), numberSkeleton('to GPU 0.4 MB/s'));
  assert.equal(adaptRemembered('到 GPU 的速度 5.9 MB/秒', 'to GPU 0.4 MB/s'), '到 GPU 的速度 0.4 MB/秒');
  assert.equal(adaptRemembered('8 个核心 · 16 个线程', '22 cores · 16 threads'), '22 个核心 · 16 个线程');
});

test('没有数字的句子原样返回，数字个数对不上则放弃', () => {
  assert.equal(adaptRemembered('解码', 'Decode'), '解码');
  assert.equal(adaptRemembered('第四代', 'Gen5'), '');
});
