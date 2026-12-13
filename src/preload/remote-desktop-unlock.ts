import { ipcRenderer } from 'electron'

// Private, in-memory dialog. No API is exposed to the page or to the downloaded viewer.
ipcRenderer.once('kun:mac-unlock-prompt', (event, name: string) => {
  const port = event.ports[0]
  const field = document.getElementById('password') as HTMLInputElement
  const submit = document.getElementById('submit') as HTMLButtonElement
  const error = document.getElementById('error')!
  const device = document.getElementById('device')!
  device.textContent = device.title = name
  let done = false
  const clear = () => { field.value = ''; field.disabled = submit.disabled = true }
  const finish = (accept: boolean) => {
    if (done || (accept && (submit.disabled || !document.hasFocus()))) return
    done = true
    const value = accept ? field.value : undefined
    clear()
    port.postMessage(value)
  }
  field.disabled = false
  field.oninput = () => {
    const invalid = new TextEncoder().encode(field.value).length > 256
    error.textContent = invalid ? '密码超过 256 字节。' : ''
    submit.disabled = invalid || !field.value
  }
  submit.onclick = event => { if (event.isTrusted) finish(true) }
  document.getElementById('cancel')!.onclick = () => finish(false)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') finish(false)
    if (event.isTrusted && !event.isComposing && event.key === 'Enter' && event.target === field) finish(true)
  })
  window.addEventListener('pagehide', clear, { once: true })
  window.addEventListener('focus', () => field.focus(), { once: true })
  field.focus()
})
