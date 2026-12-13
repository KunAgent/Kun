import type { AssistantNoteView, AssistantTaskView } from '@shared/assistant-mailbox'
import type { ComposerPredictionCompletion, ComposerPredictionMessage } from '../chat/composer-prediction'
import { assistantTimeline } from './AssistantThread'

export function assistantComposerCompletion({ assistantId, tasks, notes, visibleSince }: {
  assistantId: string
  tasks: AssistantTaskView[]
  notes: AssistantNoteView[]
  visibleSince: number
}): ComposerPredictionCompletion | null {
  const entries = assistantTimeline(assistantId, tasks, notes)
  const last = entries.at(-1)
  if (!last || !(Date.parse(last.at) >= visibleSince)) return null
  const completedTask = last.type === 'update' && last.task.status === 'done' && last.update.status === 'done'
  const reply = last.type === 'note' && last.note.from === 'assistant' && Boolean(last.note.body.trim())
  if (!completedTask && !reply) return null
  const taskId = completedTask ? last.task.id : last.type === 'note' ? last.note.inReplyTo : undefined
  const grouped: ComposerPredictionMessage[] = []
  for (const entry of entries) {
    if (taskId && (entry.type === 'note' ? entry.note.inReplyTo : entry.task.id) !== taskId) continue
    const projection = entry.type === 'task' ? { role: 'user', text: entry.task.body } as const
      : entry.type === 'update' && entry.update.status === 'done' ? { role: 'assistant', text: entry.update.body } as const
        : entry.type === 'note' && entry.note.delivery !== 'failed'
          ? { role: entry.note.from === 'assistant' ? 'assistant' : 'user', text: entry.note.body } as const : null
    const text = projection?.text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()
    if (!projection || !text) continue
    const previous = grouped.at(-1)
    if (previous?.role === projection.role) previous.text += `\n${text}`
    else grouped.push({ role: projection.role, text })
  }
  const messages = grouped.slice(-6)
  if (!messages.some(({ role }) => role === 'user') || messages.at(-1)?.role !== 'assistant') return null
  return {
    id: last.type === 'update' ? `task:${last.task.id}:${last.task.terminalResultId ?? last.at}` : `note:${last.note.id}`,
    messages
  }
}
