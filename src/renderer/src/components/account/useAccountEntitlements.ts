import { useEffect, useState } from 'react'
import type { AccountEntitlements } from '@kun/remote-protocol'
import { displayExpiry } from '@shared/membership-display'

export function useAccountEntitlements(owner: string | null, displayCache = false) {
  const [value, setValue] = useState<AccountEntitlements | null>(null)
  const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true, sequence = 0, latestCheck = 0, expiry = Infinity
    let timer: ReturnType<typeof setTimeout> | undefined
    setValue(null); setFailed(false)
    if (!owner) return
    function armTimer(reading: boolean) {
      clearTimeout(timer)
      const left = expiry - performance.now()
      if (reading && left > 2_147_483_647) return
      const due = reading || left <= 60000
      timer = setTimeout(() => {
        if (!active) return
        if (due) { expiry = Infinity; setValue(null) }
        void refresh(due)
      }, left <= 0 ? 1000 : Math.ceil(due ? left : 60000))
    }
    async function refresh(fresh = false) {
      const turn = ++sequence
      armTimer(true)
      const started = performance.now()
      try {
        const api = window.kunGui?.mobileLink
        const result = await (displayCache && !fresh ? api?.entitlements?.('display') : api?.entitlements?.())
        if (!result || result.userId !== owner) throw new Error('ACCOUNT_CHANGED')
        const checkedAt = Date.parse(result.checkedAt)
        if (active && turn === sequence && (!displayCache || checkedAt >= latestCheck)) {
          latestCheck = checkedAt
          expiry = displayExpiry(result, started)
          setValue(expiry > performance.now() ? result : null); setFailed(false)
        }
      } catch { if (active && turn === sequence) { expiry = Infinity; setValue(null); setFailed(true) } }
      finally {
        if (active && turn === sequence) armTimer(false)
      }
    }
    void refresh(attempt > 0)
    const focus = () => { if (document.visibilityState === 'visible') void refresh() }
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', focus)
    return () => { active = false; ++sequence; clearTimeout(timer); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus) }
  }, [owner, attempt, displayCache])
  return { value: value?.userId === owner ? value : null, failed,
    refresh: () => { setValue(null); setFailed(false); setAttempt(value => value + 1) } }
}
