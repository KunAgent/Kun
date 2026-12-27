/** Shared by the workspace index and the in-memory evidence ranker. One
 * capture group: the defined identifier. Keep this usable without file I/O. */
export const FAST_CONTEXT_DEFINITION_PATTERN = [
  '^(?:',
  '(?:export\\s+(?:default\\s+)?)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?',
  '(?:function\\*?|class|interface|type|enum|const|let|var|namespace)',
  '|[ \\t]*(?:async\\s+)?def|[ \\t]*class',
  '|[ \\t]*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:fn|struct|enum|trait|mod|impl)',
  '|func(?:\\s+\\([^)]*\\))?',
  '|[ \\t]*(?:(?:public|private|protected|internal|static|final|abstract|sealed|data|open|partial|override)\\s+)*',
  '(?:class|interface|enum|record|object|struct|protocol|fun|func)',
  ')\\s+([A-Za-z_$][\\w$]*)'
].join('')

/** Identifier a grep pattern is looking for, when it is one: a bare name,
 * a `\bname\b` word search, or a declaration such as `function name`. */
export function fastContextIdentifierOf(pattern: string, literal: boolean): string | null {
  let text = pattern.trim()
  if (!literal) text = text.replace(/\\b/g, '').replace(/\\s[+*]?/g, ' ').replace(/\\\(/g, '(')
  text = text.replace(/\($/, '').replace(/\s+/g, ' ').trim()
  const declaration = /^(?:export )?(?:default )?(?:async )?(?:function|class|interface|type|enum|const|let|var|def|fn|struct|trait|func|fun) ([A-Za-z_$][\w$]*)$/.exec(text)
  const name = declaration?.[1] ?? text
  return /^[A-Za-z_$][\w$]{2,}$/.test(name) ? name : null
}
