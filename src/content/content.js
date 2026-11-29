/**
 * 内容脚本：全页面翻译 / 划词翻译 / 网页总结。
 * 所有 AI 请求都通过端口转发给后台 Service Worker。
 * UI 全部渲染在 Shadow DOM 中，避免与宿主页面样式互相干扰。
 */

(async () => {
  'use strict';

  if (window.__AIT_LOADED__) {
    return;
  }
  window.__AIT_LOADED__ = true;

  const PORT_NAME = 'ait-port';
  const REQ = {
    TRANSLATE_TEXTS: 'TRANSLATE_TEXTS',
    TRANSLATE_ONE: 'TRANSLATE_ONE',
    SUMMARIZE: 'SUMMARIZE',
    TRANSLATE_MANGA: 'TRANSLATE_MANGA',
    ABORT: 'ABORT',
  };
  const EVT = { RESULT: 'RESULT', DELTA: 'DELTA', ERROR: 'ERROR' };
  const MSG = {
    GET_SETTINGS: 'GET_SETTINGS',
    CMD_TRANSLATE_PAGE: 'CMD_TRANSLATE_PAGE',
    CMD_SUMMARIZE_PAGE: 'CMD_SUMMARIZE_PAGE',
    CMD_TRANSLATE_SELECTION: 'CMD_TRANSLATE_SELECTION',
    CMD_MANGA_TRANSLATE: 'CMD_MANGA_TRANSLATE',
    RUN_TRANSLATE_PAGE: 'RUN_TRANSLATE_PAGE',
    RUN_SUMMARIZE_PAGE: 'RUN_SUMMARIZE_PAGE',
    RUN_TRANSLATE_SELECTION: 'RUN_TRANSLATE_SELECTION',
    RUN_MANGA_TRANSLATE: 'RUN_MANGA_TRANSLATE',
    CAPTURE_VIEWPORT: 'CAPTURE_VIEWPORT',
    MANGA_WARMUP: 'MANGA_WARMUP',
    MANGA_INPAINT: 'MANGA_INPAINT',
    CACHE_CLEARED: 'CACHE_CLEARED',
    GET_STATE: 'GET_STATE',
    GET_PAGE_STATUS: 'GET_PAGE_STATUS',
  };

  // 单轮「整页翻译」最多新收集多少处文本。一轮 = 一次请求，上限是为了让每次请求有界。
  // 额度只统计「新收集」的节点：已翻译的节点不占额度，否则扫描永远从页面顶部开始、
  // 开头就把额度耗尽，下面的内容再点多少次也够不到（表现为「只翻译了一半」）。
  const ROUND_MAX_NEW_NODES = 1500;
  // 判断「页面后面还有没有未译内容」时最多多探多少个节点，避免为了一句提示遍历整页
  const PENDING_PROBE_NODES = 3000;
  // 单次整页翻译的处数上限兜底值（设置项 pageTranslateLimit 缺省时用）
  const DEFAULT_PAGE_LIMIT = 3000;
  // 「无响应」超时：只要后台还在回传进度 / 流式片段就会续期，所以它衡量的是「多久没动静」，
  // 而不是整次请求的总时长——一轮整页翻译有十几批要跑，总时长很容易超过任何固定值。
  const REQUEST_TIMEOUT_MS = 180000;

  /* ---------------------------------------------------------------- */
  /* 与后台通信                                                        */
  /* ---------------------------------------------------------------- */

  let port = null;
  let seq = 0;
  const pending = new Map();

  function failPending(message) {
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
  }

  function ensurePort() {
    if (port) return port;
    port = chrome.runtime.connect({ name: PORT_NAME });
    port.onMessage.addListener((msg) => {
      const entry = pending.get(msg?.id);
      if (!entry) return;
      if (msg.type === 'PROGRESS') {
        entry.arm();
        entry.handlers?.onProgress?.(msg.data);
      } else if (msg.type === EVT.DELTA) {
        entry.arm();
        entry.handlers?.onDelta?.(msg.data);
      } else if (msg.type === EVT.RESULT) {
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg.data);
      } else if (msg.type === EVT.ERROR) {
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        const err = new Error(msg.data?.message || '请求失败');
        err.code = msg.data?.code;
        entry.reject(err);
      }
    });
    port.onDisconnect.addListener(() => {
      // 必须读掉 lastError，否则浏览器会把断开记成「未检查的错误」
      void chrome.runtime.lastError;
      port = null;
      failPending('与后台连接已断开，请刷新页面后重试。');
    });
    return port;
  }

  // 页面进入往返缓存前自己断开长连接。等浏览器去掐，就会弹出
  // “The page keeping the extension port is moved into back/forward cache”。
  // 从缓存恢复后 port 已是 null，下次翻译会重新连接。
  window.addEventListener('pagehide', () => {
    const current = port;
    if (!current) return;
    port = null;
    failPending('与后台连接已断开，请刷新页面后重试。');
    try {
      current.disconnect();
    } catch {
      /* 端口已经断开 */
    }
  });

  function startRequest(type, payload, handlers = {}) {
    const id = `r${Date.now().toString(36)}-${++seq}`;
    const body = { ...(payload || {}) };
    // 附带页面信息，供后台写入翻译历史
    if (!body.meta) body.meta = { url: location.href, title: document.title };
    const promise = new Promise((resolve, reject) => {
      const entry = { resolve, reject, handlers, timer: null, arm: null };
      entry.arm = () => {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          pending.delete(id);
          // 后台那边可能还在跑：不通知它停下，模型会继续消耗 Token，结果却再也没人接收
          try {
            ensurePort().postMessage({ id: `abort-${id}`, type: REQ.ABORT, payload: { targetId: id } });
          } catch {
            /* 端口已断开，后台随之会中止 */
          }
          const err = new Error('请求超时，请检查网络或 API 配置。');
          err.code = 'TIMEOUT';
          reject(err);
        }, REQUEST_TIMEOUT_MS);
      };
      pending.set(id, entry);
      entry.arm();
      try {
        ensurePort().postMessage({ id, type, payload: body });
      } catch (err) {
        pending.delete(id);
        clearTimeout(entry.timer);
        // 扩展被重载 / 更新后，页面里残留的旧脚本再也连不上后台
        reject(
          /context invalidated/i.test(err?.message || '')
            ? new Error('扩展已更新或被重新加载，请刷新当前页面后重试。')
            : err,
        );
      }
    });
    return {
      id,
      promise,
      abort() {
        try {
          ensurePort().postMessage({ id: `abort-${id}`, type: REQ.ABORT, payload: { targetId: id } });
        } catch {
          /* ignore */
        }
      },
    };
  }

  async function sendMessage(message) {
    try {
      const res = await chrome.runtime.sendMessage(message);
      return res;
    } catch (err) {
      return { ok: false, message: err?.message || '扩展后台不可用' };
    }
  }

  let settingsCache = null;

  /**
   * 会话内翻译记忆：同一个目标语言下，重复出现的原文直接复用上次译文，不再发请求。
   * 页面里导航项、按钮文案这类重复短文本很多，命中后是零延迟。
   */
  let watchMemory = { lang: '', map: new Map(), skel: new Map() };

  async function getSettings(force = false) {
    if (settingsCache && !force) return settingsCache;
    const res = await sendMessage({ type: MSG.GET_SETTINGS });
    settingsCache = res?.ok ? res.settings : { targetLang: 'zh', pageMode: 'replace', disableThinking: true };
    return settingsCache;
  }

  chrome.storage?.onChanged?.addListener((changes) => {
    // 只认设置本身的变更。历史记录写在 local，若不过滤会把翻译记忆一起清掉
    if (!changes || !changes.ait_settings) return;
    settingsCache = null;
    // 语言等设置可能被改过，旧译文不再可信，整块丢弃
    watchMemory = { lang: '', map: new Map(), skel: new Map() };
    getSettings(true);
  });

  /* ---------------------------------------------------------------- */
  /* Shadow DOM UI                                                     */
  /* ---------------------------------------------------------------- */

  const STYLES = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    /* Shadow DOM 环境下 [hidden] 会被下方的 display 规则覆盖，必须显式声明 */
    [hidden] { display: none !important; }
    /* 图标：与扩展页同规范 —— 内联 SVG 符号表，stroke 随 currentColor */
    .ait-sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
    .ait-icon {
      display: block; flex: none;
      width: 14px; height: 14px;
      fill: none; stroke: currentColor;
      stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round;
    }
    .ait-root {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB",
        "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
      font-size: 13px;
      line-height: 1.6;
      color: #0f172a;
      --ait-primary: #3d4bd1;
      --ait-primary-weak: rgba(61, 75, 209, 0.1);
      --ait-primary-line: rgba(61, 75, 209, 0.45);
      --ait-on-primary: #ffffff;
      --ait-primary-hover: #2f3bb0;
      --ait-border: #e2e8f0;
      --ait-surface: #ffffff;
      --ait-muted: #475569;
      --ait-err: #dc2626;
      --ait-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(15, 23, 42, 0.08);
    }
    @media (prefers-color-scheme: dark) {
      .ait-root {
        color: #e5e7eb;
        --ait-primary: #9aa6ff;
        --ait-primary-weak: rgba(107, 122, 255, 0.18);
        --ait-primary-line: rgba(154, 166, 255, 0.5);
        --ait-on-primary: #0b0f2e;
        --ait-primary-hover: #b4bdff;
        --ait-border: rgba(148, 163, 184, 0.24);
        --ait-surface: #1b1e27;
        --ait-muted: #9aa3b2;
        --ait-err: #fca5a5;
        --ait-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.35);
      }
    }
    button { font: inherit; cursor: pointer; border: none; background: none; color: inherit; }
    .ait-float {
      position: fixed;
      z-index: 2147483646;
      background: var(--ait-surface);
      border: 1px solid var(--ait-border);
      border-radius: 14px;
      box-shadow: var(--ait-shadow);
    }
    .ait-toast-wrap {
      position: fixed;
      top: 16px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 2147483647;
      display: flex;
      flex-direction: column;
      gap: 8px;
      align-items: center;
      pointer-events: none;
    }
    .ait-toast {
      pointer-events: auto;
      background: var(--ait-surface);
      border: 1px solid var(--ait-border);
      box-shadow: var(--ait-shadow);
      border-radius: 10px;
      padding: 9px 14px;
      max-width: 460px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .ait-toast.err { border-color: #f87171; color: var(--ait-err); }

    .ait-progress {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 9px 12px;
      min-width: 260px;
      top: 14px;
      left: 50%;
      transform: translateX(-50%);
      border-radius: 999px;
    }
    .ait-bar { flex: 1; height: 5px; border-radius: 4px; background: var(--ait-primary-weak); overflow: hidden; }
    .ait-bar > i { display: block; height: 100%; width: 0%; border-radius: 4px; background: var(--ait-primary); transition: width .25s ease; }
    .ait-progress .ait-label { color: var(--ait-muted); white-space: nowrap; }
    .ait-textbtn { color: var(--ait-primary); padding: 2px 4px; border-radius: 6px; white-space: nowrap; }
    .ait-textbtn:hover { background: var(--ait-primary-weak); }

    .ait-selbtn {
      display: flex; align-items: center; gap: 6px;
      padding: 7px 12px; border-radius: 999px;
      border: none;
      font-weight: 600; color: var(--ait-on-primary); background: var(--ait-primary);
      box-shadow: var(--ait-shadow); white-space: nowrap;
    }
    /* 实心填充上换实色，不用 filter: brightness()——深色下底色是亮青，brightness 会算错 */
    .ait-selbtn:hover { background: var(--ait-primary-hover); }
    .ait-selbtn:focus-visible { outline: 2px solid var(--ait-primary); outline-offset: 2px; }
    .ait-selbtn, .ait-iconbtn, .ait-textbtn {
      transition: background-color .18s cubic-bezier(.22,1,.36,1), color .18s cubic-bezier(.22,1,.36,1), transform .14s cubic-bezier(.22,1,.36,1);
    }
    .ait-selbtn:active, .ait-iconbtn:active, .ait-textbtn:active { transform: scale(.96); }
    .ait-selbtn:not([hidden]) { animation: ait-pop .2s cubic-bezier(.22,1,.36,1); }
    .ait-card:not([hidden]) { animation: ait-pop .22s cubic-bezier(.22,1,.36,1); }
    .ait-panel:not([hidden]) { animation: ait-drawer .28s cubic-bezier(.22,1,.36,1); }
    .ait-toast { animation: ait-toast-in .22s cubic-bezier(.22,1,.36,1); }
    @keyframes ait-pop { from { opacity: 0; transform: translateY(6px) scale(.96); } to { opacity: 1; transform: none; } }
    @keyframes ait-drawer { from { opacity: 0; transform: translateX(18px); } to { opacity: 1; transform: none; } }
    @keyframes ait-toast-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }

    .ait-card { width: 380px; max-width: min(88vw, 380px); overflow: hidden; }
    .ait-head {
      display: flex; align-items: center; gap: 8px;
      padding: 9px 12px; border-bottom: 1px solid var(--ait-border);
    }
    .ait-title { font-weight: 600; flex: 1; display: flex; align-items: center; gap: 6px; }
    .ait-tag {
      font-weight: 500; font-size: 11px; padding: 1px 6px; border-radius: 999px;
      background: var(--ait-primary-weak); color: var(--ait-primary);
    }
    .ait-iconbtn { padding: 4px 8px; border-radius: 7px; color: var(--ait-muted); font-size: 12px; }
    .ait-iconbtn:hover { background: var(--ait-primary-weak); color: var(--ait-primary); }
    .ait-body { padding: 11px 13px; max-height: 46vh; overflow: auto; white-space: pre-wrap; word-break: break-word; }
    .ait-orig { padding: 9px 13px; color: var(--ait-muted); border-bottom: 1px dashed var(--ait-border); max-height: 22vh; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: 12px; }
    .ait-foot { padding: 7px 12px; border-top: 1px solid var(--ait-border); color: var(--ait-muted); font-size: 11px; display: flex; justify-content: space-between; gap: 8px; }
    .ait-dots::after { content: ''; animation: ait-dots 1.2s steps(4, end) infinite; }
    @keyframes ait-dots { 0% { content: ''; } 25% { content: '.'; } 50% { content: '..'; } 75% { content: '...'; } }

    .ait-panel {
      position: fixed; top: 0; right: 0; bottom: 0; width: 420px; max-width: 94vw;
      display: flex; flex-direction: column; border-radius: 0;
      border-left: 1px solid var(--ait-border);
      z-index: 2147483646;
    }
    .ait-panel .ait-body { max-height: none; flex: 1; font-size: 13.5px; }
    .ait-h { font-weight: 700; margin: 10px 0 6px; }
    .ait-h:first-child { margin-top: 0; }
    .ait-p { margin: 0 0 7px; }
    .ait-li { display: flex; gap: 8px; margin: 0 0 6px; }
    .ait-li .ait-dot { color: var(--ait-primary); flex: none; }
    .ait-li .ait-num { font-weight: 600; min-width: 14px; }
    .ait-gap { height: 6px; }
    .ait-manga { position: fixed; inset: 0; z-index: 2147483645; pointer-events: none; }
    .ait-manga-box {
      position: absolute; display: block; pointer-events: none;
      background: transparent; padding: 0; margin: 0; border: 0;
    }
    .ait-manga-tag {
      position: absolute; display: block; pointer-events: auto; cursor: help;
      max-width: 160px; padding: 2px 8px; border-radius: 999px;
      background: #fff; color: #1f2430; border: 1px solid var(--ait-primary-line, #e5c8d4);
      box-shadow: 0 2px 8px rgba(0, 0, 0, .22);
      font: 700 13px/1.4 "Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
      white-space: nowrap; text-align: center;
    }
    .ait-manga-tag .ait-manga-note {
      display: none; position: absolute; left: 50%; top: calc(100% + 6px); transform: translateX(-50%);
      width: max-content; max-width: 220px; padding: 6px 9px; border-radius: 8px;
      background: rgba(30, 32, 40, .94); color: #fff; font-weight: 400; font-size: 12px; line-height: 1.5;
      white-space: normal; text-align: left;
    }
    .ait-manga-tag.ait-up .ait-manga-note { top: auto; bottom: calc(100% + 6px); }
    .ait-manga-tag:hover .ait-manga-note { display: block; }
    .ait-manga-tag .ait-manga-from { opacity: .55; font-weight: 400; font-size: 11px; margin-right: 4px; }
    .ait-manga-busy {
      position: fixed; display: flex; align-items: center; gap: 6px; pointer-events: none;
      padding: 4px 10px; border-radius: 999px; transform: translateX(-100%);
      background: rgba(30, 32, 40, .86); color: #fff;
      font: 400 12px/1.4 "Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
    }
    code { background: var(--ait-primary-weak); padding: 1px 4px; border-radius: 4px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
    .ait-error { color: var(--ait-err); }
    strong { font-weight: 700; }
    .ait-spin { width: 12px; height: 12px; border: 2px solid var(--ait-primary-weak); border-top-color: var(--ait-primary); border-radius: 50%; display: inline-block; animation: ait-spin .8s linear infinite; }
    @keyframes ait-spin { to { transform: rotate(360deg); } }
    .ait-trans-node { border-bottom: 1px dotted var(--ait-primary-line); }
  `;

  let ui = null;

  function createUI() {
    if (ui) return ui;
    const host = document.createElement('div');
    host.className = 'ait-host';
    host.setAttribute('data-ait-ui', '1');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const root = document.createElement('div');
    root.className = 'ait-root';
    root.innerHTML = `
      <svg class="ait-sprite" aria-hidden="true" focusable="false">
        <symbol id="ait-i-selection" viewBox="0 0 24 24">
          <path d="M7 4H5.5A1.5 1.5 0 0 0 4 5.5V7" />
          <path d="M17 4h1.5A1.5 1.5 0 0 1 20 5.5V7" />
          <path d="M7 20H5.5A1.5 1.5 0 0 1 4 18.5V17" />
          <path d="M17 20h1.5a1.5 1.5 0 0 0 1.5-1.5V17" />
          <path d="M12 8v8" />
          <path d="M9.5 8h5" />
          <path d="M9.5 16h5" />
        </symbol>
      </svg>
      <div class="ait-toast-wrap"></div>
      <div class="ait-float ait-progress" hidden>
        <span class="ait-spin"></span>
        <span class="ait-label"></span>
        <span class="ait-bar"><i></i></span>
        <button class="ait-textbtn" data-act="cancel">取消</button>
      </div>
      <button class="ait-float ait-selbtn" type="button" hidden></button>
      <div class="ait-float ait-card" hidden></div>
      <div class="ait-float ait-panel" hidden></div>
    `;
    shadow.append(style, root);
    (document.body || document.documentElement).appendChild(host);
    ui = {
      host,
      root,
      toasts: root.querySelector('.ait-toast-wrap'),
      progress: root.querySelector('.ait-progress'),
      progressLabel: root.querySelector('.ait-progress .ait-label'),
      progressBar: root.querySelector('.ait-progress .ait-bar > i'),
      progressCancel: root.querySelector('.ait-progress [data-act="cancel"]'),
      selbtn: root.querySelector('.ait-selbtn'),
      card: root.querySelector('.ait-card'),
      panel: root.querySelector('.ait-panel'),
    };
    // 取消按钮：中断当前请求。整页翻译是分轮进行的，
    // 会话在轮与轮之间会检查该标记，因此点一次就能停下后续轮次。
    ui.progressCancel.onclick = () => {
      pageState.cancelRequested = true;
      pageState.request?.abort();
    };
    return ui;
  }

  function toast(message, type = 'info', duration = 3200) {
    const el = createUI();
    // 屏幕上已经有同一句提示就不再叠一条
    if ([...el.toasts.children].some((child) => child.textContent === message)) return;
    const node = document.createElement('div');
    node.className = `ait-toast${type === 'error' ? ' err' : ''}`;
    node.textContent = message;
    el.toasts.appendChild(node);
    setTimeout(() => node.remove(), duration);
  }

  function showProgress(label) {
    const el = createUI();
    el.progressLabel.textContent = label;
    el.progressBar.style.width = '0%';
    el.progress.hidden = false;
    return (done, total, text) => {
      el.progressBar.style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
      el.progressLabel.textContent = text || `翻译中 ${done}/${total}`;
    };
  }

  function hideProgress() {
    if (ui) ui.progress.hidden = true;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function inlineMd(str) {
    return str.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function renderMarkdown(target, text) {
    const lines = escapeHtml(text).split(/\r?\n/);
    const html = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        html.push('<div class="ait-gap"></div>');
        continue;
      }
      const heading = line.match(/^#{1,4}\s+(.*)$/) || line.match(/^\*\*([^*]+)\*\*[:：]?$/);
      if (heading) {
        html.push(`<div class="ait-h">${inlineMd(heading[1])}</div>`);
        continue;
      }
      const bullet = line.match(/^[-*•]\s+(.*)$/);
      if (bullet) {
        html.push(`<div class="ait-li"><span class="ait-dot">•</span><span>${inlineMd(bullet[1])}</span></div>`);
        continue;
      }
      const numbered = line.match(/^(\d{1,2})[.)、]\s+(.*)$/);
      if (numbered) {
        html.push(`<div class="ait-li"><span class="ait-dot ait-num">${numbered[1]}.</span><span>${inlineMd(numbered[2])}</span></div>`);
        continue;
      }
      html.push(`<div class="ait-p">${inlineMd(line)}</div>`);
    }
    target.innerHTML = html.join('');
  }

  async function copyText(text) {
    const value = String(text ?? '');
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        return true;
      } catch {
        return false;
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* 全页面翻译                                                        */
  /* ---------------------------------------------------------------- */

  const SKIP_SELECTOR =
    'script,style,noscript,textarea,input,select,option,code,pre,kbd,samp,var,svg,canvas,math,iframe,object,embed,video,audio,template,[contenteditable="true"],[translate="no"],.ait-host,.notranslate,[data-ait-ui]';

  /* 持续翻译：整页翻译激活期间监听 DOM，把新出现 / 新展开的可视文本自动补译 */
  const WATCH_ATTRS = ['style', 'class', 'hidden', 'open', 'aria-expanded', 'aria-hidden'];
  const WATCH_DEBOUNCE_MS = 200; // 变动停下来后再等一小段就开翻，别让用户干等
  const WATCH_MAX_WAIT_MS = 600; // 展开动画会持续产生变动，最多只压这么久就必须开翻
  const MAX_WATCH_TEXTS = 400; // 单轮补译的文本条数上限
  const MAX_WATCH_ROUNDS_PER_MIN = 20; // 每分钟最多补译轮次，防止页面持续变动导致无限调用
  const MAX_MEMORY_ENTRIES = 4000; // 会话内翻译记忆的条数上限（超出按最久未用淘汰）

  const pageState = {
    running: false,
    originals: new Map(),
    inserted: [],
    request: null,
    active: false,
    observer: null,
    watchTimer: null,
    watchFirstAt: 0,
    watchRoots: new Set(),
    watchRoundAt: [],
    watchInFlight: false,
    watchNotified: false,
    watchRetryAt: 0, // 限流退避的到期时间：到点自动继续补译，而不是永久停表
    watchThrottled: false, // 退避提示只弹一次，避免反复打扰
    cancelRequested: false, // 用户点了进度条上的「取消」：分轮会话在轮间据此停下
  };

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity) === 0) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    return el.getClientRects().length > 0;
  }

  /** 单个文本节点是否值得翻译。首次整页与增量补译共用同一套规则。 */
  function acceptTextNode(node) {
    const parent = node.parentElement;
    if (!parent) return false;
    if (parent.closest(SKIP_SELECTOR)) return false;
    const trimmed = (node.nodeValue || '').trim();
    if (!trimmed) return false;
    if (trimmed.length < 2 && !/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(trimmed)) return false;
    if (!/[\p{L}\p{Sc}\p{N}]/u.test(trimmed)) return false;
    if (!isVisible(parent)) return false;
    return true;
  }

  /**
   * 收集可翻译文本，按原文去重后返回 Map<原文, [{node, raw}]>。
   * @param {Node} [root] 限定扫描范围（增量补译用）；缺省扫描整个文档。
   * @param {number} [budget] 本轮最多收集多少处「新」文本。已翻译过的节点
   *   （记录在 pageState.originals 里）会被跳过且不占额度，因此增量调用天然幂等，
   *   也能一直往页面下方推进。
   * @returns {{map:Map, collected:number, hasMore:boolean}} hasMore 表示额度用尽后
   *   后面还有没翻过的文本——它是「分轮继续翻译」的依据。
   */
  function collectTextNodes(root, budget = ROUND_MAX_NEW_NODES) {
    const scope = root && root.nodeType === 1 && root.isConnected ? root : (document.body || document.documentElement);
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return acceptTextNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });

    const map = new Map();
    let collected = 0;
    let node = walker.nextNode();
    while (node && collected < budget) {
      if (!pageState.originals.has(node)) {
        const text = (node.nodeValue || '').trim();
        if (!map.has(text)) map.set(text, []);
        map.get(text).push({ node, raw: node.nodeValue });
        collected += 1;
      }
      node = walker.nextNode();
    }

    // 额度用尽时再往前探一段，看后面是否还有未译文本。
    // 只探有限个节点：这里只是为了一句提示，不值得为它遍历整页。
    let hasMore = false;
    let probe = node;
    for (let i = 0; probe && i < PENDING_PROBE_NODES; i += 1) {
      if (!pageState.originals.has(probe)) {
        hasMore = true;
        break;
      }
      probe = walker.nextNode();
    }

    return { map, collected, hasMore };
  }

  /**
   * 清掉已经脱离文档的节点记录。
   * SPA 站内导航会整块替换 DOM，旧节点留在 originals / inserted 里就是只增不减的
   * 强引用，长时间站内浏览会缓慢涨内存；而这些节点既回不到页面，也不可能再被还原。
   * 代价是：跨轮次「摘下又放回」的节点会丢掉记录（等于被当成新内容重翻一次），
   * 这种写法在正常框架里几乎见不到，比持续涨内存划算。
   */
  function sweepDetachedNodes() {
    for (const node of pageState.originals.keys()) {
      if (!node.isConnected) pageState.originals.delete(node);
    }
    if (pageState.inserted.length > 0) {
      pageState.inserted = pageState.inserted.filter((el) => el.isConnected);
    }
  }

  function restorePage() {
    // 必须先停监听：下面的还原本身会产生大量 DOM 变更，否则会被当成新内容再翻一遍
    stopWatching();
    for (const [node, raw] of pageState.originals) {
      if (node && node.isConnected) node.nodeValue = raw;
    }
    for (const el of pageState.inserted) el.remove();
    pageState.originals.clear();
    pageState.inserted = [];
    pageState.active = false;
    pageState.watchRoundAt = [];
    pageState.watchNotified = false;
    document.documentElement.removeAttribute('data-ait-translated');
  }

  /* ---------------------------------------------------------------- */
  /* 持续翻译：增量补译                                                */
  /* ---------------------------------------------------------------- */

  function startWatching() {
    stopWatching();
    if (!pageState.active) return;
    pageState.observer = new MutationObserver(onMutations);
    pageState.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      // 折叠面板展开、tab 切换等只改属性不改结构，必须一起监听
      attributes: true,
      attributeFilter: WATCH_ATTRS,
    });
  }

  function stopWatching() {
    if (pageState.observer) {
      pageState.observer.disconnect();
      pageState.observer = null;
    }
    if (pageState.watchTimer) {
      clearTimeout(pageState.watchTimer);
      pageState.watchTimer = null;
    }
    pageState.watchFirstAt = 0;
    pageState.watchRoots.clear();
    pageState.watchRetryAt = 0;
    pageState.watchThrottled = false;
  }

  let rememberLib = null;
  function loadRememberLib() {
    rememberLib = extensionLibs().remember;
    return Promise.resolve(rememberLib);
  }

  function rememberedTranslation(text) {
    const key = String(text || '').trim();
    if (!key) return '';
    const exact = watchMemory.map.get(key);
    if (exact && String(exact).trim() !== key) return exact;
    if (!rememberLib || !watchMemory.skel) return '';
    const skel = rememberLib.numberSkeleton(key);
    if (!skel || skel === key) return '';
    const template = watchMemory.skel.get(skel);
    if (!template) return '';
    const adapted = rememberLib.adaptRemembered(template, key);
    if (!adapted || adapted.trim() === key) return '';
    return adapted;
  }

  /** 把一条已记住的译文写回文本节点。返回是否写上了。 */
  function writeRemembered(node, raw) {
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIP_SELECTOR)) return false;
    const target = rememberedTranslation(raw);
    if (!target || !node.parentNode) return false;
    const leading = (String(raw).match(/^\s*/) || [''])[0];
    const trailing = (String(raw).match(/\s*$/) || [''])[0];
    if (!pageState.originals.has(node)) pageState.originals.set(node, raw);
    node.nodeValue = `${leading}${target}${trailing}`;
    if ((settingsCache?.pageMode || 'replace') === 'bilingual') {
      const next = node.nextSibling;
      if (!next || !next.classList?.contains('ait-trans-node')) {
        const span = document.createElement('span');
        span.className = 'ait-trans-node notranslate';
        span.textContent = ` ${target}`;
        node.parentNode.insertBefore(span, node.nextSibling);
        pageState.inserted.push(span);
      }
    }
    return true;
  }

  /**
   * 页面刚把原文画回来时，在这一轮变动里立刻写回译文。
   * 若等防抖后再写，用户会看见原文闪一下。
   */
  function replayRemembered(root) {
    if (!pageState.active || !root) return;
    if (root.nodeType === 3) {
      if (!pageState.originals.has(root)) writeRemembered(root, root.nodeValue || '');
      return;
    }
    if (root.nodeType !== 1 || !root.isConnected) return;
    if (root.closest?.(SKIP_SELECTOR)) return;
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      nodes.push(node);
      node = walker.nextNode();
    }
    for (const text of nodes) {
      if (!pageState.originals.has(text)) writeRemembered(text, text.nodeValue || '');
    }
  }

  function onMutations(mutations) {
    if (!pageState.active || !pageState.observer) return;
    for (const m of mutations) {
      if (m.type === 'characterData') {
        const target = m.target;
        if (!target || target.nodeType !== 3 || !target.parentElement) continue;
        const raw = target.nodeValue || '';
        const current = String(raw).trim();
        const stored = pageState.originals.get(target);
        if (stored != null) {
          const storedText = String(stored).trim();
          const own = rememberedTranslation(storedText);
          // 这是我们刚写回去的译文，别当成页面又改了一遍
          if (own && current === String(own).trim()) continue;
          if (current === storedText || rememberedTranslation(current)) {
            if (current !== storedText) pageState.originals.set(target, raw);
            writeRemembered(target, raw);
            continue;
          }
          pageState.originals.delete(target);
          pageState.watchRoots.add(target.parentElement);
          continue;
        }
        if (writeRemembered(target, raw)) continue;
        pageState.watchRoots.add(target.parentElement);
      } else if (m.type === 'childList') {
        // 只扫新增节点自身，不要把父容器整个重扫：大容器上很浪费，还会捞回无关文本
        for (const added of m.addedNodes || []) {
          replayRemembered(added);
          if (added.nodeType === 1) pageState.watchRoots.add(added);
          else if (added.nodeType === 3 && added.parentElement) pageState.watchRoots.add(added.parentElement);
        }
      } else if (m.type === 'attributes') {
        if (m.target && m.target.nodeType === 1) pageState.watchRoots.add(m.target);
      }
    }
    if (pageState.watchRoots.size > 0) scheduleWatchRound();
  }

  /**
   * @param {number} [cooldownMs] 限流退避时长。给定时不做防抖、直接等到点再跑：
   *   否则页面持续变动会把补译无限往后推，看起来就像"不翻了"。
   */
  function scheduleWatchRound(cooldownMs = 0) {
    const now = Date.now();
    if (pageState.watchRetryAt > now) cooldownMs = Math.max(cooldownMs, pageState.watchRetryAt - now);
    if (!pageState.watchFirstAt) pageState.watchFirstAt = now;
    // 防抖 + 最长等待：折叠展开动画会连续产生变动，不能被它一直往后推
    const waited = now - pageState.watchFirstAt;
    const delay =
      cooldownMs > 0 ? cooldownMs : Math.max(0, Math.min(WATCH_DEBOUNCE_MS, WATCH_MAX_WAIT_MS - waited));
    if (pageState.watchTimer) clearTimeout(pageState.watchTimer);
    pageState.watchTimer = setTimeout(() => {
      pageState.watchTimer = null;
      pageState.watchFirstAt = 0;
      runWatchRound();
    }, delay);
  }

  /** 记录一轮成功译文，供后续重复原文复用。 */
  function rememberTranslations(lang, sources, translations) {
    const resolved = String(lang || '');
    if (!resolved || !Array.isArray(translations)) return;
    if (watchMemory.lang !== resolved) watchMemory = { lang: resolved, map: new Map(), skel: new Map() };
    if (!watchMemory.skel) watchMemory.skel = new Map();
    sources.forEach((src, i) => {
      const dst = translations[i];
      if (dst && String(dst).trim() && String(dst).trim() !== String(src).trim()) {
        watchMemory.map.delete(src); // 先删再写：Map 保序，重复出现的文案会被挪到最新
        watchMemory.map.set(src, dst);
        const skel = rememberLib ? rememberLib.numberSkeleton(src) : '';
        if (skel) watchMemory.skel.set(skel, dst);
      }
    });
    // 长时间浏览（尤其 SPA）会不断积累不同文案，不设上限就是缓慢泄漏；淘汰最久未用的
    while (watchMemory.map.size > MAX_MEMORY_ENTRIES) {
      watchMemory.map.delete(watchMemory.map.keys().next().value);
    }
  }

  async function runWatchRound() {
    if (!pageState.active || pageState.watchInFlight) return;
    // 整页翻译会话进行中：让位给它。我们的写入会触发监听，
    // 若同时开一轮补译，两边会对同一批文本重复发请求。
    if (pageState.running) {
      scheduleWatchRound(500);
      return;
    }

    // 每轮开工前顺手回收被页面卸载的节点记录：站内导航越频繁，这些残留越多
    sweepDetachedNodes();

    const roots = [...pageState.watchRoots];
    pageState.watchRoots.clear();
    if (roots.length === 0) return;

    const map = new Map();
    let truncated = false;
    for (let i = 0; i < roots.length; i += 1) {
      const root = roots[i];
      if (!root || !root.isConnected) continue;
      const { map: found, hasMore } = collectTextNodes(root);
      for (const [text, entries] of found) {
        if (!map.has(text)) map.set(text, []);
        map.get(text).push(...entries);
      }
      if (hasMore || map.size >= MAX_WATCH_TEXTS) {
        // 达到单轮上限：当前根若还有剩余、以及后面的根，都留到下一轮，避免丢内容
        if (hasMore) pageState.watchRoots.add(root);
        for (let j = i + 1; j < roots.length; j += 1) pageState.watchRoots.add(roots[j]);
        truncated = true;
        break;
      }
    }
    const texts = [...map.keys()];
    if (texts.length === 0) return;
    if (truncated) scheduleWatchRound();

    pageState.watchInFlight = true;
    try {
      const settings = await getSettings();
      if (settings.autoTranslateDynamic === false) {
        stopWatching();
        return;
      }

      let count = 0;

      // 先兑现翻译记忆：重复文案（导航项、按钮等）直接落译，零延迟零请求
      const hitTexts = [];
      const fresh = [];
      for (const text of texts) {
        if (watchMemory.map.has(text)) hitTexts.push(text);
        else fresh.push(text);
      }
      if (hitTexts.length > 0) {
        const hitMap = new Map();
        hitTexts.forEach((text) => hitMap.set(text, map.get(text)));
        count += applyTranslations(hitMap, hitTexts.map((t) => watchMemory.map.get(t)), settings.pageMode);
      }
      if (fresh.length === 0) {
        notifyWatchResult(count);
        return;
      }

      // 限流：页面频繁变动时不应无限调用模型。
      // 注意这里只退避、不定表——停表会让之后的站内导航彻底失去自动补译，
      // 用户看到的就是「点着点着就不翻了」。
      const now = Date.now();
      pageState.watchRoundAt = pageState.watchRoundAt.filter((t) => now - t < 60000);
      if (pageState.watchRoundAt.length >= MAX_WATCH_ROUNDS_PER_MIN) {
        // 本轮收集到的根先放回去，等最早的配额滑出窗口再接着补
        for (const root of roots) pageState.watchRoots.add(root);
        const waitMs = Math.max(1000, pageState.watchRoundAt[0] + 60000 - now + 100);
        pageState.watchRetryAt = now + waitMs;
        scheduleWatchRound(waitMs);
        if (!pageState.watchThrottled) {
          pageState.watchThrottled = true;
          toast('页面内容变化较快，已放慢自动补译速度，稍后会自动继续。', 'info', 5000);
        }
        return;
      }
      // 这里不能把 watchThrottled 清掉：数字一直在跳的页面（监控面板、行情）每过一分钟
      // 配额放开又很快用完，清掉就会每分钟弹一次同样的提示。它只在停止/重新开始翻译时复位。
      pageState.watchRetryAt = 0;
      pageState.watchRoundAt.push(now);

      const freshMap = new Map();
      fresh.forEach((text) => freshMap.set(text, map.get(text)));

      const result = await startRequest(REQ.TRANSLATE_TEXTS, {
        texts: fresh,
        sourceLang: settings.sourceLang,
        targetLang: settings.targetLang,
      }).promise;
      // 请求期间用户可能已恢复原文，此时不能再写回
      if (!pageState.active) return;
      const translations = result?.translations || [];
      count += applyTranslations(freshMap, translations, settings.pageMode);
      rememberTranslations(result?.targetLang, fresh, translations);
      notifyWatchResult(count);
    } catch {
      /* 增量补译失败保持静默，避免反复弹错打断阅读 */
    } finally {
      pageState.watchInFlight = false;
      // 本轮进行期间又攒了新变动就立刻接续，不必等下一次页面变动来触发
      if (pageState.active && pageState.watchRoots.size > 0) scheduleWatchRound();
    }
  }

  function notifyWatchResult(count) {
    if (count > 0 && !pageState.watchNotified) {
      pageState.watchNotified = true;
      toast(`检测到新内容，已自动补译 ${count} 处，后续会持续同步。`, 'info', 4000);
    }
  }

  function liveEntries(source, entries) {
    const live = (entries || []).filter((entry) => entry.node?.isConnected && entry.node.parentNode);
    if (live.length) return live;
    const found = [];
    const body = document.body;
    if (!body) return found;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && found.length < 12) {
      const parent = node.parentElement;
      if (parent && !parent.closest(SKIP_SELECTOR) && (node.nodeValue || '').trim() === source) {
        found.push({ node, raw: node.nodeValue });
      }
      node = walker.nextNode();
    }
    return found;
  }

  function applyTranslations(textMap, translations, mode) {
    let index = 0;
    let translated = 0;
    for (const [source, entries] of textMap) {
      const target = translations[index++] ?? '';
      const usable = Boolean(target && target.trim() && target.trim() !== source.trim());
      for (const entry of liveEntries(source, entries)) {
        const node = entry.node;
        // 不论是否真的有译文都登记：模型把某条原样返回时也要标记为已处理，
        // 否则它每轮都会被当成新内容重新收集、反复发起请求
        if (!pageState.originals.has(node)) pageState.originals.set(node, entry.raw);
        if (!usable) continue;
        const leading = (entry.raw.match(/^\s*/) || [''])[0];
        const trailing = (entry.raw.match(/\s*$/) || [''])[0];
        node.nodeValue = `${leading}${target}${trailing}`;
        if (mode === 'bilingual') {
          const span = document.createElement('span');
          span.className = 'ait-trans-node notranslate';
          span.textContent = ` ${target}`;
          node.parentNode.insertBefore(span, node.nextSibling);
          pageState.inserted.push(span);
        }
        translated += 1;
      }
    }
    return translated;
  }

  /**
   * 本次「翻译整页」的处数上限：开关打开则不设上限，翻到页面末尾为止。
   */
  function resolvePageLimit(settings) {
    if (settings?.pageTranslateUnlimited) return Infinity;
    const limit = Number(settings?.pageTranslateLimit);
    return Number.isFinite(limit) && limit > 0 ? Math.round(limit) : DEFAULT_PAGE_LIMIT;
  }

  /** 翻译一批已收集的文本，返回落地处数。命中翻译记忆的部分不发请求。 */
  async function translateTextsRound(texts, textMap, settings, setProgress, round) {
    const hitTexts = [];
    const fresh = [];
    for (const text of texts) {
      if (watchMemory.map.has(text)) hitTexts.push(text);
      else fresh.push(text);
    }

    let applied = 0;
    if (hitTexts.length > 0) {
      const hitMap = new Map();
      hitTexts.forEach((text) => hitMap.set(text, textMap.get(text)));
      applied += applyTranslations(
        hitMap,
        hitTexts.map((text) => watchMemory.map.get(text)),
        settings.pageMode,
      );
    }
    if (fresh.length === 0) return applied;

    const freshMap = new Map();
    fresh.forEach((text) => freshMap.set(text, textMap.get(text)));

    const request = startRequest(
      REQ.TRANSLATE_TEXTS,
      { texts: fresh, sourceLang: settings.sourceLang, targetLang: settings.targetLang },
      {
        onProgress: ({ done, total }) =>
          setProgress(done, total, round > 1 ? `第 ${round} 轮 · 正在翻译 ${done}/${total} 批…` : `正在翻译 ${done}/${total} 批…`),
      },
    );
    pageState.request = request;
    try {
      const result = await request.promise;
      const translations = result?.translations || [];
      applied += applyTranslations(freshMap, translations, settings.pageMode);
      // 译文存入翻译记忆，后续轮次与增量补译遇到重复文案可直接复用
      rememberTranslations(result?.targetLang, fresh, translations);
      return applied;
    } finally {
      if (pageState.request === request) pageState.request = null;
    }
  }

  /**
   * 整页翻译：分轮收集 + 分轮请求，一轮翻完接着下一轮，直到翻完或触及上限。
   * 单轮只收集 ROUND_MAX_NEW_NODES 处新文本，保证每次请求都有界；
   * 额度只统计新文本，所以每一轮都实实在在地往页面下方推进。
   * @param {{applied:number}} tally 累计落地处数。由调用方持有、在每轮后就地累加：
   *   中途取消 / 报错会让本函数抛出，若只靠返回值，前几轮已经落地的处数就丢了。
   * @returns {Promise<{applied:number, hitLimit:boolean, limit:number, cancelled:boolean}>}
   */
  async function runPageTranslate(settings, setProgress, tally = { applied: 0 }) {
    const limit = resolvePageLimit(settings);
    let sent = 0;
    let round = 0;
    let hitLimit = false;
    let cancelled = false;

    for (;;) {
      if (pageState.cancelRequested) {
        cancelled = true;
        break;
      }

      // 每轮开工前顺手回收被页面卸载的节点记录（站内导航留下的残留）
      sweepDetachedNodes();

      const budget = Math.min(ROUND_MAX_NEW_NODES, limit - sent);
      const { map, collected, hasMore } = collectTextNodes(null, budget);
      const texts = [...map.keys()];
      if (texts.length === 0) break;

      round += 1;
      tally.applied += await translateTextsRound(texts, map, settings, setProgress, round);
      sent += collected;

      // 第一轮落地后就把页面标记为「已翻译」：中途取消也能保留已译部分，
      // 并且再次点击「翻译整页」会继续补译而不是把页面还原成原文。
      pageState.active = true;
      document.documentElement.setAttribute('data-ait-translated', '1');

      if (!hasMore) break;
      if (sent >= limit) {
        hitLimit = true;
        break;
      }
    }

    return { applied: tally.applied, hitLimit, limit, cancelled };
  }

  async function translatePage() {
    if (pageState.running) {
      toast('正在翻译中，请稍候…');
      return;
    }

    const settings = await getSettings(true);
    // 已经翻过一轮时，这次点击有两种意图：把没翻的补上，或回到原文。
    // 用「这次到底翻到了东西没有」来区分——比事先探测「还有没有待译文本」可靠：
    // 探测只能看有限个节点，页面越长越容易误判成「已翻完」而错手还原。
    const wasActive = pageState.active;

    pageState.running = true;
    pageState.cancelRequested = false;
    const el = createUI();
    const setProgress = showProgress('准备翻译…');
    el.progressCancel.hidden = false;

    const tally = { applied: 0 };
    const autoTranslate = settings.autoTranslateDynamic !== false;
    try {
      const result = await runPageTranslate(settings, setProgress, tally);
      const applied = result.applied;
      const limitLabel = result.limit === Infinity ? '不设上限' : `${result.limit} 处`;
      if (result.cancelled) {
        // 用户主动取消：不能落到下面的「applied === 0 就还原」分支，
        // 否则在已译页面上点「取消」会把整页错手还原成原文
        toast(applied > 0 ? `已取消翻译（已翻译 ${applied} 处文本）` : '已取消翻译');
      } else if (applied === 0 && wasActive) {
        // 页面已经全部译完，这次点击就是「恢复原文」
        restorePage();
        toast('已恢复原文');
      } else if (applied === 0) {
        toast('没有需要翻译的内容（可能已是目标语言）。');
      } else if (result.hitLimit) {
        toast(
          `已翻译 ${applied} 处文本，达到单次上限（${limitLabel}）。页面后面还有内容，再点一次“翻译整页”即可继续；` +
            '也可以在设置里打开「不设上限」一次翻完。',
          'info',
          7000,
        );
      } else {
        toast(`已翻译 ${applied} 处文本。再次点击“翻译整页”可恢复原文。`, 'info', 4000);
      }
    } catch (err) {
      if (err?.code === 'ABORTED') {
        toast(tally.applied > 0 ? `已取消翻译（已翻译 ${tally.applied} 处文本）` : '已取消翻译');
      } else {
        toast(err?.message || '翻译失败', 'error', 6000);
      }
    } finally {
      pageState.running = false;
      pageState.request = null;
      pageState.cancelRequested = false;
      el.progressCancel.hidden = true;
      hideProgress();
      // 首轮之后才开始监听：否则会把刚写入的译文当成「新内容」再翻一遍
      if (pageState.active && autoTranslate) startWatching();
    }
  }

  /* ---------------------------------------------------------------- */
  /* 划词翻译                                                          */
  /* ---------------------------------------------------------------- */

  let selectionRequest = null;

  function hideSelectionButton() {
    if (ui) ui.selbtn.hidden = true;
  }

  function showSelectionButton(rect, text) {
    const el = createUI();
    const btn = el.selbtn;
    btn.innerHTML =
      '<svg class="ait-icon" aria-hidden="true"><use href="#ait-i-selection" /></svg><span>划词翻译</span>';
    btn.setAttribute('aria-label', '划词翻译选中文本');
    btn.hidden = false;
    const width = btn.offsetWidth || 110;
    const top = rect.bottom + 8 + 34 > window.innerHeight ? Math.max(8, rect.top - 42) : rect.bottom + 8;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
    btn.style.top = `${top}px`;
    btn.style.left = `${left}px`;
    btn.onclick = (event) => {
      event.stopPropagation();
      hideSelectionButton();
      openSelectionCard(rect, text);
    };
  }

  function closeSelectionCard() {
    if (!ui || ui.card.hidden) return;
    ui.card.hidden = true;
    selectionRequest?.abort();
    selectionRequest = null;
  }

  function openSelectionCard(rect, text, { autoStarted = false, settings: preset } = {}) {
    const el = createUI();
    const card = el.card;
    const settings = preset || settingsCache || { targetLang: 'zh' };
    settingsCache = settings;
    const langLabel = settings.targetLang === 'auto' ? '自动（中 ⇄ 英）' : settings.targetLang;
    card.innerHTML = '';
    card.hidden = false;

    const head = document.createElement('div');
    head.className = 'ait-head';
    head.innerHTML = `<div class="ait-title">划词翻译 <span class="ait-tag">${escapeHtml(langLabel)}</span></div>`;
    const actions = document.createElement('div');
    const copyBtn = document.createElement('button');
    copyBtn.className = 'ait-iconbtn';
    copyBtn.textContent = '复制';
    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'ait-iconbtn';
    toggleBtn.textContent = '原文';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'ait-iconbtn';
    closeBtn.textContent = '✕';
    actions.append(copyBtn, toggleBtn, closeBtn);
    head.appendChild(actions);

    const original = document.createElement('div');
    original.className = 'ait-orig';
    original.textContent = text.length > 400 ? `${text.slice(0, 400)}…` : text;
    original.hidden = true;

    const body = document.createElement('div');
    body.className = 'ait-body';
    body.innerHTML = '<span class="ait-dots">翻译中</span>';

    const foot = document.createElement('div');
    foot.className = 'ait-foot';
    foot.innerHTML = '<span>由你的模型提供翻译</span><span></span>';

    card.append(head, original, body, foot);

    const width = card.offsetWidth || 380;
    const height = card.offsetHeight || 200;
    let top = rect.bottom + 10;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 10);
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    card.style.top = `${top}px`;
    card.style.left = `${left}px`;

    closeBtn.onclick = closeSelectionCard;
    toggleBtn.onclick = () => {
      original.hidden = !original.hidden;
      toggleBtn.textContent = original.hidden ? '原文' : '隐藏原文';
    };
    copyBtn.onclick = async () => {
      const ok = await copyText(body.dataset.plain || body.textContent);
      toast(ok ? '已复制译文' : '复制失败', ok ? 'info' : 'error');
    };

    if (autoStarted) hideSelectionButton();

    let got = false;
    const request = startRequest(
      REQ.TRANSLATE_ONE,
      { text, sourceLang: settings.sourceLang, targetLang: settings.targetLang },
      {
        onDelta: ({ full }) => {
          got = true;
          body.dataset.plain = full;
          body.textContent = full;
          foot.lastElementChild.textContent = `${full.length} 字`;
        },
      },
    );
    selectionRequest = request;

    request.promise
      .then((result) => {
        const value = result?.text || '';
        if (!value && !got) {
          body.textContent = '未获得翻译结果，请重试。';
          return;
        }
        body.dataset.plain = value || body.textContent;
        body.textContent = value || body.textContent;
        body.dataset.state = 'done';
        foot.lastElementChild.textContent = `${body.dataset.plain.length} 字`;
      })
      .catch((err) => {
        if (err?.code === 'ABORTED') return;
        body.textContent = err?.message || '翻译失败';
        body.dataset.state = 'error';
        body.classList.add('ait-error');
        toast(err?.message || '翻译失败', 'error', 6000);
      });
  }

  function onMouseUp(event) {
    if (event.target?.closest?.('[data-ait-ui]') || event.composedPath?.().some((n) => n?.dataset?.aitUi)) {
      return;
    }
    window.setTimeout(async () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim() || '';
      if (!text || !selection.rangeCount) {
        hideSelectionButton();
        return;
      }
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideSelectionButton();
        return;
      }
      const clipped = text.slice(0, 6000);
      const settings = await getSettings();
      if (settings.autoTranslateSelection) {
        openSelectionCard(rect, clipped, { autoStarted: true, settings });
      } else {
        showSelectionButton(rect, clipped);
      }
    }, 10);
  }

  /* ---------------------------------------------------------------- */
  /* 网页总结                                                          */
  /* ---------------------------------------------------------------- */

  let summaryRequest = null;

  function extractPageText() {
    const candidates = ['article', 'main', '[role="main"]', '#content', '.content', '.post', '.article'];
    let best = null;
    let bestScore = 0;
    for (const selector of candidates) {
      for (const el of Array.from(document.querySelectorAll(selector)).slice(0, 4)) {
        const text = el.innerText || '';
        const score = text.length;
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
    }
    const container = best && bestScore > 400 ? best : document.body;
    const text = container?.innerText || document.body?.innerText || '';
    return text.slice(0, 120000);
  }

  function closeSummaryPanel() {
    if (!ui || ui.panel.hidden) return;
    ui.panel.hidden = true;
    summaryRequest?.abort();
    summaryRequest = null;
  }

  function openSummaryPanel() {
    const el = createUI();
    const panel = el.panel;
    panel.innerHTML = '';
    panel.hidden = false;

    const head = document.createElement('div');
    head.className = 'ait-head';
    head.innerHTML = '<div class="ait-title">网页总结 <span class="ait-tag">AI</span></div>';
    const actions = document.createElement('div');
    const copyBtn = document.createElement('button');
    copyBtn.className = 'ait-iconbtn';
    copyBtn.textContent = '复制';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'ait-iconbtn';
    closeBtn.textContent = '✕';
    actions.append(copyBtn, closeBtn);
    head.appendChild(actions);

    const body = document.createElement('div');
    body.className = 'ait-body';
    body.innerHTML = '<span class="ait-dots">正在阅读并总结</span>';

    const foot = document.createElement('div');
    foot.className = 'ait-foot';
    foot.innerHTML = `<span>${escapeHtml(document.title || location.href)}</span><span></span>`;
    panel.append(head, body, foot);

    closeBtn.onclick = closeSummaryPanel;
    copyBtn.onclick = async () => {
      const ok = await copyText(body.dataset.plain || body.textContent);
      toast(ok ? '已复制总结' : '复制失败', ok ? 'info' : 'error');
    };

    const settings = settingsCache || { targetLang: 'zh' };
    const pageText = extractPageText();

    return startRequest(
      REQ.SUMMARIZE,
      {
        title: document.title,
        url: location.href,
        text: pageText,
        sourceLang: settings.sourceLang,
        targetLang: settings.targetLang,
        length: settings.summaryLength,
      },
      {
        onDelta: ({ full }) => {
          body.dataset.plain = full;
          renderMarkdown(body, full);
          foot.lastElementChild.textContent = `${full.length} 字`;
        },
      },
    );
  }

  async function summarizePageWithUI() {
    const settings = await getSettings(true);
    if (summaryRequest) {
      closeSummaryPanel();
      toast('已关闭总结面板');
      return;
    }
    const el = createUI();
    if (!el.panel.hidden) {
      closeSummaryPanel();
      toast('已关闭总结面板');
      return;
    }
    const request = openSummaryPanel();
    summaryRequest = request;
    try {
      const result = await request.promise;
      const body = el.panel.querySelector('.ait-body');
      body.dataset.plain = result?.summary || '';
      renderMarkdown(body, result?.summary || '');
      body.dataset.state = 'done';
    } catch (err) {
      const body = el.panel.querySelector('.ait-body');
      if (body && err?.code !== 'ABORTED') {
        body.textContent = err?.message || '总结失败';
        body.dataset.state = 'error';
        body.classList.add('ait-error');
        toast(err?.message || '总结失败', 'error', 6000);
      }
      if (err?.code !== 'ABORTED' && settings) {
        // 保留面板，方便用户阅读错误信息
      }
    } finally {
      summaryRequest = null;
    }
  }

  /* ---------------------------------------------------------------- */
  /* 漫画翻译                                                          */
  /* ---------------------------------------------------------------- */

  const MANGA_FONT = '"Source Han Sans SC", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "Yu Gothic", sans-serif';
  let mangaLib = null;
  let mangaOn = false;
  let mangaTimer = 0;
  let mangaDebounce = 0;
  let mangaFrame = 0;
  let mangaObserver = null;
  let mangaWake = 0;
  let mangaScanning = false;
  let mangaScanAgain = false;
  let mangaFoundSurface = false;
  let mangaMissingToast = false;
  let mangaFresh = false;
  let mangaLastShot = 0;
  const mangaCache = new Map();
  const mangaFp = new WeakMap();
  /** key -> { request, el, startedAt } */
  const mangaRequests = new Map();
  const mangaBusy = new Map();
  let mangaBoxes = [];

  function extensionLibs() {
    const libs = globalThis.__AIT_LIBS__;
    if (!libs?.remember || !libs?.manga) {
      throw new Error('扩展库没有注入。请在扩展页重新加载后再试。');
    }
    return libs;
  }

  function loadMangaLib() {
    mangaLib = extensionLibs().manga;
    return Promise.resolve(mangaLib);
  }

  function rememberManga(key, value) {
    if (mangaCache.has(key)) mangaCache.delete(key);
    mangaCache.set(key, value);
    while (mangaCache.size > 30) mangaCache.delete(mangaCache.keys().next().value);
  }

  function ensureMangaLayer() {
    const el = createUI();
    if (el.manga) return el.manga;
    const layer = document.createElement('div');
    layer.className = 'ait-manga';
    el.root.appendChild(layer);
    el.manga = layer;
    return layer;
  }

  function clearMangaBoxes() {
    for (const box of mangaBoxes) box.node.remove();
    mangaBoxes = [];
  }

  function clearBoxesFor(el) {
    mangaBoxes = mangaBoxes.filter((box) => {
      if (box.el !== el) return true;
      box.node.remove();
      return false;
    });
  }

  /**
   * 整页嵌字：在原图副本上擦字、画译文，再按块裁成贴片。
   * 贴片都从同一张成品上裁，相互重叠时内容一致，不会把别块的原文盖回来。
   */
  function composeMangaPage(lib, bitmap, regions) {
    return drawMangaPlan(planMangaComposition(lib, bitmap, regions));
  }

  function planMangaComposition(lib, bitmap, regions) {
    const image = bitmap
      .getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, bitmap.width, bitmap.height);
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = `700 100px ${MANGA_FONT}`;
    const widths = new Map();
    const measure = (text) => {
      let width = widths.get(text);
      if (width == null) {
        width = probe.measureText(text).width / 100;
        widths.set(text, width);
      }
      return width;
    };
    return { image, plan: lib.planMangaPage(image, regions, { measure }) };
  }

  /**
   * 擦字后底下是画的地方，插值补出来是一团糊；交给后台的修复模型一块一块重画。
   * 哪块失败就留着插值的结果，不影响出图。
   */
  async function inpaintMangaPlan(lib, plan, alive) {
    for (const hole of plan.holes || []) {
      if (!alive()) return;
      const crop = lib.inpaintCrop(plan, hole);
      if (!crop) continue;
      const res = await sendMessage({
        type: MSG.MANGA_INPAINT,
        width: crop.width,
        height: crop.height,
        rgb: lib.bytesToBase64(crop.rgb),
        mask: lib.bytesToBase64(crop.mask),
      });
      if (!res?.ok) {
        console.warn('[AI翻译] 漫画补图失败：', res?.message || '后台无响应');
        return;
      }
      lib.applyInpaint(plan, crop, lib.base64ToBytes(res.result));
    }
  }

  function drawMangaPlan({ image, plan }) {
    if (!plan.items.length) return [];
    const work = document.createElement('canvas');
    work.width = plan.width;
    work.height = plan.height;
    const ctx = work.getContext('2d');
    ctx.putImageData(new ImageData(plan.data, plan.width, plan.height), 0, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const item of plan.items) {
      ctx.font = `700 ${item.font}px ${MANGA_FONT}`;
      if ('letterSpacing' in ctx) ctx.letterSpacing = `${item.track || 0}px`;
      ctx.strokeStyle = item.stroke;
      ctx.lineWidth = item.strokeWidth;
      ctx.fillStyle = item.fill;
      if (item.vertical) {
        // 竖排：逐字画，省略号、破折号、括号横躺着转 90°
        if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
        for (const glyph of item.glyphs) {
          ctx.save();
          ctx.translate(glyph.x, glyph.y);
          if (glyph.rotate) ctx.rotate(Math.PI / 2);
          ctx.strokeText(glyph.ch, 0, 0);
          ctx.fillText(glyph.ch, 0, 0);
          ctx.restore();
        }
        continue;
      }
      for (const line of item.lines) {
        ctx.strokeText(line.text, line.x, line.y);
        ctx.fillText(line.text, line.x, line.y);
      }
    }
    return plan.items.map((item) => {
      const { x0, y0, x1, y1 } = item.rect;
      const width = x1 - x0;
      const height = y1 - y0;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const pctx = canvas.getContext('2d', { willReadFrequently: true });
      pctx.drawImage(work, x0, y0, width, height, 0, 0, width, height);
      // 和原图一样的像素设成全透明：贴片只盖住真正擦过、画了字的地方，
      // 不会出现一整块比周围糊或偏色的长方形，也不会挡住旁边的画
      const patch = pctx.getImageData(0, 0, width, height);
      const px = patch.data;
      const src = image.data;
      for (let y = 0; y < height; y += 1) {
        let o = ((y0 + y) * plan.width + x0) * 4;
        let i = y * width * 4;
        for (let x = 0; x < width; x += 1, i += 4, o += 4) {
          if (
            Math.abs(px[i] - src[o]) <= 2
            && Math.abs(px[i + 1] - src[o + 1]) <= 2
            && Math.abs(px[i + 2] - src[o + 2]) <= 2
          ) px[i + 3] = 0;
        }
      }
      pctx.putImageData(patch, 0, 0);
      return {
        x: x0 / plan.width,
        y: y0 / plan.height,
        w: (x1 - x0) / plan.width,
        h: (y1 - y0) / plan.height,
        canvas,
      };
    });
  }

  function placeMangaBoxes() {
    mangaBoxes = mangaBoxes.filter((box) => {
      if (!box.el.isConnected) {
        box.node.remove();
        return false;
      }
      const rect = box.el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        box.node.style.display = 'none';
        return true;
      }
      box.node.style.display = 'block';
      if (box.tag) {
        // 小标注避开已经嵌好的译文。先试拟声词下方，挡住字就改到上方或左右
        const tagW = Math.max(36, box.node.offsetWidth || 72);
        const tagH = Math.max(18, box.node.offsetHeight || 22);
        const sfx = {
          left: rect.left + box.patch.x * rect.width,
          top: rect.top + box.patch.y * rect.height,
          right: rect.left + (box.patch.x + box.patch.w) * rect.width,
          bottom: rect.top + (box.patch.y + box.patch.h) * rect.height,
        };
        const patches = mangaBoxes
          .filter((other) => other.el === box.el && !other.tag)
          .map((other) => ({
            left: rect.left + other.patch.x * rect.width,
            top: rect.top + other.patch.y * rect.height,
            right: rect.left + (other.patch.x + other.patch.w) * rect.width,
            bottom: rect.top + (other.patch.y + other.patch.h) * rect.height,
          }));
        const place = mangaLib?.chooseSfxAnchor?.({
          sfx,
          tagW,
          tagH,
          obstacles: patches,
          bounds: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        }) || { hidden: true };
        if (place.hidden) {
          box.node.style.display = 'none';
          return true;
        }
        const centerX = Math.min(rect.right - tagW / 2 - 4, Math.max(rect.left + tagW / 2 + 4, place.left + tagW / 2));
        box.node.classList.toggle('ait-up', place.up);
        box.node.style.left = `${centerX}px`;
        box.node.style.top = `${place.top}px`;
        box.node.style.transform = 'translateX(-50%)';
        return true;
      }
      box.node.style.left = `${rect.left + box.patch.x * rect.width}px`;
      box.node.style.top = `${rect.top + box.patch.y * rect.height}px`;
      box.node.style.width = `${box.patch.w * rect.width}px`;
      box.node.style.height = `${box.patch.h * rect.height}px`;
      return true;
    });
  }

  function paintManga(el, entry, key) {
    if (!entry || entry.status !== 'ok') {
      clearBoxesFor(el);
      return;
    }
    const tags = entry.tags || [];
    const existing = mangaBoxes.filter((box) => box.el === el);
    if (existing.length === entry.patches.length + tags.length && existing.every((box) => box.key === key)) return;
    clearBoxesFor(el);
    const layer = ensureMangaLayer();
    for (const patch of entry.patches) {
      const node = document.createElement('canvas');
      node.className = 'ait-manga-box';
      node.width = patch.canvas.width;
      node.height = patch.canvas.height;
      node.getContext('2d').drawImage(patch.canvas, 0, 0);
      layer.appendChild(node);
      mangaBoxes.push({ el, patch, node, key });
    }
    // 拟声词：不动原画，只在旁边贴一个小标注，鼠标放上去看解读
    for (const tag of tags) {
      const node = document.createElement('div');
      node.className = 'ait-manga-tag';
      const from = document.createElement('span');
      from.className = 'ait-manga-from';
      from.textContent = tag.text;
      node.appendChild(from);
      node.appendChild(document.createTextNode(tag.translation));
      if (tag.note) {
        const note = document.createElement('span');
        note.className = 'ait-manga-note';
        note.textContent = tag.note;
        node.appendChild(note);
      }
      layer.appendChild(node);
      mangaBoxes.push({ el, patch: { x: tag.x, y: tag.y, w: tag.w, h: tag.h }, node, key, tag: true });
    }
    placeMangaBoxes();
  }

  /** 普通图片用地址当指纹。截图像素会把已经盖上的译文拍进去，指纹来回变，译文就会一闪一闪。 */
  function imageToken(el) {
    if (!(el instanceof HTMLImageElement)) return '';
    const src = el.currentSrc || el.src || '';
    if (!src || src.startsWith('data:') || src.startsWith('blob:')) return '';
    return `img:${src}:${el.naturalWidth}x${el.naturalHeight}`;
  }

  function hashCanvas(source, fnv1a32) {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, 32, 32);
    return fnv1a32(ctx.getImageData(0, 0, 32, 32).data);
  }

  function packCanvas(source) {
    const attempts = [
      { edge: 1600, quality: 0.85 },
      { edge: 1280, quality: 0.7 },
    ];
    let dataUrl = '';
    let packed = source;
    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.edge / Math.max(source.width, source.height));
      const width = Math.max(1, Math.round(source.width * scale));
      const height = Math.max(1, Math.round(source.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, width, height);
      packed = canvas;
      dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
      if (dataUrl.length <= 3500000) break;
    }
    return { dataUrl, canvas: packed };
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片读取失败'));
      img.src = src;
    });
  }

  async function cloneCanvas(source) {
    const canvas = document.createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    ctx.getImageData(0, 0, 1, 1);
    return canvas;
  }

  async function cropScreenshot(dataUrl, rect, dpr) {
    const img = await loadImage(dataUrl);
    const sx = Math.max(0, Math.round(rect.left * dpr));
    const sy = Math.max(0, Math.round(rect.top * dpr));
    const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(rect.width * dpr)));
    const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(rect.height * dpr)));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas;
  }

  async function captureSurface(el) {
    if (el instanceof HTMLCanvasElement && el.width > 0 && el.height > 0) {
      try {
        return await cloneCanvas(el);
      } catch {
        /* 画布被污染，改截当前画面 */
      }
    }
    if (el instanceof HTMLImageElement && el.naturalWidth > 0 && el.complete) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = el.naturalWidth;
        canvas.height = el.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(el, 0, 0);
        ctx.getImageData(0, 0, 1, 1);
        return canvas;
      } catch {
        /* 跨域图片，改截当前画面 */
      }
    }
    // 浏览器限制每秒最多截两次，超了会直接失败
    const gap = mangaLastShot + 520 - Date.now();
    if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
    if (!mangaOn || !el.isConnected) return null;
    const rect = el.getBoundingClientRect();
    const layer = ui?.manga;
    const previous = layer ? layer.style.visibility : '';
    if (layer) layer.style.visibility = 'hidden';
    try {
      // 等浏览器把遮盖藏起来再截，否则截图里会带上译文
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      mangaLastShot = Date.now();
      const shot = await sendMessage({ type: MSG.CAPTURE_VIEWPORT });
      if (!shot?.ok || !shot.dataUrl) return null;
      return await cropScreenshot(shot.dataUrl, rect, window.devicePixelRatio || 1);
    } catch {
      return null;
    } finally {
      if (layer) layer.style.visibility = previous;
    }
  }

  function measureSurface(el, index) {
    const rect = el.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, window.innerWidth);
    const bottom = Math.min(rect.bottom, window.innerHeight);
    return {
      id: String(index),
      el,
      width: rect.width,
      height: rect.height,
      visibleWidth: Math.max(0, right - left),
      visibleHeight: Math.max(0, bottom - top),
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    };
  }

  function stopMangaWatch() {
    window.clearInterval(mangaTimer);
    window.clearTimeout(mangaDebounce);
    window.clearTimeout(mangaWake);
    window.cancelAnimationFrame(mangaFrame);
    mangaWake = 0;
    mangaTimer = 0;
    mangaDebounce = 0;
    mangaFrame = 0;
    mangaObserver?.disconnect();
    mangaObserver = null;
    window.removeEventListener('scroll', onMangaActivity, true);
    window.removeEventListener('resize', onMangaActivity);
    document.removeEventListener('click', onMangaActivity, true);
    document.removeEventListener('keyup', onMangaActivity, true);
  }

  function stopManga({ announce = true } = {}) {
    mangaOn = false;
    stopMangaWatch();
    for (const key of [...mangaRequests.keys()]) abortMangaJob(key);
    clearMangaBusy();
    clearMangaBoxes();
    if (announce) toast('已关闭漫画翻译');
  }

  function onMangaActivity() {
    if (!mangaOn) return;
    window.clearTimeout(mangaDebounce);
    mangaDebounce = window.setTimeout(() => {
      scanManga();
    }, 150);
  }

  /** 画面正在显示的页还没译好时，在它右上角挂一个「翻译中」 */
  function placeMangaBusy() {
    const waiting = new Set();
    for (const [key, job] of mangaRequests) {
      if (job.el.isConnected && mangaFp.get(job.el)?.key === key) waiting.add(job.el);
    }
    for (const [el, node] of mangaBusy) {
      if (waiting.has(el)) continue;
      node.remove();
      mangaBusy.delete(el);
    }
    for (const el of waiting) {
      let node = mangaBusy.get(el);
      if (!node) {
        node = document.createElement('div');
        node.className = 'ait-manga-busy';
        node.innerHTML = '<span class="ait-spin"></span>翻译中';
        ensureMangaLayer().appendChild(node);
        mangaBusy.set(el, node);
      }
      const rect = el.getBoundingClientRect();
      const right = Math.min(rect.right, window.innerWidth) - 8;
      const top = Math.max(rect.top, 0) + 8;
      node.style.left = `${right}px`;
      node.style.top = `${top}px`;
    }
  }

  function clearMangaBusy() {
    for (const node of mangaBusy.values()) node.remove();
    mangaBusy.clear();
  }

  function watchMangaFrame() {
    if (!mangaOn) return;
    placeMangaBoxes();
    placeMangaBusy();
    mangaFrame = window.requestAnimationFrame(watchMangaFrame);
  }

  /** 结果按页记下；只有画面还停在这一页时才画上去，翻走了就留着等翻回来 */
  async function requestManga(lib, el, bitmap, key) {
    if (mangaRequests.has(key)) return;
    const job = { request: null, el, startedAt: Date.now() };
    mangaRequests.set(key, job);
    const showing = () => mangaOn && el.isConnected && mangaFp.get(el)?.key === key;
    const prepare = (result) => {
      const pageImage = bitmap.getContext('2d', { willReadFrequently: true })
        .getImageData(0, 0, bitmap.width, bitmap.height);
      const claimed = lib.claimBalloonSfx?.(pageImage, result?.regions || [], result?.sfx || [])
        || { regions: result?.regions || [], sfx: result?.sfx || [] };
      const composed = planMangaComposition(lib, bitmap, claimed.regions);
      const tags = (claimed.sfx || []).map((item) => ({
        text: item.text, translation: item.translation, note: item.note || '', x: item.x, y: item.y, w: item.w, h: item.h,
      }));
      return { composed, tags };
    };
    const build = (result) => {
      const { composed, tags } = prepare(result);
      return { patches: drawMangaPlan(composed), tags };
    };
    // 模型边写边画：写完几条就先把这几条嵌上去，不用等整页
    let partial = null;
    let partialTimer = 0;
    let partialAt = 0;
    let finished = false;
    const paintPartial = () => {
      partialTimer = 0;
      if (finished || !partial || !showing()) return;
      partialAt = Date.now();
      const { patches, tags } = build(partial);
      if (patches.length || tags.length) paintManga(el, { status: 'ok', patches, tags }, key);
    };
    try {
      const settings = await getSettings();
      const packed = packCanvas(bitmap);
      if (!mangaOn || mangaRequests.get(key) !== job) return;
      job.request = startRequest(REQ.TRANSLATE_MANGA, {
        image: packed.dataUrl,
        sourceLang: settings?.sourceLang,
        targetLang: settings?.targetLang,
      }, {
        onProgress: (data) => {
          partial = data;
          if (!partialTimer) partialTimer = window.setTimeout(paintPartial, Math.max(0, partialAt + 300 - Date.now()));
        },
      });
      const result = await job.request.promise;
      finished = true;
      window.clearTimeout(partialTimer);
      if (!mangaOn) return;
      const { composed, tags } = prepare(result);
      if (composed.plan.items.length) await inpaintMangaPlan(lib, composed.plan, () => mangaOn);
      if (!mangaOn) return;
      const patches = drawMangaPlan(composed);
      if (!patches.length && !tags.length) {
        rememberManga(key, { status: 'empty', patches: [] });
        if (showing()) {
          clearBoxesFor(el);
          toast('这一页没有对白或旁白');
        }
        return;
      }
      const entry = { status: 'ok', patches, tags };
      rememberManga(key, entry);
      if (showing()) paintManga(el, entry, key);
    } catch (err) {
      if (!mangaOn || err?.code === 'ABORTED') return;
      if (err?.code === 'CONTENT_REFUSED' || err?.code === 'TRUNCATED' || err?.code === 'PARSE_ERROR') {
        rememberManga(key, { status: err.code === 'CONTENT_REFUSED' ? 'refused' : 'failed', patches: [] });
        if (showing()) {
          clearBoxesFor(el);
          toast(err.message || '这一页没有翻译', 'error', 6000);
        }
        return;
      }
      toast(err?.message || '漫画翻译失败', 'error', 6000);
      stopManga({ announce: false });
    } finally {
      finished = true;
      window.clearTimeout(partialTimer);
      if (mangaRequests.get(key) === job) {
        mangaRequests.delete(key);
        // 腾出名额，等着的页可以发了
        if (mangaOn) onMangaActivity();
      }
    }
  }

  function abortMangaJob(key) {
    const job = mangaRequests.get(key);
    if (!job) return;
    mangaRequests.delete(key);
    job.request?.abort();
  }

  async function scanMangaOnce() {
    if (!mangaOn) return;
    const lib = await loadMangaLib();
    const settings = await getSettings();
    const nodes = [...document.querySelectorAll('canvas, img')].filter((el) => !el.closest('.ait-host'));
    const measured = nodes.map(measureSurface);
    const ids = new Set(lib.pickMangaSurfaces(measured));
    const picked = measured.filter((item) => ids.has(item.id));
    if (!picked.length) {
      clearMangaBoxes();
      if (!mangaFoundSurface && !mangaMissingToast) {
        mangaMissingToast = true;
        toast('没有找到漫画页面');
      }
      return;
    }
    mangaFoundSurface = true;
    const suffix = lib.mangaCacheSuffix(settings);
    // 刚开启时屏幕上的页早就停着了，不用再等
    const fresh = mangaFresh;
    mangaFresh = false;
    const pages = [];
    for (const item of picked) {
      if (!mangaOn) return;
      const token = imageToken(item.el);
      let bitmap = null;
      let key = '';
      if (token) {
        key = `${token}:${suffix}`;
      } else {
        bitmap = await captureSurface(item.el);
        if (!bitmap) continue;
        key = `${hashCanvas(bitmap, lib.fnv1a32)}:${suffix}`;
      }
      const prev = mangaFp.get(item.el);
      let fp = prev;
      if (!prev || prev.key !== key) {
        if (prev?.key) clearBoxesFor(item.el);
        fp = { key, since: fresh ? 0 : Date.now(), bitmap };
        mangaFp.set(item.el, fp);
      } else if (bitmap) {
        fp.bitmap = bitmap;
      }
      const cached = mangaCache.get(key);
      if (cached) paintManga(item.el, cached, key);
      pages.push({ key, since: fp.since, cached: Boolean(cached), el: item.el });
    }
    if (!mangaOn) return;

    const now = Date.now();
    const plan = lib.planMangaRequests({
      pages,
      inflight: [...mangaRequests].map(([key, job]) => ({ key, startedAt: job.startedAt })),
      now,
    });
    for (const key of plan.abort) abortMangaJob(key);
    for (const key of plan.start) {
      const page = pages.find((item) => item.key === key);
      const fp = mangaFp.get(page.el);
      let bitmap = fp?.key === key ? fp.bitmap : null;
      if (!bitmap) {
        bitmap = await captureSurface(page.el);
        if (!bitmap || !mangaOn) continue;
      }
      if (fp) fp.bitmap = null;
      requestManga(lib, page.el, bitmap, key);
    }
    window.clearTimeout(mangaWake);
    if (plan.wakeIn != null) {
      mangaWake = window.setTimeout(() => {
        if (mangaOn) scanManga();
      }, plan.wakeIn + 30);
    }
  }

  async function scanManga() {
    if (!mangaOn) return;
    if (mangaScanning) {
      mangaScanAgain = true;
      return;
    }
    mangaScanning = true;
    try {
      await scanMangaOnce();
    } catch (err) {
      if (mangaOn && err?.code !== 'ABORTED') toast(err?.message || '漫画翻译失败', 'error', 6000);
    } finally {
      mangaScanning = false;
      if (mangaScanAgain && mangaOn) {
        mangaScanAgain = false;
        onMangaActivity();
      }
    }
  }

  function startManga() {
    if (mangaOn) {
      stopManga();
      return;
    }
    mangaOn = true;
    sendMessage({ type: MSG.MANGA_WARMUP });
    mangaFoundSurface = false;
    mangaMissingToast = false;
    mangaFresh = true;
    window.addEventListener('scroll', onMangaActivity, true);
    window.addEventListener('resize', onMangaActivity);
    document.addEventListener('click', onMangaActivity, true);
    document.addEventListener('keyup', onMangaActivity, true);
    mangaObserver = new MutationObserver(onMangaActivity);
    mangaObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'srcset', 'width', 'height'],
    });
    mangaTimer = window.setInterval(onMangaActivity, 700);
    watchMangaFrame();
    scanManga();
  }

  /* ---------------------------------------------------------------- */
  /* 事件绑定                                                          */
  /* ---------------------------------------------------------------- */

  document.addEventListener('mouseup', onMouseUp, true);

  document.addEventListener(
    'mousedown',
    (event) => {
      const path = event.composedPath?.() || [];
      const inUI = path.some((n) => n?.dataset?.aitUi || n?.classList?.contains?.('ait-host'));
      if (!inUI) hideSelectionButton();
    },
    true,
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        hideSelectionButton();
        closeSelectionCard();
        closeSummaryPanel();
      }
    },
    true,
  );

  // 与 src/lib/config.js 的 shortcutFromEvent 保持同一套按键名。
  // 浏览器不允许扩展改系统快捷键，所以在页面里自己听。
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.repeat || event.isComposing) return;
      const raw = event.key;
      if (!raw || raw === 'Dead' || raw === 'Unidentified' || raw === 'Process') return;
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(raw)) return;
      if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
      const parts = [];
      if (event.ctrlKey) parts.push('Ctrl');
      if (event.altKey) parts.push('Alt');
      if (event.shiftKey) parts.push('Shift');
      if (event.metaKey) parts.push('Command');
      parts.push(raw === ' ' ? 'Space' : raw.length === 1 ? raw.toUpperCase() : raw);
      const chord = parts.join('+');
      const current = settingsCache;
      if (!current) return;
      if (chord !== current.shortcutPage && chord !== current.shortcutSummarize && chord !== current.shortcutSelection && chord !== current.shortcutManga) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (chord === current.shortcutPage) {
        translatePage();
        return;
      }
      if (chord === current.shortcutSummarize) {
        summarizePageWithUI();
        return;
      }
      if (chord === current.shortcutManga) {
        startManga();
        return;
      }
      const text = (window.getSelection()?.toString() || '').trim();
      if (!text) {
        toast('请先选中要翻译的文本。');
        return;
      }
      getSettings(true).then(() => {
        const selection = window.getSelection();
        let rect = null;
        try {
          rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
        } catch {
          rect = null;
        }
        if (!rect || (rect.width === 0 && rect.height === 0)) {
          rect = { top: 80, bottom: 100, left: window.innerWidth / 2 - 190, width: 0, height: 0 };
        }
        openSelectionCard(rect, text.slice(0, 6000), { autoStarted: true });
      });
    },
    true,
  );

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const type = msg?.type;
    if (type === 'PING') {
      sendResponse({ ok: true });
      return true;
    }
    // 只读的翻译状态快照，供自检 / 排障观察「已译记录是否只增不减」
    if (type === MSG.GET_PAGE_STATUS) {
      sendResponse({
        ok: true,
        translated: pageState.active,
        running: pageState.running,
        manga: mangaOn,
      });
      return true;
    }
    if (type === MSG.GET_STATE) {
      sendResponse({
        ok: true,
        state: {
          active: pageState.active,
          originals: pageState.originals.size,
          inserted: pageState.inserted.length,
          detached: [...pageState.originals.keys()].filter((node) => !node.isConnected).length,
          memory: watchMemory.map.size,
        },
      });
      return true;
    }
    // 后台清空了持久缓存，进程内记忆也一并丢掉，否则页面里还会复用旧译文
    if (type === MSG.CACHE_CLEARED) {
      watchMemory = { lang: '', map: new Map(), skel: new Map() };
      sendResponse({ ok: true });
      return true;
    }
    if (type === MSG.CMD_TRANSLATE_PAGE || type === MSG.RUN_TRANSLATE_PAGE) {
      getSettings(true).then(() => translatePage());
      sendResponse({ ok: true });
      return true;
    }
    if (type === MSG.CMD_SUMMARIZE_PAGE || type === MSG.RUN_SUMMARIZE_PAGE) {
      summarizePageWithUI();
      sendResponse({ ok: true });
      return true;
    }
    if (type === MSG.CMD_MANGA_TRANSLATE || type === MSG.RUN_MANGA_TRANSLATE) {
      getSettings(true).then(() => startManga());
      sendResponse({ ok: true });
      return true;
    }
    // 右键菜单 / 快捷键发的是 CMD_*，弹窗按钮发的是 RUN_*，两条入口行为一致
    if (type === MSG.CMD_TRANSLATE_SELECTION || type === MSG.RUN_TRANSLATE_SELECTION) {
      const text = (msg.text || window.getSelection()?.toString() || '').trim();
      if (!text) {
        toast('请先选中要翻译的文本。');
        sendResponse({ ok: false });
        return true;
      }
      getSettings(true).then(() => {
        const selection = window.getSelection();
        let rect = null;
        try {
          rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
        } catch {
          rect = null;
        }
        if (!rect || (rect.width === 0 && rect.height === 0)) {
          rect = { top: 80, bottom: 100, left: window.innerWidth / 2 - 190, width: 0, height: 0 };
        }
        openSelectionCard(rect, text.slice(0, 6000), { autoStarted: true });
      });
      sendResponse({ ok: true });
      return true;
    }
    return undefined;
  });

  await Promise.all([getSettings(), loadRememberLib()]);
})();
