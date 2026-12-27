import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import sharp from 'sharp'

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const buildDirectory = join(repositoryRoot, 'build')
const appIconPath = join(repositoryRoot, 'src', 'asset', 'img', 'kun_mac.png')
const backgroundPath = join(buildDirectory, 'dmg-background.png')
const retinaBackgroundPath = join(buildDirectory, 'dmg-background@2x.png')

const width = 408
const height = 430
const scale = 2

// Finder draws the icon labels (black) itself and ignores the dark appearance
// for picture backgrounds, so the artwork is light only. The Kun and
// Applications icons sit at the Finder positions in electron-builder.config.cjs
// (centers 112,284 and 296,284); the artwork leaves the tray and drop slot
// behind them.
const font = "'PingFang SC', 'Hiragino Sans GB', -apple-system, 'Helvetica Neue', Arial, sans-serif"

function backgroundSvg(targetWidth, targetHeight) {
  return Buffer.from(`
    <svg width="${targetWidth}" height="${targetHeight}" viewBox="0 0 ${width} ${height}"
      xmlns="http://www.w3.org/2000/svg">
      <rect width="${width}" height="${height}" fill="#fcfcfd"/>

      <text x="202" y="60" font-family="${font}" font-size="28" font-weight="650"
        letter-spacing="-0.2" fill="#20242d">Kun</text>
      <text x="204" y="109" text-anchor="middle" font-family="${font}" font-size="14" fill="#687083">本地优先的 AI 智能体工作台</text>
      <text x="204" y="133" text-anchor="middle" font-family="${font}" font-size="12" fill="#9299a8">Local-first AI agent workspace</text>

      <rect x="32.5" y="160.5" width="343" height="215" rx="19.5" fill="#f5f6f8" stroke="#e7e9ee"/>
      <text x="204" y="195" text-anchor="middle" font-family="${font}" font-size="14"
        font-weight="600" fill="#20242d">双击 Kun 安装，或拖到 Applications</text>
      <text x="204" y="218" text-anchor="middle" font-family="${font}" font-size="12"
        fill="#8a92a3">Double-click Kun or drag it to Applications</text>

      <rect x="240.75" y="228.75" width="110.5" height="110.5" rx="25.5" fill="#edf2ff"
        stroke="#b8c9fb" stroke-width="1.5" stroke-dasharray="5 4"/>
      <path d="M 166 284 H 222" fill="none" stroke="#0570fd" stroke-width="2"
        stroke-linecap="round" stroke-dasharray="5 5"/>
      <path d="M 217 277 L 225 284 L 217 291" fill="none" stroke="#0570fd" stroke-width="2.4"
        stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `)
}

async function renderRetinaBackground() {
  const appIcon = await sharp(appIconPath)
    .resize(48 * scale, 48 * scale)
    .png()
    .toBuffer()

  await sharp(backgroundSvg(width * scale, height * scale))
    .composite([{ input: appIcon, left: 148 * scale, top: 28 * scale }])
    .png({ compressionLevel: 9 })
    .toFile(retinaBackgroundPath)
}

async function renderStandardBackground() {
  await sharp(retinaBackgroundPath)
    .resize(width, height, { kernel: sharp.kernel.lanczos3 })
    .png({ compressionLevel: 9 })
    .toFile(backgroundPath)
}

await renderRetinaBackground()
await renderStandardBackground()

console.log(`Generated ${backgroundPath}`)
console.log(`Generated ${retinaBackgroundPath}`)
