import { randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, statfs } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import {
  scheduleFor, type WorkspaceCleanupPreview, type WorkspaceDetail, type WorkspaceIssue, type WorkspaceProtection, type WorkspaceReason, type WorkspaceRules
} from '../../../shared/workspace-cleanup'
import { pathBytes } from './disk-usage'
import { inspectAgentOutputs } from './agent-outputs'

const workspaceId = /^tws_[a-z0-9]{8,32}$/
const candidate = z.object({
  workspaceId: z.string().regex(workspaceId), ownerThreadId: z.string().min(1), unitId: z.string().optional(),
  title: z.string(), path: z.string().refine(isAbsolute), updatedAt: z.string().datetime(), branch: z.string().optional(),
  repositoryRoot: z.string().refine(isAbsolute).optional(), pinned: z.boolean().optional(), mergedBranch: z.boolean().optional(),
  worker: z.boolean(), hasCopies: z.boolean(), kind: z.enum(['merged', 'unchanged'])
})
type Candidate = z.infer<typeof candidate>
const listing = z.object({
  candidates: z.array(candidate), residueOnly: z.array(candidate).default([]),
  blocked: z.array(candidate.extend({ reason: z.enum(['protected', 'active', 'retained', 'unverified']) })).default([])
})
const version = z.string().regex(/^[a-f0-9]{64}$/)
const inspection = z.object({
  preview: candidate.extend({ version }).nullable(), unavailable: z.boolean().optional(),
  residue: z.array(z.object({ name: z.string().regex(/^[a-zA-Z0-9_.-]+$/).refine(name => !['.', '..'].includes(name)),
    kind: z.enum(['build', 'buildLog', 'dependencies', 'registration', 'temporary', 'cache']), bytes: z.number().nonnegative(),
    newest: z.number().finite(), shared: z.literal(true).optional(), version: version.optional() })).default([])
})

export type WorkspaceCleanupHost = {
  outputTemp?: string
  /** Pin every request in one pass to the same local runtime. Never replay a POST. */
  connect: () => Promise<(path: string, body?: { version: string; deleteMergedBranch?: true }) => Promise<unknown>>
  protection: () => Promise<WorkspaceProtection | null>
  freeBytes?: (path: string) => Promise<number | undefined>
}
export type WorkspaceAction = { key: string; version: string }
export type WorkspacePass = {
  mode: 'manual' | 'scheduled' | 'pressure'
  selected?: Map<string, string>
  canReclaim: () => boolean
  afterPressureCheck?: (free: number | undefined) => void
  deleteMergedBranches?: boolean
  issue: (reason: WorkspaceIssue, workspaceId?: string) => void
  onReclaimed: (bytes: number, quarantine: boolean, branchDeleted?: boolean) => void
}

export async function freeWorkspaceBytes(path: string): Promise<number | undefined> {
  const fs = await statfs(path).catch(() => undefined)
  if (!fs || !(fs.bsize > 0)) return undefined
  const free = fs.bavail * fs.bsize
  return Number.isFinite(free) && free >= 0 ? free : undefined
}

function matches(item: Candidate, rules: WorkspaceRules, now: number) {
  // The runtime requires an archived owner for non-worker tasks and a closed owner for workers.
  return rules.selected.filter(rule => {
    if (rule === 'archived') return !item.worker
    if (rule === 'inactive') return Date.parse(item.updatedAt) <= now - rules.idleDays * 86_400_000
    return rule === item.kind
  })
}

function contains(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

async function protectedByDesktop(item: Candidate, snapshot: WorkspaceProtection | null): Promise<boolean> {
  if (!snapshot || snapshot.workspaceIds.includes(item.workspaceId) || snapshot.threadIds.includes(item.ownerThreadId) ||
      (item.unitId && snapshot.threadIds.includes(item.unitId))) return true
  for (const path of snapshot.paths) {
    if (!isAbsolute(path) || contains(item.path, path)) return true
    // An unsaved file need not exist yet. Resolve its nearest existing ancestor too.
    let parent = path
    for (;;) {
      try {
        if (contains(item.path, await realpath(parent))) return true
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(parent) === parent) return true
        parent = dirname(parent)
      }
    }
  }
  return false
}

/** Inventory is not authority. Unknown directories never receive a selection key. */
async function orphans(base: string, known: Set<string>, details: WorkspaceDetail[]) {
  for (const project of await readdir(base, { withFileTypes: true })) {
    if (!project.isDirectory() || !/-[a-f0-9]{8}$/.test(project.name)) continue
    const root = join(base, project.name)
    if (await realpath(root).catch(() => null) !== root) continue
    for (const dir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const path = join(root, dir.name)
      if (!dir.isDirectory() || !workspaceId.test(dir.name) || known.has(path) || await realpath(path).catch(() => null) !== path) continue
      const stat = await lstat(path).catch(() => null)
      if (!stat?.isDirectory()) continue
      details.push({ workspaceId: dir.name, path, title: project.name, bytes: await pathBytes(path),
        updatedAt: stat.mtime.toISOString(), verdict: 'review', reason: 'orphan' })
    }
  }
}

/** Preview and execution use the same checks. A manual run additionally needs the exact
 * runtime revision behind each reviewed action; newly eligible items are never substituted. */
export async function inspectWorkspaces(root: string, host: WorkspaceCleanupHost, rules: WorkspaceRules, now: number,
  sweep?: WorkspacePass, actions?: Map<string, WorkspaceAction>, initialFree?: number): Promise<WorkspaceCleanupPreview> {
  const free = host.freeBytes ?? freeWorkspaceBytes
  const freeBytes = initialFree ?? await free(root)
  const details: WorkspaceDetail[] = []
  const result: WorkspaceCleanupPreview = { items: [], skipped: 0, freeBytes, details }
  const policy = scheduleFor(rules)
  const cutoff = now - policy.retentionDays * 86_400_000
  const low = (n?: number) => n !== undefined && n >= 0 && n < policy.lowGiB * 1024 ** 3
  const pressure = sweep?.mode === 'pressure'
  if (sweep && ((pressure && !low(freeBytes)) || !sweep.canReclaim())) return result
  await inspectAgentOutputs(root, host, cutoff, now, details, actions, sweep)
  if (sweep?.selected && [...sweep.selected.keys()].every(key => key.startsWith('temp:'))) return result
  const base = await realpath(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!base) return result
  const request = await host.connect()
  const { candidates, blocked, residueOnly } = listing.parse(await request('/v1/storage/workspaces'))
  const only = new Set(residueOnly.map(item => item.workspaceId))
  const excluded = new Map(blocked.map(item => [item.workspaceId, item.reason]))
  const entries = [...candidates, ...residueOnly, ...blocked].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
  const selected = sweep?.selected
  const ids = selected && new Set(Array.from(selected.keys(), key => key.split(':')[0]))
  const seen = new Set<string>()
  const snapshot = entries.length ? await host.protection() : null
  if (entries.length && !snapshot) {
    result.unavailable = true
    sweep?.issue('unavailable')
    if (sweep) return result
  }
  const projects = new Map<string, { path: string; count: number; bytes: number }>()
  let completed = 0
  for (const entry of entries) {
    if (sweep && !sweep.canReclaim()) break
    const { workspaceId: id, path, branch, title, updatedAt } = entry
    if (seen.has(id) || (ids && !ids.has(id))) continue
    seen.add(id)
    const reasons = matches(entry, rules, now)
    const blockedBy = excluded.get(id)
    if (sweep && (blockedBy || !reasons.length || (only.has(id) && !selected && !policy.caches))) continue
    const allocated = basename(path) === id && dirname(dirname(path)) === base
    const resolved = allocated ? await realpath(path).catch(() => null) : null
    const missing = allocated && !resolved && await lstat(path).then(() => false, error => error.code === 'ENOENT')
    const bytes = !sweep && resolved === path ? await pathBytes(path) : 0
    if (!sweep && resolved === path) {
      const project = entry.repositoryRoot ?? dirname(path)
      const group = projects.get(project) ?? { path: project, count: 0, bytes: 0 }
      group.count++
      group.bytes += bytes
      projects.set(project, group)
    }
    const info = { workspaceId: id, path, title, branch, updatedAt, bytes, pinned: entry.pinned, mergedBranch: entry.mergedBranch }
    const skip = (reason: WorkspaceReason, review = false) => {
      result.skipped++
      if (!sweep) details.push({ ...info, verdict: review ? 'review' : 'keep', reason })
    }
    if (resolved !== path && !missing) { skip('unverified'); continue }
    if (blockedBy) { skip(blockedBy, blockedBy === 'unverified'); continue }
    if (!reasons.length) { skip('excluded'); continue }
    if (Date.parse(updatedAt) > cutoff) { skip('retained'); continue }
    if (entry.hasCopies) { skip('copies'); continue }
    if (await protectedByDesktop(entry, snapshot)) {
      if (selected) sweep?.issue('active', id)
      skip('active'); continue
    }
    const url = `/v1/storage/workspaces/${id}`
    const { preview, residue, unavailable } = inspection.parse(await request(`${url}/preview`))
    if (unavailable) {
      result.unavailable = true
      sweep?.issue('unavailable', id)
      skip('unverified')
      continue
    }
    const apply = async (detail: WorkspaceDetail, token: string, name?: string) => {
      const key = `${id}:${name ?? ''}`
      if (!sweep) {
        const actionId = randomUUID()
        actions?.set(actionId, { key, version: token })
        details.push({ ...detail, actionId })
        return true
      }
      if (selected ? selected.get(key) !== token : detail.verdict !== 'safe') return false
      if (pressure && !low(await free(missing ? base : path))) return false
      const current = await host.protection()
      if (!current || await protectedByDesktop(entry, current) || !sweep.canReclaim()) {
        sweep.issue(current ? 'active' : 'unavailable', id)
        return false
      }
      const remove = sweep.mode === 'manual' && selected && sweep.deleteMergedBranches && !name &&
        entry.mergedBranch && preview?.mergedBranch && preview.branch === entry.branch
      const response = await request(`${url}/${name ? 'quarantine' : 'reclaim'}`, {
        version: token, ...(remove ? { deleteMergedBranch: true } : {})
      })
      const ack = z.object({ workspaceId: z.literal(id), [name ? 'quarantined' : 'reclaimed']: z.literal(true) })
      if (!ack.safeParse(response).success) { sweep.issue('changed', id); return false }
      const deleted = !!remove && z.object({ branchKept: z.literal(false) }).safeParse(response).success
      if (remove && !deleted) sweep.issue('branchKept', id)
      sweep.onReclaimed(detail.bytes, !!name, deleted)
      completed++
      return true
    }
    if (preview && !only.has(id) && !missing && preview.workspaceId === id && preview.path === path && !preview.hasCopies &&
        preview.ownerThreadId === entry.ownerThreadId && preview.unitId === entry.unitId && preview.updatedAt === updatedAt &&
        preview.worker === entry.worker && preview.kind === entry.kind) {
      const size = sweep ? await pathBytes(path) : bytes
      if (await apply({ ...info, bytes: size, verdict: 'safe', reason: entry.kind }, preview.version)) {
        result.items.push({ workspaceId: id, path, title, bytes: size, matches: reasons })
      } else skip('changed')
    } else {
      skip(missing ? 'missing' : 'changed', missing)
      for (const part of residue) {
        if (missing !== (part.kind === 'registration')) continue
        if (part.shared || !part.version) {
          if (!sweep) details.push({ ...info, pinned: undefined, path: join(path, part.name), bytes: part.bytes,
            reason: 'shared', verdict: 'review' })
          continue
        }
        if (part.newest > cutoff) continue
        const auto = part.kind === 'registration' ? policy.registrations : policy.caches && ['cache', 'temporary'].includes(part.kind)
        await apply({ ...info, pinned: undefined, path: missing ? path : join(path, part.name), bytes: part.bytes,
          reason: part.kind, verdict: auto ? 'safe' : 'review' }, part.version, part.name)
        if (sweep && !selected && completed >= 5) break
      }
    }
    if (sweep && !selected && completed >= 5) { sweep.issue('limit'); break }
    if (sweep && pressure && completed) {
      const available = await free(base)
      sweep.afterPressureCheck?.(available)
      if (!low(available)) break
    }
  }
  if (!sweep && actions) {
    await orphans(base, new Set(entries.map(item => item.path)), details)
    result.projects = [...projects.values()].sort((a, b) => b.bytes - a.bytes)
  }
  return result
}
