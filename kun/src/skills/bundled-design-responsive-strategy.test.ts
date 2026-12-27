import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { KunCapabilitiesConfig } from '../contracts/capabilities.js'
import { DEFAULT_INSTRUCTION_BUDGET_BYTES } from './skill-runtime-contracts.js'
import { SkillRuntime } from './skill-runtime.js'

const id = 'design-responsive-strategy'
const builtinRoot = resolve(process.cwd(), '..', 'resources', 'bundled-skills')

describe('bundled responsive strategy', () => {
  let runtime: SkillRuntime
  beforeAll(async () => {
    const config = KunCapabilitiesConfig.parse({
      skills: { enabled: true, builtinRoots: [builtinRoot], legacySkillMd: false }
    })
    runtime = await SkillRuntime.create(config.skills)
  })

  it.each([
    '/responsive-strategy review the order list', `/skill:${id} audit`,
    'Reserved artifact file: .kun-design/doc/v1.html\n\nBrief:\n/responsive-strategy review',
    '做一个响应式后台', '帮我适配移动端', '检查页面在不同尺寸下的问题',
    '这个页面缩小之后布局乱了', 'Make it responsive', 'Review container queries'
  ])('activates in the bundled catalog for %s', async (prompt) => {
    const turn = await runtime.resolveTurn({ workspace: '', prompt })
    expect(turn.activeSkillIds).toContain(id)
    expect(turn.instructions.join('\n')).toContain('@container orders')
  })

  it.each(['修复 Vue 响应式数据丢失', 'Update the icon in index.html', 'Design a 3D room'])('does not activate for %s', async (prompt) => {
    const turn = await runtime.resolveTurn({ workspace: '', prompt, filePaths: ['styles.css'] })
    expect(turn.activeSkillIds).not.toContain(id)
  })

  it('fits alongside other skills and keeps examples available offline without granting tools', async () => {
    const loaded = await runtime.loadSkillById(id, '')
    if ('error' in loaded) throw new Error(loaded.error)
    expect(loaded).toMatchObject({ truncated: false, allowedTools: [] })
    expect(Buffer.byteLength(loaded.instruction)).toBeLessThan(DEFAULT_INSTRUCTION_BUDGET_BYTES / 3)
    for (const path of ['references/breakpoints.md', 'references/layout-patterns.md', 'references/fluid-typography.md']) {
      expect(loaded.instruction).toContain(`\`${path}\``)
      const asset = await runtime.loadSkillAsset(id, path)
      expect(asset).toMatchObject({ path, truncated: false, content: expect.stringContaining('```css') })
    }
  })
})
