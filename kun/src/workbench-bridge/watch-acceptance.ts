import { watchSource as sourcePath, watchDocument as documentPath, privateFile as sensitive, watchImplementationPath } from '../contracts/watch-files.js'
import { createHash } from 'node:crypto'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { TurnItem } from '../contracts/items.js'
import type { WatchCriterion, WatchEntry } from '../contracts/session-watch.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { interactionFingerprint } from '../rooms/room-interaction-store.js'
import { readWatchDesign, readWatchFile } from './watch-design.js'
import { canImplement } from './watch-manager.js'
import { clip, conflict } from './watch-policy.js'
import type { WatchReasoner } from './watch-reasoner.js'

export const checksWork = (target: string) => target === 'auto' || target === 'inspect'

/** Preserve the actual user words. An editable checklist is never an alternate task prompt. */
export function checklist(requirement: string, selected?: string[]): WatchCriterion[] {
  const parts = requirement.split(/(?:[。；;\n]+|[.!?]\s+|，(?:并且|同时|还要|并要求))/u).map(s => s.trim()).filter(Boolean)
  const lines = selected ?? (parts.length > 12 ? [...parts.slice(0, 11), parts.slice(11).join('。')] : parts)
  if (selected && (new Set(lines).size !== lines.length || lines.some(t => !requirement.includes(t)))) {
    conflict('只能选取原要求中的文字，新增需求请在原会话提出。')
  }
  return [...new Set(lines)].map(text => ({ text, status: 'pending' }))
}

type Entry = Omit<WatchEntry, 'revision'> & { approved?: string }
type Source = { id: string; label: string; kind: 'code' | 'document' | 'check' | 'design'; text: string }
type Verification = { status?: string; changed_files?: string[]; checks?: { label?: string; output?: string; exitCode?: number }[] }
const fragment = (s: string, n: number) => clip(s.length > n ? `${s.slice(0, n / 2)}\n…\n${s.slice(-n / 2)}` : s, n + 5)

/** Only the root delivery and its own host-admitted follow-ups. A command line, model
 * transcript, or a path from the model is not a trusted proof of delivery. */
export async function collectEvidence(thread: ThreadRecord, items: TurnItem[], entry: Pick<Entry, 'id' | 'approved' | 'design'>, root: string) {
  // After a build the approved canvas is a reference, never proof of implementation.
  // Re-read its pinned parent, including the desktop revision, even after a restart.
  const build = entry.approved && [...thread.turns].reverse().find(t =>
    t.sessionWatch?.id === entry.id && t.sessionWatch.phase === 'build')
  const board = await readWatchDesign(thread, items, entry.design, build ? build.sessionWatch?.parent : undefined)
  const design = entry.approved ? undefined : board
  const approvedDesign = entry.approved && build && board?.design.digest === entry.approved && !board.approvalBlocked
    ? fragment(board.material, 5000) : undefined
  const sources: Source[] = []
  const testOutputs: { text: string; passed: boolean }[] = []
  const add = (kind: Source['kind'], label: string, text: string) => {
    sources.push({ id: `S${sources.length + 1}`, label, kind, text })
  }
  if (design) add('design', `画板 · 第 ${design.design.version} 版`, fragment(design.material, 19500))
  const turns = new Set<string>()
  for (const turn of [...thread.turns].reverse()) {
    turns.add(turn.id)
    if (turn.sessionWatch?.id !== entry.id || turn.sessionWatch.phase === 'build') break
  }
  const files = new Map<string, string>()
  let check: Verification | undefined, stale = !!entry.approved && !approvedDesign, checkAttempted = false
  for (const item of items) {
    if (item.threadId !== thread.id || !turns.has(item.turnId) || item.kind !== 'tool_result' || item.role !== 'tool') continue
    if (item.toolName === 'verify_changes') {
      checkAttempted = true
      check = undefined
      const out = item.output as Verification | null
      const changed = out?.changed_files
      // A successful check for another file is not evidence for this delivery.
      if (files.size && Array.isArray(changed) && changed.every(path => typeof path === 'string') &&
        [...files.keys()].filter(path => !documentPath.test(path)).every(path =>
          changed.some(file => resolve(thread.workspace, file) === resolve(thread.workspace, path))) &&
        Array.isArray(out?.checks) && out.checks.length && out.checks.every(c => Number.isInteger(c?.exitCode)) &&
        (out.status === 'passed' && item.status === 'completed' && !item.isError && out.checks.every(c => c.exitCode === 0) ||
         out.status === 'failed' && out.checks.some(c => c.exitCode !== 0))) check = out
      continue
    }
    if (item.toolName === 'bash' || item.toolKind === 'file_change' || ['write', 'edit'].includes(item.toolName)) {
      check = undefined
      checkAttempted = false
    }
    if (item.status !== 'completed' || item.isError || !['write', 'edit'].includes(item.toolName)) continue
    const state = item.meta?.fileState as { path?: string; afterSha256?: string } | undefined
    if (!state?.path || typeof state.path !== 'string' || !state.afterSha256) continue
    const path = relative(thread.workspace, resolve(thread.workspace, state.path))
    if (!path || path.startsWith('..') || isAbsolute(path) || path.length > 1024 || !sourcePath.test(path) || sensitive.test(path)) continue
    files.set(path, state.afterSha256)
  }
  const paths: string[] = [], writePaths: string[] = []
  if (!design) {
    if (files.size > 24) stale = true
    for (const [path, hash] of [...files].slice(-24)) {
      const text = await readWatchFile(join(root, path)).catch(() => null)
      if (text === null || createHash('sha256').update(text).digest('hex') !== hash) { stale = true; continue }
      if (!documentPath.test(path)) {
        paths.push(path)
        if (watchImplementationPath(path)) writePaths.push(path)
      }
      add(documentPath.test(path) ? 'document' : 'code', path, fragment(text, Math.floor(13000 / files.size)))
    }
    if (!stale && check?.checks) {
      const lines = check.checks.slice(-8).map(c => {
        const text = fragment(String(c.output ?? ''), 950)
        if (c.label === 'focused tests') testOutputs.push({ text, passed: c.exitCode === 0 })
        return `${clip(String(c.label ?? '本地验证'), 100)} · exit ${c.exitCode}\n${text}`
      })
      add('check', 'verify_changes', fragment(lines.join('\n'), 7000))
    }
  }
  const fingerprint = interactionFingerprint([board?.design.digest, [...files], stale, check?.status, checkAttempted, sources])
  return { design, approvedDesign, paths, writePaths, sources, testOutputs, stale, checkAttempted, check: stale || design ? undefined : check?.status, fingerprint }
}
export type Evidence = Awaited<ReturnType<typeof collectEvidence>>

export function assess(entry: Pick<Entry, 'criteria' | 'approved' | 'brief'>, data: Evidence, result?: Awaited<ReturnType<WatchReasoner>>) {
  const criteria = entry.criteria ?? []
  const findings = result?.findings
  const complete = findings?.length === criteria.length && findings.every((f, index) => f.index === index)
  const reviewed = criteria.map(({ text }, i): WatchCriterion => {
    const f = complete && findings?.[i]
    if (!f || data.stale) return { text, status: 'unknown' }
    const source = data.sources.find(s => s.id === f.source)
    if (f.status === 'unknown') return { text, status: 'unknown', evidence: clip(f.detail) }
    if (!source || !f.quote || f.quote.trim().length < 3 || !source.text.includes(f.quote) ||
        (f.status === 'missing' && source.kind === 'check' && data.check !== 'failed')) return { text, status: 'unknown' }
    // A failed suite can still prove individual cases. Only credit an explicit
    // passing case from its output. The whole task always requires a green run.
    const quote = f.quote.trim()
    const positiveCase = /(?:\b(?:ok|pass(?:ed)?)\b|[✓✔]|通过)/i.test(quote) && !/(?:fail|error|skip|未通过|失败|跳过)/i.test(quote)
    const testProof = source.kind === 'check' && data.testOutputs.some(test =>
      test.text.includes(quote) && (test.passed || positiveCase))
    const behavioral = /显示|出现|重启|可见|点击|自动刷新|运行时|用例|visible|restart|click|runtime|render/i.test(text)
    if (f.status === 'passed' && !data.design && ((behavioral || source.kind === 'check') && !testProof ||
        source.kind === 'code' && data.check !== 'passed')) {
      return { text, status: 'unknown', evidence: '还需要对应的运行或测试记录。' }
    }
    return { text, status: f.status, evidence: clip(`${source.label} · ${f.detail}「${f.quote}」`) }
  })
  const implementation = !!entry.approved || entry.brief?.mode === 'implement'
  const deliverable = data.design || !implementation || data.writePaths.length > 0 && data.check === 'passed'
  const passed = !!deliverable && !!reviewed.length && result?.verdict === 'pass' && reviewed.every(c => c.status === 'passed') &&
    data.check !== 'failed' && (data.design || !data.sources.some(s => s.kind === 'code') || data.check === 'passed')
  const missing = reviewed.filter(c => c.status === 'missing')
  const reason = missing.length ? missing.map(c => `${c.text}：${c.evidence}`).join('；') : result?.reason
  const fixable = result?.verdict === 'revise' && missing.length > 0
  return { reviewed, passed: !!passed, fixable: !!fixable, missing, reason: clip(reason ?? '', 1100) }
}

/** Verification cannot grant write permission. Only explicit implementation work
 * with a host-attested change set can be sent back for a code repair. */
export function repairAllowed(entry: Entry, data: Evidence) {
  return entry.target === 'auto' && !data.stale && !data.design && !!data.writePaths.length &&
    data.sources.some(s => s.kind === 'code') && (entry.brief ? canImplement(entry) : /实现|修复|开发|修改|新增|添加|支持|改成|解决|优化|implement|build|fix|add|change|update/i.test(entry.requirement) &&
    !/不要|禁止|勿|先别|不改|只(?:看|读|检查|设计|审|分析)|等我|暂不|别动|不写|不做|无需(?:改|写|实现)|do not|don.t|read.only|review only|without (?:changes|editing)/i.test(entry.requirement))
}
