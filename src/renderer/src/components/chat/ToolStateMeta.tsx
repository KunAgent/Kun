import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ToolBlock } from '../../agent/types'
import { readToolPresentation } from '../../agent/tool-presentation'
import { formatDuration } from './message-timeline-tools'
import { elapsedSecondsSince, formatTrayDuration, useTrayNow } from './composer-tray/tray-elapsed'
import { verificationWait } from './verification-wait'

function VerificationWaitMeta({ wait }: { wait: NonNullable<ReturnType<typeof verificationWait>> }): ReactElement {
  const { t } = useTranslation('common')
  const seconds = elapsedSecondsSince(wait.since, useTrayNow(wait.since !== undefined))
  return (
    <span data-tool-state="queued" title={t(wait.memory ? 'verificationMemoryHint' : 'verificationBusyHint')}
      className="ml-1 inline-flex min-w-0 flex-wrap items-center justify-end gap-x-2 ds-type-caption font-medium tabular-nums text-amber-700 dark:text-amber-300">
      <span role="status">{wait.memory ? t('verificationMemory') : t('verificationQueued', { position: wait.position })}</span>
      {seconds !== null && seconds > 0 ? <span className="text-ds-muted">{formatTrayDuration(seconds, t)}</span> : null}
    </span>
  )
}

/** Compact evidence belongs to the real process row, including collapsed tools. */
export function ToolStateMeta({ block }: { block: ToolBlock }): ReactElement | null {
  const { t } = useTranslation('common')
  const presentation = readToolPresentation(block)
  const wait = verificationWait(block)
  if (wait) return <VerificationWaitMeta wait={wait} />
  const state = presentation.state
  const label = state === 'pending' ? t('toolStatePending')
    : state === 'running' ? t('toolStateRunning')
      : state === 'failed' ? t(block.meta?.toolCallSuppressed ? 'toolStateNotRun' : 'toolStateFailed')
        : state === 'canceled' ? t('toolStateCanceled') : null
  const duration = typeof presentation.durationMs === 'number' &&
    Number.isFinite(presentation.durationMs) && presentation.durationMs >= 0
    ? formatDuration(presentation.durationMs) : null
  const exitCodes = [...new Set((presentation.terminals ?? [])
    .flatMap((terminal) => typeof terminal.exitCode === 'number' ? [terminal.exitCode] : []))]
  if (!label && !duration && exitCodes.length === 0) return null
  return (
    <span data-tool-state={state}
      className="ml-1 inline-flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-0.5 ds-type-micro font-normal tabular-nums text-ds-muted">
      {label ? <span className={state === 'failed' ? 'text-orange-700 dark:text-orange-300' : undefined}>{label}</span> : null}
      {duration ? <span title={t('toolStateDuration')}>{duration}</span> : null}
      {exitCodes.length > 0 ? <span title={t('toolStateExitCode')}>{t('toolStateExit', { code: exitCodes.join(', ') })}</span> : null}
    </span>
  )
}
