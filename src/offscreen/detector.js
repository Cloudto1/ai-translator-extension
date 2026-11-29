import * as ort from '../../vendor/ort/ort.wasm.min.mjs';
import { createDetector } from './detect-core.js';
import { createInpainter } from './inpaint-core.js';
import { base64ToBytes, bytesToBase64 } from '../lib/manga.js';

// 离屏页不是跨源隔离的，用不了 SharedArrayBuffer，只能单线程
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');

const detect = createDetector(ort, chrome.runtime.getURL('vendor/manga-detector/detector-v4-s_int8.onnx'));
const inpaint = createInpainter(ort, chrome.runtime.getURL('vendor/migan/migan_pipeline_v2.onnx'));
// 页面一建好就加载模型，第一页截图到的时候不用再等
let queue = detect.warm();

const handlers = {
  DETECT: (msg) => detect(String(msg.image || '')),
  INPAINT: async (msg) => {
    const width = Number(msg.width) || 0;
    const height = Number(msg.height) || 0;
    const result = await inpaint({ width, height, rgb: base64ToBytes(msg.rgb), mask: base64ToBytes(msg.mask) });
    return { result: bytesToBase64(result) };
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'manga-detector') return false;
  if (msg.type === 'PING') {
    sendResponse({ ok: true });
    return false;
  }
  const handler = handlers[msg.type];
  if (!handler) return false;
  const started = performance.now();
  // wasm 是单线程的，检测和补图排同一个队，一个一个来
  const job = queue.then(() => handler(msg));
  queue = job.catch(() => {});
  job
    .then((res) => sendResponse({ ok: true, ...res, ms: Math.round(performance.now() - started) }))
    .catch((err) => sendResponse({ ok: false, message: String(err?.message || err) }));
  return true;
});
