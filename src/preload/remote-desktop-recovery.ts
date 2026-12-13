const messages: Record<string, string> = {
  ready: '解锁后自动恢复画面，需要操作时再接管键鼠。',
  permission: '请在被控 Mac 的「电脑远程桌面 → 允许访问本机」检查密码解锁和此电脑的权限。',
  accessibility: '请先在被控 Mac 的系统设置中允许 Kun 使用辅助功能。',
  denied: 'Mac 未接受密码。请检查后重新输入。',
  limited: '尝试次数过多，请稍后再试。',
  busy: '远端正在结束上一次访问或已有其他连接，请稍后重试。',
  unavailable: '暂时无法确认解锁结果。请检查连接和两端的 Kun 版本，或使用外部客户端。',
  unlocked: 'Mac 已解锁，可以重新连接。'
}

// Viewer API 1 (including the published 0.3.7 package) exposes a recovery card
// and a retry action. Keep the password dialog entirely outside that document.
export function mountMacRecovery(status: () => Promise<string>, unlock: () => Promise<string>) {
  const retry = document.querySelector<HTMLButtonElement>('#retry')
  const recovery = document.getElementById('login-recovery')
  if (!retry || !recovery || document.getElementById('mac-unlock')) return
  const title = document.getElementById('overlay-title'), detail = document.getElementById('overlay-detail')
  const box = document.createElement('div'), hint = document.createElement('p'), button = document.createElement('button')
  const heading = document.createElement('h2')
  heading.textContent = '远端 Mac 已锁屏'
  box.id = 'mac-unlock'
  box.hidden = true
  hint.setAttribute('role', 'status')
  button.type = 'button'
  button.className = 'primary'
  button.textContent = '输入密码解锁 Mac'
  Object.assign(button.style, { width: '100%', minHeight: '40px', marginTop: '16px' })
  box.append(heading, hint, button)
  retry.before(box)
  let generation = 0, visible = false, pending = false
  const active = () => document.body.dataset.login === 'true' && !recovery.hidden && !retry.hidden && retry.isConnected
  const render = (state: string) => {
    box.hidden = !active() || !Object.hasOwn(messages, state)
    const locked = !box.hidden && ['ready', 'permission', 'accessibility', 'denied', 'limited'].includes(state)
    heading.hidden = !locked
    if (title) title.hidden = locked
    if (detail) detail.hidden = locked
    hint.textContent = messages[state] ?? ''
    button.hidden = !['ready', 'denied', 'limited'].includes(state)
    button.disabled = pending
    // The original action still works if somebody unlocks at the Mac.
    const secondary = locked && !button.hidden
    retry.style.background = secondary ? 'transparent' : ''
    retry.style.color = secondary ? '#bed2dd' : ''
    retry.style.borderColor = secondary ? '#526573' : ''
    retry.style.marginTop = secondary ? '8px' : ''
  }
  const refresh = async () => {
    if (visible === active()) return
    visible = active()
    const id = ++generation
    render('inactive')
    if (!visible) return
    const state = await status().catch(() => 'inactive')
    if (id === generation) render(state)
  }
  button.onclick = async event => {
    if (!event.isTrusted || !active() || pending || !document.hasFocus()) return
    const id = generation
    pending = button.disabled = true
    hint.textContent = '正在确认远端 Mac 的锁屏状态…'
    const result = await unlock().catch(() => 'unavailable')
    pending = false
    if (id !== generation || !active()) return
    render(result === 'cancelled' ? 'ready' : result)
    if (result === 'unlocked' && document.hasFocus() && !document.hidden && !retry.disabled) retry.click()
  }
  const observer = new MutationObserver(() => { void refresh() })
  observer.observe(recovery, { attributes: true, attributeFilter: ['hidden'] })
  observer.observe(retry, { attributes: true, attributeFilter: ['hidden'] })
  window.addEventListener('pagehide', () => { ++generation; observer.disconnect() }, { once: true })
  void refresh()
}
