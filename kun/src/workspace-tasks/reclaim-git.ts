import { lstat, readlink, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  demand, git, inspectReclaimCheckout, isOid, line, nul,
  type ReclaimCheckout, type ReclaimGitRecord, type ReclaimGitRootOptions
} from './reclaim-git-identity.js'
import {
  digest, differences, equalsEntry, hashValues, ordered, physicalEntry, readMap, treeDigest,
  trustedLeaf, validateName, walkCheckout, type Entry, type FileMap
} from './reclaim-git-tree.js'
import { assertWorkspaceWriteFence, withWorkspaceWriteCommit, workspaceWriteMutexContext } from './workspace-git.js'

export { captureReclaimGitIdentity, expectedReclaimWorktreePath, type ReclaimGitIdentity } from './reclaim-git-identity.js'

type DeliveryMode = 'apply-patch' | 'merge-branch'
type Mode = 'reclaim' | 'discard'
export type ReclaimGitOptions = ReclaimGitRootOptions & { mode: Mode; deleteMergedBranch?: boolean }
export type ReclaimGitEvaluation = {
  classification: 'safe' | 'attention' | 'in-use'
  reason: string
  fingerprint: string
  branchTip?: string
  absent?: boolean
  branchKept?: boolean
  estimatedBytes?: number
  uncommittedFiles?: number
  unpushedCommits?: number
}

type Proof = Record<string, unknown>
type State = { checkout: ReclaimCheckout; index: FileMap; head: FileMap; staged: string[]; inventory: string }
type Plan = { evaluation: ReclaimGitEvaluation; state?: State; targetRef?: string; snapshot?: boolean }

function signalFor(options: ReclaimGitRootOptions) {
  return options.signal ?? workspaceWriteMutexContext.getStore()?.signal
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

async function refTip(repo: string, ref: string, signal?: AbortSignal): Promise<string | undefined> {
  const { bytes, text } = await git(repo, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)', '--', ref], { signal })
  demand(Buffer.from(text).equals(bytes), 'unsupported Git ref encoding')
  const matches = text.split('\n').map((row) => row.split('\t')).filter(([name]) => name === ref)
  if (!matches.length) return undefined
  const [, oid, symbolic] = matches[0]!
  demand(matches.length === 1 && symbolic === '' && isOid(oid), 'invalid or symbolic ref revision')
  return oid
}

async function ancestor(repo: string, from: string, to: string, signal?: AbortSignal): Promise<boolean> {
  demand(isOid(from) && isOid(to), 'invalid ancestry revisions')
  return (await git(repo, ['merge-base', '--is-ancestor', from, to], { signal, allow: [1] })).code === 0
}

function addParents(paths: Set<string>, name: string) {
  for (let slash = name.lastIndexOf('/'); slash > 0; slash = name.lastIndexOf('/', slash - 1)) paths.add(name.slice(0, slash))
}

async function sharedLink(repo: string, name: string, path: string): Promise<string> {
  const source = await trustedLeaf(repo, name)
  demand(source && (await lstat(source)).isDirectory() && await realpath(source) === source, 'unverified initialization link source')
  const target = await readlink(path)
  demand(isAbsolute(target) && target === source, 'initialization link changed')
  return target
}

/** Capture copy fingerprints immediately after host initialization, before a worker or setup command runs. */
export async function captureReclaimGitEnvironment(record: ReclaimGitRecord, options: ReclaimGitRootOptions): Promise<Record<string, string>> {
  const signal = signalFor(options)
  const checkout = await inspectReclaimCheckout(record, { ...options, signal })
  demand(checkout.kind === 'present', 'worktree absent during initialization')
  const copies = new Set(record.environmentFill?.copied ?? [])
  for (const name of copies) validateName(name)
  const entries = new Map<string, string>()
  if (copies.size) await walkCheckout(record.path, async (name, path, kind) => {
    if (![...copies].some((copy) => name === copy || name.startsWith(`${copy}/`))) return
    const value = kind === 'dir' ? [kind] : [kind, await physicalEntry(path, checkout.head.length, signal)]
    entries.set(name, hashValues(value))
  }, signal)
  for (const name of copies) demand(entries.has(name), 'recorded initialization copy not found')
  return Object.fromEntries(ordered(entries))
}

async function checkoutState(record: ReclaimGitRecord, checkout: ReclaimCheckout, signal?: AbortSignal): Promise<State> {
  const { path, repositoryRoot } = checkout.identity
  const index = await readMap(path, signal)
  const head = await readMap(path, signal, checkout.head)
  // Native removal runs Git's cleanliness check. Do not allow it to invoke
  // a repository filter, even when the tracked bytes currently match exactly.
  if (index.size) {
    const attrs = nul((await git(path, ['check-attr', '-z', '--stdin', 'filter'], {
      signal, input: Buffer.from([...index.keys()].join('\0') + '\0')
    })).bytes)
    demand(attrs.length === index.size * 3 && attrs.every((value, i) => i % 3 !== 2 || value === 'unspecified' || value === 'unset'), 'worktree has a tracked clean/process filter')
  }
  // Do not run status/diff-files: they may run a repository clean filter.
  // Index stages and raw disk bytes below independently detect dirty tracked files.
  const untracked = nul((await git(path, ['ls-files', '-z', '--others', '--exclude-standard'], { signal })).bytes)
  demand(!untracked.length, 'worktree contains untracked files')
  const directories = new Set<string>()
  const shares = new Set(record.environmentFill?.shared ?? [])
  const copies = new Set(record.environmentFill?.copied ?? [])
  for (const name of [...shares, ...copies, ...index.keys()]) { validateName(name); addParents(directories, name) }
  const found = new Set<string>()
  const inventory = new Map<string, unknown>()
  await walkCheckout(path, async (name, abs, kind) => {
    const expected = index.get(name)
    if (expected) {
      demand(kind !== 'dir' && equalsEntry(expected, await physicalEntry(abs, checkout.head.length, signal)), 'worktree content or mode differs from index')
      found.add(name)
      return
    }
    if (shares.has(name) && kind === 'link') {
      inventory.set(name, await sharedLink(repositoryRoot, name, abs))
      return
    }
    if ([...copies].some((copy) => name === copy || name.startsWith(`${copy}/`))) {
      const value = hashValues(kind === 'dir' ? [kind] : [kind, await physicalEntry(abs, checkout.head.length, signal)])
      demand(Object.hasOwn(record.reclaimGitEnvironment ?? {}, name) && record.reclaimGitEnvironment?.[name] === value, 'initialization copy is new, changed or unverifiable')
      inventory.set(name, value)
      return
    }
    demand(kind === 'dir' && directories.has(name), 'worktree contains untracked, ignored or nested repository data')
  }, signal)
  demand(found.size === index.size, 'indexed file missing from worktree')
  for (const name of Object.keys(record.reclaimGitEnvironment ?? {})) demand(inventory.has(name), 'initialization copy was removed or replaced')
  return { checkout, index, head, staged: differences(index, head), inventory: hashValues(ordered(inventory)) }
}

async function compareTarget(repo: string, index: FileMap, names: string[], oidLength: number, signal?: AbortSignal) {
  const targetIndex = await readMap(repo, signal)
  const output: Array<[string, Entry | null]> = []
  for (const name of names) {
    const expected = index.get(name)
    const abs = await trustedLeaf(repo, name)
    demand(equalsEntry(expected, targetIndex.get(name)), 'delivered paths differ in target index')
    demand(expected ? abs && equalsEntry(expected, await physicalEntry(abs, oidLength, signal)) : !abs, 'delivered paths differ on disk in the target')
    output.push([name, expected ?? null])
  }
  return hashValues(output)
}

async function patchProof(record: ReclaimGitRecord, state: State, signal?: AbortSignal, snapshotParent?: string, collecting = false) {
  const delivery = record.delivery
  const { path, repositoryRoot, baseRevision, branch } = state.checkout.identity
  demand(delivery?.mode === 'apply-patch' && delivery.baseRevision === baseRevision, 'missing applied patch receipt or baseline')
  const base = await readMap(path, signal, baseRevision)
  const changed = differences(base, state.index)
  const targetHead = await line(repositoryRoot, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)
  demand(collecting ? targetHead === baseRevision : await ancestor(repositoryRoot, baseRevision, targetHead, signal), 'target does not match the applied baseline')
  const sourceBranch = await git(repositoryRoot, ['symbolic-ref', '--quiet', 'HEAD'], { signal, allow: [1] })
  demand(sourceBranch.code === 0, 'patch target checkout is detached')
  const targetRef = sourceBranch.text.trim()
  demand(targetRef.startsWith('refs/heads/') && targetRef !== `refs/heads/${branch}` && await refTip(repositoryRoot, targetRef, signal) === targetHead, 'invalid or changed patch target ref')
  demand(await ancestor(repositoryRoot, snapshotParent ?? state.checkout.head, targetHead, signal), 'patch does not retain unique task commits')
  const patch = (await git(path, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', baseRevision, '--'], { signal })).bytes
  demand(digest(patch) === delivery.patchDigest, 'current index does not match the actual applied patch')
  const target = await compareTarget(repositoryRoot, state.index, changed, baseRevision.length, signal)
  demand(await line(repositoryRoot, ['symbolic-ref', 'HEAD'], signal) === targetRef && await refTip(repositoryRoot, targetRef, signal) === targetHead, 'patch target changed during verification')
  const proof: Proof = { version: 1, workspaceId: record.workspaceId, kind: 'apply-patch', baseRevision, tree: treeDigest(state.index), patchDigest: delivery.patchDigest, targetRef, target }
  return { proof, targetRef, targetHead }
}

async function mergeProof(record: ReclaimGitRecord, state: State, signal?: AbortSignal) {
  const delivery = record.delivery
  const { repositoryRoot } = state.checkout.identity
  demand(delivery?.mode === 'merge-branch' && isOid(delivery.baseRevision) && delivery.headRevision === state.checkout.head && !state.staged.length,
    'missing merged tip or worktree has changed since merge')
  const targetRef = delivery.targetRef
  demand(targetRef.startsWith('refs/heads/') && targetRef !== state.checkout.ref &&
    await line(repositoryRoot, ['check-ref-format', '--normalize', targetRef], signal) === targetRef, 'invalid merge target')
  const targetHead = await refTip(repositoryRoot, targetRef, signal)
  demand(targetHead && await ancestor(repositoryRoot, delivery.baseRevision, state.checkout.head, signal) &&
    await ancestor(repositoryRoot, state.checkout.head, targetHead, signal), 'task tip is not contained in the verified merge target')
  const proof: Proof = { version: 1, workspaceId: record.workspaceId, kind: 'merge-branch', baseRevision: delivery.baseRevision, headRevision: delivery.headRevision, targetRef, tree: treeDigest(state.index) }
  return { proof, targetRef, targetHead }
}

export async function collectDeliveryEvidence(record: ReclaimGitRecord, mode: DeliveryMode, options: ReclaimGitRootOptions): Promise<Proof | undefined> {
  const signal = signalFor(options)
  try {
    const checkout = await inspectReclaimCheckout(record, { ...options, signal })
    if (checkout.kind !== 'present') return
    demand(record.state === 'integrated' && record.delivery?.mode === mode, 'missing verified integration receipt')
    const state = await checkoutState(record, checkout, signal)
    const result = mode === 'apply-patch' ? await patchProof(record, state, signal, undefined, true) : await mergeProof(record, state, signal)
    await assertSameCheckout(record, checkout, { ...options, signal })
    return result.proof
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

/** Only the host may issue this receipt after establishing the research/no-change result. */
export async function collectNoChangeReclaimEvidence(record: ReclaimGitRecord, options: ReclaimGitRootOptions, reportPath?: string): Promise<Proof> {
  const signal = signalFor(options)
  const checkout = await inspectReclaimCheckout(record, { ...options, signal })
  demand(checkout.kind === 'present', 'worktree is absent')
  const proof = await noChangeProof(await checkoutState(record, checkout, signal), reportPath, signal)
  await assertSameCheckout(record, checkout, { ...options, signal })
  return proof
}

async function noChangeProof(state: State, reportPath?: string, signal?: AbortSignal): Promise<Proof> {
  const { workspaceId, baseRevision, path, commonDir } = state.checkout.identity
  demand(state.checkout.head === baseRevision && !state.staged.length, 'worktree has changes or unique commits')
  let report: { path: string; oid: string } | undefined
  if (reportPath !== undefined) {
    demand(isAbsolute(reportPath) && resolve(reportPath) === reportPath && !isWithin(path, reportPath) && !isWithin(commonDir, reportPath) && await realpath(reportPath) === reportPath, 'research report is not a canonical external file')
    const file = await physicalEntry(reportPath, 64, signal)
    demand(file.mode !== '120000' && (await lstat(reportPath)).size > 0, 'research report is missing or empty')
    report = { path: reportPath, oid: file.oid }
  }
  return { version: 1, workspaceId, kind: report ? 'research' : 'no-change', baseRevision, tree: treeDigest(state.index), ...(report ? { report } : {}) }
}

async function assertSameCheckout(record: ReclaimGitRecord, expected: ReclaimCheckout, options: ReclaimGitRootOptions) {
  const current = await inspectReclaimCheckout(record, options)
  demand(current.kind === 'present' && current.head === expected.head && current.ref === expected.ref, 'workspace identity or branch tip changed')
}

function snapshotMessage(id: string) { return `Preserve delivered task workspace ${id}\n` }

const snapshotPerson = 'Kun <kun@localhost>'
const snapshotDate = '1700000000 +0000'

async function verifiedSnapshotParent(record: ReclaimGitRecord, state: State, signal?: AbortSignal): Promise<string | undefined> {
  const journal = record.reclamation
  const parent = journal?.branchTip
  if (journal?.status !== 'reclaiming' || !isOid(parent) || parent === state.checkout.head) return
  demand(!state.staged.length, 'staged changes after snapshot')
  const path = state.checkout.identity.path
  const tree = await line(path, ['rev-parse', '--verify', `${state.checkout.head}^{tree}`], signal)
  const body = `tree ${tree}\nparent ${parent}\nauthor ${snapshotPerson} ${snapshotDate}\ncommitter ${snapshotPerson} ${snapshotDate}\n\n${snapshotMessage(record.workspaceId)}`
  const commit = await git(path, ['cat-file', 'commit', state.checkout.head], { signal })
  demand(commit.bytes.equals(Buffer.from(body)), 'task branch changed since the recovery journal')
  return parent
}

async function buildPlan(record: ReclaimGitRecord, options: ReclaimGitOptions): Promise<Plan> {
  const { mode } = options
  const signal = signalFor(options)
  const opts = { ...options, signal }
  demand(mode === 'reclaim' || mode === 'discard', 'explicit reclamation mode is required')
  const checkout = await inspectReclaimCheckout(record, opts)
  if (checkout.kind === 'absent') {
    demand(record.reclamation?.status === 'reclaiming', 'worktree is missing without a recovery journal')
    const tip = await refTip(record.repositoryRoot!, `refs/heads/${record.branch}`, signal)
    demand((await inspectReclaimCheckout(record, opts)).kind === 'absent', 'worktree reappeared during recovery')
    return { evaluation: { classification: 'safe', absent: true, branchKept: !!tip, reason: 'directory and Git registration are absent', fingerprint: hashValues(mode, 'absent', record.reclaimGitIdentity, tip) } }
  }
  const state = await checkoutState(record, checkout, signal)
  const { repositoryRoot } = checkout.identity
  let targetRef: string | undefined, targetHead: string | undefined
  let snapshot = false
  let snapshotParent: string | undefined
  let verifiedProof: Proof | undefined
  if (mode === 'discard') {
    demand(!state.staged.length, 'discard cannot remove staged work')
    targetHead = await line(repositoryRoot, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)
    demand(await ancestor(repositoryRoot, checkout.head, targetHead, signal), 'discard cannot remove a checkout with unique commits')
    // Discard may remove a clean reachable checkout, but never deletes its branch.
  } else {
    const stored = record.deliveryEvidence
    demand(stored?.version === 1, 'no positive delivery or no-change evidence')
    let proof: Proof
    if (stored.kind === 'apply-patch' || stored.kind === 'merge-branch') {
      demand(record.state === 'integrated', 'worktree is not integrated')
      snapshotParent = stored.kind === 'apply-patch' ? await verifiedSnapshotParent(record, state, signal) : undefined
      const result = stored.kind === 'apply-patch' ? await patchProof(record, state, signal, snapshotParent) : await mergeProof(record, state, signal)
      ;({ proof, targetRef, targetHead } = result)
      snapshot = stored.kind === 'apply-patch' && !!state.staged.length
    } else {
      demand(stored.kind === 'research' || stored.kind === 'no-change', 'unknown delivery evidence kind')
      const report = stored.report as { path?: unknown } | undefined
      demand(stored.kind !== 'research' || typeof report?.path === 'string', 'missing external research report')
      proof = await noChangeProof(state, typeof report?.path === 'string' ? report.path : undefined, signal)
    }
    // The store may serialize object properties in a different order.
    for (const [key, value] of Object.entries(proof)) {
      if (key === 'report') {
        const a = value as { path: string; oid: string }, b = stored.report as Partial<typeof a> | undefined
        demand(a.path === b?.path && a.oid === b?.oid, 'research report changed')
      } else demand(stored[key] === value, 'stored delivery proof no longer matches Git')
    }
    verifiedProof = proof
  }
  await assertSameCheckout(record, checkout, opts)
  return { state, snapshot, targetRef, evaluation: {
    classification: 'safe', reason: snapshot ? 'verified delivered staging can be snapshotted before removal' : 'verified clean managed checkout',
    fingerprint: hashValues(mode, checkout.identity, checkout.head, treeDigest(state.index), state.inventory, targetRef, targetHead, verifiedProof),
    branchTip: snapshotParent ?? checkout.head,
    uncommittedFiles: state.staged.length
  } }
}

export async function evaluateReclaimGit(record: ReclaimGitRecord, options: ReclaimGitOptions): Promise<ReclaimGitEvaluation> {
  try { return (await buildPlan(record, options)).evaluation } catch (error) {
    signalFor(options)?.throwIfAborted()
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 2048)
    return { classification: 'attention', reason, fingerprint: hashValues(options.mode, record.workspaceId, reason) }
  }
}

async function write<T>(operation: () => Promise<T>): Promise<T> {
  return workspaceWriteMutexContext.getStore() ? withWorkspaceWriteCommit(operation) : operation()
}

async function deleteContainedBranch(plan: Plan, head: string, signal?: AbortSignal): Promise<boolean> {
  const { state, targetRef } = plan
  if (!state || !targetRef) return false
  const { repositoryRoot, branch } = state.checkout.identity
  const taskRef = state.checkout.ref
  if (await refTip(repositoryRoot, taskRef, signal) !== head) return false
  const target = await refTip(repositoryRoot, targetRef, signal)
  if (!target || !(await ancestor(repositoryRoot, head, target, signal))) return false
  // The native -d check must independently use the verified target, not some
  // unrelated upstream or a different checked-out branch.
  const upstream = await line(repositoryRoot, ['for-each-ref', '--format=%(upstream)', taskRef], signal)
  if (upstream ? upstream !== targetRef : await line(repositoryRoot, ['symbolic-ref', 'HEAD'], signal) !== targetRef) return false
  await assertWorkspaceWriteFence()
  await git(repositoryRoot, ['branch', '-d', '--', branch], { signal })
  return !(await refTip(repositoryRoot, taskRef, signal))
}

export async function executeReclaimGit(record: ReclaimGitRecord, evaluation: ReclaimGitEvaluation, options: ReclaimGitOptions): Promise<{ branchKept: boolean; reason?: string }> {
  const signal = signalFor(options)
  const opts = { ...options, signal }
  await assertWorkspaceWriteFence()
  return write(async () => {
    let plan = await buildPlan(record, opts)
    demand(evaluation.classification === 'safe' && plan.evaluation.fingerprint === evaluation.fingerprint, 'reclaim Git preview expired')
    if (plan.evaluation.absent) return { branchKept: !!plan.evaluation.branchKept, reason: plan.evaluation.reason }
    const state = plan.state!
    const { checkout } = state
    const { path, repositoryRoot } = checkout.identity
    let head = checkout.head
    let removalRecord = record
    demand(!record.reclamation?.branchTip || record.reclamation.branchTip === plan.evaluation.branchTip, 'task branch differs from recovery journal')
    if (plan.snapshot) {
      await assertWorkspaceWriteFence()
      const tree = await line(path, ['write-tree'], signal)
      demand(isOid(tree) && treeDigest(await readMap(path, signal, tree)) === treeDigest(state.index), 'index changed while snapshotting')
      const commit = await git(path, ['-c', 'commit.gpgSign=false', '-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', tree, '-p', head], {
        signal, input: Buffer.from(snapshotMessage(record.workspaceId)),
        env: { GIT_AUTHOR_NAME: 'Kun', GIT_AUTHOR_EMAIL: 'kun@localhost', GIT_COMMITTER_NAME: 'Kun', GIT_COMMITTER_EMAIL: 'kun@localhost', GIT_AUTHOR_DATE: snapshotDate, GIT_COMMITTER_DATE: snapshotDate }
      })
      const next = commit.text.trim()
      demand(isOid(next), 'invalid snapshot commit')
      const confirmed = await buildPlan(record, opts)
      demand(confirmed.evaluation.fingerprint === evaluation.fingerprint && confirmed.snapshot, 'worktree changed before snapshot')
      await assertWorkspaceWriteFence()
      await git(path, ['update-ref', '--no-deref', '-m', 'preserve delivered workspace before reclamation', checkout.ref, next, head], { signal })
      removalRecord = { ...record, reclamation: { status: 'reclaiming', branchTip: head } }
      plan = await buildPlan(removalRecord, opts)
      demand(plan.state?.checkout.head === next && !plan.snapshot && !plan.state.staged.length &&
        plan.state.inventory === state.inventory && treeDigest(plan.state.index) === treeDigest(state.index), 'worktree changed after snapshot')
      head = next
    }
    await assertWorkspaceWriteFence()
    const finalCheck = await buildPlan(removalRecord, opts)
    demand(finalCheck.evaluation.fingerprint === plan.evaluation.fingerprint && !finalCheck.snapshot, 'worktree changed before removal')
    await git(repositoryRoot, ['worktree', 'remove', '--', path], { signal })
    demand((await inspectReclaimCheckout(record, opts)).kind === 'absent', 'Git did not remove the expected managed checkout')
    // Keep the branch if deletion is disallowed or even one Git check fails.
    const deleted = options.deleteMergedBranch === true && options.mode === 'reclaim' &&
      record.deliveryEvidence?.kind === 'merge-branch' && await deleteContainedBranch(plan, head, signal).catch(() => false)
    return { branchKept: !deleted, ...(!deleted ? { reason: 'managed checkout removed; task branch retained' } : {}) }
  })
}
