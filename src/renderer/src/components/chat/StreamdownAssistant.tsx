import {
  memo,
  useEffect,
  useMemo,
  useState,
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactElement
} from 'react'
import { Streamdown, type StreamdownProps } from 'streamdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import { harden } from 'rehype-harden'
import type { Root } from 'hast'
import { visit } from 'unist-util-visit'
import { dayFromDailyNoteUrl, isNoteDay } from '@shared/daily-notes'
import { openDockedDailyNotes } from '../../daily-notes/dock-state'
import 'streamdown/styles.css'
import { parseFileReferenceHref, rehypeFileReferences } from '../../lib/file-references'
import {
  BOARD_TASK_REFERENCE_SCHEME,
  parseBoardTaskReferenceHref,
  rehypeBoardTaskReferences
} from '../../lib/board-task-references'
import { useValidatedFileReference } from '../../lib/file-reference-validation'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { useConversationBoard } from '../../project-board/conversation-board-store'
import { requestOpenProjectBoardPanel } from '../../topic-brief/topic-brief-types'
import { openWorkspacePathInEditor } from '../../lib/open-workspace-path'
import { loadKatexCopyTex } from '../../lib/katex-copy-tex'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { isExternalLocalImagePreviewPath } from '../../lib/workspace-text-preview'
import { sanitizeAssistantCanvasToolDisplay } from '../../design/canvas/strip-canvas-tool-display'
import { ResolvedPreviewImage } from '../workspace-file-preview-support'
import { localImageSource, LOCAL_IMAGE_SCHEME, rehypeLocalImages } from './rehype-local-images'
import { StreamdownCode } from './StreamdownCode'
import { StreamFadeChar } from './StreamFadeChar'
import {
  createStreamFadeSource,
  rehypeStreamFade,
  STREAM_FADE_TAG,
  type StreamFadeSnapshot
} from './rehype-stream-fade'
import {
  assistantMarkdownBlockKey,
  clipSplitToFade,
  rebaseFade,
  splitAssistantMarkdown
} from './assistant-markdown-blocks'
import { useStreamProseUnit } from './stream-prose-mode'
import { StreamDecodeScope } from './StreamDecodeScope'
import { useAssistantTextReveal } from './use-assistant-text-reveal'
import { stabilizeStreamingMarkdownTail } from './stabilize-streaming-markdown'
import { useTimelineFilePreviewThreadId, useTimelineFilePreviewWorkspaceRoot } from './timeline-file-preview-workspace'
import { createMathPlugin } from '@streamdown/math'
import 'katex/dist/katex.min.css'

export { visibleTextForTypewriter } from './assistant-text-reveal'

function rehypeDailyNoteLinks() {
  return (tree: Root) => {
    visit(tree, 'element', node => {
      if (node.tagName !== 'a' || typeof node.properties.href !== 'string') return
      const day = dayFromDailyNoteUrl(node.properties.href)
      if (day) {
        node.properties.href = '#' + day
        node.properties.dataDailyNoteDay = day
      }
    })
  }
}

const rehypePlugins = [
  rehypeDailyNoteLinks,
  rehypeFileReferences,
  rehypeBoardTaskReferences,
  rehypeLocalImages,
  [
    harden,
    {
      allowedLinkPrefixes: ['*'],
      // Internal scheme synthesized by rehypeFileReferences; StreamdownLink
      // re-validates every target against the workspace before any click
      // handling, so allowing this protocol does not widen access.
      allowedProtocols: ['deepseek-file:', BOARD_TASK_REFERENCE_SCHEME, LOCAL_IMAGE_SCHEME],
      // Local image references are wrapped by rehypeLocalImages and loaded
      // through the workspace image bridge in StreamdownImage.
      allowedImagePrefixes: ['*'],
      // Harden's default "indicator" policy appends " [blocked]" after every
      // denied link; that internal security state must not leak into chat.
      linkBlockPolicy: 'text-only'
    }
  ]
] satisfies StreamdownProps['rehypePlugins']

type MarkdownAstNode = {
  type?: unknown
  value?: unknown
  children?: MarkdownAstNode[]
}

function removeHtmlCommentNodes(node: MarkdownAstNode): void {
  if (!Array.isArray(node.children)) return
  node.children = node.children.filter((child) => {
    return !(
      child.type === 'html' &&
      typeof child.value === 'string' &&
      child.value.trimStart().startsWith('<!--')
    )
  })
  for (const child of node.children) removeHtmlCommentNodes(child)
}

/** Hide model-supplied HTML comments without touching code/inlineCode AST nodes. */
export function remarkHideHtmlComments(): (tree: MarkdownAstNode) => void {
  return removeHtmlCommentNodes
}

// Module scope keeps these props referentially stable: Streamdown reuses its
// cached processor by option identity, and a fresh array on every typewriter
// tick defeats both that cache check and `memo` around each rendered block.
// Both variants reach every closed block and the tail, so the reasoning filter
// still covers the whole reply now that the source is rendered in pieces.
// CommonMark leaves `**结论：**正文` literal because the closing marker follows
// punctuation and touches a letter; the CJK rule accepts it, code spans excepted.
const remarkPlugins: StreamdownProps['remarkPlugins'] = [remarkGfm, remarkCjkFriendly]
const hiddenCommentRemarkPlugins: StreamdownProps['remarkPlugins'] = [
  remarkGfm,
  remarkCjkFriendly,
  remarkHideHtmlComments
]

const math = createMathPlugin({
  singleDollarTextMath: false,
  errorColor: 'var(--ds-text-muted)'
})

const mathPlugins: StreamdownProps['plugins'] = { math }

const components = {
  code: StreamdownCode,
  a: StreamdownLink,
  img: StreamdownImage,
  [STREAM_FADE_TAG]: StreamFadeChar
} as StreamdownProps['components']

type StreamdownImageProps = ComponentPropsWithRef<'img'> & { node?: unknown }

/** Workspace images load through the image bridge; remote ones render as-is. */
function StreamdownImage({ src, alt, title }: StreamdownImageProps): ReactElement {
  const workspaceRoot = useTimelineFilePreviewWorkspaceRoot()
  const local = typeof src === 'string' ? localImageSource(src) : null
  const className = 'my-2 block max-h-[480px] max-w-full rounded-lg object-contain'
  if (local === null) {
    return <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} title={title} className={className} loading="lazy" />
  }
  // Relative paths resolve against the conversation's workspace.
  return (
    <ResolvedPreviewImage
      src={local}
      alt={alt}
      title={title}
      className={className}
      filePath={workspaceRoot ? `${workspaceRoot.replace(/[\\/]+$/, '')}/.chat.md` : null}
      workspaceRoot={workspaceRoot ?? null}
    />
  )
}

type StreamdownLinkProps = ComponentPropsWithRef<'a'> & { node?: unknown; 'data-daily-note-day'?: string }

function StreamdownLink({
  href,
  children,
  className,
  title,
  'data-daily-note-day': noteDay
}: StreamdownLinkProps): ReactElement {
  const workspaceRoot = useTimelineFilePreviewWorkspaceRoot()
  const threadId = useTimelineFilePreviewThreadId()
  const boardTaskSeq = parseBoardTaskReferenceHref(href)
  const boardCard = useConversationBoard(state => {
    if (boardTaskSeq == null || !threadId || state.scope?.threadId !== threadId ||
        state.scope.workspace !== normalizeWorkspaceRoot(workspaceRoot)) return null
    return state.snapshot?.cards.find(card => card.source.seq === boardTaskSeq) ?? null
  })
  const fileTarget = parseFileReferenceHref(href)
  const validation = useValidatedFileReference(fileTarget, workspaceRoot)
  const isExternal = href ? /^(https?:|mailto:)/i.test(href) : false
  const cleanClassName = className
    ?.replace(/\bds-file-reference-link\b/g, '')
    .replace(/\bds-board-task-link\b/g, '')
    .trim()

  if (isNoteDay(noteDay) && href === '#' + noteDay) {
    if (typeof window === 'undefined' || !window.kunGui?.dailyNotes || window.kunGui.isRemoteWeb) {
      return <span>{children}</span>
    }
    return (
      <button type="button" data-daily-note-day={noteDay} title={noteDay}
        className="mx-0.5 inline-flex items-baseline rounded bg-accent/12 px-1.5 py-0.5 text-[0.9em] font-semibold text-accent hover:bg-accent/20"
        onClick={() => openDockedDailyNotes({ day: noteDay, viewMode: 'page' })}>
        {children}
      </button>
    )
  }
  if (boardTaskSeq != null) {
    if (!boardCard) {
      return (
        <span className={cleanClassName} title={title}>
          {children}
        </span>
      )
    }
    return (
      <button
        type="button"
        data-board-task-seq={boardTaskSeq}
        title={boardCard.title}
        onClick={(event) => {
          event.preventDefault()
          requestOpenProjectBoardPanel({
            threadId,
            highlightCardId: boardCard.id,
            highlightSeq: boardTaskSeq
          })
        }}
        className="mx-0.5 inline-flex items-baseline rounded bg-accent/12 px-1.5 py-0.5 font-mono text-[0.9em] font-semibold text-accent transition hover:bg-accent/20"
      >
        {children}
      </button>
    )
  }

  if (fileTarget && validation.status !== 'valid') {
    return (
      <span className={cleanClassName} title={title}>
        {children}
      </span>
    )
  }

  const resolvedFileTarget =
    fileTarget && validation.status === 'valid'
      ? { ...fileTarget, path: validation.path }
      : null

  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (resolvedFileTarget) {
      event.preventDefault()
      previewWorkspaceFile({ ...resolvedFileTarget, workspaceRoot })
      return
    }

    if (isExternal && href && typeof window.kunGui?.openExternal === 'function') {
      event.preventDefault()
      void window.kunGui.openExternal(href).catch(() => undefined)
    }
  }

  const handleDoubleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!resolvedFileTarget) return
    event.preventDefault()
    const editorWorkspaceRoot = isExternalLocalImagePreviewPath(resolvedFileTarget.path, workspaceRoot)
      ? undefined
      : workspaceRoot
    void openWorkspacePathInEditor(resolvedFileTarget, editorWorkspaceRoot).then((result) => {
      if (!result.ok) {
        void window.kunGui?.logError?.('editor-open', 'Failed to open file reference', {
          message: result.message,
          target: resolvedFileTarget
        })?.catch(() => undefined)
      }
    })
  }

  return (
    <a
      href={href}
      title={title}
      className={[
        resolvedFileTarget ? 'ds-file-reference-link' : '',
        cleanClassName
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
    >
      {children}
    </a>
  )
}

type Props = {
  /** Markdown source */
  text: string
  /**
   * When true (live SSE chunking), paces the text and fades in only the
   * in-flight tail. A settled renderer that takes over an unfinished reveal
   * finishes that tail before showing static text.
   */
  streaming: boolean
  decode?: boolean
  className?: string
  /** Hide HTML comment nodes for reasoning-summary presentation. */
  hideHtmlComments?: boolean
}

type MarkdownBlockProps = {
  text: string
  hideHtmlComments: boolean
}

/**
 * One closed block of the reply. Memoized on its own source, so once a block
 * has been handed over the rest of the reply can keep streaming without it
 * ever being parsed again.
 */
const ClosedMarkdownBlock = memo(function ClosedMarkdownBlock({
  text,
  hideHtmlComments
}: MarkdownBlockProps): ReactElement {
  return (
    <Streamdown
      mode="static"
      parseIncompleteMarkdown={false}
      isAnimating={false}
      // The pacing hook is the typewriter and rehypeStreamFade the fade. Keep
      // Streamdown's own streaming/remend pipeline disabled: in long Markdown
      // responses with GFM tables, its block repair path can leave stale text
      // fragments next to the repaired block, producing copied DOM text such
      // as "Work Workstreamstream".
      animated={false}
      remarkPlugins={hideHtmlComments ? hiddenCommentRemarkPlugins : remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
      plugins={mathPlugins}
    >
      {text}
    </Streamdown>
  )
})

type TailBlockProps = MarkdownBlockProps & {
  /** Fading graphemes, already rebased onto this block's own offsets. */
  fade: StreamFadeSnapshot | null
  /** Remount key; see the settled-text note where it is built. */
  remountKey: string
}

/** The still-growing remainder: the only part that re-parses per tick. */
function TailMarkdownBlock({
  text,
  hideHtmlComments,
  fade,
  remountKey
}: TailBlockProps): ReactElement {
  const [fadeSource] = useState(createStreamFadeSource)
  const [fadingRehypePlugins] = useState(
    () => [...rehypePlugins, [rehypeStreamFade, fadeSource]] as StreamdownProps['rehypePlugins']
  )
  // Read by the plugin while Streamdown renders below in this same pass.
  fadeSource.current = fade
  return (
    <Streamdown
      key={remountKey}
      mode="static"
      parseIncompleteMarkdown={false}
      isAnimating={false}
      animated={false}
      remarkPlugins={hideHtmlComments ? hiddenCommentRemarkPlugins : remarkPlugins}
      // Settled text shares the default processor; only a reply that is
      // still fading uses its own.
      rehypePlugins={fade ? fadingRehypePlugins : rehypePlugins}
      components={components}
      plugins={mathPlugins}
    >
      {text}
    </Streamdown>
  )
}

export function StreamdownAssistant({
  text,
  streaming,
  className,
  hideHtmlComments = false,
  decode = false
}: Props): ReactElement {
  const displayText = sanitizeAssistantCanvasToolDisplay(text)
  const proseUnit = useStreamProseUnit()
  const { text: pacedText, fade } = useAssistantTextReveal(displayText, streaming, {
    unit: decode ? 'grapheme' : proseUnit
  })
  useEffect(() => {
    void loadKatexCopyTex()
  }, [])
  const split = useMemo(() => splitAssistantMarkdown(pacedText), [pacedText])
  // Fading graphemes are addressed by their offset in the parsed source, so
  // blocks that still hold any have to stay in the tail.
  const visible = fade === null ? split : clipSplitToFade(split, fade.fadeFrom)
  const tailFade = fade === null ? null : rebaseFade(fade, visible.tail.start)

  // Each block keys on its own source (`assistantMarkdownBlockKey`), so an
  // unchanged block is reused and changed source remounts instead of being
  // diffed in place. The tail keeps the streaming `live` key so the typewriter
  // doesn't tear down mid-stroke, and once settled keys on `text.length` — any
  // subsequent edit then remounts it clean rather than relying on Streamdown's
  // block diff to swap children in place, which has been observed to leave
  // stale fragments (bullet tail spliced into the next paragraph) on
  // bullet→paragraph transitions containing inline code.
  const revealing = streaming || fade !== null || pacedText !== displayText
  const tailKey = revealing ? 'live' : `static:${displayText.length}`
  const tailText = revealing ? stabilizeStreamingMarkdownTail(visible.tail.text) : visible.tail.text

  const output = (
    // One container keeps the caller's Markdown class (and its
    // `:first-child`/`:last-child` spacing resets) on the element it was
    // written for, exactly like the plain-text Suspense fallback does.
    <div
      className={className}
      aria-busy={revealing || undefined}
      data-stream-revealing={fade !== null ? 'true' : undefined}
    >
      {visible.blocks.map((block, index) => (
        <ClosedMarkdownBlock
          key={assistantMarkdownBlockKey(block, index)}
          text={block.text}
          hideHtmlComments={hideHtmlComments}
        />
      ))}
      {tailText.trim() === '' ? null : (
        <TailMarkdownBlock
          text={tailText}
          hideHtmlComments={hideHtmlComments}
          fade={tailFade}
          remountKey={tailKey}
        />
      )}
    </div>
  )
  return decode && revealing ? <StreamDecodeScope>{output}</StreamDecodeScope> : output
}
