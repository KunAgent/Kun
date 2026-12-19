import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSkillPackage } from './skill-runtime-support.js'

const BUNDLED_ROOT = resolve(process.cwd(), '..', 'resources', 'bundled-skills')

describe('bundled design motion & visual skills', () => {
  it.each([
    { id: 'design-motion-craft', command: '/design-motion', expectedText: 'KunMotion' },
    { id: 'design-3d-showcase', command: '/design-3d', expectedText: 'LUME' },
    { id: 'design-interactive-canvas', command: '/design-canvas-2d', expectedText: 'Konva.js' },
    { id: 'design-to-video', command: '/design-to-video', expectedText: 'Remotion' }
  ])('loads $id cleanly with expected triggers and playbook content', async ({ id, command, expectedText }) => {
    const skill = await loadSkillPackage(resolve(BUNDLED_ROOT, id), false, 'builtin')
    expect(skill).not.toBeNull()
    expect(skill!.id).toBe(id)
    expect(skill!.triggers.commands).toContain(command)
    expect(skill!.entry).toContain(expectedText)
  })
})
