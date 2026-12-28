// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { QuotaRecovery } from './QuotaRecovery'
import type { RecoveryNotice } from './quota-handoff-runtime'

let notify: (notice: RecoveryNotice) => void
vi.mock('../../store/chat-store', () => ({ useChatStore: { getState: vi.fn(), subscribe: () => vi.fn() } }))
vi.mock('./quota-handoff-runtime', () => ({
  createQuotaRecovery: (props: { notify: typeof notify }) => {
    notify = props.notify
    return { start: vi.fn(), check: vi.fn(), cancel: vi.fn() }
  }
}))

it('requires a fresh review even if the next quota recipient has the same display name and model', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.createElement('div'))
  const click = (selector: string) => act(async () => document.querySelector<HTMLElement>(selector)!.click())
  const first: RecoveryNotice = { kind: 'confirm', from: 'A', to: 'B', model: 'same', dismiss: vi.fn(), confirm: vi.fn(),
    summary: '[目标] 校验接口\n[已完成] 已迁移\n[下一步] 验证 token=PRIVATE' }
  const second = { ...first, confirm: vi.fn() }
  try {
    await i18n.changeLanguage('zh-CN')
    await act(async () => root.render(createElement(QuotaRecovery, { currentId: 'a', sources: [], model: 'same' })))
    await act(async () => notify(first))
    await click('[data-handoff-field=role] button:first-of-type')
    await click('[data-handoff-field=goal] input')
    expect(document.querySelector('[data-handoff-output]')?.textContent).toContain('执行：')
    await act(async () => notify(second))
    expect(document.querySelector('[data-handoff-output]')?.textContent).not.toContain('执行：')
    await click('[data-handoff-field=done] input')
    await click('[data-handoff-field=role] button:last-child')
    const output = document.querySelector('[data-handoff-output]')?.textContent
    expect(output).toContain('校验接口')
    expect(output).toContain('复核：')
    expect(output).not.toMatch(/PRIVATE|已迁移/)
    expect(first.confirm).not.toHaveBeenCalled()
    expect(second.confirm).not.toHaveBeenCalled()
    await click('dialog .ds-src-primary')
    expect(second.confirm).toHaveBeenCalledExactlyOnceWith(output)
  } finally {
    await act(async () => root.unmount())
    await i18n.changeLanguage('en')
    vi.unstubAllGlobals()
  }
})
