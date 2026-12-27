import { create } from 'zustand'

export type ProjectPage = 'search' | 'assets' | 'versions' | 'publish' | 'book' | 'history'
export const useProjectRequest = create<{ root: string; page: ProjectPage } | null>(() => null)
export function openProject(root: string, page: ProjectPage = 'search'): void {
  if (root) useProjectRequest.setState({ root, page }, true)
}
export function closeProject(): void {
  useProjectRequest.setState(null, true)
}
