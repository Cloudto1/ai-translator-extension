/**
 * 消息与端口协议常量（background / content / popup 共用）。
 */

export const MSG = Object.freeze({
  GET_SETTINGS: 'GET_SETTINGS',
  SAVE_SETTINGS: 'SAVE_SETTINGS',
  TEST_CONNECTION: 'TEST_CONNECTION',
  OPEN_OPTIONS: 'OPEN_OPTIONS',
  // 内容脚本 -> 后台（一次性）
  CMD_TRANSLATE_PAGE: 'CMD_TRANSLATE_PAGE',
  CMD_SUMMARIZE_PAGE: 'CMD_SUMMARIZE_PAGE',
  CMD_TRANSLATE_SELECTION: 'CMD_TRANSLATE_SELECTION',
  CMD_MANGA_TRANSLATE: 'CMD_MANGA_TRANSLATE',
  STATE_CHANGED: 'STATE_CHANGED',
  // popup -> 当前标签页（只读，不经过 RUN_ON_TAB，避免为了看状态去注入脚本）
  GET_PAGE_STATUS: 'GET_PAGE_STATUS',
  // popup -> 当前标签页
  RUN_TRANSLATE_PAGE: 'RUN_TRANSLATE_PAGE',
  RUN_SUMMARIZE_PAGE: 'RUN_SUMMARIZE_PAGE',
  RUN_TRANSLATE_SELECTION: 'RUN_TRANSLATE_SELECTION',
  RUN_MANGA_TRANSLATE: 'RUN_MANGA_TRANSLATE',
  // 内容脚本请求截取它所在的标签页，后台只截发送者自己的窗口
  CAPTURE_VIEWPORT: 'CAPTURE_VIEWPORT',
  // 内容脚本开启漫画翻译时让后台先把文字检测模型加载好
  MANGA_WARMUP: 'MANGA_WARMUP',
  // 内容脚本把擦字后底下是画的一块交给后台的修复模型补，一次一块
  MANGA_INPAINT: 'MANGA_INPAINT',
  // popup -> background（由后台转发到标签页，必要时自动注入内容脚本）
  RUN_ON_TAB: 'RUN_ON_TAB',
  PING: 'PING',
  RESET_SETTINGS: 'RESET_SETTINGS',
  // 翻译缓存
  GET_CACHE_STATS: 'GET_CACHE_STATS',
  CLEAR_CACHE: 'CLEAR_CACHE',
  CACHE_CLEARED: 'CACHE_CLEARED',
});

export const PORT_NAME = 'ait-port';

/** 端口内请求类型 */
export const REQ = Object.freeze({
  TRANSLATE_TEXTS: 'TRANSLATE_TEXTS',
  TRANSLATE_ONE: 'TRANSLATE_ONE', // 流式
  SUMMARIZE: 'SUMMARIZE', // 流式
  TRANSLATE_MANGA: 'TRANSLATE_MANGA',
  ABORT: 'ABORT',
});

/** 端口内响应/事件类型 */
export const EVT = Object.freeze({
  RESULT: 'RESULT',
  DELTA: 'DELTA',
  DONE: 'DONE',
  ERROR: 'ERROR',
});
