import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { AgentSoulQuickPanel } from './AgentSoulQuickPanel'

const api = vi.hoisted(() => ({ request: vi.fn(), resource: vi.fn(), refresh: vi.fn() }))
vi.mock('./rooms-client', () => ({ roomsRequest: api.request, roomRequestId: () => 'request-one' }))
vi.mock('./agent-client', () => ({ agentPath: (id: string) => `/v1/agents/${id}`, useAgentResource: api.resource }))

function text(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === 'string' ? child : text(child)).join('')
}

describe('AgentSoulQuickPanel', () => {
  let renderer: ReactTestRenderer
  const updated = vi.fn()
  const route = { harnessId: 'code', model: 'test-model' }
  const editor = () => renderer.root.findByType('textarea')
  const save = () => renderer.root.findByType('section').findAllByType('button').find((button) => /save|保存/i.test(text(button)))!
  const mount = async (instructions = '') => {
    const agent = {
      id: 'agent-a', revision: 7, instructions,
      memory: { readEnabled: true, captureEnabled: false },
      workbench: { code: 'confirm', work: 'read', maxActiveTasks: 5, defaultCodeRoute: route }
    }
    api.resource.mockReturnValue({ data: { agent }, refresh: api.refresh })
    await act(async () => {
      renderer = create(createElement(AgentSoulQuickPanel, { agentId: agent.id, active: true, onAgentUpdated: updated }))
    })
    return agent
  }
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
  })
  afterEach(async () => {
    if (renderer) act(() => renderer.unmount())
    await i18n.changeLanguage('en')
    vi.unstubAllGlobals()
  })

  it.each(['zh', 'en'])('toggles the full %s instruction without deleting similar custom text', async (language) => {
    await i18n.changeLanguage(language)
    const phrase = i18n.t('agentsSoulChip_conclusionFirst')
    const custom = `${phrase} (custom)`
    await mount(`${custom}\n* ${phrase}`)
    const chip = renderer.root.findAllByType('button').find((button) =>
      button.props['aria-pressed'] === true && /结论|conclusion/i.test(text(button))
    )!
    act(() => chip.props.onClick())
    expect(editor().props.value).toBe(custom)
    expect(chip.props['aria-pressed']).toBe(false)
    act(() => chip.props.onClick())
    expect(editor().props.value).toBe(`${custom}\n- ${phrase}`)
    expect(api.request).not.toHaveBeenCalled()
  })

  it.each(['auto', 'off'] as const)('saves %s policy and independent memory permissions against the loaded revision', async (code) => {
    const agent = await mount()
    const workbench = { code, work: 'read', maxActiveTasks: 5, ...(code === 'auto' ? { defaultCodeRoute: route } : {}) }
    const memory = { readEnabled: false, captureEnabled: true }
    const next = { ...agent, revision: 8, memory, workbench }
    api.request.mockResolvedValueOnce({ agent: next })
    const labels = [code, i18n.t(`roomsWorkbenchPolicy_${code}`).toLowerCase()]
    const policy = renderer.root.findAllByType('button').find((button) => labels.includes(text(button).toLowerCase()))!
    const switches = renderer.root.findAll((node) => typeof node.type === 'string' && (node.props.type === 'checkbox' || node.props.role === 'switch'))
    expect(switches).toHaveLength(2)
    act(() => {
      policy.props.onClick()
      switches.forEach((control, index) => {
        if (control.type === 'input') control.props.onChange({ target: { checked: index === 1 } })
        else control.props.onClick()
      })
    })
    await act(async () => save().props.onClick())
    expect(api.request).toHaveBeenCalledWith('/v1/agents/agent-a', 'PATCH', {
      clientRequestId: 'request-one', expectedRevision: 7, instructions: '', workbench, memory
    })
    expect(updated).toHaveBeenCalledWith(next)
    expect(api.refresh).toHaveBeenCalledOnce()
    expect(text(renderer.root)).toContain(i18n.t('agentsSoulSaved'))
  })

  it('retains the edited instructions after a revision conflict without refreshing', async () => {
    await mount()
    api.request.mockRejectedValueOnce(new Error('revision conflict'))
    act(() => editor().props.onChange({ target: { value: 'Keep this draft' } }))
    await act(async () => save().props.onClick())
    expect(text(renderer.root.findByProps({ role: 'alert' }))).toContain('revision conflict')
    expect(editor().props.value).toBe('Keep this draft')
    expect(updated).not.toHaveBeenCalled()
    expect(api.refresh).not.toHaveBeenCalled()
  })
})
