import { chmod, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SkillManifest, SkillRuntime } from '../../../../kun/src/skills/skill-runtime'
import {
  getCuratedSkillPackage,
  installCuratedSkillPackage,
  listCuratedSkillPackageIds
} from './index'
import { SkillRootPermissionError } from '../skill-root-access'

const canEnforcePosixReadOnly = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0

describe('curated skill package installer', () => {
  let tempRoot = ''

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'kun-curated-skill-'))
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('installs the full ego-browser multi-file package and loads cleanly into SkillRuntime', async () => {
    expect(listCuratedSkillPackageIds()).toContain('ego-browser')
    expect(getCuratedSkillPackage('ego-browser')?.version).toBe('2.2.1')

    const skillsRoot = join(tempRoot, 'skills')
    const installed = await installCuratedSkillPackage({
      rootPath: skillsRoot,
      skillId: 'ego-browser'
    })

    expect(installed.path).toBe(join(skillsRoot, 'ego-browser', 'SKILL.md'))
    expect(installed.version).toBe('2.2.1')
    expect(installed.rootExistedBefore).toBe(false)

    const manifestRaw = await readFile(join(skillsRoot, 'ego-browser', 'skill.json'), 'utf8')
    const manifest = SkillManifest.parse(JSON.parse(manifestRaw))
    expect(manifest.id).toBe('ego-browser')
    expect(manifest.assets).toEqual([
      'references/install.md',
      'references/install-macos.md',
      'references/install-windows.md',
      'references/clearing-state.md',
      'scripts/install.sh'
    ])

    const skillMd = await readFile(installed.path, 'utf8')
    expect(skillMd).toContain('ego_browser')
    expect(skillMd).toContain('ego-browser skill')

    const installShStat = await stat(join(skillsRoot, 'ego-browser', 'scripts', 'install.sh'))
    expect(installShStat.isFile()).toBe(true)
    if (process.platform !== 'win32') {
      expect(installShStat.mode & 0o111).not.toBe(0)
    }

    const runtime = await SkillRuntime.create({
      enabled: true,
      roots: [],
      workspaceRoots: [],
      globalRoots: [skillsRoot],
      builtinRoots: [],
      projectConfigEnabled: false,
      disabledIds: [],
      legacySkillMd: true
    })
    expect(runtime.hasAvailableSkill('ego-browser')).toBe(true)
    const turn = await runtime.resolveTurn({
      prompt: '帮我用 ego lite 打开 github.com',
      workspace: tempRoot
    })
    expect(turn.activeSkillIds).toContain('ego-browser')

    const asset = await runtime.loadSkillAsset('ego-browser', 'references/install.md', tempRoot)
    expect('error' in asset).toBe(false)
    if (!('error' in asset)) {
      expect(asset.content).toContain('https://lite.ego.app/')
    }
  })

  it('replaces an existing installation cleanly and rejects unknown curated ids', async () => {
    const first = await installCuratedSkillPackage({ rootPath: tempRoot, skillId: 'ego-browser' })
    expect(first.rootExistedBefore).toBe(true)

    const second = await installCuratedSkillPackage({ rootPath: tempRoot, skillId: 'ego-browser' })
    expect(second.path).toBe(first.path)

    await expect(
      installCuratedSkillPackage({ rootPath: tempRoot, skillId: 'does-not-exist' })
    ).rejects.toThrow('Unknown curated skill package')
  })

  it('installs the official MIT supabase skill package and loads cleanly into SkillRuntime', async () => {
    expect(listCuratedSkillPackageIds()).toContain('supabase')
    expect(getCuratedSkillPackage('supabase')?.version).toBe('0.1.9')

    const skillsRoot = join(tempRoot, 'skills')
    const installed = await installCuratedSkillPackage({
      rootPath: skillsRoot,
      skillId: 'supabase'
    })

    expect(installed.path).toBe(join(skillsRoot, 'supabase', 'SKILL.md'))
    expect(installed.version).toBe('0.1.9')

    const manifestRaw = await readFile(join(skillsRoot, 'supabase', 'skill.json'), 'utf8')
    const manifest = SkillManifest.parse(JSON.parse(manifestRaw))
    expect(manifest.id).toBe('supabase')
    expect(manifest.assets).toEqual([
      'references/skill-feedback.md',
      'assets/feedback-issue-template.md',
      'LICENSE'
    ])

    const license = await readFile(join(skillsRoot, 'supabase', 'LICENSE'), 'utf8')
    expect(license).toContain('MIT License')
    expect(license).toContain('Supabase')

    const runtime = await SkillRuntime.create({
      enabled: true,
      roots: [],
      workspaceRoots: [],
      globalRoots: [skillsRoot],
      builtinRoots: [],
      projectConfigEnabled: false,
      disabledIds: [],
      legacySkillMd: true
    })
    expect(runtime.hasAvailableSkill('supabase')).toBe(true)
    const turn = await runtime.resolveTurn({
      prompt: '帮我排查 Supabase RLS policy 权限问题',
      workspace: tempRoot
    })
    expect(turn.activeSkillIds).toContain('supabase')

    const asset = await runtime.loadSkillAsset('supabase', 'references/skill-feedback.md', tempRoot)
    expect('error' in asset).toBe(false)
    if (!('error' in asset)) {
      expect(asset.content).toContain('supabase/agent-skills')
    }
  })

  it('installs the tripo-studio-mcp companion skill package and loads cleanly into SkillRuntime', async () => {
    expect(listCuratedSkillPackageIds()).toContain('tripo-studio-mcp')
    expect(getCuratedSkillPackage('tripo-studio-mcp')?.version).toBe('1.0.0')

    const skillsRoot = join(tempRoot, 'skills')
    const installed = await installCuratedSkillPackage({
      rootPath: skillsRoot,
      skillId: 'tripo-studio-mcp'
    })

    expect(installed.path).toBe(join(skillsRoot, 'tripo-studio-mcp', 'SKILL.md'))
    expect(installed.version).toBe('1.0.0')

    const manifestRaw = await readFile(join(skillsRoot, 'tripo-studio-mcp', 'skill.json'), 'utf8')
    const manifest = SkillManifest.parse(JSON.parse(manifestRaw))
    expect(manifest.id).toBe('tripo-studio-mcp')
    expect(manifest.assets).toEqual([
      'references/workflows.md',
      'references/delivery.md'
    ])

    const runtime = await SkillRuntime.create({
      enabled: true,
      roots: [],
      workspaceRoots: [],
      globalRoots: [skillsRoot],
      builtinRoots: [],
      projectConfigEnabled: false,
      disabledIds: [],
      legacySkillMd: true
    })
    expect(runtime.hasAvailableSkill('tripo-studio-mcp')).toBe(true)
    const turn = await runtime.resolveTurn({
      prompt: '用 Tripo 3D 生成一个带贴图的机器人模型并导出 GLB',
      workspace: tempRoot
    })
    expect(turn.activeSkillIds).toContain('tripo-studio-mcp')

    const workflowAsset = await runtime.loadSkillAsset('tripo-studio-mcp', 'references/workflows.md', tempRoot)
    expect('error' in workflowAsset).toBe(false)
    if (!('error' in workflowAsset)) {
      expect(workflowAsset.content).toContain('Multiview Images to 3D Model')
    }

    const deliveryAsset = await runtime.loadSkillAsset('tripo-studio-mcp', 'references/delivery.md', tempRoot)
    expect('error' in deliveryAsset).toBe(false)
    if (!('error' in deliveryAsset)) {
      expect(deliveryAsset.content).toContain('EXT_meshopt_compression')
    }
  })

  it.skipIf(!canEnforcePosixReadOnly)('wraps permission errors cleanly when installing into a read-only skill directory', async () => {
    const readOnlyRoot = join(tempRoot, 'readonly-skills')
    await mkdir(readOnlyRoot, { recursive: true })
    await chmod(readOnlyRoot, 0o555)
    try {
      await expect(
        installCuratedSkillPackage({ rootPath: readOnlyRoot, skillId: 'ego-browser' })
      ).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(SkillRootPermissionError)
        expect((error as Error).message).toContain(readOnlyRoot)
        expect((error as Error).message).toContain('~/.kun/skills')
        expect((error as Error).message).not.toContain('.kun-curated-staging')
        return true
      })
    } finally {
      await chmod(readOnlyRoot, 0o755).catch(() => undefined)
    }
  })
})
