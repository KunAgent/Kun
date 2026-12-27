import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { acpSessionCatalog } from '../../harness/acp-model-catalog.js'
import { AcpConnection } from './acp-connection.js'
import { applyAcpSessionModel, parseAcpLegacyModels } from './acp-legacy-models.js'
import type { AcpProcess } from './acp-process.js'
import { AcpNewSessionResultSchema } from './acp-schema.js'
import { applyAcpSessionSettings } from './acp-session-settings.js'

const selector = { category: 'model', type: 'select', id: 'model', currentValue: 'base', options: [] }
const thought = { category: 'thought_level', type: 'select', id: 'thinking', currentValue: 'low',
  options: [{ name: 'Low', value: 'low' }, { name: 'High', value: 'high' }] }
const speed = { ...thought, category: 'model_config', id: 'speed', name: 'Speed' }
const models = [ { value: 'base', name: 'Base', configOptions: [] },
  { value: 'plus', name: 'Plus', configOptions: [thought, speed] } ]

function peer(session: object, extension: unknown, harnessId = 'cursor-cli') {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const frames: { method: string; params: Record<string, unknown> }[] = []
  stdin.on('data', chunk => {
    const frame = JSON.parse(chunk.toString())
    frames.push(frame)
    const result = frame.method === 'initialize' ? { protocolVersion: 1 }
      : frame.method === 'cursor/list_available_models' ? extension
      : frame.method === 'session/set_config_option' ? { configOptions: [{ ...selector, options: models, currentValue: 'plus' }, thought, speed] }
      : { sessionId: 'session', ...session }
    const reply = result === undefined ? { error: { code: -32601, message: 'unsupported' } } : { result }
    stdout.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id, ...reply }) + '\n')
  })
  const conn = AcpConnection.start({ process: { harnessId, stdin, stdout } as unknown as AcpProcess, identity: 'test' })
  const open = async (method = 'session/new') => {
    await conn.initialize()
    const state = AcpNewSessionResultSchema.parse(await conn.rpc.request(method, {}))
    return { catalog: acpSessionCatalog({ id: harnessId }, state), session: { ...state, models: parseAcpLegacyModels(state.models) } }
  }
  return { conn, frames, open }
}

describe('Cursor CLI ACP model discovery', () => {
  it('negotiates parameterized models and uses real session options without extra RPC', async () => {
    const p = peer({ configOptions: [{ ...selector, options: models }, speed] }, undefined)
    const { catalog } = await p.open()
    expect(p.frames[0].params.clientCapabilities).toMatchObject({ _meta: { parameterizedModelPicker: true } })
    expect(p.frames.map(f => f.method)).toEqual(['initialize', 'session/new'])
    expect(catalog.models).toEqual(['base', 'plus'])
    expect(catalog.settings).toMatchObject([{ id: 'speed' }])
  })
  it.each(['session/new', 'session/load'])('fills empty %s from the real Cursor extension and applies returned options', async method => {
    const p = peer({ configOptions: [selector] }, { models: [...models, null, {}, { value: '  ' }, models[1]] })
    const { catalog, session } = await p.open(method)
    expect(p.frames.map(f => f.method)).toEqual(['initialize', method, 'cursor/list_available_models'])
    expect(catalog.modelInfo).toMatchObject([{ id: 'base', isDefault: true, reasoningEfforts: [] },
      { id: 'plus', displayName: 'Plus', reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low' }])
    await applyAcpSessionModel(p.conn, session, 'plus')
    await applyAcpSessionSettings(p.conn, session, { speed: 'high' })
    expect(p.frames.slice(3)).toMatchObject([
      { method: 'session/set_config_option', params: { configId: 'model', value: 'plus' } },
      { method: 'session/set_config_option', params: { configId: 'speed', value: 'high' } }
    ])
  })
  it('retains legacy choices even when a modern selector is empty', async () => {
    const p = peer({ configOptions: [selector], models: { availableModels: [{ modelId: 'real' }] } }, undefined)
    const { catalog, session } = await p.open()
    expect(catalog.models).toEqual(['real'])
    await applyAcpSessionModel(p.conn, session, 'real')
    expect(p.frames.map(f => f.method)).toEqual(['initialize', 'session/new', 'session/set_model'])
  })
  it.each([undefined, { models: [] }, { models: [{ id: 'invented' }] }])('does not turn ready into made-up defaults: %j', async data => {
    const p = peer({ configOptions: [selector] }, data)
    const { catalog, session } = await p.open()
    expect(catalog.models).toEqual([])
    await expect(applyAcpSessionModel(p.conn, session, 'base')).rejects.toThrow('does not offer')
  })
  it('keeps the Cursor dialect off other ACP transports', async () => {
    const p = peer({}, { models }, 'other')
    expect((await p.open()).catalog.models).toEqual([])
    expect(p.frames[0].params.clientCapabilities).not.toHaveProperty('_meta')
    expect(p.frames).toHaveLength(2)
  })
})
