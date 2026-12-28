import { defineConfig, loadEnv, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import { selectWebSocketProtocol } from './src/utils/wsProtocol'

/** Dev-only: relax CSP so Vite HMR + devtools work; production keeps strict CSP. */
function relaxDevCsp(): PluginOption {
  return {
    name: 'maxma:relax-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        /<meta http-equiv="Content-Security-Policy"[^>]*content="([^"]*)"[^>]*>/,
        (_, policy: string) =>
          `<meta http-equiv="Content-Security-Policy" content="${policy
            .replace(/script-src 'self';/, "script-src 'self' 'unsafe-inline' 'unsafe-eval';")
            .replace(/connect-src 'self'/, "connect-src 'self' ws: wss: http: https:")}" />`
      )
    },
  }
}

/**
 * markdown-it-texmath 的 CommonJS 兜底 `require('katex')` 会把 katex 副本静态拖入
 * 打包结果。数学渲染器只在正文出现公式时由 utils/markdown.ts 动态加载，并显式
 * 传入 engine，所以这里把该兜底解析成空引擎：既不重复打包 katex，也不让它在
 * 首屏进入任何静态 chunk。
 */
function shimTexmathKatexFallback(): PluginOption {
  const STUB_ID = '\0texmath-katex-fallback'
  return {
    name: 'maxma:shim-texmath-katex-fallback',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'katex' && importer?.replace(/\\/g, '/').includes('node_modules/markdown-it-texmath')) {
        return STUB_ID
      }
      return null
    },
    load(id) {
      if (id === STUB_ID) {
        return 'export default { renderToString() { return "No math renderer found."; } }'
      }
      return null
    },
  }
}

function schedulePdfCanvasWithoutFrames(): PluginOption {
  const frameSetting = 'useRequestAnimationFrame: !intentPrint,'
  return {
    name: 'maxma:pdf-canvas-scheduler',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { exclude: ['pdfjs-dist'] } }),
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith('/pdfjs-dist/build/pdf.mjs')) return
      if (code.split(frameSetting).length !== 2) {
        this.error('PDF.js canvas scheduler changed. Recheck the preview scheduler before updating PDF.js.')
      }
      // Electron can stop delivering animation frames to an occluded window. Keep display intent
      // and let PdfPreview yield between PDF.js operator batches using RenderTask.onContinue.
      return code.replace(frameSetting, 'useRequestAnimationFrame: false,')
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiPort = Number(process.env.MAXMA_API_PORT) || Number(env.MAXMA_API_PORT) || 8000
  const webPort = Number(process.env.MAXMA_WEB_PORT) || Number(env.MAXMA_WEB_PORT) || Number(env.VITE_MAXMA_WEB_PORT) || 5173

  return {
    // 相对 base 让产物与挂载点无关（后端托管 / 子路径反代 / file:// 检查）。
    base: mode === 'production' ? './' : '/',
    plugins: [react(), tailwindcss(), relaxDevCsp(), shimTexmathKatexFallback(), schedulePdfCanvasWithoutFrames()],
    resolve: {
      // 2026-11-17：`dedupe` 原本钉着 @codemirror/*，而 src 里没有任何 import——
      // 这 7 个包（含 codemirror 本体）连同下面的 manualChunks 一起移除后，
      // rollup 才不会把一个不存在的入口当成构建目标（"Could not resolve entry module codemirror"）。
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    build: {
      minify: 'esbuild',
      emptyOutDir: false,
      chunkSizeWarningLimit: 650,
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          'quick-chat': fileURLToPath(new URL('./quick-chat.html', import.meta.url)),
          splash: fileURLToPath(new URL('./splash.html', import.meta.url)),
        },
        output: {
          manualChunks: {
            'react-vendor': ['react', 'react-dom', 'react-router-dom'],
            'markdown-vendor': ['markdown-it', 'markdown-it-task-lists'],
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: webPort,
      watch: {
        ignored: ['**/dist', '**/dist/**', '**/dist_old_*', '**/dist_old_*/**'],
      },
      proxy: {
        '/api': `http://127.0.0.1:${apiPort}`,
        '/ws': {
          target: `ws://127.0.0.1:${apiPort}`,
          ws: true,
          changeOrigin: true,
          handleProtocols: selectWebSocketProtocol,
        },
      },
    },
  }
})
