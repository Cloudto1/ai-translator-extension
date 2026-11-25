/** 端到端测试要启动的本机浏览器。channel 是 Playwright 的渠道名。 */

export const BROWSER_TARGETS = Object.freeze({
  chrome: Object.freeze({ id: 'chrome', channel: 'chrome', name: 'Google Chrome' }),
  edge: Object.freeze({ id: 'edge', channel: 'msedge', name: 'Microsoft Edge' }),
});

/**
 * @param {string | undefined} arg 命令行参数，只接受 chrome 或 edge
 * @returns {{ id: 'chrome' | 'edge', channel: string, name: string } | null}
 */
export function resolveBrowserTarget(arg) {
  if (arg === 'chrome' || arg === 'edge') return BROWSER_TARGETS[arg];
  return null;
}
