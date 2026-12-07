import {
  GUI_PLAN_RELATIVE_DIR,
  GUI_PLAN_LEGACY_RELATIVE_DIR,
  GUI_PLAN_ACCEPTED_RELATIVE_DIRS,
  GUI_PLAN_CREATE_PLAN_TOOL_NAME,
  buildGuiPlanId,
  guiPlanWorkspaceMatches,
  isGuiPlanCurrentRelativePath,
  isGuiPlanRelativePath,
  validateCreatePlanToolInput,
  type CreatePlanToolInput,
  type CreatePlanToolOutput,
  type GuiPlanOperation
} from '../../kun/src/shared/gui-plan'

export {
  GUI_PLAN_RELATIVE_DIR,
  GUI_PLAN_LEGACY_RELATIVE_DIR,
  GUI_PLAN_ACCEPTED_RELATIVE_DIRS,
  GUI_PLAN_CREATE_PLAN_TOOL_NAME,
  buildGuiPlanId,
  guiPlanWorkspaceMatches,
  isGuiPlanCurrentRelativePath,
  isGuiPlanRelativePath,
  validateCreatePlanToolInput,
  type CreatePlanToolInput,
  type CreatePlanToolOutput,
  type GuiPlanOperation
}

const MAX_FEATURE_NAME_LENGTH = 96
const ILLEGAL_FILENAME_CHARS = /[<>:"|?*\\/]+/g
const SEPARATOR_CHARS = /[\s_]+/g
const MULTIPLE_DASHES = /-+/g

function trimPlanName(value: string): string {
  return value
    .replace(MULTIPLE_DASHES, '-')
    .replace(/^[.\-\s]+/, '')
    .replace(/[.\-\s]+$/, '')
}

function normalizeRelativePathForCompare(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+/g, '/').replace(/^\.\//, '').toLowerCase()
}

export function planFeatureNameFromRequest(request: string): string {
  const normalized = request
    .normalize('NFKC')
    .toLowerCase()
    .split('')
    .map((char) => (char.charCodeAt(0) < 32 ? ' ' : char))
    .join('')
    .replace(ILLEGAL_FILENAME_CHARS, ' ')
    .replace(SEPARATOR_CHARS, '-')
  const compact = trimPlanName(normalized)
  const safe = compact || 'plan'
  return safe.slice(0, MAX_FEATURE_NAME_LENGTH).replace(/[.\-\s]+$/, '') || 'plan'
}

export function buildPlanRelativePath(featureName: string, suffix?: number): string {
  const safeFeatureName = planFeatureNameFromRequest(featureName)
  const safeSuffix = typeof suffix === 'number' && suffix > 1 ? `-${Math.floor(suffix)}` : ''
  return `${GUI_PLAN_RELATIVE_DIR}/${safeFeatureName}${safeSuffix}.md`
}

export function nextAvailablePlanRelativePath(
  featureName: string,
  existingRelativePaths: Iterable<string>,
  maxAttempts = 50
): string {
  const existing = new Set([...existingRelativePaths].map(normalizeRelativePathForCompare))
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const candidate = buildPlanRelativePath(featureName, attempt)
    if (!existing.has(normalizeRelativePathForCompare(candidate))) return candidate
  }
  return buildPlanRelativePath(`${featureName}-${Date.now()}`)
}

export function planDisplayNameFromRelativePath(relativePath: string): string {
  const normalized = normalizeRelativePathForCompare(relativePath)
  const fileName = normalized.split('/').pop() ?? ''
  return fileName.replace(/\.md$/i, '') || 'plan'
}

