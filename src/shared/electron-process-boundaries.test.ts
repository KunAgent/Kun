import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const lint = new ESLint()
const rule = 'kun/electron-process-boundaries'

async function violations(filePath: string, code: string) {
  const [report] = await lint.lintText(code, { filePath })
  return report.messages.filter((message) => message.ruleId === rule)
}

describe('Electron process imports', () => {
  it.each([
    ['src/renderer/src/probe.ts', "import '../../main/runtime/kun-adapter'"],
    ['src/renderer/src/probe.ts', "await import('../../preload/index')"],
    ['src/renderer/src/probe.ts', "const runtime = require('../../main/runtime/kun-adapter')"],
    ['src/renderer/src/probe.ts', "import runtime = require('../../main/runtime/kun-adapter')"],
    ['src/renderer/src/probe.ts', "import { ipcRenderer } from 'electron'"],
    ['src/renderer/src/probe.ts', "await import('../../../kun/src/loop/agent-loop')"],
    ['src/preload/probe.mjs', "export * from '../main/runtime/kun-adapter'"],
    ['src/shared/probe.ts', "export { type Bridge } from '../preload/index'"],
    ['kun/src/contracts/probe.ts', "await import('node:fs/promises')"]
  ])('rejects process implementation access from %s', async (file, code) => {
    expect(await violations(file, code)).toHaveLength(1)
  })

  it.each([
    ['src/renderer/src/probe.ts', "import type { NativeImage } from 'electron'"],
    ['src/renderer/src/probe.ts', "import { type NativeImage } from 'electron'"],
    ['src/renderer/src/probe.ts', "import { Shell } from './main/Shell'"],
    ['src/renderer/src/probe.ts', "import '../../shared/app-settings'"],
    ['src/renderer/src/probe.ts', "import '../../../kun/src/contracts/model-endpoint-format'"],
    ['src/preload/probe.ts', "import { ipcRenderer } from 'electron'"],
    ['kun/src/contracts/probe.ts', "import type { Stats } from 'node:fs'"],
    ['src/shared/probe.test.ts', "import '../main/runtime/kun-adapter'"]
  ])('accepts a contract or test dependency from %s', async (file, code) => {
    expect(await violations(file, code)).toEqual([])
  })
})
