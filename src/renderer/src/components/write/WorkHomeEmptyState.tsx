import type { CSSProperties, ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight, FilePlus2, Folder, Import, Shapes } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { RoomAvatarPortrait } from '../rooms/RoomAvatar'
import { RoomPopover } from '../rooms/RoomPopover'
import { useWriteWorkspaceStore, writeBasenameFromPath } from '../../write/write-workspace-store'
import { createWorkDraftDocument, ensureWorkSpaceMounted, mountWorkSpace, openPaperImport, startWorkPaperSearch } from '../../write/work-session-actions'
import { useWorkWhiteboardCreation } from './use-work-whiteboard-creation'
import { WorkWhiteboardTitleDialog } from './WorkWhiteboardTitleDialog'
import { WorkPaperSearchChip } from './WorkPaperSearchChip'

/** Kun's face for the Work assistant (quill) and paper contexts (glasses). */
export function WorkKunAvatar({ variant = 'writer', size = 22 }: {
  variant?: 'writer' | 'researcher'
  size?: number
}): ReactElement {
  return (
    <span className="work-kun-avatar rooms-avatar" aria-hidden="true"
      style={{ '--rooms-avatar-size': `${size}px` } as CSSProperties}>
      <RoomAvatarPortrait index={variant === 'researcher' ? 9 : 8} />
    </span>
  )
}

export function WorkHomeHero(): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="work-home-intro" data-work-home>
      <h1>{t('workHomeTitle')}</h1>
      <WorkHomeSpaceChip />
    </div>
  )
}

export function WorkHomeActions(): ReactElement {
  const { t } = useTranslation('common')
  const workspaceRoot = useWriteWorkspaceStore((s) => s.workspaceRoot || s.workspaceRoots[0] || s.defaultWorkspaceRoot)
  const whiteboard = useWorkWhiteboardCreation({ workspaceRoot, onNeedWorkspace: async () => undefined })
  const actions = [
    { id: 'document', label: t('workSidebarNewDocument'), Icon: FilePlus2,
      run: () => void createWorkDraftDocument(t('writeUntitledDraft')) },
    { id: 'whiteboard', label: t('writeCreateWhiteboard'), Icon: Shapes,
      run: () => void ensureWorkSpaceMounted().then((ok) => { if (ok) void whiteboard.openNewWhiteboardDialog() }) },
    { id: 'import', label: t('writePaperImport'), Icon: Import, run: () => void openPaperImport() }
  ]
  return (
    <>
      <div className="work-home-shortcuts">
        {actions.map(({ id, label, Icon, run }) => (
          <button key={id} type="button" className="work-home-quick" data-work-home-action={id} onClick={run}>
            <Icon size={27} strokeWidth={1.55} aria-hidden />
            <span>{label}</span>
            <ChevronRight size={14} aria-hidden />
          </button>
        ))}
        <WorkPaperSearchChip onHomeStart={startWorkPaperSearch} />
      </div>
      {whiteboard.newWhiteboardDialogOpen ? createPortal(
        <WorkWhiteboardTitleDialog
          submitting={whiteboard.creatingWhiteboard}
          onSubmit={(title, engine) => { void whiteboard.submitNewWhiteboardTitle(title, engine) }}
          onClose={() => { if (!whiteboard.creatingWhiteboard) whiteboard.closeNewWhiteboardDialog() }}
        />,
        document.body
      ) : null}
    </>
  )
}

/** Which space a new session lands in, with a quick switch above the home composer. */
export function WorkHomeSpaceChip(): ReactElement | null {
  const { t } = useTranslation('common')
  const { workspaceRoot, workspaceRoots, defaultWorkspaceRoot } = useWriteWorkspaceStore(useShallow((s) => ({
    workspaceRoot: s.workspaceRoot,
    workspaceRoots: s.workspaceRoots,
    defaultWorkspaceRoot: s.defaultWorkspaceRoot
  })))
  if (!workspaceRoot) return null
  const label = (root: string): string =>
    root === defaultWorkspaceRoot ? t('writeDefaultSpace') : writeBasenameFromPath(root) || root
  return (
    <div className="work-home-space">
      <RoomPopover label={`${t('workHomeSpaceSwitch')} · ${label(workspaceRoot)}`} width={260}
        className="work-home-space-trigger" trigger={(
          <>
            <Folder size={15} strokeWidth={1.8} aria-hidden />
            <span className="work-home-space-hint">{t('workHomeSpaceHint')}</span>
            <span className="truncate" title={workspaceRoot}>{label(workspaceRoot)}</span>
            <ChevronDown className="h-3 w-3" strokeWidth={2} aria-hidden />
          </>
        )}>
        {(close) => (
          <div className="rooms-menu-list">
            {workspaceRoots.map((root) => (
              <button key={root} type="button" aria-pressed={root === workspaceRoot} title={root}
                onClick={() => { close(); void mountWorkSpace(root) }}>
                <Folder size={15} aria-hidden="true" /><span>{label(root)}</span>
                {root === workspaceRoot ? <Check size={14} aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        )}
      </RoomPopover>
    </div>
  )
}
