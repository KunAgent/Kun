import { useEffect, useState, type ReactElement } from 'react'
import { Check, Copy } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/** Keep long install paths out of the guide, but let users inspect the exact
 * command and select it manually if the clipboard is unavailable. */
export function OnboardingLoginCommand({ name, command, disabled }: {
  name: string
  command: string
  disabled?: boolean
}): ReactElement {
  const { t } = useTranslation('settings')
  const [result, setResult] = useState<'idle' | 'copied' | 'manual'>('idle')
  useEffect(() => {
    if (result !== 'copied') return
    const timer = window.setTimeout(() => setResult('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [result])
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command)
      setResult('copied')
    } catch {
      setResult('manual')
    }
  }
  const copied = result === 'copied'
  const label = t(copied ? 'onboarding.agents.copied' : 'onboarding.agents.copyCommand')
  return <>
    <button type="button" className="kun-onb-btn" title={command} aria-label={`${label} · ${name}`}
      disabled={disabled} data-onboarding-copy-login onClick={() => { void copy() }}>
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {label}
    </button>
    {result === 'manual' ? <code className="kun-onb-manual-login" role="status">{command}</code> : null}
  </>
}
