import { SubagentIcon } from '../subagents/SubagentIcon'
import type { ReactElement } from 'react'
import { Blocks, FileDiff, Gauge, LibraryBig, ListTodo, ListTree, Puzzle, Quote, Shapes, StickyNote } from 'lucide-react'
import type { WriteRightPanelId } from '../../write/write-right-panel-state'
import { WriteAssistantSparkleIcon } from './WriteAssistantIcons'

const LABEL_KEYS: Record<WriteRightPanelId, string> = {
  assistant: 'writeAssistant',
  outline: 'workRailOutline',
  review: 'workRailReview',
  references: 'workRailReferences',
  papers: 'workRailPapers',
  artifacts: 'artifactsNav',
  todos: 'workRailTodos',
  notes: 'workRailNotes',
  subagents: 'rightPanelSubagents',
  mcpSkills: 'rightPanelMcpSkills',
  orca: 'plugins',
  usage: 'rightPanelProviderQuotas'
}

export function writeRightPanelLabelKey(id: WriteRightPanelId): string {
  return LABEL_KEYS[id]
}

/** Rail and panel-header glyph for each Work tool (17px, 1.75 stroke). */
export function WriteRightPanelIcon({
  id,
  className = 'h-[17px] w-[17px]'
}: {
  id: WriteRightPanelId
  className?: string
}): ReactElement {
  const props = { className, strokeWidth: 1.75, 'aria-hidden': true as const }
  switch (id) {
    case 'assistant':
      return <WriteAssistantSparkleIcon className={className} />
    case 'outline':
      return <ListTree {...props} />
    case 'review':
      return <FileDiff {...props} />
    case 'references':
      return <Quote {...props} />
    case 'papers':
      // The compass stands for finding papers; this tool holds them.
      return <LibraryBig {...props} />
    case 'artifacts':
      return <Shapes {...props} />
    case 'todos':
      return <ListTodo {...props} />
    case 'notes':
      return <StickyNote {...props} />
    case 'subagents':
      return <SubagentIcon {...props} />
    case 'mcpSkills':
      return <Blocks {...props} />
    case 'orca':
      return <Puzzle {...props} />
    case 'usage':
      return <Gauge {...props} />
  }
}
