import type { ReactElement } from 'react'

export function ConversationLoading({ label }: { label: string }): ReactElement {
  return (
    <div role="status" className="flex h-full min-h-0 w-full items-center justify-center bg-ds-main text-sm text-ds-muted">
      {label}
    </div>
  )
}
