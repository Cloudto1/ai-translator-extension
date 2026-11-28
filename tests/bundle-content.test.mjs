import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBundledLibs } from '../tools/bundle-content-libs.mjs';

test('内容脚本库包和 src/lib 一致，而且能当普通脚本执行', () => {
  const norm = (text) => text.replace(/\r\n/g, '\n');
  const built = norm(buildBundledLibs());
  const current = norm(readFileSync(new URL('../src/content/bundled-libs.js', import.meta.url), 'utf8'));
  assert.equal(current, built, 'src/content/bundled-libs.js 过期了。请运行：node tools/bundle-content-libs.mjs');
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  // eslint-disable-next-line no-new-func
  new Function('globalThis', built)(sandbox);
  assert.equal(typeof sandbox.__AIT_LIBS__.remember.numberSkeleton, 'function');
  assert.equal(typeof sandbox.__AIT_LIBS__.manga.planMangaPage, 'function');
  assert.equal(sandbox.__AIT_LIBS__.remember.numberSkeleton('第12话'), '第0话');
});
