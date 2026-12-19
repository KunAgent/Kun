import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TurnItem } from '../../contracts/items.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { SkillRuntime } from '../../skills/skill-runtime.js'
import { CapabilityRegistry } from './capability-registry.js'
import {
  buildEgoBrowserToolProviders,
  EGO_BROWSER_SKILL_ID,
  EGO_BROWSER_TOOL_NAME,
  type EgoBrowserCommandRequest,
  type EgoBrowserCommandResult
} from './ego-browser-tool-provider.js'
import { LocalToolHost } from './local-tool-host.js'

function createContext(overrides: Partial<ToolHostContext> = {}): ToolHostContext {
  return {
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace: '/workspace',
    clientSurface: 'gui',
    agentSurface: 'code',
    approvalPolicy: 'on-request',
    sandboxMode: 'workspace-write',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow',
    ...overrides
  }
}

function asToolResult(item: TurnItem): Extract<TurnItem, { kind: 'tool_result' }> {
  expect(item.kind).toBe('tool_result')
  if (item.kind !== 'tool_result') throw new Error(`Expected tool_result, got ${item.kind}`)
  return item
}

async function createSkillRuntimeWithEgo(options: {
  installEgo?: boolean
  disabledIds?: string[]
}): Promise<{ root: string; runtime: SkillRuntime }> {
  const root = await mkdtemp(join(tmpdir(), 'kun-ego-skill-'))
  if (options.installEgo) {
    const dir = join(root, EGO_BROWSER_SKILL_ID)
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'skill.json'),
      JSON.stringify({
        id: EGO_BROWSER_SKILL_ID,
        name: 'ego-browser',
        version: '2.2.1',
        entry: 'SKILL.md'
      }),
      'utf8'
    )
    await writeFile(join(dir, 'SKILL.md'), '# ego-browser\n', 'utf8')
  }
  const runtime = await SkillRuntime.create({
    enabled: true,
    roots: [],
    workspaceRoots: [],
    globalRoots: [root],
    builtinRoots: [],
    projectConfigEnabled: false,
    disabledIds: options.disabledIds ?? [],
    legacySkillMd: true
  })
  return { root, runtime }
}

describe('ego_browser tool provider', () => {
  const tempRoots: string[] = []

  afterEach(async () => {
    while (tempRoots.length > 0) {
      const root = tempRoots.pop()!
      await rm(root, { recursive: true, force: true })
    }
  })

  it('advertises ego_browser only when the ego-browser skill is enabled and outside design preview turns', async () => {
    const uninstalled = await createSkillRuntimeWithEgo({ installEgo: false })
    tempRoots.push(uninstalled.root)
    const registryWithoutSkill = new CapabilityRegistry(
      buildEgoBrowserToolProviders({ skillRuntime: uninstalled.runtime })
    )
    expect(registryWithoutSkill.listTools(createContext()).map((tool) => tool.name)).not.toContain(
      EGO_BROWSER_TOOL_NAME
    )

    const disabled = await createSkillRuntimeWithEgo({
      installEgo: true,
      disabledIds: [EGO_BROWSER_SKILL_ID]
    })
    tempRoots.push(disabled.root)
    const registryDisabled = new CapabilityRegistry(
      buildEgoBrowserToolProviders({ skillRuntime: disabled.runtime })
    )
    expect(registryDisabled.listTools(createContext()).map((tool) => tool.name)).not.toContain(
      EGO_BROWSER_TOOL_NAME
    )

    const enabled = await createSkillRuntimeWithEgo({ installEgo: true })
    tempRoots.push(enabled.root)
    const registryEnabled = new CapabilityRegistry(
      buildEgoBrowserToolProviders({ skillRuntime: enabled.runtime })
    )
    expect(registryEnabled.listTools(createContext()).map((tool) => tool.name)).toContain(
      EGO_BROWSER_TOOL_NAME
    )
    expect(registryEnabled.listTools(createContext({ agentSurface: 'design' })).map((tool) => tool.name)).not.toContain(
      EGO_BROWSER_TOOL_NAME
    )
    expect(registryEnabled.listTools(createContext({ designPreviewOnly: true })).map((tool) => tool.name)).not.toContain(
      EGO_BROWSER_TOOL_NAME
    )
    expect(registryEnabled.listTools(createContext({ fastContext: true })).map((tool) => tool.name)).not.toContain(
      EGO_BROWSER_TOOL_NAME
    )
    expect(registryEnabled.listTools(createContext({ threadMode: 'plan' })).map((tool) => tool.name)).not.toContain(
      EGO_BROWSER_TOOL_NAME
    )
  })

  it('runs read-only status and skill actions without approval prompts and gates run behind approval in workspace-write', async () => {
    const calls: EgoBrowserCommandRequest[] = []
    const runCommand = vi.fn(async (request: EgoBrowserCommandRequest): Promise<EgoBrowserCommandResult> => {
      calls.push(request)
      if (request.args[0] === '--version') {
        return { exitCode: 0, stdout: '', stderr: 'ego-browser 0.6.4.33\n', truncated: false, durationMs: 12 }
      }
      if (request.args.includes('skill')) {
        return {
          exitCode: 0,
          stdout: '# ego-browser\n[ego-browser:skill] end of guide v2.2.1\n',
          stderr: '',
          truncated: false,
          durationMs: 15
        }
      }
      return {
        exitCode: 0,
        stdout: '{"ok":true,"spaceId":1}\n',
        stderr: '',
        truncated: false,
        durationMs: 42
      }
    })
    const host = new LocalToolHost({
      registry: new CapabilityRegistry(buildEgoBrowserToolProviders({
        alwaysAdvertise: true,
        discover: () => ({
          available: true,
          binaryPath: '/Users/dev/.local/bin/ego-browser',
          source: 'user-bin',
          appPath: '/Applications/ego lite.app',
          platform: 'darwin'
        }),
        runCommand
      }))
    })

    const awaitApproval = vi.fn(async (_approval: unknown) => ({ decision: 'allow' as const }))
    const context = createContext({ awaitApproval })

    const statusItem = asToolResult((await host.execute(
      { callId: 'c1', toolName: EGO_BROWSER_TOOL_NAME, arguments: { action: 'status' } },
      context
    )).item)
    expect(statusItem.isError).toBeFalsy()
    expect(statusItem.output).toMatchObject({
      action: 'status',
      available: true,
      version: 'ego-browser 0.6.4.33'
    })
    expect(awaitApproval).not.toHaveBeenCalled()

    const skillItem = asToolResult((await host.execute(
      { callId: 'c2', toolName: EGO_BROWSER_TOOL_NAME, arguments: { action: 'skill' } },
      context
    )).item)
    expect(skillItem.isError).toBeFalsy()
    expect(skillItem.output).toMatchObject({
      action: 'skill',
      complete: true
    })
    expect(awaitApproval).not.toHaveBeenCalled()

    const runItem = asToolResult((await host.execute(
      {
        callId: 'c3',
        toolName: EGO_BROWSER_TOOL_NAME,
        arguments: {
          action: 'run',
          server_name: 'demo-app',
          script: 'const spaces = await listTaskSpaces();\nconsole.log(JSON.stringify(spaces));'
        }
      },
      context
    )).item)
    expect(awaitApproval).toHaveBeenCalledTimes(1)
    expect(awaitApproval.mock.calls[0]?.[0]).toMatchObject({
      toolName: EGO_BROWSER_TOOL_NAME,
      summary: expect.stringContaining('Control ego lite browser:')
    })
    expect(runItem.isError).toBeFalsy()
    expect(runItem.output).toMatchObject({
      action: 'run',
      serverName: 'demo-app',
      exitCode: 0,
      stdout: '{"ok":true,"spaceId":1}\n'
    })
    expect(calls.at(-1)).toMatchObject({
      binaryPath: '/Users/dev/.local/bin/ego-browser',
      args: ['--ego-server-name=demo-app', 'nodejs'],
      stdin: 'const spaces = await listTaskSpaces();\nconsole.log(JSON.stringify(spaces));'
    })
  })

  it('rejects invalid server_name, missing script, and unconfirmed upgrade', async () => {
    const runCommand = vi.fn()
    const host = new LocalToolHost({
      registry: new CapabilityRegistry(buildEgoBrowserToolProviders({
        alwaysAdvertise: true,
        discover: () => ({
          available: true,
          binaryPath: '/Users/dev/.local/bin/ego-browser',
          source: 'user-bin',
          platform: 'darwin'
        }),
        runCommand
      }))
    })
    const fullAccessContext = createContext({
      approvalPolicy: 'auto',
      sandboxMode: 'danger-full-access'
    })

    const badServer = asToolResult((await host.execute(
      {
        callId: 'c1',
        toolName: EGO_BROWSER_TOOL_NAME,
        arguments: { action: 'run', server_name: 'bad server!', script: 'console.log(1)' }
      },
      fullAccessContext
    )).item)
    expect(badServer.isError).toBe(true)

    const emptyScript = asToolResult((await host.execute(
      { callId: 'c2', toolName: EGO_BROWSER_TOOL_NAME, arguments: { action: 'run', script: '   ' } },
      fullAccessContext
    )).item)
    expect(emptyScript.isError).toBe(true)

    const unconfirmedUpgrade = asToolResult((await host.execute(
      { callId: 'c3', toolName: EGO_BROWSER_TOOL_NAME, arguments: { action: 'upgrade' } },
      fullAccessContext
    )).item)
    expect(unconfirmedUpgrade.isError).toBe(true)
    expect(unconfirmedUpgrade.output).toMatchObject({ code: 'upgrade_confirmation_required' })
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('returns actionable install guidance when ego-browser is not installed', async () => {
    const host = new LocalToolHost({
      registry: new CapabilityRegistry(buildEgoBrowserToolProviders({
        alwaysAdvertise: true,
        discover: () => ({ available: false, platform: 'darwin' })
      }))
    })
    const context = createContext({
      approvalPolicy: 'auto',
      sandboxMode: 'danger-full-access'
    })

    const status = asToolResult((await host.execute(
      { callId: 'c1', toolName: EGO_BROWSER_TOOL_NAME, arguments: { action: 'status' } },
      context
    )).item)
    expect(status.isError).toBeFalsy()
    expect(status.output).toMatchObject({
      action: 'status',
      available: false,
      hint: expect.stringContaining('references/install.md')
    })

    const run = asToolResult((await host.execute(
      { callId: 'c2', toolName: EGO_BROWSER_TOOL_NAME, arguments: { action: 'run', script: 'console.log(1)' } },
      context
    )).item)
    expect(run.isError).toBe(true)
    expect(run.output).toMatchObject({ code: 'ego_browser_not_found' })
  })
})
