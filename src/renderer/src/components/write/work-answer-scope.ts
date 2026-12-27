import { createContext } from 'react'
import type { WorkCitation } from './work-answer-sources'
import type { AnswerUndo } from '../../write/work-answer-editor'

// Only the parent Work conversation opts in, not general chat or child transcripts.
export type WorkAnswerActions = {
  root: string
  open: (citation: WorkCitation) => Promise<boolean>
  target: { relative: string; append: (markdown: string) => AnswerUndo | null } | null
}
export const WorkAnswerScope = createContext<WorkAnswerActions | null>(null)
