import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// 内容脚本是普通脚本，不能 import，也不能 eval。
// 把 remember.js / manga.js 收成一份没有 export 的脚本，注入时排在内容脚本前面。
function stripExports(source) {
  const names = [];
  const code = source
    .replace(/^export\s+async\s+function\s+([A-Za-z0-9_]+)/gm, (_, name) => {
      names.push(name);
      return `async function ${name}`;
    })
    .replace(/^export\s+function\s+([A-Za-z0-9_]+)/gm, (_, name) => {
      names.push(name);
      return `function ${name}`;
    })
    .replace(/^export\s+const\s+([A-Za-z0-9_]+)\s*=/gm, (_, name) => {
      names.push(name);
      return `const ${name} =`;
    });
  if (!names.length) throw new Error('模块没有导出');
  return { code, names };
}

export function buildBundledLibs() {
  const read = (url) => readFileSync(url, 'utf8').replace(/\r\n/g, '\n');
  const remember = stripExports(read(new URL('../src/lib/remember.js', import.meta.url)));
  const manga = stripExports(read(new URL('../src/lib/manga.js', import.meta.url)));
  return `/* 由 tools/bundle-content-libs.mjs 生成。改 src/lib 后请重新运行该脚本。 */
(() => {
  const remember = (() => {
${remember.code}
    return { ${remember.names.join(', ')} };
  })();
  const manga = (() => {
${manga.code}
    return { ${manga.names.join(', ')} };
  })();
  globalThis.__AIT_LIBS__ = { remember, manga };
})();
`;
}

const outPath = new URL('../src/content/bundled-libs.js', import.meta.url);
const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && process.argv.includes('--check')) {
  const current = readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n');
  if (current !== buildBundledLibs()) {
    console.error('src/content/bundled-libs.js 过期了。请运行：node tools/bundle-content-libs.mjs');
    process.exit(1);
  }
} else if (isMain) {
  writeFileSync(outPath, buildBundledLibs());
}
