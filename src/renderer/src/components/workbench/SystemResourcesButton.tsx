import { useEffect, useId, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { selectedWindowsDrives, withResourceTimeout, type ResourceUsage } from '@shared/system-resources'
import { WORKSPACE_CRITICAL_BYTES, WORKSPACE_LOW_BYTES } from '@shared/workspace-cleanup'
import { ShieldCheck } from 'lucide-react'
import { bodyZoom } from '../../lib/body-zoom'
import { SystemDrivePicker, useWindowsDrives } from './SystemDrivePicker'
import { useResourceAction } from './SystemResourceAction'
import { sideRailButtonClass } from './WorkbenchSideRail'

const GB = 1024 ** 3
const POLL_MS = 5_000
const RING = 2 * Math.PI * 10
const TONES = { normal: 'var(--ds-accent)', warning: 'var(--ds-warning)', danger: 'var(--ds-danger)' }
type Tone = keyof typeof TONES

const usedPercent = ({ totalBytes, availableBytes }: ResourceUsage): number =>
  totalBytes > 0 ? Math.round((1 - availableBytes / totalBytes) * 100) : 0

function memoryTone(memory: ResourceUsage): Tone {
  const percent = usedPercent(memory)
  return percent >= 97 ? 'danger' : percent >= 92 ? 'warning' : 'normal'
}

function diskTone({ availableBytes }: ResourceUsage): Tone {
  return availableBytes < WORKSPACE_CRITICAL_BYTES ? 'danger' : availableBytes < WORKSPACE_LOW_BYTES ? 'warning' : 'normal'
}

type ResourceSnapshot = {
  live: Partial<Record<string, ResourceUsage | null>>
  last: Partial<Record<string, ResourceUsage>>
  cacheDrive?: string
  failed: boolean
}

function useSystemResources(enabled: boolean, drives?: string[]) {
  const [snapshot, setSnapshot] = useState<ResourceSnapshot | null>(null)
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    if (!enabled) return
    let generation = 0
    const read = async (): Promise<void> => {
      if (document.hidden) return
      const request = ++generation
      try {
        const pending = window.kunGui.getSystemResources?.(drives)
        if (!pending) return
        const next = await withResourceTimeout(pending, 4_000)
        if (request !== generation) return
        const live = { memory: next.memory, ...(drives ? next.windowsDrives : { disk: next.disk }) }
        setSnapshot(previous => {
          // Keep a fallback per volume, but never use stale readings for low-space alerts.
          const last = { ...previous?.last }
          for (const [id, usage] of Object.entries(live)) if (usage) last[id] = usage
          return { live, last, cacheDrive: next.cacheDrive, failed: false }
        })
      } catch {
        // Even the first read can fail. Cleanup is still usable without a capacity estimate.
        if (request === generation) setSnapshot(previous => ({
          live: {}, last: previous?.last ?? {}, cacheDrive: previous?.cacheDrive, failed: true
        }))
      }
    }
    refresh.current = () => { void read() }
    void read()
    const timer = window.setInterval(read, POLL_MS)
    document.addEventListener('visibilitychange', read)
    return () => {
      generation++
      refresh.current = () => {}
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [enabled, drives])
  return { snapshot, refresh: () => refresh.current() }
}

/** Memory and disk of the computer Kun runs on, pinned to the bottom of the right rail. */
export function SystemResourcesButton(): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const enabled = typeof window !== 'undefined' && window.kunGui?.isRemoteWeb !== true &&
    typeof window.kunGui?.getSystemResources === 'function'
  const { drives: selection, toggle } = useWindowsDrives(enabled && window.kunGui.platform === 'win32')
  const { snapshot, refresh } = useSystemResources(enabled, selection)
  const hintId = useId()
  const releaseMemory = useResourceAction('memory', refresh, hintId)
  const cleanDisk = useResourceAction('disk', refresh, hintId)
  const [position, setPosition] = useState<CSSProperties | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const revealDrive = useRef<string | null>(null)
  const panelId = useId()
  const open = position !== null

  // Reveal a new meter once it has its final height, without moving the list on each poll.
  useEffect(() => {
    const drive = revealDrive.current
    if (!drive || snapshot?.live[drive] === undefined) return
    panelRef.current?.querySelector(`[data-system-resource="${drive}"]`)?.scrollIntoView?.({ block: 'nearest' })
    revealDrive.current = null
  }, [snapshot])

  useEffect(() => {
    if (!open) return
    panelRef.current?.focus({ preventScroll: true })
    const close = (): void => setPosition(null)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
      buttonRef.current?.focus({ preventScroll: true })
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!buttonRef.current?.contains(target) && !panelRef.current?.contains(target)) close()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  if (!enabled || !snapshot) return null
  const { live, last, cacheDrive } = snapshot
  const { memory, disk } = live
  const drives = selection ? selectedWindowsDrives(selection, cacheDrive) : undefined

  const size = (bytes: number): string => `${(bytes / GB).toLocaleString(i18n.language, {
    minimumFractionDigits: 1, maximumFractionDigits: 1
  })} GB`
  const diskLabel = t('systemResourcesDisk')
  const cacheVolume = cacheDrive ?? 'disk'
  const canCleanDisk = typeof window.kunGui.storageCleanup?.clearBrowserCachesOnly === 'function'
  const disks = drives
    ? drives.map(id => ({ id, label: `${diskLabel} ${id}`, usage: live[id] }))
    : [{ id: 'disk', label: diskLabel, usage: disk }]
  // Until Windows identifies the volume, never attach Kun's action to an unrelated drive.
  if (drives && !cacheDrive && canCleanDisk) {
    disks.unshift({ id: 'disk', label: t('systemResourcesKunCache'), usage: null })
  }
  const rows = [{ id: 'memory', label: t('systemResourcesMemory'), usage: memory }, ...disks].map(({ id, label, usage }) => {
    const stale = !usage && !!last[id]
    return {
      id, label: stale ? `${label} · ${t('systemResourcesLastReading')}` : label,
      usage: usage ?? last[id], stale,
      action: id === 'memory' ? releaseMemory : canCleanDisk && id === cacheVolume ? cleanDisk : null
    }
  })
  // Keep the rail compact, and make the most urgent selected drive visible at a glance.
  let lowest: { id: string; usage: ResourceUsage } | undefined
  for (const { id, usage } of disks) {
    if (usage && (!lowest || usage.availableBytes < lowest.usage.availableBytes)) lowest = { id, usage }
  }
  const primary = memory ?? lowest?.usage
  const percent = primary ? usedPercent(primary) : 0
  const alert = lowest ? diskTone(lowest.usage) : 'normal'
  const title = t('systemResourcesTitle')
  const summary = [
    ...(memory ? [`${t('systemResourcesMemory')} ${usedPercent(memory)}%`] : []),
    ...(lowest ? [`${drives ? lowest.id : diskLabel} ${t('systemResourcesFree', { size: size(lowest.usage.availableBytes) })}`] : []),
    ...(!primary ? [t('systemResourcesUnavailable')] : [])
  ].join(' · ')

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={sideRailButtonClass(open, `relative [&>svg]:!h-[26px] [&>svg]:!w-[26px]${open ? ' before:hidden after:hidden' : ''}`)}
        data-rail-entry="system-resources"
        data-tooltip={summary}
        aria-label={`${title} · ${summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(event) => {
          if (open) return setPosition(null)
          const rect = event.currentTarget.getBoundingClientRect()
          const zoom = bodyZoom()
          const width = window.innerWidth / zoom
          const height = window.innerHeight / zoom
          const right = Math.max(8, Math.min(width - rect.left / zoom + 14, width - 216))
          const bottom = Math.max(8, Math.min(height - rect.bottom / zoom, height - 440))
          setPosition({
            right, bottom,
            width: Math.min(drives ? 288 : 256, width - right - 8),
            maxHeight: Math.min(520, height - bottom - 8)
          })
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="10" stroke="var(--ds-border)" strokeWidth="2" />
          <circle cx="12" cy="12" r="10" stroke={TONES[memory ? memoryTone(memory) : alert]} strokeWidth="2" strokeLinecap="round"
            strokeDasharray={`${RING * percent / 100} ${RING}`} transform="rotate(-90 12 12)" />
          <text x="12" y="12" textAnchor="middle" dominantBaseline="central" fill="currentColor"
            fontSize={percent > 99 ? 7 : 8.5} fontWeight="600">{primary ? percent : '–'}</text>
        </svg>
        {memory && alert !== 'normal' ? (
          <span data-system-disk-alert={alert} aria-hidden="true"
            className="absolute right-1 top-1 h-[7px] w-[7px] rounded-full" style={{ background: TONES[alert] }} />
        ) : null}
      </button>
      {position ? createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={title}
          tabIndex={-1}
          style={position}
          className="ds-card-strong ds-no-drag fixed z-[12000] flex flex-col rounded-[var(--ds-radius-card)] border border-ds-border bg-[var(--ds-card-strong)] p-3 text-[12px] text-ds-muted !shadow-[var(--ds-shadow-overlay)] outline-none"
        >
          <div className="shrink-0 text-[13px] font-semibold text-ds-ink">{title}</div>
          <div className="min-h-0 divide-y divide-ds-border-muted overflow-y-auto overscroll-contain">
            {rows.map(({ id, label, usage, stale, action }) => (
              <div key={id === cacheVolume ? 'disk' : id} className="py-2.5 first:pt-3 last:pb-0" data-system-resource={id} role="group" aria-label={label}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="font-medium text-ds-ink">{label}</span>
                  {usage ? (
                    <span className="tabular-nums">{size(usage.totalBytes - usage.availableBytes)} / {size(usage.totalBytes)}</span>
                  ) : drives && id === 'disk' ? null : (
                    <span>{!snapshot.failed && live[id] === undefined ? t('loading') : t('systemResourcesUnavailable')}</span>
                  )}
                </div>
                {usage ? (
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ds-border-muted" role="progressbar"
                    aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPercent(usage)}>
                    <div className="h-full rounded-full" style={{ width: `${usedPercent(usage)}%`, background: stale ? 'var(--ds-text-muted)' : TONES[id === 'memory' ? memoryTone(usage) : diskTone(usage)] }} />
                  </div>
                ) : null}
                {usage || action ? (
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 tabular-nums">
                    {usage ? <span>{t('systemResourcesFree', { size: size(usage.availableBytes) })}</span> : null}
                    {action}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          {drives ? (
            <SystemDrivePicker drives={drives} pinned={cacheDrive} toggle={drive => {
              revealDrive.current = drives.includes(drive) ? null : drive
              toggle(drive, cacheDrive)
            }} />
          ) : null}
          <div id={hintId} className="mt-2.5 flex shrink-0 items-center justify-center gap-1 text-[11px] text-ds-muted">
            <ShieldCheck size={12} aria-hidden="true" className="shrink-0" />
            {t('systemResourcesSafety')}
          </div>
        </div>,
        document.body
      ) : null}
    </>
  )
}
