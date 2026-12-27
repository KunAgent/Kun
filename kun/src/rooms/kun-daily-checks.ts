import type ts from 'typescript'
import type { DailyRule } from '../contracts/kun-daily.js'

// Local checks have an explicit proof and (where safe) a deterministic edit.
// No repository configuration, plugins, scripts or source code are executed.
export const dailyPriority: Record<DailyRule, number> = { conflict: 0, json: 1, focused: 2, nan: 3, duplicateCase: 4 }
export type Finding = { rule: DailyRule; line: number; count: number; replacement?: string }
type Change = { start: number; end: number; value: string }

function finding(rule: DailyRule, source: string, changes: Change[], fix: boolean): Finding {
  const line = source.slice(0, changes[0].start).split('\n').length
  let replacement = source
  if (fix) for (const c of [...changes].reverse()) replacement = replacement.slice(0, c.start) + c.value + replacement.slice(c.end)
  return { rule, line, count: changes.length, replacement: fix ? replacement : undefined }
}

function jsonCheck(source: string): Finding[] {
  try { JSON.parse(source); return [] } catch { /* only remove unambiguous trailing commas */ }
  const commas: Change[] = []
  let quoted = false, previous = ''
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (quoted && c === '\\') { i++; continue }
    if (c === '"') quoted = !quoted
    if (quoted || /\s/.test(c)) continue
    if (c === ',' && previous && !'[{,:'.includes(previous)) {
      let j = i + 1
      while (j < source.length && /\s/.test(source[j])) j++
      if (source[j] === ']' || source[j] === '}') commas.push({ start: i, end: i + 1, value: '' })
    }
    previous = c
  }
  if (commas.length && commas.length <= 100) {
    const result = finding('json', source, commas, true)
    try { JSON.parse(result.replacement!); return [result] } catch { /* ambiguous syntax */ }
  }
  return [{ rule: 'json', line: 0, count: 1 }]
}

export async function dailyChecks(path: string, source: string): Promise<Finding[]> {
  const marker = /^<{7} .+?\r?\n[\s\S]*?^={7}\r?\n[\s\S]*?^>{7} .+$/m.exec(source)
  if (marker) return [{ rule: 'conflict', line: source.slice(0, marker.index).split('\n').length, count: 1 }]
  if (path.endsWith('.json')) return jsonCheck(source)
  if (!/\b(?:only|NaN|switch)\b/.test(source)) return []
  const t = (await import('typescript')).default
  const parse = (text: string) => t.createSourceFile(path, text, t.ScriptTarget.Latest, false)
  const valid = (file: ts.SourceFile) => (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length === 0
  const file = parse(source)
  if (!valid(file)) return []
  const focused: Change[] = [], nan: Change[] = [], duplicate: Change[] = []
  const testFile = /(?:[.](?:test|spec)\.|(?:^|\/)(?:__tests__|tests?)\/)/.test(path)
  let shadowed = false
  const visit = (node: ts.Node): void => {
    if (t.isIdentifier(node) && /^(?:Number|NaN)$/.test(node.text) && !allowed.has(node)) shadowed = true
    if (testFile && t.isCallExpression(node) && t.isPropertyAccessExpression(node.expression)) {
      const access = node.expression
      if (t.isIdentifier(access.expression) && /^(it|test|describe)$/.test(access.expression.text) &&
          source.slice(access.expression.end, access.end) === '.only' && node.arguments.length >= 2) {
        focused.push({ start: access.expression.end, end: access.end, value: '' })
      }
    }
    if (t.isBinaryExpression(node) && /^(?:===|!==)$/.test(node.operatorToken.getText(file))) {
      const ref = node.right, value = node.left
      if (t.isIdentifier(ref) && ref.text === 'NaN' && t.isIdentifier(value) && value.text !== 'NaN' &&
          !/\/\*|\/\//.test(node.getText(file))) {
        allowed.add(ref)
        const not = node.operatorToken.kind === t.SyntaxKind.ExclamationEqualsEqualsToken ? '!' : ''
        nan.push({ start: node.getStart(file), end: node.end, value: `(${not}Number.isNaN(${value.getText(file)}))` })
      }
    }
    if (t.isCaseBlock(node)) {
      const values = new Set<string>()
      for (const clause of node.clauses) {
        if (!t.isCaseClause(clause) || !t.isStringLiteral(clause.expression)) continue
        if (values.has(clause.expression.text)) duplicate.push({ start: clause.getStart(file), end: clause.end, value: '' })
        values.add(clause.expression.text)
      }
    }
    t.forEachChild(node, visit)
  }
  const allowed = new Set<ts.Node>()
  visit(file)
  const results: Finding[] = []
  if (focused.length) results.push(finding('focused', source, focused, focused.length <= 25))
  if (nan.length && !shadowed) results.push(finding('nan', source, nan, nan.length <= 25))
  if (duplicate.length) results.push(finding('duplicateCase', source, duplicate, false))
  return results.filter(f => !f.replacement || valid(parse(f.replacement)))
}
