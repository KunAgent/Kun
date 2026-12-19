import { importSkillsFromGitHub } from '../../shared/github-skill-import'
import { saveGuiSkillPackage } from './skill-save-service'
import {
  formatSkillRootWriteError,
  isSkillRootPermissionError,
  isSkillRootWritable
} from './skill-root-access'
import { expandHomePath } from './workspace-paths'
import type { SkillGithubImportResult } from '../../shared/kun-gui-api'

export async function importGithubSkillsToRoot(input: {
  rootPath: string
  url: string
}): Promise<SkillGithubImportResult> {
  const expandedRoot = expandHomePath(input.rootPath)
  try {
    if (!expandedRoot) {
      return { ok: false, message: 'Skill directory is required.' }
    }
    if (!(await isSkillRootWritable(expandedRoot))) {
      return {
        ok: false,
        code: 'permission-denied',
        message: formatSkillRootWriteError(expandedRoot)
      }
    }
    const imported = await importSkillsFromGitHub(input.url)
    const paths: string[] = []
    for (const skill of imported) {
      const saved = await saveGuiSkillPackage({
        rootPath: expandedRoot,
        skillName: skill.dirName,
        content: skill.entryContent,
        manifestContent: `${JSON.stringify(skill.manifest, null, 2)}\n`
      })
      paths.push(saved.path)
    }
    return {
      ok: true,
      count: imported.length,
      names: imported.map((skill) => skill.manifest.name),
      paths
    }
  } catch (error) {
    if (isSkillRootPermissionError(error)) {
      return {
        ok: false,
        code: 'permission-denied',
        message: formatSkillRootWriteError(expandedRoot || input.rootPath, error)
      }
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
