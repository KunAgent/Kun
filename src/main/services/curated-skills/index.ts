import { randomBytes } from 'node:crypto'
import { chmod, mkdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { expandHomePath, normalizeSkillFolderName } from '../workspace-paths'
import { wrapSkillRootWriteError } from '../skill-root-access'
import {
  EGO_BROWSER_CURATED_SKILL_PACKAGE,
  type CuratedSkillPackage
} from './ego-browser-skill-package'
import { SUPABASE_CURATED_SKILL_PACKAGE } from './supabase-skill-package'
import { TRIPO_STUDIO_CURATED_SKILL_PACKAGE } from './tripo-studio-skill-package'

const STAGING_DIR = '.kun-curated-staging'

const CURATED_SKILL_PACKAGES = new Map<string, CuratedSkillPackage>([
  [EGO_BROWSER_CURATED_SKILL_PACKAGE.id, EGO_BROWSER_CURATED_SKILL_PACKAGE],
  [SUPABASE_CURATED_SKILL_PACKAGE.id, SUPABASE_CURATED_SKILL_PACKAGE],
  [TRIPO_STUDIO_CURATED_SKILL_PACKAGE.id, TRIPO_STUDIO_CURATED_SKILL_PACKAGE]
])

export function getCuratedSkillPackage(skillId: string): CuratedSkillPackage | undefined {
  return CURATED_SKILL_PACKAGES.get(skillId.trim().toLowerCase())
}

export function listCuratedSkillPackageIds(): string[] {
  return [...CURATED_SKILL_PACKAGES.keys()]
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

function assertSafePackageRelativePath(skillDir: string, relativePath: string): string {
  const normalized = relativePath.trim()
  if (
    !normalized ||
    normalized.includes('\\') ||
    normalized.includes('\0') ||
    isAbsolute(normalized) ||
    normalized.startsWith('/') ||
    normalized.split('/').includes('..')
  ) {
    throw new Error(`Invalid curated skill file path: ${relativePath}`)
  }
  const target = resolve(skillDir, ...normalized.split('/'))
  const rel = relative(skillDir, target)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Curated skill file path escapes package directory: ${relativePath}`)
  }
  return target
}

export async function installCuratedSkillPackage(input: {
  rootPath: string
  skillId: string
}): Promise<{ path: string; version: string; rootExistedBefore: boolean }> {
  const pkg = getCuratedSkillPackage(input.skillId)
  if (!pkg) {
    throw new Error(`Unknown curated skill package: ${input.skillId}`)
  }
  const rootPath = expandHomePath(input.rootPath)
  if (!rootPath) throw new Error('Skill directory is required.')

  const rootExistedBefore = await exists(rootPath)
  const folderName = normalizeSkillFolderName(pkg.id)
  const targetDir = join(rootPath, folderName)
  const stagingRoot = join(rootPath, STAGING_DIR)
  const stagingDir = join(stagingRoot, `${folderName}-${randomBytes(4).toString('hex')}`)
  const backupDir = `${stagingDir}.previous`
  const replacing = await exists(targetDir)

  try {
    await mkdir(stagingDir, { recursive: true })
    await writeFile(join(stagingDir, 'skill.json'), pkg.manifestContent, 'utf8')
    await writeFile(join(stagingDir, 'SKILL.md'), pkg.entryContent, 'utf8')
    for (const file of pkg.files) {
      const destination = assertSafePackageRelativePath(stagingDir, file.relativePath)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, file.content, 'utf8')
      if (file.executable && process.platform !== 'win32') {
        await chmod(destination, 0o755)
      }
    }
    if (replacing) await rename(targetDir, backupDir)
    try {
      await rename(stagingDir, targetDir)
    } catch (error) {
      if (replacing) await rename(backupDir, targetDir).catch(() => undefined)
      throw error
    }
    if (replacing) await rm(backupDir, { recursive: true, force: true })
    return {
      path: join(targetDir, 'SKILL.md'),
      version: pkg.version,
      rootExistedBefore
    }
  } catch (error) {
    throw wrapSkillRootWriteError(rootPath, error)
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    await rmdir(stagingRoot).catch(() => undefined)
  }
}
