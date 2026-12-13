import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentSubscriptionAccounts } from './AgentSubscriptionAccounts'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} }
}))

let renderer: ReactTestRenderer | undefined
const openExternal = vi.fn(async () => undefined)

beforeEach(() => {
  openExternal.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', { kunGui: { openExternal } })
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
})

async function openAddForm(id: ComponentProps<typeof AgentSubscriptionAccounts>['id']) {
  const snapshot = { revision: 1, accounts: [] }
  const createAccount = vi.fn(async () => snapshot)
  const store: ComponentProps<typeof AgentSubscriptionAccounts>['store'] = {
    snapshot,
    client: {
      list: async () => snapshot,
      modelDetails: async () => snapshot,
      create: createAccount,
      update: async () => snapshot,
      remove: async () => snapshot,
      refreshModels: async () => snapshot
    },
    error: '',
    reload: async () => {},
    updated: vi.fn()
  }
  await act(async () => {
    renderer = create(createElement(AgentSubscriptionAccounts, {
      id, store, displayName: 'Test agent', onSelect: vi.fn()
    }))
  })
  function button(label: string) {
    return renderer!.root.findAllByType('button').find((entry) => entry.children.includes(label))!
  }
  await act(async () => button('agentCenter.accounts.add').props.onClick())
  return { form: renderer!.root.findByType('form'), button, createAccount }
}

it('opens the Cursor User API Keys page from Agent account settings', async () => {
  const { button } = await openAddForm('cursor')
  await act(async () => button('cursorSubscriptionGetApiKey').props.onClick())
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(
    'https://cursor.com/dashboard/api?section=user-keys#user-api-keys'
  )
})

it('rejects a wrapped Claude setup token before creating an Agent account', async () => {
  const { form, createAccount } = await openAddForm('claude-code')
  await act(async () => form.findByProps({ type: 'password' }).props.onChange({
    target: { value: 'Bearer sk-ant-oat01-wrapped-token' }
  }))
  await act(async () => form.props.onSubmit({ preventDefault: vi.fn() }))
  expect(JSON.stringify(renderer!.toJSON())).toContain('claudeSubTokenInvalid')
  expect(createAccount).not.toHaveBeenCalled()
})
