import { Component, type ReactNode, type RefObject } from 'react'
import { bodyZoom, toLayoutPx } from '../../lib/body-zoom'
import { virtualTimelineRowOffsets } from './timeline-virtual-navigation'

const TURN_ANCHOR = 'data-timeline-turn-key'
const BLOCK_ANCHORS = ['data-timeline-block-id', 'data-block-id', 'data-timeline-virtual-row']
const BLOCK_SELECTOR = BLOCK_ANCHORS.map((attribute) => `[${attribute}]`).join(',')

type Props = {
  containerRef: RefObject<HTMLDivElement | null>
  contentRef: RefObject<HTMLDivElement | null>
  prependCommit: number | null
  children: ReactNode
}

type Anchor = { node: HTMLElement; attribute: string; key: string; top: number }
type Snapshot = { viewport: HTMLDivElement; turn: Anchor; block: Anchor | null; virtualHost: HTMLElement | null }

function firstVisible(nodes: Iterable<HTMLElement>, top: number, bottom: number): HTMLElement | undefined {
  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom > top && rect.top < bottom && rect.height > 0) return node
  }
  return undefined
}

function readAnchor(node: HTMLElement, attribute: string, viewportTop: number): Anchor {
  return { node, attribute, key: node.getAttribute(attribute)!, top: node.getBoundingClientRect().top - viewportTop }
}

function findAnchor(parent: HTMLElement, anchor: Anchor): HTMLElement | undefined {
  if (parent.contains(anchor.node) && anchor.node.getAttribute(anchor.attribute) === anchor.key) return anchor.node
  return Array.from(parent.querySelectorAll<HTMLElement>(`[${anchor.attribute}]`))
    .find((node) => node.getAttribute(anchor.attribute) === anchor.key)
}

/** Pair DOM reads across the mutation phase, not across the network request.
 * This intentionally renders no wrapper so turn spacing and geometry are unchanged. */
export class TimelinePrependAnchor extends Component<Props, object, Snapshot | null> {
  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const { containerRef, contentRef, prependCommit } = this.props
    const viewport = containerRef.current
    const content = contentRef.current
    if (prependCommit === null || prependCommit === previous.prependCommit || !viewport || !content) return null
    const zoom = bodyZoom()
    const top = viewport.getBoundingClientRect().top + viewport.clientTop * zoom
    const bottom = top + viewport.clientHeight * zoom
    const turns = Array.from(content.children).filter((node): node is HTMLElement => node.hasAttribute(TURN_ANCHOR))
    const turn = firstVisible(turns, top, bottom) ?? turns[0]
    if (!turn) return null
    const block = firstVisible(turn.querySelectorAll<HTMLElement>(BLOCK_SELECTOR), top, bottom)
    const attribute = block && BLOCK_ANCHORS.find((name) => block.hasAttribute(name))
    return {
      viewport,
      turn: readAnchor(turn, TURN_ANCHOR, top),
      block: block && attribute ? readAnchor(block, attribute, top) : null,
      virtualHost: block?.closest<HTMLElement>('[data-timeline-virtual-list]') ?? null
    }
  }

  componentDidUpdate(_previous: Props, _state: object, snapshot: Snapshot | null): void {
    const { containerRef, contentRef } = this.props
    if (!snapshot || containerRef.current !== snapshot.viewport || !contentRef.current) return
    const { viewport, block, turn, virtualHost } = snapshot
    const turnNode = findAnchor(contentRef.current, turn)
    const blockNode = block && findAnchor(turnNode ?? contentRef.current, block)
    const zoom = bodyZoom()
    const top = viewport.getBoundingClientRect().top + viewport.clientTop * zoom
    const virtualOffset = !blockNode && block?.attribute === 'data-timeline-virtual-row' && virtualHost &&
      contentRef.current.contains(virtualHost) ? virtualTimelineRowOffsets.get(virtualHost)?.(block.key) : undefined
    const nextTop = blockNode?.getBoundingClientRect().top ?? (virtualOffset !== undefined
      ? virtualHost!.getBoundingClientRect().top + virtualOffset * zoom
      : turnNode?.getBoundingClientRect().top)
    if (nextTop === undefined) return
    const previousTop = block && (blockNode || virtualOffset !== undefined) ? block.top : turn.top
    // Rect reads flush any native scroll anchoring. Correct only the remaining
    // displacement, so Chromium and this fallback don't both apply the prepend.
    const delta = toLayoutPx(nextTop - top - previousTop, zoom)
    if (Math.abs(delta) >= 0.5) viewport.scrollTop += delta
  }

  render(): ReactNode {
    return this.props.children
  }
}
