/**
 * components/common/HtmlSandbox.tsx — LLM 输出的 HTML/JS/CSS 沙箱。
 *
 * 移植自 Vue 时代的 `HtmlSandbox.vue`（2026-06-13 引入，React 重写时被删）。
 * 用 `iframe srcdoc` + `sandbox="allow-scripts allow-modals"` 隔离执行：
 * 脚本能跑，但拿不到父页面 DOM、Cookie、localStorage；CSS 也不会泄漏到气泡外。
 *
 * 三条关键机制（都是当年踩坑换来的，别简化掉）：
 * 1. **导航护栏**：sandbox 属性只拦顶层导航，iframe 内 `location.href=` 仍会把
 *    自身导航到外部站点（用户看到「页面被替换」）。head 阶段的脚本改写
 *    `Location.prototype` 的 href setter / assign / replace，拦 http(s) 外链。
 * 2. **错误上报**：`onerror` / `unhandledrejection` / `document.write` 都通过
 *    `postMessage` 回到父页面，聚合成一条「沙箱内 N 个错误」提示条。
 * 3. **高度自适应**：iframe 内 `ResizeObserver` + 多个延时点上报 scrollHeight，
 *    父页面据此设高度；否则 iframe 固定 150px 默认高，内容被裁。
 *
 * 安全边界：`srcdoc` 是 opaque origin，`event.origin` 恒为 `"null"`，
 * 因此消息校验只比对 `event.source === iframe.contentWindow`。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { createLogger } from '@/utils/logger'

const log = createLogger('HtmlSandbox')

/** 从父文档根元素取主题变量，注入 iframe 保持视觉一致。 */
const THEME_VARS = [
  '--background', '--foreground', '--muted', '--muted-foreground',
  '--card', '--card-foreground', '--border', '--primary', '--primary-foreground',
  '--accent', '--accent-foreground', '--destructive',
  '--nd-paper', '--nd-paper-raised', '--nd-rule', '--nd-rule-strong',
  '--nd-quiet', '--nd-faint',
]

function themeVarsCss(): string {
  const style = getComputedStyle(document.documentElement)
  return THEME_VARS.map((n) => `${n}: ${style.getPropertyValue(n).trim()};`).join('\n    ')
}

/** 沙箱内文档骨架：样式 + 导航护栏（head）+ 错误上报与高度上报（body 尾）。 */
function buildDocument(html: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  :root {
    ${themeVarsCss()}
  }
  *, *::before, *::after { margin: 0; padding: 0; box-sizing: border-box; }
  html { height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',
      'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
    font-size: 16px;
    line-height: 1.6;
    color: var(--foreground, #1f2937);
    background: transparent;
    min-height: 40px;
    word-break: break-word;
    overflow-x: hidden;
  }
  h1, h2, h3, h4, h5, h6 { margin: 16px 0 8px; font-weight: 600; line-height: 1.3; }
  h1 { font-size: 1.5em; }  h2 { font-size: 1.3em; }  h3 { font-size: 1.15em; }
  h4 { font-size: 1em; }    h5 { font-size: 0.9em; }
  h6 { font-size: 0.85em; color: var(--muted-foreground); }
  p { margin: 8px 0; }
  ul, ol { padding-left: 20px; margin: 8px 0; }
  li { margin: 4px 0; }
  code {
    background: var(--muted); padding: 2px 6px; border-radius: 4px;
    font-size: 0.9em; font-family: 'SF Mono', 'Consolas', monospace;
  }
  pre {
    background: var(--muted); padding: 12px; border-radius: 8px;
    overflow-x: auto; margin: 8px 0;
  }
  pre code { background: none; padding: 0; border-radius: 0; font-size: 13px; }
  blockquote {
    border-left: 3px solid var(--primary); padding: 4px 12px; margin: 8px 0;
    color: var(--muted-foreground);
  }
  table { border-collapse: collapse; margin: 8px 0; width: 100%; }
  th, td { border: 1px solid var(--border); padding: 6px 12px; text-align: left; }
  th { background: var(--muted); font-weight: 600; }
  a { color: var(--primary); text-decoration: underline; }
  a:hover { opacity: 0.8; }
  strong { font-weight: 600; }
  hr { border: none; border-top: 1px solid var(--border); margin: 16px 0; }
  img { max-width: 100%; border-radius: 8px; height: auto; }
  input[type="checkbox"] { margin-right: 6px; accent-color: var(--primary); }
  video, canvas, svg { max-width: 100%; height: auto; }
  .markdown-body > *:first-child { margin-top: 0; }
  .markdown-body > *:last-child  { margin-bottom: 0; }
</style>
<script>
(function () {
  'use strict';
  /* 导航护栏：只拦脚本式外部跳转，用户点链接的默认导航不受影响，localhost 放行。 */
  function isExternalHttp(url) {
    var s = String(url).trim().replace(/^['"]+|['"]+$/g, '').toLowerCase();
    if (!/^https?:/i.test(s)) return false;
    if (/^https?:\\/\\/(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0)(?::\\d+)?([\\/#?]|$)/i.test(s)) return false;
    return true;
  }
  function blockNav(url) {
    try {
      parent.postMessage({ type: 'sandbox-error', payload: {
        category: 'nav-blocked',
        message: '已阻止 AI 输出的外部跳转: ' + String(url).slice(0, 200),
      } }, '*');
    } catch (e) {}
  }
  var locProto = window.Location && Location.prototype;
  if (!locProto) return;
  var hrefDesc = Object.getOwnPropertyDescriptor(locProto, 'href');
  if (hrefDesc && typeof hrefDesc.set === 'function') {
    Object.defineProperty(locProto, 'href', {
      get: hrefDesc.get,
      set: function (v) {
        if (isExternalHttp(v)) { blockNav(v); return; }
        return hrefDesc.set.call(this, v);
      },
      configurable: true,
    });
  }
  ['assign', 'replace'].forEach(function (m) {
    if (typeof locProto[m] !== 'function') return;
    var orig = locProto[m];
    locProto[m] = function (url) {
      if (isExternalHttp(url)) { blockNav(url); return; }
      return orig.call(this, url);
    };
  });

  /* 错误拦截必须装在 head：内容脚本在 body 里同步抛错时，body 尾部的监听器
     还没就位，那些错误会永远漏报（实测：同步 throw 完全不触发上报）。 */
  window.addEventListener('error', function (e) {
    parent.postMessage({ type: 'sandbox-error', payload: {
      category: 'runtime',
      message: e.message || String(e.error || '(无消息)'),
      source: e.filename,
      line: e.lineno,
      col: e.colno,
      stack: e.error && e.error.stack ? e.error.stack : null,
    } }, '*');
    e.preventDefault();
  });

  window.addEventListener('unhandledrejection', function (e) {
    var reason = e.reason || {};
    parent.postMessage({ type: 'sandbox-error', payload: {
      category: 'unhandled-rejection',
      message: typeof reason === 'string' ? reason : (reason.message || String(reason)),
      stack: reason && reason.stack ? reason.stack : null,
    } }, '*');
    e.preventDefault();
  });

  /* document.write 在加载完成后调用会清空整页，必须上报。 */
  ['write', 'writeln'].forEach(function (name) {
    var orig = document[name].bind(document);
    document[name] = function () {
      var text = Array.prototype.slice.call(arguments).join('');
      parent.postMessage({ type: 'sandbox-error', payload: {
        category: 'document-write',
        message: 'document.' + name + '() 在文档加载完成后被调用（会清空页面内容）',
        detail: text.slice(0, 200),
      } }, '*');
      return orig.apply(document, arguments);
    };
  });
})();
</script>
</head>
<body>
<div class="markdown-body">
${html}
</div>
<script>
(function () {
  'use strict';
  /* 高度上报：ResizeObserver + 若干延时点，覆盖图片/字体异步撑高的情形。 */
  function reportHeight() {
    var h = Math.max(
      document.body.scrollHeight,
      document.body.offsetHeight,
      document.documentElement.scrollHeight,
      document.documentElement.offsetHeight
    );
    parent.postMessage({ type: 'sandbox-resize', height: Math.max(h, 40) }, '*');
  }
  if (document.readyState === 'complete') reportHeight();
  else window.addEventListener('load', reportHeight);
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(reportHeight);
    ro.observe(document.body);
    ro.observe(document.documentElement);
  }
  [100, 300, 800, 2000].forEach(function (d) { setTimeout(reportHeight, d); });
})();
</script>
</body>
</html>`
}

export function HtmlSandbox({ html, className }: { html: string; className?: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(200)
  const [loaded, setLoaded] = useState(false)
  const [errorCount, setErrorCount] = useState(0)

  // srcdoc 每次变化都重建文档；只在 html 真变时才重新算，避免父组件重渲染时抖动。
  const doc = useMemo(() => buildDocument(html), [html])

  const onMessage = useCallback((event: MessageEvent) => {
    // srcdoc 是 opaque origin（origin === "null"），只能靠 source 身份校验。
    if (event.source !== frameRef.current?.contentWindow) return
    const data = event.data as { type?: string; height?: unknown; payload?: Record<string, unknown> } | null
    if (!data) return

    if (data.type === 'sandbox-resize' && typeof data.height === 'number') {
      setHeight(data.height)
      return
    }
    if (data.type === 'sandbox-error' && data.payload) {
      const p = data.payload
      setErrorCount((n) => n + 1)
      log.warn(`[Sandbox ${String(p.category ?? 'unknown')}] ${String(p.message ?? '(无消息)')}`)
    }
  }, [])

  useEffect(() => {
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onMessage])

  // html 变了 → 新文档，重置加载态与错误计数（否则错误条会跨消息累积）。
  useEffect(() => {
    setLoaded(false)
    setErrorCount(0)
  }, [doc])

  return (
    <div className={['html-sandbox', className].filter(Boolean).join(' ')}>
      {errorCount > 0 && (
        <div className="sandbox-error-bar" role="status">
          沙箱内 {errorCount} 个错误 — 见控制台
        </div>
      )}
      <iframe
        ref={frameRef}
        srcDoc={doc}
        sandbox="allow-scripts allow-modals"
        title="sandboxed-content"
        className={loaded ? 'sandbox-frame is-loaded' : 'sandbox-frame is-loading'}
        style={{ height }}
        onLoad={() => setLoaded(true)}
      />
    </div>
  )
}
