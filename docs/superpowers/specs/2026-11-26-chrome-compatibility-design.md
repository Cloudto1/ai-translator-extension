# Chrome 兼容设计

日期：2026-11-26  
状态：已实现，待验收

## 目标

在本机已安装的 Google Chrome 上，用现有端到端用例证明《AI 翻译助手》可以加载并完成现有功能。Microsoft Edge 上的同一套用例继续能跑。只修改 Chrome 这一轮里实际失败的产品代码。安装说明按两个浏览器各自的界面文案写清楚。

## 已确认的决定

- 验收范围是现有功能在 Google Chrome 上跑通，加上安装说明。不制作 Chrome 网上应用店安装包。
- 端到端仍是现在这一套用例。用参数选择浏览器。
- `npm run test:e2e` 先跑 Chrome，再跑 Edge。另有 `test:e2e:chrome` 与 `test:e2e:edge`。
- 每个浏览器先尝试无头模式，失败再尝试有界面模式。
- 某个浏览器加载失败时，不用另一个浏览器，也不用 Playwright 自带的 Chromium 代替它报成功。
- 没有产品代码修改时，版本保持 `1.3.1`。有产品代码修改时，升到 `1.3.2`。

## 现状

- `manifest.json` 已是 Manifest V3，`minimum_chrome_version` 为 `110`。扩展页面与后台使用 `chrome.*`，没有 Edge 专有接口。
- 官网写了 Chrome 110+，安装步骤把两个浏览器都写成 Edge 的按钮名称：「开发人员模式」「加载解压缩的扩展」。
- `README.md` 的安装章节只写了 `edge://extensions/`。
- `tests/e2e.run.mjs` 按 Edge 无头、Edge 有界面、Playwright 自带 Chromium 的顺序尝试，第一个能加载扩展的环境跑完全部用例后就结束。
- 本机已安装 Google Chrome 158.0.8127.37 与 Microsoft Edge 158.0.4370.33。
- 官网验收 `tests/site.test.mjs` 与图标脚本 `tools/build-icons.mjs` 固定启动 Edge。它们不加载扩展。

## 测试启动器

改 `tests/e2e.run.mjs` 的浏览器选择，用例步骤保持原样。

命令：

```bash
node --env-file-if-exists=.env tests/e2e.run.mjs chrome
node --env-file-if-exists=.env tests/e2e.run.mjs edge
```

参数只接受 `chrome` 或 `edge`。缺省、空值或其他值时，进程以退出码 1 结束，并说明这两个合法值。

| 参数 | Playwright `channel` | 指向 |
| --- | --- | --- |
| `chrome` | `chrome` | 本机 Google Chrome |
| `edge` | `msedge` | 本机 Microsoft Edge |

同一个浏览器内的启动顺序：

1. `headless: true`（新无头模式）
2. `headless: false`

Edge 两种模式都使用现有参数：`--disable-extensions-except=<扩展根目录>` 与 `--load-extension=<扩展根目录>`。

Google Chrome 137 起，正式版会忽略 `--load-extension`（`--disable-features=DisableLoadExtensionCommandLineSwitch` 在 Chrome 158 上也不能恢复它）。`chrome` 这一轮不传这两个参数，并去掉 Playwright 默认的 `--disable-extensions`，改用 DevTools 的 `Extensions.loadUnpacked` 把扩展装进同一个 Google Chrome。这仍然是本机安装的 Google Chrome，不用 Playwright 自带的 Chromium 顶替。

第一种模式出现 Service Worker 后就用它跑完全部用例。两种模式都不能加载扩展时，这一轮失败。失败信息写出浏览器名称（Google Chrome 或 Microsoft Edge）和两种模式的失败原因。

日志标题带上当前浏览器名称。截图写到 `tests/.artifacts/chrome/` 或 `tests/.artifacts/edge/`，避免 `npm run test:e2e` 连续两轮时后一轮覆盖前一轮的同名截图。

`package.json`：

```json
"test:e2e": "node --env-file-if-exists=.env tests/e2e.run.mjs chrome && node --env-file-if-exists=.env tests/e2e.run.mjs edge",
"test:e2e:chrome": "node --env-file-if-exists=.env tests/e2e.run.mjs chrome",
"test:e2e:edge": "node --env-file-if-exists=.env tests/e2e.run.mjs edge"
```

Chrome 这一轮退出码非 0 时，`&&` 不会继续跑 Edge。

## 产品代码

先跑 `npm run test:e2e:chrome`。通过则不改 `src/` 与 `manifest.json`。

失败时只修导致失败的部分：

- 扩展加载不起来、脚本报错、功能断言失败：修对应的产品代码或测试启动器。启动器问题留在 `tests/e2e.run.mjs`，不改产品行为来迁就启动器。
- 同一失败若在 Edge 上同样出现，也修。修完后 Chrome 与 Edge 都再跑一遍。
- 纯逻辑回归放进现有 Node 测试（`tests/unit.test.mjs` 或 `tests/robustness.test.mjs`）。只在浏览器里才出现的行为，由端到端用例覆盖。

现有端到端用例不按 `Alt+Y`、`Alt+Shift+S`、`Alt+Shift+E`。这次不新增快捷键用例，也不改管理面板里关于 `Alt+Shift+T` 的提示。

## 文档

`README.md` 的「安装（Edge）」改为同时覆盖两个浏览器，配置步骤仍共用：

- Chrome：地址栏输入 `chrome://extensions/`，打开「开发者模式」，点击「加载已解压的扩展程序」，选中含 `manifest.json` 的目录。
- Edge：地址栏输入 `edge://extensions/`，打开「开发人员模式」，点击「加载解压缩的扩展」，选中同一目录。

开发与测试一节写上 `test:e2e`、`test:e2e:chrome`、`test:e2e:edge` 各自跑哪个浏览器。兼容性一节保持「Edge / Chrome 110+」。

`docs/index.html` 安装步骤里，把现在合写的开关和按钮名称拆开，使用与 README 相同的两套文案。其余官网内容不动。

## 版本号

- 只改测试启动器与文档：`manifest.json` 的 `version` 保持 `1.3.1`，官网页脚版本保持 `v1.3.1`。
- 改了 `src/` 或 `manifest.json` 里的功能字段：`version` 改为 `1.3.2`，官网页脚改为 `v1.3.2`。

## 错误处理

- 未安装对应浏览器，或扩展在两种模式下都没有 Service Worker：该轮退出码为 1，信息中含浏览器名称。
- 无头模式不能加载扩展：记录原因后改试有界面模式。
- 用例失败：沿用现有行为，打印失败名称，把失败截图放到该浏览器的截图目录，进程退出码为 1。

## 验收

实现启动器与文档后，按这个顺序执行：

1. `npm run test:e2e:chrome`
2. 若有失败，修复后重新跑第 1 步，直到通过。
3. `npm run test:e2e:edge`，确认 Edge 仍通过。
4. 若改过 `src/` 下的纯逻辑，跑 `npm run test:unit`。只改启动器与文档时也跑一遍 `npm run test:unit`，确认没有误伤。

向使用者报告：Chrome 通过条数、修过的失败、Edge 回归结果，以及版本号是否从 `1.3.1` 升到 `1.3.2`。

## 不在这次范围内

- Chrome 网上应用店的压缩包、隐私说明与商店素材。
- 改官网验收脚本和图标生成脚本的浏览器。
- 新增功能，或在 Chrome 用例通过前预改翻译、总结、存储与消息协议。

## 成功标准

- `npm run test:e2e:chrome` 在本机 Google Chrome 上退出码为 0。
- `npm run test:e2e:edge` 退出码为 0。
- README 与官网安装步骤分别写出 Chrome 与 Edge 的地址、开关名称和加载按钮名称。
- 版本号符合上一节的规则。
