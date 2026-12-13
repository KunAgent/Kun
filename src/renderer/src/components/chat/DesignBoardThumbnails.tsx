import { useSyncExternalStore } from 'react'
import { PanelsTopLeft } from 'lucide-react'
import type { DesignOpenScreenMetadata } from '../../agent/design-open-request'
import {
  getHtmlFrameThumbnail,
  subscribeToHtmlFrameThumbnails
} from '../design/canvas/html-frame/shared-html-frame-thumbnails'

const MAX_VISIBLE_BOARDS = 3
const noThumbnail = (): undefined => undefined

function BoardThumbnail({ workspaceRoot, screen, index, extra }: {
  workspaceRoot: string
  screen: DesignOpenScreenMetadata
  index: number
  extra: number
}) {
  const image = useSyncExternalStore(
    subscribeToHtmlFrameThumbnails,
    () => getHtmlFrameThumbnail(workspaceRoot, screen.relativePath),
    noThumbnail
  )

  return (
    <span title={screen.name} className="relative grid h-[106px] min-w-0 place-items-center overflow-hidden rounded-[9px] border border-ds-border bg-ds-hover p-1.5">
      <span className="grid w-[86%] max-w-[137px] min-w-0 gap-1 rounded-[7px] border border-ds-border bg-ds-card p-1.5 shadow-sm">
        <span className="flex min-w-0 items-center justify-between gap-1 text-[10px] tabular-nums text-ds-muted">
          <PanelsTopLeft className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.7} />
          <span className="truncate">{String(index + 1).padStart(2, '0')}</span>
        </span>
        <span className="truncate text-[11px] font-medium text-ds-ink">{screen.name}</span>
      </span>
      {image ? (
        <img
          key={image}
          src={image}
          alt=""
          className="absolute inset-0 h-full w-full bg-ds-hover object-contain"
          draggable={false}
          onError={(event) => { event.currentTarget.style.visibility = 'hidden' }}
        />
      ) : null}
      {extra > 0 ? (
        <span className="absolute bottom-1.5 right-1.5 max-w-full truncate rounded-[5px] bg-slate-800/90 px-1.5 text-[11px] font-medium leading-[19px] tabular-nums text-white">
          +{extra}
        </span>
      ) : null}
    </span>
  )
}

/** Decorative previews inside the parent card's button; the card owns its accessible name and action. */
export function DesignBoardThumbnails({ workspaceRoot, screens }: {
  workspaceRoot: string
  screens: readonly DesignOpenScreenMetadata[]
}) {
  if (!screens.length) return null
  const visible = screens.slice(0, MAX_VISIBLE_BOARDS)
  return (
    <span aria-hidden="true" className="grid w-full min-w-0 auto-cols-fr grid-flow-col gap-[7px]">
      {visible.map((screen, index) => (
        <BoardThumbnail
          key={`${screen.relativePath}:${index}`}
          workspaceRoot={workspaceRoot}
          screen={screen}
          index={index}
          extra={index === MAX_VISIBLE_BOARDS - 1 ? screens.length - visible.length : 0}
        />
      ))}
    </span>
  )
}
