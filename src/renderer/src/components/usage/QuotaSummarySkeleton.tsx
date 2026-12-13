import type { ReactElement } from 'react'

/** Use the same provider headers and four-column grid as the loaded list. */
export function QuotaSummarySkeleton(): ReactElement {
  return (
    <div className="kq-board kq-summary-list" aria-hidden="true">
      {[3, 2].map((rows) => (
        <div key={rows} className="kq-summary-placeholder">
          <div className="kq-summary-name"><span /><span /><span /></div>
          <div className="kq-summary-rows">
            {Array.from({ length: rows }, (_, index) => (
              <div className="kq-meter" key={index}>
                <span /><span /><span /><span />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
