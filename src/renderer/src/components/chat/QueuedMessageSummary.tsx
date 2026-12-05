import { Component, createRef, type ReactElement } from 'react'
import { toLayoutPx } from '../../lib/body-zoom'
import { supportsListExitMotion } from '../sidebar/use-list-exit-motion'
import type { QueuedComposerMessage } from './FloatingComposerQueuedMessages'
import {
  QueuedMessageAttachments,
  QueuedMessageDeliveryStatus,
  QueuedMessageSnapshotBadges
} from './FloatingComposerQueuedMessageBadges'
import { isQueuedSlashCommand, type QueuedMessageStatus } from './composer-queue-row-state'
import css from './FloatingComposerQueuedMessages.module.css'

type SummaryProps = {
  index: number
  text: string
  message: QueuedComposerMessage
  status: QueuedMessageStatus | null
}

/** Measure the visible label before React moves its keyed row. The grip, menu and
 * drop targets stay in their real slots while the message and badges settle. */
export class QueuedMessageSummary extends Component<SummaryProps> {
  private label = createRef<HTMLSpanElement>()
  private meta = createRef<HTMLSpanElement>()
  private motion: Animation[] = []

  getSnapshotBeforeUpdate(previous: SummaryProps): number | null {
    const label = this.label.current
    if (this.props.index === previous.index || !label?.animate || !supportsListExitMotion()) return null
    // Includes the current transform when a second move interrupts the first.
    return label.getBoundingClientRect().top
  }

  componentDidUpdate(_previous: SummaryProps, _state: unknown, oldTop: number | null): void {
    const label = this.label.current
    if (oldTop === null || !label) return
    this.cancelMotion()
    const offset = toLayoutPx(oldTop - label.getBoundingClientRect().top)
    if (Math.abs(offset) < 0.5) return
    const duration = document.activeElement?.matches('[data-queued-message-drag-handle]:focus-visible') ? 140 : 200
    for (const node of [label, this.meta.current]) {
      if (node && node.childNodes.length > 0) {
        this.motion.push(node.animate([
          { transform: `translateY(${offset}px)` },
          { transform: 'translateY(0)' }
        ], { duration, easing: 'ease-in-out' }))
      }
    }
  }

  private cancelMotion(): void {
    for (const animation of this.motion) animation.cancel()
    this.motion = []
  }

  componentWillUnmount(): void {
    this.cancelMotion()
  }

  render(): ReactElement {
    const { text, message, status } = this.props
    return <>
      <span ref={this.label} className={`${css.text} ${isQueuedSlashCommand(text) ? css.mono : ''}`.trim()} title={text}>
        {text}
      </span>
      <span ref={this.meta} className={css.meta}>
        <QueuedMessageSnapshotBadges message={message} />
        <QueuedMessageAttachments message={message} />
        <QueuedMessageDeliveryStatus status={status} />
      </span>
    </>
  }
}
