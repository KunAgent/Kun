import type { DesignHtmlElementContext } from './design-composer-context'
import { validateHtmlElementReference } from './html-element-reference-validation'
import { flushDesignPersistenceQueue, writeDesignWorkspaceFile } from './design-persistence-coordinator'
import { editDesignIcon } from './design-icon-edit'

export async function applyDesignIcon(workspaceRoot: string, target: DesignHtmlElementContext, svg: string): Promise<boolean> {
  if (!workspaceRoot.trim() || !target.validationToken) return false
  const file = { path: target.artifactRelativePath, workspaceRoot }
  await flushDesignPersistenceQueue(workspaceRoot)
  await validateHtmlElementReference(target)
  const read = await window.kunGui.readWorkspaceFile(file)
  if (!read.ok) throw new Error(read.message)
  if (read.truncated) return false
  const edit = editDesignIcon(read.content, target, svg)
  if (!edit.ok) return false
  await validateHtmlElementReference(target)
  const current = await window.kunGui.readWorkspaceFile(file)
  if (!current.ok || current.truncated || current.content !== read.content) return false
  const write = await writeDesignWorkspaceFile({ ...file, content: edit.content, expectedMtimeMs: current.mtimeMs })
  if (!write.ok) throw new Error(write.message)
  return true
}
