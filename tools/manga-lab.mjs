/**
 * 漫画嵌字本地调试：截图 → 本地检测标号 → 真实模型翻译 → 擦字嵌字 → 存成图。
 * 模型回复按图片缓存在 tests/.artifacts/lab/，之后只调排版时不再请求模型（加 --fresh 重新请求）。
 *
 *   node --env-file=.env tools/manga-lab.mjs <截图...> [--crop=x0,y0,x1,y1] [--scale=2] [--fresh] [--compare]
 *
 * -out 和扩展一样会用 MI-GAN 补底；--compare 另出一张只靠插值补底的 -plain 对比。
 * 需要 .env 里的 AIT_API_KEY / AIT_BASE_URL / AIT_MODEL。只在本机用，不进扩展。
 */
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { runMangaTranslation } from '../src/lib/manga.js';
import { translateMangaImage } from '../src/lib/translate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = resolve(root, 'tests/.artifacts/lab');
mkdirSync(outDir, { recursive: true });

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}`))?.split('=')[1];
const files = args.filter((a) => !a.startsWith('--'));
const crop = flag('crop') ? flag('crop').split(',').map(Number) : null;
const scale = Number(flag('scale') || 2);
const fresh = args.includes('--fresh');
const compare = args.includes('--compare');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const path = resolve(root, `.${decodeURIComponent(new URL(req.url, 'http://x').pathname)}`);
  if (!path.startsWith(root) || !existsSync(path)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader('Content-Type', TYPES[extname(path)] || 'application/octet-stream');
  res.end(readFileSync(path));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const content = readFileSync(resolve(root, 'src/content/content.js'), 'utf8');
const font = content.match(/^ {2}const MANGA_FONT = .*$/m)[0];
const start = content.indexOf('  function composeMangaPage(');
const end = content.indexOf('  function placeMangaBoxes(');
const composeSource = `${font}\n${content.slice(start, end)}`;

const settings = {
  apiKey: process.env.AIT_API_KEY || '',
  baseUrl: process.env.AIT_BASE_URL || 'https://api.deepseek.com',
  model: process.env.AIT_MODEL || 'deepseek-flash',
  disableThinking: true,
};

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('页面错误：', err.message));
  await page.goto(`${base}/tools/manga-lab.html`);
  await page.waitForFunction(() => window.labReady === true);
  for (const file of files) {
    const name = basename(file, extname(file));
    const src = `data:image/png;base64,${readFileSync(file).toString('base64')}`;
    const pageUrl = await page.evaluate(([s, c, k]) => window.labPrepare(s, c, k), [src, crop, scale]);
    writeFileSync(resolve(outDir, `${name}-in.png`), Buffer.from(pageUrl.split(',')[1], 'base64'));
    const t0 = Date.now();
    const { boxes, marked } = await page.evaluate((s) => window.labDetect(s), pageUrl);
    console.log(`${name}: 检测 ${boxes.length} 个框，${Date.now() - t0}ms`);
    if (marked) writeFileSync(resolve(outDir, `${name}-marked.jpg`), Buffer.from(marked.split(',')[1], 'base64'));

    const cacheFile = resolve(outDir, `${name}-llm.json`);
    let outcome;
    if (!fresh && existsSync(cacheFile)) {
      outcome = JSON.parse(readFileSync(cacheFile, 'utf8'));
    } else {
      const t1 = Date.now();
      outcome = await runMangaTranslation({
        dataUrl: boxes.length ? marked : pageUrl,
        boxes: boxes.length ? boxes : null,
        sourceLang: 'auto',
        targetLang: 'zh',
        complete: (opts) => translateMangaImage(settings, opts),
      });
      console.log(`  模型 ${Date.now() - t1}ms，结果 ${outcome.action} ${outcome.message || ''}`);
      writeFileSync(cacheFile, JSON.stringify(outcome, null, 2));
    }
    for (const r of outcome.regions || []) console.log(`  [${r.type}] ${r.text} → ${r.translation}`);
    const runs = compare ? [['out', true], ['plain', false]] : [['out', true]];
    for (const [suffix, inpaint] of runs) {
      const done = await page.evaluate(
        ([s, r, x, c, k]) => window.labCompose(s, r, x, c, k),
        [pageUrl, outcome.regions || [], outcome.sfx || [], composeSource, inpaint],
      );
      const fix = inpaint ? `，其中 MI-GAN 补 ${done.holes} 处 ${done.inpaintMs}ms` : '，不补图';
      console.log(`  擦字排版 ${done.ms}ms${fix}（${done.size}）`);
      writeFileSync(resolve(outDir, `${name}-${suffix}.png`), Buffer.from(done.url.split(',')[1], 'base64'));
      console.log(`  → tests/.artifacts/lab/${name}-${suffix}.png`);
    }
  }
} finally {
  await browser.close();
  server.close();
}
