/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { WriteRightPanelContent, type WriteRightPanelContentProps } from './WriteRightPanelContent'
import { WorkTabStrip } from './WorkTabStrip'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } })
}))
vi.mock('./WriteAssistantPanel', () => ({
  WriteAssistantPanel: ({ predictionVisible }: { predictionVisible: boolean }) =>
    createElement('textarea', { 'data-predictions': predictionVisible })
}))
vi.mock('./WorkDailyPanel', () => ({
  WorkDailyPanel: ({ kind, active }: { kind: string; active: boolean }) =>
    createElement('textarea', { 'data-daily': kind, 'data-active': active })
}))
vi.mock('../workbench/UsageQuotaPanel', () => ({ UsageQuotaPanel: () => null }))

const store = useWriteWorkspaceStore.getState()
const onCollapse = vi.fn()
let root: Root
let host: HTMLDivElement

function pressEscape(options: KeyboardEventInit = {}): void {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options })
  act(() => { window.dispatchEvent(event) })
}

beforeEach(async ({ task }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useWriteWorkspaceStore.setState({ workspaceRoot: `/work/${task.id}`, activeFilePath: null })
  store.openWriteRightPanel('notes')
  await act(async () => {
    root.render(createElement(WriteRightPanelContent, {
      write: {} as WriteRightPanelContentProps['write'], onOpenAgentSettings: vi.fn(), onCollapse
    }))
  })
  await act(async () => vi.dynamicImportSettled())
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  store.openWriteRightPanel('assistant')
  useWriteWorkspaceStore.setState({ workspaceRoot: '', activeFilePath: null, quotedSelections: [] })
  onCollapse.mockClear()
  vi.unstubAllGlobals()
})

describe('Work right panel', () => {
  it('keeps both drafts and the centered conversation while changing and closing tools', async () => {
    const assistant = host.querySelector<HTMLTextAreaElement>('[data-predictions="true"]')!
    const notes = host.querySelector<HTMLTextAreaElement>('[data-daily="notes"]')!
    assistant.value = 'question'
    notes.value = 'draft'
    expect(host.querySelector('[data-write-right-panel-beside="notes"] [role="tab"][aria-selected="true"]')?.textContent).toBe('workRailNotes')
    expect(host.querySelector('.write-right-panel-header')).toBeNull()
    await act(async () => store.openWriteRightPanel('artifacts'))
    await act(async () => vi.dynamicImportSettled())
    expect(host.querySelector<HTMLElement>('[data-work-resource-panel="artifacts"]')?.hidden).toBe(false)
    expect(notes.getAttribute('data-active')).toBe('false')
    expect(assistant.closest('[hidden]')).toBeNull()
    pressEscape()
    expect(host.querySelector('[data-write-right-panel-beside]')).toBeNull()
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('assistant')
    expect(onCollapse).not.toHaveBeenCalled()
    act(() => store.openWriteRightPanel('notes'))
    expect(host.querySelector('[data-daily="notes"]')).toBe(notes)
    expect(notes.value).toBe('draft')
    expect(host.querySelector('[data-predictions="true"]')).toBe(assistant)
    expect(assistant.value).toBe('question')
  })

  it('shares a single strip, restores it after collapsing, and closes only the requested tab', async () => {
    const tabs = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.ds-right-tab__select'))
    const close = () => host.querySelector<HTMLButtonElement>('.ds-right-tab[data-active="true"] .ds-right-tab__close')!
    await act(async () => store.openWriteRightPanel('papers'))
    await act(async () => vi.dynamicImportSettled())
    const strip = host.querySelector('[role="tablist"]')
    expect(tabs().map((tab) => tab.textContent)).toEqual(['workRailNotes', 'workRailPapers'])
    act(() => tabs()[0].click())
    expect(host.querySelector('[role="tablist"]')).toBe(strip)
    expect(host.querySelector('[data-work-resource-panel="papers"]')?.closest('[hidden]')).toBeTruthy()
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('notes')
    for (const tab of tabs()) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)!
      expect(panel.getAttribute('aria-labelledby')).toBe(tab.id)
      expect(panel.hidden).toBe(tab.getAttribute('aria-selected') !== 'true')
    }
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="rightPanelCollapse"]')!.click())
    expect(tabs()).toHaveLength(0)
    act(() => store.openWriteRightPanel('notes'))
    expect(tabs().map((tab) => tab.textContent)).toEqual(['workRailNotes', 'workRailPapers'])
    act(() => close().click())
    expect(tabs().map((tab) => tab.textContent)).toEqual(['workRailPapers'])
    expect(document.activeElement).toBe(tabs()[0])
    expect(host.querySelector('[data-work-resource-panel="papers"]')?.closest('[hidden]')).toBeNull()
    act(() => close().click())
    expect(host.querySelector('[data-write-right-panel-beside]')).toBeNull()
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('assistant')
    expect(host.querySelector('[data-predictions="true"]')?.closest('[hidden]')).toBeNull()
  })

  it('clears an artifact filter before collapsing, restores the last selection and forgets closed tabs', async () => {
    await act(async () => root.render(createElement('div', null,
      createElement(WorkTabStrip),
      createElement(WriteRightPanelContent, {
        write: {} as WriteRightPanelContentProps['write'], onOpenAgentSettings: vi.fn(), onCollapse
      })
    )))
    const restore = () => host.querySelector<HTMLButtonElement>('.work-tab-restore')
    const close = () => host.querySelector<HTMLButtonElement>('.ds-right-tab[data-active="true"] .ds-right-tab__close')!
    await act(async () => store.openWriteRightPanel('artifacts'))
    await act(async () => vi.dynamicImportSettled())
    const input = host.querySelector<HTMLInputElement>('[data-work-resource-panel="artifacts"] input')!
    act(() => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'report')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const escape = () => act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(input.value).toBe('report')
    escape()
    expect(input.value).toBe('')
    expect(restore()).toBeNull()
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('artifacts')
    escape()
    expect(restore()?.textContent).toBe('artifactsNav2')
    act(() => restore()!.click())
    expect(restore()).toBeNull()
    expect(host.querySelector('[data-write-right-panel-beside="artifacts"]')).toBeTruthy()
    act(() => store.openWriteRightPanel('notes'))
    pressEscape()
    expect(restore()?.textContent).toBe('workRailNotes2')
    const rootPath = useWriteWorkspaceStore.getState().workspaceRoot
    act(() => useWriteWorkspaceStore.setState({ workspaceRoot: `${rootPath}-other` }))
    expect(restore()).toBeNull()
    act(() => useWriteWorkspaceStore.setState({ workspaceRoot: rootPath }))
    act(() => restore()!.click())
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('notes')
    act(() => close().click())
    act(() => close().click())
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('assistant')
    expect(restore()).toBeNull()
  })

  it('keeps the full notebook accessible from both daily tools', () => {
    const openDailyNotes = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('kunGui', { openDailyNotes })
    for (const id of ['todos', 'notes'] as const) {
      act(() => store.openWriteRightPanel(id))
      const button = host.querySelector<HTMLButtonElement>(
        `[data-write-right-panel-beside="${id}"] button[aria-label="dailyNotes.title"]`
      )
      act(() => button!.click())
    }
    expect(openDailyNotes).toHaveBeenCalledTimes(2)
  })

  it('keeps reference actions and only one collapse control in a document', async () => {
    await act(async () => {
      useWriteWorkspaceStore.setState({ workspaceRoot: '', activeFilePath: 'draft.md', quotedSelections: [{
        id: 'q', text: 'text', sourceTitle: 'draft', sourceFilePath: 'draft.md', charCount: 4, createdAt: '2026-01-01'
      }] })
      store.openWriteRightPanel('references')
    })
    await act(async () => vi.dynamicImportSettled())
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('workRailReferences')
    expect(host.querySelectorAll('[aria-label="rightPanelCollapse"]')).toHaveLength(1)
    const clear = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'workReferencesClear')
    act(() => clear!.click())
    expect(useWriteWorkspaceStore.getState().quotedSelections).toEqual([])
    act(() => store.openWriteRightPanel('assistant'))
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('writeAssistant')
    expect(host.querySelector('[data-predictions="true"]')?.closest('[role="tabpanel"]')).toBeTruthy()
  })

  it('keeps the standalone header for phone-sized remote clients', async () => {
    vi.stubGlobal('kunGui', { isRemoteWeb: true })
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    await act(async () => {
      root.render(createElement(WriteRightPanelContent, {
        key: 'phone', write: {} as WriteRightPanelContentProps['write'], onOpenAgentSettings: vi.fn(), onCollapse
      }))
    })
    expect(host.querySelector('[role="tablist"]')).toBeNull()
    expect(host.querySelector('.write-right-panel-header h2')?.textContent).toBe('workRailNotes')
  })

  it('reserves Escape for popups, handled events and IME composition', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    host.append(dialog)
    pressEscape()
    dialog.remove()
    pressEscape({ isComposing: true })
    const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    handled.preventDefault()
    act(() => { window.dispatchEvent(handled) })
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('notes')
    pressEscape()
    expect(useWriteWorkspaceStore.getState().writeRightPanel.activeId).toBe('assistant')
  })

  it('docks the same notes instance and disables hidden assistant predictions outside the stage', () => {
    const notes = host.querySelector('[data-daily="notes"]')
    act(() => useWriteWorkspaceStore.setState({ workspaceRoot: '', activeFilePath: 'draft.md' }))
    expect(host.querySelector('[data-daily="notes"]')).toBe(notes)
    expect(host.querySelector('[data-write-right-panel-beside]')).toBeNull()
    expect(host.querySelector('[data-predictions="false"]')?.closest('[hidden]')).toBeTruthy()
    pressEscape()
    expect(onCollapse).toHaveBeenCalledTimes(1)
  })
})
