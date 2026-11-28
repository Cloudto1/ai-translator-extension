import * as ort from '../../vendor/ort/ort.wasm.min.mjs';
import { createDetector } from './detect-core.js';

// 离屏页不是跨源隔离的，用不了 SharedArrayBuffer，只能单线程
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');

const detect = createDetector(ort, chrome.runtime.getURL('vendor/manga-detector/detector-v4-s_int8.onnx'));
let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'manga-detector') return false;
  if (msg.type === 'PING') {
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type !== 'DETECT') return false;
  const started = performance.now();
  // 同一个会话不能并发 run，排队一张一张来
  const job = queue.then(() => detect(String(msg.image || '')));
  queue = job.catch(() => {});
  job
    .then((res) => sendResponse({ ok: true, ...res, ms: Math.round(performance.now() - started) }))
    .catch((err) => sendResponse({ ok: false, message: String(err?.message || err) }));
  return true;
});
