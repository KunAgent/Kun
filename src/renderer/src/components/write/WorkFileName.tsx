import type { ReactElement } from 'react'
import './work-file-name.css'

/** Names up to this many characters never need a kept tail. */
const SHORT_NAME = 14
/** Characters kept from the end of the stem, in front of the extension. */
const STEM_TAIL = 6

/**
 * Splits a long name so its end survives truncation: drafts of one document
 * usually differ right before the extension (…_精简版.docx, …_细目版.docx).
 */
export function splitWorkFileName(name: string): { head: string; tail: string } {
  const characters = Array.from(name)
  if (characters.length <= SHORT_NAME) return { head: name, tail: '' }
  const extension = /\.[A-Za-z0-9]{1,6}$/.exec(name)?.[0] ?? ''
  const at = characters.length - Array.from(extension).length - STEM_TAIL
  if (at <= 0) return { head: name, tail: '' }
  return { head: characters.slice(0, at).join(''), tail: characters.slice(at).join('') }
}

/** A file or folder name that gives way in the middle instead of at the end. */
export function WorkFileName({ name }: { name: string }): ReactElement {
  const { head, tail } = splitWorkFileName(name)
  return (
    <span className="work-file-name">
      <span className="work-file-name-head">{head}</span>
      {tail ? <span className="work-file-name-tail">{tail}</span> : null}
    </span>
  )
}
