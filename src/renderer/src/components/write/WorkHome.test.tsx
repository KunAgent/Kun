import type { ReactElement } from 'react'
import { WorkHomeActions, WorkHomeHero } from './WorkHomeEmptyState'
import { WorkHomeCards } from './WorkHomeCards'

/** Keep the composer focus target in its real footer, without booting the chat runtime. */
export function WorkHomeFixture(): ReactElement {
  return (
    <div className="write-assistant-footer">
      <WorkHomeHero />
      <textarea />
      <WorkHomeActions />
      <WorkHomeCards />
    </div>
  )
}
