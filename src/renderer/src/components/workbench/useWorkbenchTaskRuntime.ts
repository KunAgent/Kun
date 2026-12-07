import { getSlashQuery } from '../chat/floating-composer-commands'
import { useComposerDraftStore } from '../../store/composer-draft-store'
import { useWorkbenchRuntimeMetadata } from './useWorkbenchRuntimeMetadata'
import { useWorkbenchTaskSurface } from './useWorkbenchTaskSurface'

type TaskSurfaceInput = Omit<
  Parameters<typeof useWorkbenchTaskSurface>[0],
  'imageGenerationEnabled'
>

type WorkbenchTaskRuntimeInput = TaskSurfaceInput & {
  runtimeConnection: string
}

/** Runtime capabilities plus the Code/Design task identity that consumes them. */
export function useWorkbenchTaskRuntime(input: WorkbenchTaskRuntimeInput) {
  // Presence of the slash menu is a per-keystroke detail the shell must not
  // track: subscribe to the boolean here instead of taking the draft as a prop.
  const skillMenuOpen = useComposerDraftStore((state) => getSlashQuery(state.text) !== null)
  const runtime = useWorkbenchRuntimeMetadata({
    activeSkillWorkspace: input.activeSkillWorkspace,
    runtimeConnection: input.runtimeConnection,
    skillMenuOpen
  })
  const task = useWorkbenchTaskSurface({
    ...input,
    imageGenerationEnabled: runtime.runtimeInfo
      ? runtime.runtimeInfo.capabilities.imageGen?.enabled === true
      : undefined
  })
  return { ...runtime, ...task }
}
