import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ExtensionManifestSchema } from '@kun/extension-api'
import { loadSkillPackage } from './skill-runtime-support.js'

const SKILL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'resources', 'bundled-skills', 'local-model-provider')

describe('bundled local-model-provider skill', () => {
  it('loads with declared guide asset and triggers', async () => {
    const skill = await loadSkillPackage(SKILL_ROOT, false, 'builtin')
    expect(skill).not.toBeNull()
    expect(skill!.id).toBe('local-model-provider')
    expect(skill!.triggers.commands).toEqual(expect.arrayContaining(['/local-model-provider']))
    expect(skill!.triggers.promptPatterns).toEqual(expect.arrayContaining(['本地模型供应商', 'local model provider']))
    expect(skill!.assets).toHaveLength(1)
    expect(skill!.assets[0]!.replaceAll('\\', '/').endsWith('/references/provider-extension-guide.md')).toBe(true)
    expect(skill!.entry).toContain('`references/provider-extension-guide.md`')
    expect(skill!.entry).toContain('kun-extension.json')
    expect(skill!.entry).toContain('local-providers/<slug>/')
  })

  it('ships a reference kun-extension.json example that passes ExtensionManifestSchema', async () => {
    const guide = await readFile(resolve(SKILL_ROOT, 'references', 'provider-extension-guide.md'), 'utf8')
    const jsonBlock = /```json\s*([\s\S]*?)```/.exec(guide)?.[1]
    expect(jsonBlock).toBeTruthy()
    const parsed = ExtensionManifestSchema.parse(JSON.parse(jsonBlock!))
    expect(parsed.publisher).toBe('local')
    expect(parsed.contributes.modelProviders).toHaveLength(1)
    expect(parsed.contributes.authentication).toHaveLength(1)
    expect(parsed.permissions).toContain('providers.register')
  })
})
