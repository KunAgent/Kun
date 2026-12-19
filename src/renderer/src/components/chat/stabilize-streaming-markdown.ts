/**
 * Auto-closes unfinished inline Markdown delimiters at the very end of a
 * streaming tail block so raw `**`, `~~`, or `` ` `` syntax does not flash
 * before the closing token arrives.
 *
 * Only appends synthetic closing tokens at `tail.length`, so every character
 * offset in `0..tail.length - 1` remains identical for `rehypeStreamFade`.
 * Fenced code blocks, display math blocks, GFM tables, and open HTML comments
 * are left untouched.
 */

const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})/
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
const MATH_LINE = /^([ \t]*)\$\$(.*)$/
const TABLE_LINE = /^ {0,3}\|/

export function stabilizeStreamingMarkdownTail(tail: string): string {
  if (!tail) return tail

  // Track fence and display-math state across the whole tail so we never
  // mutate inside code fences or display math blocks.
  let fence: { char: string; len: number } | null = null
  let inMath = false
  let lastBlockStart = 0
  let offset = 0

  while (offset < tail.length) {
    const newline = tail.indexOf('\n', offset)
    const lineEnd = newline === -1 ? tail.length : newline + 1
    const line = tail.slice(offset, newline === -1 ? tail.length : newline)

    if (fence !== null) {
      const close = FENCE_CLOSE.exec(line)
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null
      }
      offset = lineEnd
      continue
    }

    if (inMath) {
      if (line.trimEnd().endsWith('$$')) inMath = false
      offset = lineEnd
      continue
    }

    if (line.trim() === '') {
      lastBlockStart = lineEnd
      offset = lineEnd
      continue
    }

    const open = FENCE_OPEN.exec(line)
    if (open) {
      fence = { char: open[2][0], len: open[2].length }
      offset = lineEnd
      continue
    }

    const mathOpen = MATH_LINE.exec(line)
    if (mathOpen && !mathOpen[2].includes('$$')) {
      inMath = true
      offset = lineEnd
      continue
    }

    offset = lineEnd
  }

  if (fence !== null || inMath) return tail

  const activeSlice = tail.slice(lastBlockStart)
  if (!activeSlice.trim()) return tail

  // Leave GFM table rows and incomplete HTML comments alone.
  const lastNewline = activeSlice.lastIndexOf('\n')
  const lastLine = lastNewline === -1 ? activeSlice : activeSlice.slice(lastNewline + 1)
  if (TABLE_LINE.test(lastLine)) return tail

  const lastCommentOpen = activeSlice.lastIndexOf('<!--')
  if (lastCommentOpen !== -1 && activeSlice.indexOf('-->', lastCommentOpen + 4) === -1) {
    return tail
  }

  // Never close a lone leading backtick run (` or ``) that may become a fence.
  if (/^[ \t]*`{1,2}$/.test(lastLine)) return tail

  let inlineCodeTickLen = 0
  let inlineCodeContent = false
  let boldOpen = false
  let boldContent = false
  let strikeOpen = false
  let strikeContent = false

  for (let index = 0; index < activeSlice.length; index += 1) {
    const ch = activeSlice[index]

    if (ch === '\\' && inlineCodeTickLen === 0) {
      index += 1
      if (boldOpen) boldContent = true
      if (strikeOpen) strikeContent = true
      continue
    }

    if (ch === '`') {
      let run = 1
      while (activeSlice[index + run] === '`') run += 1
      if (inlineCodeTickLen === 0) {
        // Skip opening a backtick run right at line start before any content;
        // it might be the first 1-2 ticks of a fenced code block.
        const atLineStart = index === 0 || activeSlice[index - 1] === '\n'
        if (!(atLineStart && index + run === activeSlice.length)) {
          inlineCodeTickLen = run
          inlineCodeContent = false
          if (boldOpen) boldContent = true
          if (strikeOpen) strikeContent = true
        }
      } else if (run === inlineCodeTickLen) {
        inlineCodeTickLen = 0
        inlineCodeContent = false
      } else {
        inlineCodeContent = true
      }
      index += run - 1
      continue
    }

    if (inlineCodeTickLen > 0) {
      if (ch !== '\n') inlineCodeContent = true
      continue
    }

    if (ch === '*' && activeSlice[index + 1] === '*') {
      // Ignore horizontal rules (`***` or more on its own line) and `***` triple emphasis
      if (activeSlice[index + 2] === '*') {
        let run = 2
        while (activeSlice[index + run] === '*') run += 1
        index += run - 1
        continue
      }
      if (!boldOpen) {
        const next = activeSlice[index + 2]
        if (next && !/\s/.test(next)) {
          boldOpen = true
          boldContent = false
        }
      } else if (boldContent) {
        boldOpen = false
        boldContent = false
      }
      index += 1
      continue
    }

    if (ch === '~' && activeSlice[index + 1] === '~') {
      if (!strikeOpen) {
        const next = activeSlice[index + 2]
        if (next && !/\s/.test(next)) {
          strikeOpen = true
          strikeContent = false
        }
      } else if (strikeContent) {
        strikeOpen = false
        strikeContent = false
      }
      index += 1
      continue
    }

    if (boldOpen && !/\s/.test(ch)) boldContent = true
    if (strikeOpen && !/\s/.test(ch)) strikeContent = true
  }

  let suffix = ''
  if (inlineCodeTickLen > 0 && inlineCodeContent && !tail.endsWith('\n')) {
    suffix += '`'.repeat(inlineCodeTickLen)
  }
  if (strikeOpen && strikeContent && !tail.endsWith('\n')) {
    const trimmed = tail.trimEnd()
    if (trimmed === tail) {
      suffix += tail.endsWith('~') ? '~' : '~~'
    }
  }
  if (boldOpen && boldContent && !tail.endsWith('\n')) {
    const trimmed = tail.trimEnd()
    if (trimmed === tail) {
      suffix += tail.endsWith('*') ? '*' : '**'
    }
  }

  return suffix ? `${tail}${suffix}` : tail
}
