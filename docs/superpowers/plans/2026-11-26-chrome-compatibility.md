# Chrome 兼容 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 让现有端到端用例在本机 Google Chrome 上跑通，并保留 Edge；安装说明按两个浏览器的真实按钮名称分开写。

**Architecture:** `tests/browser-target.mjs` 把参数 `chrome` / `edge` 映射到 Playwright 渠道。`tests/e2e.run.mjs` 只启动这一个浏览器，先无头再有界面，截图按浏览器分目录。产品代码仅在 Chrome 用例失败时修改。

**Tech Stack:** Node.js 测试运行器、Playwright `chromium.launchPersistentContext`、Manifest V3 扩展。

## Global Constraints

- 参数只接受 `chrome` 或 `edge`；缺省或其他值时退出码为 1，并说明这两个合法值。
- `chrome` 的 Playwright channel 是 `chrome`（Google Chrome）；`edge` 的 channel 是 `msedge`（Microsoft Edge）。
- 每个浏览器先 `headless: true`，失败再 `headless: false`。不用另一个浏览器或 Playwright 自带 Chromium 顶替。
- Edge 启动参数保持 `--disable-extensions-except=<扩展根目录>` 与 `--load-extension=<扩展根目录>`。
- Google Chrome 不传这两个参数。去掉 Playwright 默认的 `--disable-extensions`，用 DevTools `Extensions.loadUnpacked` 装入本机 Google Chrome。
- 截图目录为 `tests/.artifacts/chrome/` 与 `tests/.artifacts/edge/`。
- `npm run test:e2e` 先 Chrome 再 Edge；Chrome 退出码非 0 时不跑 Edge。
- 不改 `tests/site.test.mjs` 与 `tools/build-icons.mjs` 的浏览器。
- 不新增快捷键用例，不改 `Alt+Shift+T` 提示。
- Chrome 用例通过前不改 `src/` 与 `manifest.json`。
- 没有产品代码修改时版本保持 `1.3.1`；改了 `src/` 或 manifest 功能字段时升到 `1.3.2`，官网页脚同步。
- Chrome 安装文案：`chrome://extensions/`、「开发者模式」、「加载已解压的扩展程序」。
- Edge 安装文案：`edge://extensions/`、「开发人员模式」、「加载解压缩的扩展」。
- 不提交 git，除非使用者明确要求。

---

### Task 1: 浏览器参数

**Files:**
- Create: `tests/browser-target.mjs`
- Create: `tests/browser-target.test.mjs`
- Modify: `package.json`
- Modify: `tests/e2e.run.mjs`

**Interfaces:**
- Consumes: `process.argv[2]`
- Produces: `resolveBrowserTarget(arg) => { id, channel, name } | null`

- [x] **Step 1: 写解析函数与失败测试**

`tests/browser-target.mjs` 导出 `resolveBrowserTarget`。`tests/browser-target.test.mjs` 断言 `chrome` → channel `chrome`、名称 `Google Chrome`；`edge` → channel `msedge`、名称 `Microsoft Edge`；`undefined`、`''`、`chromium` 返回 `null`。再用 `spawnSync` 执行 `node tests/e2e.run.mjs`（无参数），期望退出码 1，输出同时含 `chrome` 与 `edge`。

- [x] **Step 2: 把参数接到端到端入口**

`tests/e2e.run.mjs` 在创建截图目录之前调用 `resolveBrowserTarget(process.argv[2])`。结果为 `null` 时向 stderr 写 `请指定浏览器：chrome 或 edge。例如：node tests/e2e.run.mjs chrome` 并 `process.exit(1)`。合法时截图目录为 `tests/.artifacts/<id>/`。

- [x] **Step 3: 跑解析测试**

Run: `node --test tests/browser-target.test.mjs`  
Expected: 2 项通过，退出码 0。

### Task 2: 只启动指定浏览器

**Files:**
- Modify: `tests/e2e.run.mjs`（`main` 内启动循环，约 308–360 行）

**Interfaces:**
- Consumes: Task 1 的 `target.channel`、`target.name`、`target.id`
- Produces: 加载成功后的 `ctx` 与 `sw`；失败时抛出含浏览器名称和两种模式原因的错误

- [x] **Step 1: 替换启动循环**

日志标题改为 `AI 翻译助手 · ${target.name} 端到端测试`。模式列表只有两项：`${target.name} 无头模式`（`headless: true`）与 `${target.name} 有界面模式`（`headless: false`），`channel` 固定为 `target.channel`。删除「Chromium 无头模式」。每种失败记入原因数组；无头失败后关闭已打开的上下文再试有界面。两种都失败时 `assert` 信息包含 `target.name` 和两条原因。

- [x] **Step 2: 更新 package.json 脚本**

```json
"test:e2e": "node --env-file-if-exists=.env tests/e2e.run.mjs chrome && node --env-file-if-exists=.env tests/e2e.run.mjs edge",
"test:e2e:chrome": "node --env-file-if-exists=.env tests/e2e.run.mjs chrome",
"test:e2e:edge": "node --env-file-if-exists=.env tests/e2e.run.mjs edge"
```

`test` 与 `test:unit` 加入 `tests/browser-target.test.mjs`。

### Task 3: 安装说明

**Files:**
- Modify: `README.md`
- Modify: `docs/index.html`（安装步骤第 2、3 步）

- [x] **Step 1: README**

「安装（Edge）」改为「安装（Chrome / Edge）」，按 Global Constraints 的两套文案分开写，后面的 API 配置步骤保持共用。管理面板的打开方式补上 Chrome 的 `chrome://extensions/` → 详情 → 扩展程序选项，并保留 Edge 的「详细信息 / 扩展选项」。开发与测试写明三条 e2e 命令。项目结构里 `e2e.run.mjs` 改为 Chrome / Edge。兼容性一节保持「Edge / Chrome 110+」。

- [x] **Step 2: 官网**

`docs/index.html` 安装第 2、3 步使用与 README 相同的地址、开关名称和按钮名称。其余官网内容不动。

### Task 4: 验收

- [x] **Step 1: `npm run test:unit`**，期望退出码 0。
- [x] **Step 2: `npm run test:e2e:chrome`**。失败则只修导致失败的产品代码或启动器，再跑到退出码 0。启动器问题不改产品行为。
- [x] **Step 3: `npm run test:e2e:edge`**，期望退出码 0。
- [x] **Step 4: 版本号。** 未改 `src/` 与 manifest 功能字段则保持 `1.3.1`。改了则 manifest 与官网页脚改为 `1.3.2`。
- [x] **Step 5: 向使用者报告 Chrome 通过条数、修过的失败、Edge 回归结果和版本号。**
