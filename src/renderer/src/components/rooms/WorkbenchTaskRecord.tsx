import { useTranslation } from 'react-i18next'
import { Check, X } from 'lucide-react'
import type { WorkbenchLinkEntry } from '@shared/rooms-api'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { AssistantMarkdown } from '../chat/AssistantMarkdown'
import { readableCommand } from './workbench-handoffs'

const VISIBLE_FILES = 8

/** What a finished task reported: its own words, the files it changed and the commands it ran. */
export function WorkbenchTaskRecord({ link, text }: { link: WorkbenchLinkEntry; text: string }) {
  const { t } = useTranslation('common')
  const { result, request } = link
  if (!result) return null
  // An isolated run changed its own worktree; the project's copy of the file would show other content.
  const root = request.isolation === 'worktree' ? undefined : request.workspaceRoot
  const hidden = result.changedFiles.length - VISIBLE_FILES
  return <div className="rooms-workbench-result">
    {text ? <AssistantMarkdown text={text} streaming={false} safeMarkdown className="ds-markdown rooms-workbench-result-copy" /> : null}
    {result.changedFiles.length ? <section className="rooms-workbench-record">
      <h5>{t('roomsWorkbenchFiles', { count: result.changedFiles.length })}</h5>
      <ul>{result.changedFiles.slice(0, VISIBLE_FILES).map((path) => {
        const parts = path.split(/[\\/]/)
        const name = parts.pop() || path
        const copy = <><span>{name}</span><small>{parts.join('/')}</small></>
        return <li key={path} title={path}>{root
          ? <button type="button" onClick={() => previewWorkspaceFile({ path, workspaceRoot: root })}>{copy}</button> : copy}</li>
      })}</ul>
      {hidden > 0 ? <p>{t('roomsWorkbenchMoreFiles', { count: hidden })}</p> : null}
    </section> : null}
    {result.commands.length ? <section className="rooms-workbench-record">
      <h5>{t('roomsWorkbenchCommands')}</h5>
      <ul>{result.commands.slice(-3).map((entry, index) => <li key={index} title={entry.command}>
        {entry.exitCode === undefined ? null : entry.exitCode === 0
          ? <Check size={12} className="is-ok" aria-label={t('roomsWorkbenchCommandOk')} />
          : <X size={12} className="is-failed" aria-label={t('roomsWorkbenchCommandFailed', { code: entry.exitCode })} />}
        <code>{readableCommand(entry.command)}</code></li>)}</ul>
    </section> : null}
  </div>
}
