import { z } from 'zod'
import {
  KUN_HUB_SOURCE_ID,
  type MarketHubRelease,
  type MarketMcpInstallPlan,
  type MarketSourceInfo
} from '../../../shared/market/market-types'
import { KUN_ACCOUNT_ISSUER } from '../../kun-account/config'
import type { MarketSourceCatalog } from './market-source'

export const KUN_HUB_SOURCE: MarketSourceInfo = {
  id: KUN_HUB_SOURCE_ID,
  label: { zh: 'Kun Hub', en: 'Kun Hub' },
  homepage: 'https://www.kun-agent.com/hub'
}

export const KUN_HUB_API_ROOT = '/api/hub/v1'
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const NPM_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const PYPI_PACKAGE = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i
const PYPI_VERSION = /^(?:\d+!)?\d+(?:\.\d+)*(?:(?:a|b|rc|\.post|\.dev)\d+)*(?:\+[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const httpsUrl = z.string().max(4096).refine((value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
  } catch {
    return false
  }
})

const manifestSchema = z.discriminatedUnion('transport', [
  z.object({
    transport: z.literal('remote'),
    url: httpsUrl,
    headerNames: z.array(z.string().max(128).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)).max(64)
  }),
  z.object({
    transport: z.literal('stdio'),
    registry: z.enum(['npm', 'pypi']),
    packageName: z.string().max(214),
    packageVersion: z.string().max(128),
    args: z.array(z.string().max(1024).refine((arg) =>
      !arg.includes('\0') && !/[\r\n]/.test(arg), 'Arguments cannot contain NUL or line breaks')).max(64),
    envNames: z.array(z.string().max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(64)
  })
])

const publishedReleaseSchema = z.object({
  itemId: z.string().uuid(),
  versionId: z.string().uuid(),
  kind: z.enum(['mcp', 'skill']),
  title: z.string().min(1),
  description: z.string(),
  version: z.string().min(1),
  tags: z.array(z.string()),
  author: z.string(),
  sourceUrl: httpsUrl.nullish(),
  status: z.literal('approved'),
  listed: z.literal(true),
  skill: z.object({ name: z.string().max(64).regex(SKILL_NAME), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).nullish(),
  mcp: manifestSchema.nullish()
})
const catalogSchema = z.object({ items: z.array(publishedReleaseSchema) })

export function hubReleasePath(release: MarketHubRelease, endpoint: 'download' | 'install-plan'): string {
  return `${KUN_HUB_API_ROOT}/items/${release.itemId}/versions/${release.versionId}/${endpoint}`
}

export function parseHubMcpPlan(input: unknown, id: string): MarketMcpInstallPlan {
  const manifest = manifestSchema.parse(input)
  if (manifest.transport === 'remote') {
    return {
      transport: 'remote',
      id,
      url: manifest.url,
      requiredHeaderNames: manifest.headerNames,
      requiredEnvKeys: [],
      optionalEnvKeys: []
    }
  }

  const { registry, packageName, packageVersion } = manifest
  const npm = registry === 'npm'
  if (!(npm ? NPM_PACKAGE : PYPI_PACKAGE).test(packageName) ||
      !(npm ? NPM_VERSION : PYPI_VERSION).test(packageVersion)) {
    throw new Error('Kun Hub requires an exact package name and version.')
  }
  const packageSpec = `${packageName}@${packageVersion}`
  return {
    transport: 'stdio',
    id,
    command: npm ? 'npx' : 'uvx',
    args: [...(npm ? ['--yes', '--'] : ['--']), packageSpec, ...manifest.args],
    requiredEnvKeys: manifest.envNames,
    optionalEnvKeys: [],
    pinned: { packageName, version: packageVersion }
  }
}

/** Projects the reviewed Hub snapshot onto the marketplace contract. */
export function parseHubCatalog(input: unknown): MarketSourceCatalog {
  const { items } = catalogSchema.parse(input)
  const catalog: MarketSourceCatalog = { skills: [], mcpServers: [], skillTags: [], mcpCategories: [] }
  const skillTags = new Set<string>()
  const mcpCategories = new Set<string>()
  for (const item of items) {
    const release = { itemId: item.itemId, versionId: item.versionId }
    const base = {
      sourceId: KUN_HUB_SOURCE_ID,
      name: { en: item.title },
      description: { en: item.description },
      version: item.version,
      origin: { author: item.author, ...(item.sourceUrl ? { url: item.sourceUrl } : {}) },
      release
    }
    if (item.kind === 'skill' && item.skill) {
      catalog.skills.push({
        ...base,
        id: item.skill.name,
        downloadUrl: new URL(hubReleasePath(release, 'download'), KUN_ACCOUNT_ISSUER).href,
        sha256: item.skill.sha256,
        tags: item.tags
      })
      item.tags.forEach((tag) => skillTags.add(tag))
    } else if (item.kind === 'mcp' && item.mcp) {
      const plan = parseHubMcpPlan(item.mcp, `kun-hub-${item.itemId}`)
      catalog.mcpServers.push({ ...base, ...plan, category: item.tags[0] })
      if (item.tags[0]) mcpCategories.add(item.tags[0])
    } else {
      throw new Error('Kun Hub returned an incomplete release.')
    }
  }
  catalog.skillTags = [...skillTags].map((id) => ({ id, name: { en: id } }))
  catalog.mcpCategories = [...mcpCategories].map((id) => ({ id, name: { en: id } }))
  return catalog
}
