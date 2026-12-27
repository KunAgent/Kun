import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { designModelViewerPlugin } from './scripts/lib/design-model-viewer-plugin'

// Electron Vite reads this path when it launches the local app.
if (process.platform === 'darwin' && !process.env.ELECTRON_EXEC_PATH &&
    (process.env.NODE_ENV_ELECTRON_VITE === 'development' || process.argv[2] === 'preview')) {
  const { developmentElectron } = createRequire(import.meta.url)('./scripts/build-kundive-helper.cjs')
  process.env.ELECTRON_EXEC_PATH = developmentElectron()
}

function downloadedControlBoundary(): Plugin {
  return {
    name: 'downloaded-control-boundary',
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        const embedded = chunk.moduleIds.some(id => /[/\\]node_modules[/\\]@kun[/\\]control-runtime[/\\]/.test(id))
        const imported = [...chunk.imports, ...chunk.dynamicImports].some(id => id === '@kun/control-runtime' || id.startsWith('@kun/control-runtime/'))
        if (embedded || imported) this.error(`Downloaded control runtime must not ship in ${chunk.fileName}`)
      }
    }
  }
}

function copyExcalidrawAssets(): void {
  const from = resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts')
  const to = resolve('src/renderer/public/excalidraw/fonts')
  if (!existsSync(from)) return
  mkdirSync(resolve('src/renderer/public/excalidraw'), { recursive: true })
  cpSync(from, to, { recursive: true })
}

function excalidrawAssetsPlugin() {
  return {
    name: 'copy-excalidraw-assets',
    buildStart() {
      copyExcalidrawAssets()
    },
    configureServer() {
      copyExcalidrawAssets()
    }
  }
}

const electronMainCjsShim = `
// -- CommonJS Shims --
import __cjs_mod__ from 'node:module';
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require = __cjs_mod__.createRequire(import.meta.url);
`

export default defineConfig({
  main: {
    // Release builds only, after installed arm64 + x64 M3 acceptance. Never read at runtime.
    define: {
      __KUN_ROUTE_VERIFY_KEY__: JSON.stringify(/^[a-f0-9]{64}$/.test(process.env.KUN_ROUTE_VERIFY_KEY ?? '')
        ? process.env.KUN_ROUTE_VERIFY_KEY : ''),
      __KUNDIVE_M3_ACCEPTED__: JSON.stringify(process.env.KUN_BUILD_KUNDIVE_M3 === 'accepted'),
      __KUNDIVE_WINDOWS_ACCEPTED__: JSON.stringify(process.env.KUN_BUILD_KUNDIVE_WINDOWS === 'accepted')
    },
    plugins: [designModelViewerPlugin(resolve()), externalizeDepsPlugin(), downloadedControlBoundary()],
    build: {
      // electron-vite disables minification by default; enable esbuild so the
      // shipped main-process bundle is smaller without touching externals.
      minify: 'esbuild',
      // Per-chunk gzip reporting costs heap on large builds and the desktop
      // package never consumes the numbers.
      reportCompressedSize: false,
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'claw-schedule-mcp-node-entry': resolve('src/main/claw-schedule-mcp-node-entry.ts'),
          'canvas-mcp-node-entry': resolve('src/main/canvas-mcp/canvas-mcp-node-entry.ts'),
          'assistant-mcp-node-entry': resolve('src/main/assistant-mailbox/mcp-node-entry.ts'),
          // sanoTTS WASM inference blocks its JS thread, so it runs on a worker.
          'local-sanotts-worker-entry': resolve('src/main/services/local-sanotts-worker-entry.ts')
        },
        output: {
          banner: electronMainCjsShim
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin(), downloadedControlBoundary()],
    build: {
      minify: 'esbuild',
      reportCompressedSize: false,
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'protected-room-dialog': resolve('src/preload/protected-room-dialog.ts'),
          'extension-view': resolve('src/preload/extension-view.ts'),
          'app-sandbox-shell': resolve('src/preload/app-sandbox-shell.ts'),
          'extension-protected-surface': resolve('src/preload/extension-protected-surface.ts'),
          'storage-relocation-recovery': resolve('src/preload/storage-relocation-recovery.ts'),
          'runtime-data-recovery': resolve('src/preload/runtime-data-recovery.ts'),
          'tray-quota': resolve('src/preload/tray-quota.ts'),
          'daily-notes': resolve('src/preload/daily-notes.ts'),
          'pet-overlay': resolve('src/preload/pet-overlay.ts'),
          kundive: resolve('src/preload/kundive.ts'),
          'remote-desktop-capture': resolve('src/preload/remote-desktop-capture.ts'),
          'remote-desktop-viewer': resolve('src/preload/remote-desktop-viewer.ts'),
          'remote-desktop-unlock': resolve('src/preload/remote-desktop-unlock.ts'),
          'control-viewer-probe': resolve('src/preload/control-viewer-probe.ts'),
          'remote-desktop-indicator': resolve('src/preload/remote-desktop-indicator.ts')
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    server: {
      host: '127.0.0.1'
    },
    worker: {
      // The Excel parser worker is split into chunks, which Vite's default IIFE
      // worker output cannot express.
      format: 'es'
    },
    optimizeDeps: {
      // The Office viewers start their parsers with `new Worker(new URL(...))`, which
      // the dependency pre-bundler breaks in dev. They are served as they are; only
      // the CommonJS packages beneath them are pre-bundled.
      exclude: ['@extend-ai/react-docx', '@extend-ai/react-pptx', '@extend-ai/react-xlsx'],
      include: [
        'react-dom/server',
        '@extend-ai/react-docx > utif',
        '@extend-ai/react-docx > fast-png',
        '@extend-ai/react-pptx > regl',
        '@extend-ai/react-pptx > topojson-client',
        '@extend-ai/react-xlsx > regl',
        '@extend-ai/react-xlsx > topojson-client'
      ]
    },
    build: {
      minify: 'esbuild',
      // Remote phones load this same bundle. Chrome-only syntax and Vite's
      // modulepreload wrapper both surface as Safari's
      // "Importing a module script failed."
      target: ['chrome128', 'safari16'],
      modulePreload: false,
      reportCompressedSize: false,
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          'tray-quota': resolve('src/renderer/tray-quota.html'),
          'daily-notes': resolve('src/renderer/daily-notes.html'),
          'pet-overlay': resolve('src/renderer/pet-overlay.html'),
          kundive: resolve('src/renderer/kundive.html'),
        }
      }
    },
    plugins: [react(), excalidrawAssetsPlugin(), downloadedControlBoundary()]
  }
})
