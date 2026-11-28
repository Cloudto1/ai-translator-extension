import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';

// 扩展只带纯 WASM 版的 onnxruntime-web（离屏页单线程跑漫画文字检测），不带 WebGPU 等变体。
// 升级 onnxruntime-web 后重新运行：node tools/vendor-ort.mjs
const from = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url);
const to = new URL('../vendor/ort/', import.meta.url);
mkdirSync(to, { recursive: true });
for (const name of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  copyFileSync(new URL(name, from), new URL(name, to));
}
const { version } = JSON.parse(readFileSync(new URL('../node_modules/onnxruntime-web/package.json', import.meta.url), 'utf8'));
console.log(`vendor/ort <- onnxruntime-web ${version}`);
