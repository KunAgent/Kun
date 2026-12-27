import { useId, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { PAPER_RESEARCH_VALUES, paperProjectSchema } from '@shared/paper/paper-meta-v2'
import type { PaperLibraryMetaPatch } from '@shared/paper/paper-library-types'
import type { PaperSpaceItem } from '../../../paper/paper-space-store'

/** A paper in two subprojects counts only once at their common ancestor. */
export function paperProjectCounts(items: readonly PaperSpaceItem[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { entry } of items) {
    const names = new Set<string>()
    for (const project of entry.meta.projects ?? []) {
      const parts = project.split('/')
      for (let n = 1; n <= parts.length; n++) names.add(parts.slice(0, n).join('/'))
    }
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return new Map([...counts].sort(([a], [b]) => a.localeCompare(b)))
}

export function PaperProjectActions({ selected, projects, initial, disabled, onChange }: {
  selected: PaperSpaceItem[]
  projects: Map<string, number>
  initial?: string
  disabled: boolean
  onChange: (patch: PaperLibraryMetaPatch) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const list = useId()
  const [input, setInput] = useState(initial ?? '')
  const name = input.split('/').map((part) => part.trim()).join('/')
  const valid = paperProjectSchema.safeParse(name).success
  const members = selected.filter(({ entry }) => entry.meta.projects?.includes(name)).length
  return <form className="papers-batch-bar papers-project-actions" onSubmit={(event) => {
    event.preventDefault()
    if (valid && !disabled && members < selected.length) onChange({ projectChange: { name, add: true } })
  }}>
    <input className="papers-project-name" list={list} maxLength={80} aria-label={t('paperProjects')}
      value={input} placeholder={t('paperProjectHint')} onChange={(event) => setInput(event.target.value)} />
    <datalist id={list}>{[...projects.keys()].map((project) => <option key={project} value={project} />)}</datalist>
    <button className="papers-button" type="submit" disabled={disabled || !valid || members === selected.length}>{t('paperProjectAdd')}</button>
    <button className="papers-button" type="button" disabled={disabled || !members}
      onClick={() => onChange({ projectChange: { name, add: false } })}>{t('paperProjectRemove')} ({members})</button>
    <label className="papers-select"><select disabled={disabled} aria-label={t('paperResearchValue')} value=""
      onChange={(event) => onChange({ researchValue: event.target.value as typeof PAPER_RESEARCH_VALUES[number] })}>
      <option value="" disabled>{t('paperResearchValue')}</option>
      {PAPER_RESEARCH_VALUES.map((value) => <option key={value} value={value}>{t(`paperValue_${value}`)}</option>)}
    </select></label>
  </form>
}
