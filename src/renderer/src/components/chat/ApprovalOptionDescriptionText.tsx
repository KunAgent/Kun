import type { ReactElement } from 'react'
import type { ApprovalOptionDescription } from './approval-card-options'

export function ApprovalOptionDescriptionText({ description }: { description: ApprovalOptionDescription }): ReactElement {
  if ('text' in description) return <>{description.text}</>
  const { code, sharedPrefix } = description
  return (
    <code dir="ltr" className="ds-approval-scope">
      {sharedPrefix ? <>{code.slice(0, sharedPrefix)}<strong>{code.slice(sharedPrefix)}</strong></> : code}
    </code>
  )
}
