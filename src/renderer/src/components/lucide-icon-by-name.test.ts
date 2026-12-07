import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { act, create as createRenderer } from 'react-test-renderer'
import { Bot, Rocket } from 'lucide-react'
import { LucideIconByName } from './lucide-icon-by-name'
import { loadLucideIcons } from './lucide-icon-catalog'

describe('LucideIconByName', () => {
  it('renders the eager persona icon without waiting for the lazy barrel', () => {
    let renderer: ReturnType<typeof createRenderer>
    act(() => {
      renderer = createRenderer(createElement(LucideIconByName, { name: 'Bot' }))
    })
    expect(renderer!.root.findAllByType(Bot)).toHaveLength(1)
    act(() => renderer!.unmount())
  })

  it('renders the barrel icon once the lazy chunk resolves', async () => {
    let renderer: ReturnType<typeof createRenderer>
    await act(async () => {
      renderer = createRenderer(createElement(LucideIconByName, { name: 'Rocket' }))
    })
    await act(async () => {
      await loadLucideIcons()
    })
    expect(renderer!.root.findAllByType(Rocket)).toHaveLength(1)
    expect(renderer!.root.findAllByType(Bot)).toHaveLength(0)
    act(() => renderer!.unmount())
  })

  it('drops the previous icon when the name changes to an unknown one', async () => {
    await act(async () => {
      await loadLucideIcons()
    })
    let renderer: ReturnType<typeof createRenderer>
    act(() => {
      renderer = createRenderer(createElement(LucideIconByName, { name: 'Rocket' }))
    })
    expect(renderer!.root.findAllByType(Rocket)).toHaveLength(1)

    act(() => {
      renderer!.update(createElement(LucideIconByName, { name: 'KunMissingLucideIcon' }))
    })
    expect(renderer!.root.findAllByType(Rocket)).toHaveLength(0)
    expect(renderer!.root.findAllByType(Bot)).toHaveLength(1)
    act(() => renderer!.unmount())
  })
})
