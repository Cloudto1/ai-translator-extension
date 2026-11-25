import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBrowserTarget } from './browser-target.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('resolveBrowserTarget 只接受 chrome 与 edge', () => {
  assert.equal(resolveBrowserTarget('chrome')?.channel, 'chrome');
  assert.equal(resolveBrowserTarget('chrome')?.name, 'Google Chrome');
  assert.equal(resolveBrowserTarget('chrome')?.id, 'chrome');
  assert.equal(resolveBrowserTarget('edge')?.channel, 'msedge');
  assert.equal(resolveBrowserTarget('edge')?.name, 'Microsoft Edge');
  assert.equal(resolveBrowserTarget('edge')?.id, 'edge');
  assert.equal(resolveBrowserTarget(undefined), null);
  assert.equal(resolveBrowserTarget(''), null);
  assert.equal(resolveBrowserTarget('chromium'), null);
});

test('e2e 未指定浏览器时退出码为 1，并写出合法参数', () => {
  const result = spawnSync(process.execPath, ['tests/e2e.run.mjs'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /chrome/);
  assert.match(output, /edge/);
});
