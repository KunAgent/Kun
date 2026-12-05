// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import '../../i18n'
import { AssistantTaskCenter } from './AssistantTaskCenter'

it('searches tasks, displays details, and enables continuation only after a user click', async () => {
 const task={id:'12345678-1234-1234-1234-123456789012',assistantId:'12345678-1234-1234-1234-123456789013',assistantName:'Helper',title:'Important',body:'Inspect the result',createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:00Z',status:'done',updates:[],source:{threadId:'thread',turnId:'turn',callId:'call'},continuation:{enabled:false,state:'disabled'}}
 const listTasks=vi.fn(async()=>({tasks:[task],hasMore:false})),setContinuation=vi.fn(async()=>task)
 Object.assign(window,{kunGui:{assistantMailbox:{listTasks,taskDetails:async()=>({task,notes:[],retryable:[]}),setContinuation}}})
 const host=document.createElement('div'),root=createRoot(host)
 try {
  await act(async()=>{root.render(createElement(AssistantTaskCenter,{assistants:[{id:task.assistantId,name:'Helper'}] as never,initialAssistantId:task.assistantId,onClose:()=>{}}))})
  const row=[...host.querySelectorAll('button')].find(button=>button.textContent?.includes('Important'))!
  await act(async()=>{row.click()})
  expect(host.textContent).toContain('Inspect the result')
  const checkbox=host.querySelectorAll('input[type=checkbox]')[1] as HTMLInputElement
  expect(checkbox.checked).toBe(false);expect(setContinuation).not.toHaveBeenCalled()
  await act(async()=>{checkbox.click()})
  expect(setContinuation).toHaveBeenCalledWith(task.id,true)
 }finally{act(()=>root.unmount())}
})

it('retries a failed list and keeps the most recently selected task when replies arrive out of order', async () => {
  const tasks = ['Alpha', 'Beta'].map(title => ({
    id: title, title, body: title + ' details', assistantName: 'Helper',
    updatedAt: '2026-10-27T00:00:00Z', status: 'done', updates: []
  }))
  const listTasks = vi.fn(async () => ({ tasks, hasMore: false })).mockRejectedValueOnce(new Error('Read failed'))
  const replies = new Map<string, () => void>()
  const taskDetails = (id: string) => new Promise(resolve => {
    replies.set(id, () => resolve({ task: tasks.find(item => item.id === id), notes: [], retryable: [] }))
  })
  const previous = window.kunGui
  Object.assign(window, { kunGui: { assistantMailbox: { listTasks, taskDetails } } })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const choose = (title: string) => [...host.querySelectorAll('button')].find(button => button.textContent?.includes(title))!
  try {
    await act(async () => root.render(createElement(AssistantTaskCenter, { assistants: [], initialAssistantId: '', onClose: vi.fn() })))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Read failed')
    await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
    await act(async () => choose('Alpha').click())
    await act(async () => choose('Beta').click())
    await act(async () => replies.get('Beta')!())
    await act(async () => replies.get('Alpha')!())
    expect(choose('Beta').getAttribute('aria-pressed')).toBe('true')
    expect(host.textContent).toContain('Beta details')
    expect(host.textContent).not.toContain('Alpha details')
  } finally {
    act(() => root.unmount())
    host.remove()
    Object.assign(window, { kunGui: previous })
  }
})
