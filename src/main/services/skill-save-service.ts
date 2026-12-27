import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expandHomePath, normalizeSkillFolderName } from './workspace-paths'
import { wrapSkillRootWriteError } from './skill-root-access'

export type SaveGuiSkillPackageInput = {
  rootPath: string
  skillName: string
  content: string
  manifestContent?: string
  createOnly?: boolean
}

export async function saveGuiSkillPackage(input: SaveGuiSkillPackageInput): Promise<{ path: string }> {
  const rootPath = expandHomePath(input.rootPath)
  if (!rootPath) throw new Error('Skill directory is required.')
  const skillName = normalizeSkillFolderName(input.skillName)
  const skillDir = join(rootPath, skillName)
  const entryPath = join(skillDir, 'SKILL.md')
  try {
    if (input.createOnly) {
      await mkdir(rootPath, { recursive: true })
      await mkdir(skillDir)
      await writeFile(entryPath, input.content, { encoding: 'utf8', flag: 'wx' })
      return { path: entryPath }
    }
    await mkdir(skillDir, { recursive: true })
    if (input.manifestContent?.trim()) {
      await writeFile(join(skillDir, 'skill.json'), input.manifestContent, 'utf8')
    }
    await writeFile(entryPath, input.content, 'utf8')
    return { path: entryPath }
  } catch (error) {
    throw wrapSkillRootWriteError(rootPath, error)
  }
}
