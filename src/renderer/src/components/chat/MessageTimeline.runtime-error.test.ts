import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ConversationTurn,
  TimelineRuntimeError,
  timelineTurnAllowsRecoveryContinue
} from './MessageTimeline'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'

describe('TimelineRuntimeError', () => {
  let renderer: ReactTestRenderer

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer.unmount())
  })

  it('shows the caught error directly without interactive controls', async () => {
    const message = 'model request was rate limited (HTTP 429): resets in 2hr 3min.'
    await act(async () => {
      renderer = create(createElement(TimelineRuntimeError, {
        block: {
          kind: 'system',
          id: 'error_1',
          text: message,
          severity: 'error',
          runtimeError: true
        }
      }))
    })

    const root = renderer.root.findByProps({ 'data-testid': 'timeline-runtime-error' })
    expect(root.props.role).toBe('alert')
    expect(renderer.root.findByType('p').children.join('')).toBe(message)
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
  })

  it('explains an Agent permission failure and opens Agent connections', async () => {
    const openSettings = vi.fn(), previous = useChatStore.getState().openSettings
    useChatStore.setState({ openSettings })
    try {
      await act(async () => {
        renderer = create(createElement(TimelineRuntimeError, { block: {
          kind: 'system', id: 'devin_error', severity: 'error', runtimeError: true, code: 'policy_denied',
          text: "Devin did not advertise the requested permission mode 'normal'."
        } }))
      })
      expect(renderer.root.findAllByType('p')[0]?.children.join('')).toContain('selected permission mode')
      expect(renderer.root.findByType('pre').children.join('')).toContain("'normal'")
      await act(async () => renderer.root.findByProps({ 'data-testid': 'timeline-runtime-error-agent-settings' }).props.onClick())
      expect(openSettings).toHaveBeenCalledWith('agentsHarnesses')
    } finally { useChatStore.setState({ openSettings: previous }) }
  })

  it.each([['agent_sdk_credential_unavailable', 'claude-code'], ['cursor_sdk_missing_credential', 'cursor'], ['cursor_sdk_authentication_failed', 'cursor']])(
    'opens the account that reported %s even if another Agent is selected now', async (code, owner) => {
      const openSettings = vi.fn(), previous = useChatStore.getState().openSettings
      useChatStore.setState({ openSettings })
      try {
        await act(async () => { renderer = create(createElement(TimelineRuntimeError, { block: {
          kind: 'system', id: 'account-error', severity: 'error', runtimeError: true, code, text: 'Credential unavailable'
        } })) })
        await act(async () => renderer.root.findByProps({ 'data-testid': 'timeline-runtime-error-agent-settings' }).props.onClick())
        expect(openSettings).toHaveBeenCalledWith('agentsHarnesses')
        expect(useHarnessStore.getState()).toMatchObject({ settingsHarnessId: owner, settingsHarnessTab: 'connection' })
      } finally {
        useHarnessStore.setState({ settingsHarnessId: undefined, settingsHarnessTab: undefined })
        useChatStore.setState({ openSettings: previous })
      }
    })

  it('prominently labels provider-returned errors and keeps the provider message visible', async () => {
    await act(async () => {
      renderer = create(createElement(TimelineRuntimeError, {
        block: {
          kind: 'system', id: 'provider_error', severity: 'error', runtimeError: true,
          text: 'Our servers are currently overloaded. Please try again later.',
          code: 'server_is_overloaded',
          modelRequestFailure: {
            requestState: 'provider_responded', providerId: 'codex', model: 'gpt-5.6-sol',
            httpStatus: 503, providerCode: 'server_is_overloaded', category: 'unavailable'
          }
        }
      }))
    })

    const html = JSON.stringify(renderer.toJSON())
    expect(html).toContain('Provider response')
    expect(html).toContain('codex · gpt-5.6-sol')
    expect(html).toContain('Provider-returned message')
    expect(html).toContain('Our servers are currently overloaded')
    expect(html).toContain('HTTP 503')
    expect(html).toContain('server_is_overloaded')
  })

  it('does not mislabel transport or preflight failures as provider responses', async () => {
    for (const [requestState, expected] of [
      ['sent_no_response', 'No provider response'],
      ['not_sent', 'Request not sent']
    ] as const) {
      await act(async () => {
        renderer = create(createElement(TimelineRuntimeError, {
          block: {
            kind: 'system', id: `error_${requestState}`, severity: 'error', runtimeError: true,
            text: requestState === 'not_sent' ? 'unknown model provider: codex' : 'fetch failed',
            modelRequestFailure: { requestState, providerId: 'codex', model: 'gpt-5.6-sol' }
          }
        }))
      })
      const html = JSON.stringify(renderer.toJSON())
      expect(html).toContain(expected)
      expect(html).not.toContain('Provider response')
      await act(async () => renderer.unmount())
    }
  })

  it('explains a memory-pressure restart instead of exposing only its code', async () => {
    await act(async () => {
      renderer = create(createElement(TimelineRuntimeError, {
        block: {
          kind: 'system',
          id: 'error_memory',
          text: 'raw memory failure',
          code: 'memory_pressure_critical',
          severity: 'error',
          runtimeError: true
        }
      }))
    })

    expect(renderer.root.findAllByType('p')[0]?.children.join('')).toContain('restarting')
  })

  it('localizes ownership interruption and exposes the idle Continue fallback', async () => {
    const onContinue = vi.fn()
    await act(async () => {
      renderer = create(createElement(TimelineRuntimeError, {
        block: {
          kind: 'system',
          id: 'error_owner_lease',
          text: 'Turn owner stopped heartbeating.',
          detail: 'Code: owner_lease_expired\nMessage: Turn owner stopped heartbeating.',
          code: 'owner_lease_expired',
          severity: 'warning',
          runtimeError: true
        },
        onContinue
      }))
    })

    expect(renderer.root.findAllByType('p')[0]?.children.join('')).toContain('ownership')
    expect(renderer.root.findAllByType('pre')[0]?.children.join(''))
      .toContain('owner_lease_expired')
    const button = renderer.root.findByProps({
      'data-testid': 'timeline-runtime-error-continue'
    })
    await act(async () => button.props.onClick())
    expect(onContinue).toHaveBeenCalledOnce()
  })

  it('explains output truncation as a generation cap and offers continue plus settings', async () => {
    const onContinue = vi.fn()
    const openSettings = vi.fn()
    const previousOpenSettings = useChatStore.getState().openSettings
    useChatStore.setState({ openSettings })
    try {
      await act(async () => {
        renderer = create(createElement(TimelineRuntimeError, {
          block: {
            kind: 'system',
            id: 'error_output_truncated',
            text: 'The model reached its maximum output length and the response was truncated.',
            code: 'output_truncated',
            severity: 'warning',
            runtimeError: true
          },
          onContinue
        }))
      })

      const message = renderer.root.findAllByType('p')[0]?.children.join('')
      expect(message).toContain('output limit')
      expect(message).toContain('not your account balance')
      const continueButton = renderer.root.findByProps({
        'data-testid': 'timeline-runtime-error-continue'
      })
      await act(async () => continueButton.props.onClick())
      expect(onContinue).toHaveBeenCalledOnce()
      const settingsButton = renderer.root.findByProps({
        'data-testid': 'timeline-runtime-error-provider-settings'
      })
      await act(async () => settingsButton.props.onClick())
      expect(openSettings).toHaveBeenCalledWith('providers')
    } finally {
      useChatStore.setState({ openSettings: previousOpenSettings })
    }
  })

  it('hides the Continue fallback while another turn is running', async () => {
    await act(async () => {
      renderer = create(createElement(ConversationTurn, {
        turn: {
          blocks: [{
            kind: 'system',
            id: 'error_owner_lease_history',
            text: 'Turn owner stopped heartbeating.',
            code: 'owner_lease_expired',
            severity: 'warning',
            runtimeError: true
          }]
        },
        isProcessing: false,
        allowRecoveryContinue: false,
        liveReasoning: '',
        live: '',
        filePreviewWorkspaceRoot: '',
        viewportRef: { current: null }
      }))
    })

    expect(renderer.root.findAllByProps({
      'data-testid': 'timeline-runtime-error-continue'
    })).toHaveLength(0)
  })

  it('allows recovery only for the latest turn while the thread is idle', () => {
    expect(timelineTurnAllowsRecoveryContinue({
      busy: false,
      isLatestTurn: true
    })).toBe(true)
    expect(timelineTurnAllowsRecoveryContinue({
      busy: true,
      isLatestTurn: true
    })).toBe(false)
    expect(timelineTurnAllowsRecoveryContinue({
      busy: false,
      isLatestTurn: false
    })).toBe(false)
  })
})
