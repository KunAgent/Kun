import type { ReactElement } from 'react'
import { Atom, Braces, FileCode2 } from 'lucide-react'

export function ReviewFileIcon({ path }: { path: string }): ReactElement {
  if (/\.[jt]sx$/i.test(path)) return <Atom className="rv-atom" aria-hidden="true" />
  if (/\.ts$/i.test(path)) return <span className="rv-ts" aria-hidden="true">TS</span>
  if (/\.jsonc?$/i.test(path)) return <Braces className="rv-warn" aria-hidden="true" />
  return <FileCode2 aria-hidden="true" />
}
