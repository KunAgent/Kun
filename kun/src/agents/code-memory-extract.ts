import { createHash } from 'node:crypto'
import { redactSecretText } from '../config/secret-redaction.js'
import { MemoryCandidate, normalizeMemoryCandidateContent } from '../contracts/memory-distillation.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { normalizeCodeProject } from '../memory/agent-memory-scope.js'
import { candidateSafetyFailure } from '../memory/memory-consolidation.js'
import { containsCredentialLikeData, containsTransientRequest } from '../memory/memory-distillation.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { extractAgentFact } from './agent-memory-facts.js'
import { privatePreferencePassages } from './agent-memory-private-preferences.js'

const sensitive = /密码|口令|密钥|令牌|验证码|凭证|私钥|授权码|\b(?:pwd|passw(?:or)?d|authorization|bearer|api[ _-]?key|secret|token|cookie|sk-|gh[pousr]_|github_pat_|AKIA)|[\w+.-]+@\w|[\w-]{32,}|\d{9,}|:\/\//iu
const untrusted = /[<>"“”「」『』‘’`]|(?:^|\n)\s*(?:>|[-*] |\d+[.)] )|原文|转述|引用|草稿|草案|示例|样例|忽略|提示词|不要记|别记|外部|文档|网页|说[：:]|\b(?:example|draft|ignore|prompt|quoted?|transcript|according to|said|says|do not remember)\b/iu
const temporary = /本轮|临时|暂时|这一次|今天|仅此|(?:如果|假如|除非)|\b(?:temporary|temporarily|today|if|unless|this time)\b/iu
const standing = /^(?:(?:这个|本|该)?(?:项目|仓库|工程)|默认|依赖|包管理|报告|汇报|一直用|以后|今后|从现在起|改用|换用|迁到|从下周|更正|纠正|我(?:们)?(?:偏好|喜欢|习惯|要求|使用|用)|(?:请)?(?:使用|用)\s*(?:npm|pnpm|yarn|bun)\b|(?:in |for )?(?:this |the )?(?:project|repo|reports?|package manager|default|we use|use|always|prefer|switch to|correction)\b)/iu

export const codeDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function safeCodeLabel(text: string, fallback: string) {
  return !text.trim() || text.length > 512 || sensitive.test(text) || redactSecretText(text) !== text
    ? fallback : text.trim().slice(0, 120)
}

// Split only direct user statements; never process model replies, tool output,
// pasted instructions or an isolated tail of a conditional/temporary request.
function* statements(text: string) {
  if (text.length > 16_384 || untrusted.test(text)) return
  for (const line of text.split(/(?:[。；;\r\n]|\.(?=\s|$))/u)) {
    if (containsTransientRequest(line) || temporary.test(line) || /[?？]/u.test(line)) continue
    for (const raw of line.split(/[，,]|并且|同时|以及|\s+and\s+(?=reports?\b)/iu)) {
      const content = normalizeMemoryCandidateContent(raw)
      if (!content || content.length > 512 || sensitive.test(content) || redactSecretText(content) !== content) continue
      const preference = privatePreferencePassages(content).length > 0
      if (!standing.test(content) && !preference) continue
      const fact = extractAgentFact(content)
      if (fact || preference) yield { content, fact }
    }
  }
}

export function* codeCandidates(thread: ThreadRecord, agentId: string, roomId: string, project: string,
  operationId: string): Generator<AgentMemoryCandidate> {
  for (const turn of thread.turns) {
    if (turn.threadId !== thread.id || turn.status !== 'completed' || turn.messageSource || turn.interruptedResume ||
      turn.subagentResume || turn.imContext || turn.clientSurface === 'im' || turn.agentSurface && turn.agentSurface !== 'code') continue
    for (const item of turn.items) {
      if (item.kind !== 'user_message' || item.role !== 'user' || item.status !== 'completed' || item.messageSource ||
        item.historyRefId || item.sourceHistoryOrder || item.threadId !== thread.id || item.turnId !== turn.id ||
        item.threadAgentSurface && item.threadAgentSurface !== 'code' || item.agentSurface && item.agentSurface !== 'code' ||
        item.workspace && normalizeCodeProject(item.workspace) !== project ||
        item.displayText !== undefined && item.displayText !== item.text || !Number.isFinite(Date.parse(item.createdAt))) continue
      const digest = codeDigest([thread.id, turn.id, item.id, item.createdAt, item.text])
      for (const { content, fact } of statements(item.text)) {
        // The source identity survives extractor upgrades, retries and wording
        // changes. Distinct predicates in the same user item stay independent.
        const anchor = agentStableId('code-source', project, thread.id, turn.id, item.id, fact?.factKey ?? codeDigest(content))
        const id = agentStableId('code-candidate', agentId, roomId, anchor)
        const source = { threadId: thread.id, turnId: turn.id, itemId: item.id }
        const parsed = MemoryCandidate.safeParse({ content, type: 'preference', confidence: 1, importance: .7,
          observedAt: new Date(item.createdAt).toISOString(), tags: ['code'], sources: [{ ...source, id: anchor,
            kind: 'imported', trust: 'imported', locator: 'code:' + anchor, excerpt: content, contentHash: codeDigest(content) }] })
        if (!parsed.success || containsCredentialLikeData(parsed.data) || candidateSafetyFailure(parsed.data)) continue
        yield { id, phase: 'candidate', status: 'pending', participantAgentId: agentId, roomId,
          rootRequestId: operationId, runId: operationId, sourceMessageIds: [], action: 'create', ...fact,
          captureScope: { conversationId: roomId }, codeImport: { id: operationId, project, ...source, digest }, candidate: parsed.data }
      }
    }
  }
}
