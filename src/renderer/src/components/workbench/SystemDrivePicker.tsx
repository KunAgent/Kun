import { useEffect, useId, useState, type ReactElement } from 'react'
import { Check, ChevronUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { selectedWindowsDrives, windowsDriveLetters } from '@shared/system-resources'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'

const DRIVES_KEY = 'kun.systemResources.windowsDrives'
const ALL_DRIVES = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', letter => letter + ':')

function readSelection(): string[] {
  // An empty preference lets the main process choose the actual cache drive.
  return windowsDriveLetters(readBrowserStorageItem(DRIVES_KEY)?.split(','))
}

export function useWindowsDrives(enabled: boolean) {
  const [selected, setSelected] = useState(() => enabled ? readSelection() : [])
  useEffect(() => {
    if (!enabled) return
    const sync = (event: StorageEvent): void => {
      if (event.key === DRIVES_KEY || event.key === null) setSelected(readSelection())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [enabled])

  const toggle = (drive: string, pinned?: string): void => {
    if (drive === pinned) return
    const current = pinned ? selected : selectedWindowsDrives(selected)
    const next = current.includes(drive) ? current.filter(id => id !== drive) : [...current, drive].sort()
    if (!pinned && !next.length) return
    setSelected(next)
    writeBrowserStorageItem(DRIVES_KEY, next.join(','))
  }
  return { drives: enabled ? selected : undefined, toggle }
}

const actionClass = 'flex flex-1 items-center justify-center gap-1 rounded-[var(--ds-radius-control)] border border-ds-border px-2 py-1.5 font-medium text-ds-ink transition-colors hover:bg-ds-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/30'

export function SystemDrivePicker({ drives, pinned, toggle }: {
  drives: string[]
  pinned?: string
  toggle: (drive: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [available, setAvailable] = useState<string[] | null>(null)
  useEffect(() => {
    if (!expanded) return
    let active = true
    const scan = window.kunGui.listSystemDrives?.() ?? Promise.resolve([])
    void scan.catch(() => []).then(result => {
      if (active) setAvailable(windowsDriveLetters(result))
    })
    return () => { active = false }
  }, [expanded])

  // Keep unplugged selections visible. Allow manual choice if Windows blocks discovery.
  const choices = available?.length ? windowsDriveLetters([...available, ...drives]) : ALL_DRIVES
  return (
    <>
      {expanded ? (
        <div id={id} role="group" aria-label={t('systemResourcesChooseDrives')}
          className="mt-3 max-h-[min(10rem,25vh)] shrink-0 overflow-y-auto overscroll-contain border-t border-ds-border-muted pt-2">
          {available === null ? <span role="status">{t('loading')}…</span> : (
            <>
              <div className="mb-1.5">{available.length ? t('systemResourcesDrivesHint') : t('systemResourcesManualDrives')}</div>
              <div className="flex flex-wrap gap-1.5 p-0.5">
                {choices.map(drive => {
                  const checked = drives.includes(drive)
                  return (
                    <button key={drive} type="button" aria-pressed={checked} disabled={drive === pinned || (checked && drives.length === 1)}
                      onClick={() => toggle(drive)}
                      className="inline-flex h-7 min-w-12 items-center justify-center gap-1 rounded-lg border border-ds-border font-medium text-ds-ink hover:bg-ds-hover focus-visible:ring-2 focus-visible:ring-accent-tint/30 aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent">
                      {checked ? <Check aria-hidden="true" size={13} /> : null}{drive}
                      {drive === pinned ? <span className="text-[11px]">{t('systemResourcesKunCache')}</span> : null}
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </div>
      ) : null}
      <div className="mt-3 flex shrink-0">
        <button type="button" className={actionClass} aria-expanded={expanded} aria-controls={expanded ? id : undefined}
          onClick={() => { setAvailable(null); setExpanded(!expanded) }}>
          {t('systemResourcesChooseDrives')}
          <ChevronUp aria-hidden="true" size={14} className={expanded ? 'shrink-0 rotate-180' : 'shrink-0'} />
        </button>
      </div>
    </>
  )
}
