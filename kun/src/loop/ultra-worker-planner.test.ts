import { it, expect } from 'vitest'
import { makeUserItem } from '../domain/item.js'
import { ultraImplementationRequest, requestsUltraImplementation } from './ultra-worker-planner.js'

it.each(['修复前后端分别需要改哪些文件', '修改前后端的工作量有多大', '修复前后端，等我确认后再动手', '“修复所有模块”', '不要修改代码'])('rejects %s', text => {
  expect(requestsUltraImplementation(text)).toBe(false)
})
it('requires prior user scope for a short confirmation and never skips over a hold', () => {
  const item = (text: string) => makeUserItem({ text, turnId: 'previous', id: 'user', threadId: 't' })
  const prior = item('请修复前后端的登录问题')
  const follow = (rows: typeof prior[]) => ultraImplementationRequest('那就做吧', ['那就做吧'], rows, 'current')
  expect(follow([])).toBeUndefined()
  expect(follow([prior])).toContain('登录问题')
  expect(follow([prior, item('不要修改')])).toBeUndefined()
})
