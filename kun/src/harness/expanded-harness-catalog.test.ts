import { describe, expect, it } from 'vitest'
import { HarnessDefinitionSchema } from '../contracts/harness.js'
import { BUILTIN_HARNESS_IDS } from '../contracts/builtin-harness-ids.js'
import { harnessInstallPlan } from './harness-install-plan.js'
import { harnessTurnPermissionMode } from './harness-turn-permissions.js'
import { KUN_TOOL_PERMISSION_MODES } from '../contracts/policy.js'
import { ACP_DEFAULT_CAPABILITIES, BUILTIN_HARNESSES } from './builtin-harnesses.js'
import { APPLICATION_HARNESSES } from './application-harnesses.js'
import { expandedCliHarnesses } from './expanded-cli-harnesses.js'
import { EXPANDED_HARNESS_UPDATE_RECIPES } from './expanded-harness-update-recipes.js'

const expanded = [...expandedCliHarnesses(ACP_DEFAULT_CAPABILITIES), ...APPLICATION_HARNESSES]
const byId = new Map(expanded.map((definition) => [definition.id, definition]))

// Fixed product coverage is checked independently of other repositories and their current files.
const SOURCE_TO_HARNESS = {
  claude: 'claude-code', 'claude-desktop': 'claude-desktop', codex: 'codex',
  agy: 'antigravity', opencode: 'opencode', openchamber: 'openchamber', mimocode: 'mimocode',
  pi: 'pi', aside: 'aside', omo: 'omo', goose: 'goose', cursor: 'cursor-cli',
  'cursor-local': 'cursor-local', zed: 'zed', vscode: 'vscode', air: 'air', copilot: 'copilot',
  crush: 'crush', dsh: 'deepseek-harness', commandcode: 'commandcode', fx: 'fx', omp: 'omp',
  devin: 'devin', hermes: 'hermes', morph: 'morph', kimi: 'kimi', muse: 'muse', empryo: 'empryo',
  'minimax-code': 'minimax-code', droid: 'droid', cline: 'cline', qoder: 'qoder', 'qoder-cn': 'qoder-cn',
  grok: 'grok', zcode: 'zcode', workbuddy: 'workbuddy', pencil: 'pencil', t3code: 't3code',
  hanako: 'hanako', atomcode: 'atomcode', alma: 'alma', cindy: 'cindy',
  gemini: 'gemini-cli', 'qwen-code': 'qwen-code', kiro: 'kiro', kilo: 'kilo-code', auggie: 'auggie'
} as const

describe('expanded Agent catalog', () => {
  it.each(['qoder', 'qoder-cn'])('keeps %s saved permissions with explicit ACP aliases', (id) => {
    expect(byId.get(id)?.acpPermission?.modeAliases)
      .toEqual({ bypass_permissions: ['yolo', 'bypassPermissions'] })
    expect(byId.get(id)?.permissionModes.map((mode) => mode.id)).toEqual(['default', 'bypass_permissions'])
    expect(byId.get(id)?.permissionModes[1]?.kunPermissionMode).toBe('full-access')
  })
  it('covers the fixed 47 products with Cursor on ACP', () => {
    const all = new Set(BUILTIN_HARNESSES.map((definition) => definition.id))
    expect(all.size).toBe(BUILTIN_HARNESSES.length)
    expect(Object.keys(SOURCE_TO_HARNESS)).toHaveLength(47)
    expect(new Set(Object.values(SOURCE_TO_HARNESS)).size).toBe(47)
    for (const id of Object.values(SOURCE_TO_HARNESS)) expect(all.has(id), id).toBe(true)
    expect(byId.get('cursor-cli')?.transport).toBe('acp')
    expect(expanded).toHaveLength(40)
    expect(APPLICATION_HARNESSES).toHaveLength(13)
  })

  it('validates definitions without expanding permission ceilings', () => {
    expect(new Set(expanded.map((definition) => definition.id)).size).toBe(expanded.length)
    for (const definition of expanded) {
      const parsed = HarnessDefinitionSchema.safeParse(definition)
      expect(parsed.success, `${definition.id}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true)
      const rungs = definition.permissionModes.map((mode) => KUN_TOOL_PERMISSION_MODES.indexOf(mode.kunPermissionMode))
      expect(rungs).toEqual([...rungs].sort((a, b) => a - b))
      expect(definition.capabilities.facts.sandbox, definition.id).toBe('none')
      expect(definition.setup?.docsUrl, definition.id).toMatch(/^https:\/\//)
    }
  })

  it('pins official ACP commands instead of guessing a shared subcommand', () => {
    const expected: Record<string, string[]> = {
      'cursor-cli': ['agent', 'acp'], mimocode: ['mimo', 'acp'], goose: ['goose', 'acp'],
      copilot: ['copilot', '--acp', '--stdio'], fx: ['fx', 'acp'], omp: ['omp', 'acp'],
      hermes: ['hermes', 'acp'], kimi: ['kimi', 'acp'], 'minimax-code': ['mcode', 'acp'],
      droid: ['droid', 'exec', '--output-format', 'acp'],
      cline: ['cline', '--acp', '--auto-approve', 'false'],
      qoder: ['qodercli', '--acp'], 'qoder-cn': ['qoderclicn', '--acp'], grok: ['grok', 'agent', 'stdio'],
      'gemini-cli': ['gemini', '--acp'], 'qwen-code': ['qwen', '--acp'],
      kiro: ['kiro-cli', 'acp', '--agent-engine=v3', '--workspace-trust=untrusted'],
      muse: ['muse', 'acp'], 'kilo-code': ['kilo', 'acp'], auggie: ['auggie', '--acp']
    }
    const acpIds = expanded.filter((definition) => definition.transport === 'acp').map((definition) => definition.id)
    expect(acpIds.sort()).toEqual(Object.keys(expected).sort())
    for (const [id, command] of Object.entries(expected)) {
      const definition = byId.get(id)!
      expect([definition.launch?.command, ...(definition.launch?.args ?? [])], id).toEqual(command)
      expect(command, id).not.toContain('--always-approve')
      expect(command, id).not.toContain('--yolo')
      expect(definition.poolScope, id).toBe('thread')
    }
    expect(byId.get('minimax-code')?.acpPermission?.configOptionId).toBe('permissionMode')
    expect(byId.get('droid')?.permissionModes.map((mode) => mode.id)).toEqual(['spec', 'auto'])
    expect(byId.get('droid')?.permissionModes[1]?.kunPermissionMode).toBe('full-access')
    expect(byId.get('droid')?.acpPermission?.configOptionId).toBeUndefined()
    expect(byId.get('minimax-code')?.poolScope).toBe('thread')
    expect(byId.get('fx')?.poolScope).toBe('thread')
    expect(byId.get('kimi')?.permissionModes.map((mode) => mode.id)).toEqual(['plan', 'default', 'auto', 'yolo'])
    expect(byId.get('kimi')?.detect?.minVersion).toBe('2.0.0')
    expect(byId.get('kimi')?.setup?.install?.[0]?.command).toContain('@moonshot-ai/kimi-code')
    expect(byId.get('commandcode')?.detect?.aliases).not.toContain('cmd')
  })

  it.each([
    ['gemini-cli', 'default', '@google/gemini-cli'], ['qwen-code', 'default', '@qwen-code/qwen-code'],
    ['kiro', 'vibe', 'https://cli.kiro.dev/install'], ['muse', 'promptUnmatched', 'https://dev.meta.ai/install'],
    ['kilo-code', 'ask', '@kilocode/cli'], ['auggie', 'default', '@augmentcode/auggie']
  ])('registers %s with native approval, probe-only models and host-selected install plans', async (id, mode, source) => {
    const def = byId.get(id)!
    expect(BUILTIN_HARNESS_IDS.filter((key) => key === id)).toHaveLength(1)
    expect(def).toMatchObject({ credentialModes: ['native-login'], modelSource: 'probe', staticModels: [],
      acpPermission: { requireMode: id !== 'auggie' }, detect: { versionArgs: ['--version'] } })
    const { statuses } = def.capabilities
    expect(statuses.structuredStreaming.supported).toBe(true)
    expect(statuses.externalApproval.supported).toBe(true)
    expect(statuses.nativeResume.supported || statuses.kunTools.supported || statuses.fsMediated.supported).toBe(false)
    const host = { unattended: false, allowUnattendedFullAccess: false }
    expect(harnessTurnPermissionMode(def, host)).toBe(mode)
    expect(harnessTurnPermissionMode(def, { ...host, unattended: true })).toBe(mode)
    expect(def.permissionModes[0]?.kunPermissionMode).toBe('ask-for-approval')
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const plan = await harnessInstallPlan(def, 'install', platform, async (command) => command)
      expect(plan).toMatchObject({ available: true, command: expect.stringContaining(source) })
    }
    if (source.startsWith('@')) expect(EXPANDED_HARNESS_UPDATE_RECIPES[id]?.packageName).toBe(source)
  })

  it('preserves the Muse terminal identity without passing ACP arguments to the PTY', () => {
    const muse = byId.get('muse')!
    expect(muse.terminal).toEqual({ argv: [] })
    expect(muse.launch?.env).toEqual({ MUSE_EXPERIMENTAL_ACP: 'on' })
    expect(muse.setup?.login).toMatchObject({ command: 'muse', args: [] })
    expect(harnessTurnPermissionMode(muse, { requested: 'default', unattended: false,
      allowUnattendedFullAccess: false })).toBe('promptUnmatched')
  })

  it('requires Kiro workspace protections, disables Auggie updates and clamps Kilo Code', () => {
    expect(byId.get('kiro')?.detect?.minVersion).toBe('3.11.0')
    expect(byId.get('auggie')?.launch?.env).toEqual({ AUGMENT_DISABLE_AUTO_UPDATE: '1' })
    const kilo = byId.get('kilo-code')!
    const host = { requested: 'code', unattended: false, allowUnattendedFullAccess: false }
    expect(harnessTurnPermissionMode(kilo, host)).toBe('ask')
    expect(harnessTurnPermissionMode(kilo, { ...host, approvalPolicy: 'auto', sandboxMode: 'danger-full-access' })).toBe('code')
  })

  it('installs Cursor CLI and Grok Build from the unified official installer', () => {
    for (const id of ['cursor-cli', 'grok'] as const) {
      const install = byId.get(id)?.setup?.install ?? []
      expect(install).toEqual(expect.arrayContaining([
        { platform: 'darwin', command: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash' },
        { platform: 'linux', command: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash' },
        { platform: 'win32', command: 'irm https://x.ai/cli/unified/install.ps1 | iex' }
      ]))
    }
    expect(byId.get('cursor-cli')?.detect?.identityPattern).toContain('\\[unified\\]')
    expect(byId.get('cursor-cli')?.setup?.docsUrl).toBe('https://docs.grok.com/build/cli/headless-scripting')
    expect(byId.get('grok')?.setup?.docsUrl).toBe('https://docs.grok.com/build/overview')
  })

  it('keeps editor launchers and native apps out of chat dispatch', () => {
    for (const definition of APPLICATION_HARNESSES) {
      expect(definition.transport).toBe('application')
      expect(definition.launch).toBeUndefined()
      if (definition.detect) expect(definition.detect.versionArgs).toEqual([])
      expect(definition.application?.locations.length, definition.id).toBeGreaterThan(0)
      for (const location of definition.application!.locations) {
        expect(location.path, definition.id).not.toMatch(/settings\.json|config\.json|models\.json/)
      }
      expect(definition.capabilities.statuses.kunTools.supported, definition.id).toBe(false)
    }
    expect(byId.get('cursor-local')?.application?.productName).toBe('Cursor Private Inference')
    for (const id of ['aside', 'omo', 'crush', 'commandcode', 'morph', 'empryo', 'atomcode']) {
      expect(byId.get(id)?.transport, id).toBe('terminal')
      expect(byId.get(id)?.capabilities.statuses.structuredStreaming.supported, id).toBe(false)
    }
  })

  it('uses curated publisher identities for managed CLI updates', () => {
    expect(EXPANDED_HARNESS_UPDATE_RECIPES.copilot?.packageName).toBe('@github/copilot')
    expect(EXPANDED_HARNESS_UPDATE_RECIPES.omp?.packageName).toBe('@oh-my-pi/pi-coding-agent')
    expect(EXPANDED_HARNESS_UPDATE_RECIPES['minimax-code']?.packageName).toBe('@minimax-ai/code')
    expect(EXPANDED_HARNESS_UPDATE_RECIPES.mimocode?.packageName).toBe('@mimo-ai/cli')
    expect(EXPANDED_HARNESS_UPDATE_RECIPES.kimi?.packageName).toBe('@moonshot-ai/kimi-code')
    expect(EXPANDED_HARNESS_UPDATE_RECIPES.empryo).toBeUndefined()
    for (const [id, recipe] of Object.entries(EXPANDED_HARNESS_UPDATE_RECIPES)) {
      expect(byId.has(id), id).toBe(true)
      expect(recipe.packageName, id).toMatch(/^(?:@[a-z0-9.-]+\/)?[a-z0-9.-]+$/)
    }
  })
})
