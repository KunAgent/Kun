/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { parse } from 'yaml'
import { SettingRow, SettingsCard, SettingsReveal, Toggle } from './settings-controls'

const style = document.createElement('style')
const host = document.createElement('div')
const sheets = ['base-shell/typography', 'markdown-code/prose-and-code-blocks', 'markdown-code/chat-answer',
  'settings-layout', 'settings-chrome', 'settings-controls', 'settings-features']
style.textContent = sheets.map(name => readFileSync(`src/renderer/src/styles/${name}.css`, 'utf8')).join('\n')

beforeEach(() => {
  document.head.append(style)
  document.body.append(host)
})

afterEach(() => {
  style.remove()
  host.remove()
  host.replaceChildren()
})

it('keeps desktop size and line-height tokens in sync with the design agent contract', () => {
  const { typography } = parse(readFileSync('DESIGN.md', 'utf8').split(/^---$/m)[1])
  const tokens = getComputedStyle(document.documentElement)
  const roles: Record<string, [number, number]> = typography.desktop_roles
  expect(Object.keys(roles)).toHaveLength(9)
  for (const [role, [pixels, leading]] of Object.entries(roles)) {
    expect(tokens.getPropertyValue(`--kun-type-${role}`)).toBe(`${pixels / 16}rem`)
    expect(tokens.getPropertyValue(`--kun-leading-${role}`)).toBe(String(leading))
  }
  expect(tokens.getPropertyValue('--kun-reading-measure')).toBe(`${typography.reading_measure_rem}rem`)
})

it('keeps work details and updates smaller than the answer even with generic Markdown styles', () => {
  host.innerHTML = '<div class="ds-markdown ds-type-secondary"></div><div class="ds-markdown ds-process-prose"></div><div class="ds-markdown ds-chat-answer"></div>'
  expect(Array.from(host.children, child => getComputedStyle(child).fontSize)).toEqual([
    'var(--kun-type-secondary)', 'var(--kun-type-ui)', 'var(--kun-type-reading)'
  ])
})

it('groups descriptions with their setting, including revealed rows, without per-row rules', () => {
  const row = (title: string) => createElement(SettingRow, {
    title, description: '当 Agent 完成任务时通知我。',
    control: createElement(Toggle, { checked: true, onChange: () => undefined })
  })
  host.innerHTML = renderToStaticMarkup(createElement('div', { className: 'ds-settings-surface' },
    createElement(SettingsCard, {
      title: '通知', children: createElement(SettingsReveal, {
        open: true, children: createElement(Fragment, null, row('桌面通知'), row('提示音'))
      })
    })
  ))
  const css = (selector: string) => getComputedStyle(host.querySelector(selector)!)
  expect(css('.ds-settings-card-title').fontSize).toBe('var(--kun-type-heading)')
  expect(css('.ds-setting-row-label').fontSize).toBe('var(--kun-type-body)')
  expect(css('.ds-setting-row-description').fontSize).toBe('var(--kun-type-secondary)')
  expect(css('.ds-setting-row-description').marginTop).toBe('0.25rem')
  expect(css('.ds-setting-row').paddingBlock).toBe('0.75rem')
  expect(css('.ds-setting-row + .ds-setting-row').borderTopStyle).not.toBe('dashed')
  expect(host.querySelector('.divide-y')).toBeNull()
})


it('keeps the explanation and the field error associated and indents only a dependent setting', () => {
  const row = (title: string) => createElement(SettingRow, {
    title, description: '这是一条可能折行的说明。',
    control: createElement('input', { type: 'text', 'aria-describedby': 'path-error' })
  })
  host.innerHTML = renderToStaticMarkup(createElement('div', { className: 'ds-settings-surface' },
    row('主选项'), createElement(SettingsReveal, { open: true, children: row('从属选项') }),
    createElement('p', { id: 'path-error' }, '请选择其他目录。')
  ))
  const child = host.querySelector('.ds-settings-reveal .ds-setting-row')!
  expect(getComputedStyle(child).paddingInlineStart).toBe('1.75rem')
  expect(getComputedStyle(child).paddingBlockStart).toBe('0.25rem')
  expect(child.querySelector('input')?.getAttribute('aria-describedby')).toBe(
    `${child.querySelector('.ds-setting-row-description')!.id} path-error`
  )
})
