# 漫画翻译 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在当前漫画页的对白和旁白上盖译文，拟声词不动；开启后跟随翻页，再点一次关闭。

**Architecture:** 纯逻辑在 `src/lib/manga.js`（无依赖，内容脚本动态导入）。看图请求由后台 `runMangaTranslation` 编排，一页最多两次。内容脚本只处理顶层 `canvas` / `img` 上已经画出来的像素，盖层放在现有 Shadow DOM 里。

**Tech Stack:** Manifest V3、现有 Chat Completions 客户端、Node 测试、Playwright 端到端（本地 mock）。

## Global Constraints

- 气泡和旁白只留译文。不跟页面翻译方式联动。
- 拟声词不盖。
- 开启后跟随新页面。再点一次关闭并去掉遮盖。本次页面内存缓存最多 30 页，关闭不清除缓存。
- 一页一次视觉请求；截断、JSON 失败、`detail` 不被接受，这三种重试互斥，一页最多两次请求。
- 内容审核拒绝：提示「这一页被模型服务商拒绝了，已跳过」，记住指纹，跟随继续。不改提示词、不打码、不裁图重试。
- 模型不支持看图、未配置、401、403、网络失败：关闭跟随。
- 不解密、不下载整话、不进 iframe、不翻译 CSS 背景图。
- 不把图片写入历史、存储或日志。
- 版本升到 `1.3.2`。不新增浏览器权限。默认快捷键 `Alt+Shift+M`。
- 不提交 git，除非使用者明确要求。

---

### Task 1: 纯逻辑

**Files:**
- Create: `src/lib/manga.js`
- Create: `tests/manga.test.mjs`
- Modify: `package.json`

- [x] 写失败测试：筛选画面、解析、扩框、中位色、FNV-1a、审核分类、最多两次请求、缓存后缀。
- [x] 实现 `src/lib/manga.js` 直到 `node --test tests/manga.test.mjs` 通过。

### Task 2: 协议、历史、提示词、看图调用

**Files:**
- Modify: `src/lib/protocol.js`、`access.js`、`config.js`、`history.js`、`prompts.js`、`api.js`、`translate.js`
- Modify: `tests/unit.test.mjs`、`tests/robustness.test.mjs`

- [x] `manga` 历史类型保留；`shortcutManga` 默认 `Alt+Shift+M`；`message.refusal` 回传；`buildMangaMessages` 与 `translateMangaImage`。

### Task 3: 后台、内容脚本、弹窗、文档

**Files:**
- Modify: `src/background/service-worker.js`、`src/content/content.js`、`src/popup/*`、`src/options/*`、`manifest.json`、`README.md`、`docs/index.html`

- [x] 入口、截图兜底、跟随、遮盖、拒绝时不关闭跟随。

### Task 4: 端到端

**Files:**
- Modify: `tests/e2e.run.mjs`

- [x] 本地假漫画页：译文出现、拟声词不出现、再点关闭、换页再请求、切回不重复请求、拒绝继续跟随、不支持看图则关闭跟随。
- [x] `npm run test:unit`，再跑 Chrome 与 Edge 端到端。
