import type { CSSProperties, ReactElement, ReactNode } from 'react'
import './list-exit-motion.css'

type ListExitRowProps = {
  exiting: boolean
  /** Semantic wrapper element used only while exiting (keeps <ul> > <li> valid). */
  as?: 'div' | 'li'
  /** Vertical gap in pixels between sibling rows in a flex-column list. */
  gap?: number
  /** Optional lead delay in ms before slide/fade starts (e.g. checkbox feedback). */
  delayMs?: number
  className?: string
  children?: ReactNode
}

/**
 * Wraps a list row only while it is playing its exit motion so resting rows
 * keep their exact DOM shape, focus rings, drop lines and sibling selectors.
 */
export function ListExitRow({
  exiting,
  as = 'div',
  gap = 0,
  delayMs = 0,
  className,
  children
}: ListExitRowProps): ReactElement {
  if (!exiting) return <>{children}</>
  const vars: Record<string, string> = {}
  if (gap > 0) vars['--kun-exit-gap'] = `${gap}px`
  if (delayMs > 0) vars['--kun-exit-delay'] = `${delayMs}ms`
  const style = Object.keys(vars).length > 0 ? (vars as CSSProperties) : undefined
  const Tag = as
  return (
    <Tag
      className={className ? `kun-list-exit-row ${className}` : 'kun-list-exit-row'}
      data-exiting="true"
      aria-hidden="true"
      style={style}
    >
      <div className="kun-list-exit-row-inner">
        <div className="kun-list-exit-row-content">
          {children}
        </div>
      </div>
    </Tag>
  )
}
