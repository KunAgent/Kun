import { relativeChange, reviewedSummary, type TaskPacket } from '../../../../../kun/src/handoff/task-packet'

// Keep the full packet (including headings) within the existing 4,000-character transport.
export const sections = [
  { id: 'goal', en: 'Goal', zh: '目标', limit: 360 },
  { id: 'done', en: 'Completed', zh: '已完成', limit: 600 },
  { id: 'todo', en: 'To do', zh: '待办', limit: 600 },
  { id: 'constraints', en: 'Constraints', zh: '约束', limit: 450 },
  { id: 'files', en: 'Changed files', zh: '修改文件', limit: 720 },
  { id: 'tests', en: 'Checks (latest first)', zh: '测试结果（最新在前）', limit: 300 },
  { id: 'next', en: 'Next step', zh: '下一步', limit: 360 },
  { id: 'role', en: 'Assignment', zh: '分工', limit: 180 }
] as const

type Section = typeof sections[number]
export type ReviewField = { id: Section['id']; text: string; included: boolean }
export type HandoffReview = { fields: ReviewField[]; legacy?: boolean }

function bounded(section: Section, value: string) {
  const text = reviewedSummary(value)
  if (section.id !== 'files') {
    if (text.length <= section.limit) return text
    const end = text.lastIndexOf('\n', section.limit)
    return end > 0 ? text.slice(0, end) : text.slice(0, section.limit - 1) + '…'
  }
  const files = new Set<string>()
  for (const line of text.split('\n')) {
    const file = relativeChange(line.trim())
    if (file && [...files, file].join('\n').length <= section.limit) files.add(file)
  }
  return [...files].join('\n')
}

function review(values: Partial<Record<Section['id'], string>>, legacy = false): HandoffReview {
  return { legacy, fields: sections.map(section => {
    const text = bounded(section, values[section.id] ?? '')
    return { id: section.id, text, included: !!text }
  }) }
}

export function packetReview(packet: TaskPacket, zh: boolean): HandoffReview {
  if (!packet.goal && !packet.done.length && !packet.todo.length && !packet.files.length && !packet.tests.length) {
    return review({})
  }
  return review({
    goal: packet.goal,
    done: packet.done.join('\n'),
    todo: packet.todo.join('\n'),
    constraints: packet.constraints.map(mode => mode === 'read-only'
      ? (zh ? '只读，不修改文件。' : 'Read only. Do not modify files.')
      : (zh ? '仅在当前工作区修改。' : 'Restrict changes to this workspace.')).join('\n'),
    files: packet.files.join('\n'),
    tests: packet.tests.map(({ runner, exitCode }) => {
      const status = exitCode === 0 ? (zh ? '通过' : 'passed') : (zh ? '失败' : 'failed')
      return `${runner}: ${status} (${zh ? '退出码' : 'exit'} ${exitCode})`
    }).join('\n'),
    next: zh ? '请先核实当前进度，目标不明确时先询问。' : 'Verify progress first. Ask if the goal is unclear.'
  })
}

/** Human-readable, reversible bridge for the existing string-only callbacks. Indent continuations
 * so a label inside user text cannot introduce another section. No account-keyed draft cache. */
export function reviewText(draft: HandoffReview, zh: boolean): string {
  const rows: string[] = []
  for (const [index, section] of sections.entries()) {
    const field = draft.fields[index]
    if (!field.included) continue
    const lines = bounded(section, field.text).split('\n').map(line => line.trim()).filter(Boolean)
    // Budget continuation indentation as well, even for many short user-entered lines.
    while (lines.length && lines.join('\n ').length > section.limit) lines.pop()
    if (lines.length) rows.push(`[${zh ? section.zh : section.en}] ${lines.join('\n ')}`)
  }
  if (draft.legacy && rows.length === 1 && draft.fields[0].included && draft.fields[0].text.trim()) {
    return bounded(sections[0], draft.fields[0].text)
  }
  return reviewedSummary(rows.join('\n'))
}

export function openReview(summary: string): HandoffReview {
  const values: Partial<Record<Section['id'], string>> = {}
  const safe = reviewedSummary(summary)
  if (!safe) return review({})
  for (const block of safe.split(/\n(?=\[)/)) {
    const section = sections.find(({ zh, en }) => block.startsWith(`[${zh}] `) || block.startsWith(`[${en}] `))
    if (!section) return review({ goal: safe }, true)
    values[section.id] = block.slice(block.indexOf('] ') + 2).replaceAll('\n ', '\n')
  }
  return review(values)
}
