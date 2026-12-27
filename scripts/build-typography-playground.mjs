// Build the comparison outside the app bundle. Open the result directly, even offline.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'

const { output } = await build({
  configFile: false,
  publicDir: false,
  resolve: { alias: {
    '@shared': resolve('src/shared'),
    '/fonts/open-sans': resolve('src/renderer/public/fonts/open-sans')
  } },
  esbuild: { jsx: 'automatic' },
  build: {
    write: false,
    cssCodeSplit: false,
    assetsInlineLimit: () => true,
    rollupOptions: {
      input: 'scripts/fixtures/typography.tsx',
      output: { format: 'iife', inlineDynamicImports: true }
    }
  }
})
const js = output.find(asset => asset.type === 'chunk' && asset.isEntry)?.code
const css = output.find(asset => asset.fileName.endsWith('.css'))?.source
if (!js || !css || !css.includes('--kun-type-reading') || !css.includes('data:font/woff2')) {
  throw new Error('The typography preview is missing its runtime, styles or embedded fonts')
}
const license = await readFile('src/renderer/public/fonts/open-sans/OFL.txt', 'utf8')
const html = `<!doctype html>
<html lang="zh-CN" data-color-palette="kun" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; img-src data:">
  <title>Kun · 排版实验场</title>
  <!-- Open Sans: ${license} -->
  <style>${css}</style>
</head>
<body><div id="lab"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body>
</html>`
await mkdir('out/typography', { recursive: true })
await writeFile('out/typography/index.html', html)
console.log('Open out/typography/index.html')
