import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

const SLOW_QUOTA_LOAD_MS = 8_000

export function ProviderQuotaLoading({ waitingForData = true }: { waitingForData?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    if (!waitingForData) return
    const timer = setTimeout(() => setSlow(true), SLOW_QUOTA_LOAD_MS)
    return () => clearTimeout(timer)
  }, [waitingForData])

  return (
    <div className="kq-board" data-provider-quota-loading>
      <div className="provider-quota-load-status" role="status">
        <svg
          className="provider-quota-loader kq-spin"
          viewBox="0 0 20 20"
          fill="none"
          strokeWidth={2}
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx={10} cy={10} r={7.5} />
          <path d="M10 2.5a7.5 7.5 0 0 1 4.41 13.57" />
        </svg>
        <div>
          <strong>{t(slow ? 'usagePanelQuotaStillLoading' : 'usagePanelQuotaLoading')}</strong>
          {slow ? <p>{t('usagePanelQuotaSlowHint')}</p> : null}
        </div>
      </div>
      <div className="provider-quota-placeholders" aria-hidden="true">
        {[1, 2].map((columns) => (
          <div key={columns} className="kq-card provider-quota-placeholder">
            <div className="provider-quota-placeholder-head">
              <span />
              <span />
              <span />
            </div>
            <div className="kq-meters" data-count={columns}>
              {Array.from({ length: columns }, (_, index) => (
                <div className="provider-quota-placeholder-meter" key={index}>
                  <div>
                    <span />
                    <span />
                  </div>
                  <span />
                  <span className="is-foot" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
