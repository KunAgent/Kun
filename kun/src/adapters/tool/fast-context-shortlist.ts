import { basename } from 'node:path'
import type {
  FastContextFileBodySummary,
  FastContextPriorDiscovery,
  ToolHostContext
} from '../../ports/tool-host.js'
import type { GrepMatch } from './builtin-tool-types.js'
import { normalizeToolPath } from './builtin-tool-utils.js'
import { matchFastContextIndex, peekFastContextFileIndex } from './fast-context-file-index.js'
import { fastContextWords, scoreFastContextPath, type FastContextRankingTerms } from './fast-context-ranking.js'
import { isFastContextDiscoveryExcluded, type EffectiveFastContextSearchBounds } from './fast-context-search-bounds.js'
import {
  FAST_CONTEXT_RT_BODY_DIM,
  FAST_CONTEXT_RT_MAX_BODY_READS,
  FAST_CONTEXT_SHORTLIST_WEIGHTS
} from './fast-context-shortlist-weights.js'
import { peekFastContextSymbolIndex } from './fast-context-symbol-index.js'
import {
  AVG_BODY_TOKENS,
  CODE_EXTS,
  DATA_INTENT_RE,
  DATA_PATH,
  DOC_INTENT_RE,
  DOC_PATH,
  EXPLICIT_PATH,
  GEN_PATH,
  IDENT,
  MAX_BODY_CONCURRENCY,
  MAX_INDEX_FILES,
  MAX_NAME_FILES,
  MAX_RELATED_FILE_READS,
  MAX_SHORTLIST,
  MAX_SYMDEF_FILES,
  MODEL_ALIASES,
  TEST_INTENT_RE,
  TEST_PATH,
  addStrongSymbols,
  buildIndexStats,
  classifyLine,
  compareAscii,
  compilePatternAndBranches,
  getWorkspaceIndexStats,
  implTestPeers,
  isExplicitFileHint,
  lcpSegments,
  mapWithConcurrency,
  modelQueryTokens,
  modelTokens,
  ownerOverlap,
  readFileBodySummary,
  resolveRel,
  scoreLinearModel,
  selectBestGrepAnchor,
  stemTokensOf,
  type FastContextAnchor,
  type FileEntry
} from './fast-context-shortlist-helpers.js'

export { scoreLinearModel, type FastContextAnchor }
/**
 * Separate advisory anchors of up to five distinct files ranked by the offline-fitted
 * runtime-aligned two-stage convex ListNet model (64 observation features for zero-I/O
 * pre-ranking, +12 bounded <=24 KiB prefix features over the top 24 candidates, and a
 * 23-feature line selector). Mirrors `build_runtime_raw_pages` and `attach_runtime_bodies`
 * in `kun/scripts/fast-context-two-stage-replay.py`.
 */
export async function fastContextShortlist(input: {
  root: string
  scope: string
  scopeArg?: string
  glob: string | null
  pattern?: string
  literal?: boolean
  matches: readonly GrepMatch[]
  terms: FastContextRankingTerms
  context: ToolHostContext
  bounds: EffectiveFastContextSearchBounds
  limit: number
  byteBudget: number
  discoverRelatedFiles: boolean
}): Promise<FastContextAnchor[]> {
  const { root, scope, glob, matches, terms, context, bounds, limit, byteBudget } = input
  const maxAnchors = Math.min(MAX_SHORTLIST, limit)
  if (maxAnchors <= 0 || byteBudget < 256 || context.abortSignal.aborted) return []

  const evidenceContext = context.fastContextEvidenceContext
  const seenReadPaths = evidenceContext?.seenReadPaths ?? new Set<string>()
  const currentDiscoveryIds = evidenceContext?.currentDiscoveryIds
  const activeOwners = evidenceContext?.taskIndexes && evidenceContext.taskIndexes.length > 0
    ? evidenceContext.taskIndexes
    : [1]
  const taskText = evidenceContext?.taskText && evidenceContext.taskText.length > 0
    ? evidenceContext.taskText
    : terms.query.join(' ')
  const taskLow = taskText.toLowerCase()
  const perTaskTexts = evidenceContext?.perTaskTexts && evidenceContext.perTaskTexts.length > 0
    ? evidenceContext.perTaskTexts
    : [taskText]
  const qToks = modelQueryTokens(taskText)
  const perTaskToks = perTaskTexts.map((text) => modelQueryTokens(text))
  const testInt = Boolean(evidenceContext?.testIntent)
    || TEST_INTENT_RE.test(taskText)
    || taskText.includes('测试')
    || taskText.includes('单测')
    || taskText.includes('测试用例')
  const docInt = DOC_INTENT_RE.test(taskText) || taskText.includes('文档')
  const dataInt = DATA_INTENT_RE.test(taskText) || taskText.includes('样式') || taskText.includes('配置文件')
  const taskSyms = new Set<string>()
  addStrongSymbols(taskText, taskSyms)

  const currentPaths: string[] = []
  const currentSeen = new Set<string>()
  for (const match of matches) {
    const path = normalizeToolPath(match.relative_path)
    if (path && !currentSeen.has(path)) {
      currentSeen.add(path)
      currentPaths.push(path)
    }
  }
  const focalPattern = input.pattern ?? ''
  const calls: Array<{
    readonly isFocal: boolean
    readonly isCurrent: boolean
    readonly kind: 'grep' | 'glob'
    readonly owners: readonly number[]
    readonly pathArg: string
    readonly pattern: string
    readonly literal: boolean
    readonly paths: readonly string[]
    readonly matches: readonly { readonly relative_path: string; readonly line: number; readonly text: string }[]
    readonly checkScope: string
  }> = [{
    isFocal: true,
    isCurrent: true,
    kind: 'grep',
    owners: activeOwners,
    pathArg: input.scopeArg ?? (scope === '.' ? '' : scope),
    pattern: focalPattern,
    literal: Boolean(input.literal),
    paths: currentPaths,
    matches,
    checkScope: scope
  }]
  const priorDiscoveries: readonly FastContextPriorDiscovery[] = evidenceContext?.priorDiscoveries ?? []
  for (const discovery of priorDiscoveries) {
    calls.push({
      isFocal: false,
      isCurrent: Boolean(currentDiscoveryIds?.has(discovery.id)),
      kind: discovery.kind,
      owners: discovery.taskIndexes,
      pathArg: discovery.pathArg ?? '',
      pattern: discovery.pattern,
      literal: discovery.literal,
      paths: discovery.paths,
      matches: discovery.matches,
      checkScope: '.'
    })
  }

  const allPatToks = new Set(modelTokens(focalPattern))
  const allSyms = new Set(taskSyms)
  addStrongSymbols(focalPattern, allSyms)
  const patStrs: string[] = focalPattern ? [focalPattern] : []
  for (let i = 1; i < calls.length; i += 1) {
    const call = calls[i]!
    if (call.kind === 'grep' && call.pattern) {
      patStrs.push(call.pattern)
      for (const tok of modelTokens(call.pattern)) allPatToks.add(tok)
      addStrongSymbols(call.pattern, allSyms)
    }
  }

  const index = peekFastContextFileIndex(root)
  const usableIndex = index && index.files.length <= MAX_INDEX_FILES ? index : null
  const indexStats = usableIndex ? getWorkspaceIndexStats(usableIndex.files) : null

  const allExplicitRaw = new Set<string>()
  for (const rawHint of context.fastContextRun?.hintPaths ?? []) {
    const cleaned = normalizeToolPath(rawHint.trim()).replace(/\/+$/, '')
    if (!cleaned || cleaned.includes('\0') || cleaned.startsWith('/') || cleaned.split('/').includes('..')) continue
    if (indexStats?.knownFiles.has(cleaned) || isExplicitFileHint(cleaned)) {
      allExplicitRaw.add(cleaned)
    }
  }
  for (const path of evidenceContext?.explicitFiles ?? []) {
    const cleaned = normalizeToolPath(path)
    if (isExplicitFileHint(cleaned)) allExplicitRaw.add(cleaned)
  }
  if (evidenceContext) {
    for (const match of taskText.matchAll(EXPLICIT_PATH)) {
      if (match[1]) allExplicitRaw.add(normalizeToolPath(match[1]))
    }
  }
  const explicitFiles = new Set<string>()
  const explicitDirs = new Set<string>()
  for (const path of allExplicitRaw) {
    const slash = path.lastIndexOf('/')
    if (slash > 0) explicitDirs.add(path.slice(0, slash))
    if (!seenReadPaths.has(path)) explicitFiles.add(path)
  }
  const bareFileNames = new Set(evidenceContext?.bareFileNames ?? [])

  const files = new Map<string, FileEntry>()
  const ensureFile = (path: string, checkScope: string): FileEntry => {
    let entry = files.get(path)
    if (!entry) {
      entry = {
        curGrepCnt: 0,
        priGrepCnt: 0,
        curGlobCnt: 0,
        priGlobCnt: 0,
        curGrepUntRrMax: 0,
        curGrepRlognSum: 0,
        curGrepInvUntMax: 0,
        curGlobUntRrMax: 0,
        curGlobInvUntMax: 0,
        priGlobRrMax: 0,
        isTop1CurGrep: 0,
        isNarrowGrep: 0,
        isNarrowGlob: 0,
        hitShareMax: 0,
        callIds: new Set(),
        exactOwner: 0,
        ownerJacc: 0,
        adj2Seen: 0,
        callHasSeen: 0,
        maxBrCnt: 0,
        brIffMax: 0,
        surfCntMax: 0,
        obsLines: [],
        sourceObs: 0,
        symDefSc: 0,
        nameExt: 0,
        checkScope
      }
      files.set(path, entry)
    } else if (checkScope === '.') {
      entry.checkScope = '.'
    }
    return entry
  }

  const curArgDirs = new Set<string>()
  const obsGrepFiles = new Set<string>()
  const allBranchTokens: string[][] = []
  const seenBranchTok = new Set<string>()

  for (let ci = 0; ci < calls.length; ci += 1) {
    const call = calls[ci]!
    const trimmedArg = call.pathArg.trim().replace(/\/+$/, '')
    if (call.isCurrent && trimmedArg && trimmedArg !== '.') {
      curArgDirs.add(trimmedArg)
    }
    const rawPaths: string[] = []
    const rawSeen = new Set<string>()
    for (const rawPath of call.paths) {
      const normalized = normalizeToolPath(rawPath)
      if (!normalized || rawSeen.has(normalized)) continue
      rawSeen.add(normalized)
      rawPaths.push(normalized)
    }
    const upaths: string[] = []
    const seenPositions: number[] = []
    const rawPos = new Map<string, number>()
    for (let i = 0; i < rawPaths.length; i += 1) {
      const path = rawPaths[i]!
      rawPos.set(path, i)
      if (seenReadPaths.has(path)) {
        seenPositions.push(i)
      } else {
        upaths.push(path)
      }
    }
    if (upaths.length === 0) continue
    const hasSeen = seenPositions.length > 0 ? 1 : 0
    const nonTest = upaths.filter((path) => testInt || !TEST_PATH.test(path))
    const nUnt = Math.max(1, nonTest.length)
    const uRank = new Map<string, number>()
    const untRank = new Map<string, number>()
    for (let i = 0; i < upaths.length; i += 1) uRank.set(upaths[i]!, i + 1)
    for (let i = 0; i < nonTest.length; i += 1) untRank.set(nonTest[i]!, i + 1)
    const invUnt = 1 / (0.5 + nUnt)
    const invLogN = 1 / Math.log2(1.5 + nUnt)
    const { exact: exactOwn, jacc } = ownerOverlap(activeOwners, call.owners)

    const lineCounts = new Map<string, number>()
    let totalLines = 0
    let patternRx: RegExp | null = null
    let patternGlobal: RegExp | null = null
    let branches: Array<{ text: string; rx: RegExp }> = []
    const fileBranches = new Map<string, Set<number>>()
    const branchDf = new Map<number, number>()
    const fileSurfaces = new Map<string, Set<string>>()
    const surfaceDf = new Map<string, number>()
    const lineBranches = new Map<string, Set<number>>()
    const dfPool = nonTest.length > 0 ? nonTest : upaths
    const nDfPool = Math.max(1, dfPool.length)

    if (call.kind === 'grep') {
      if (call.pattern) {
        const compiled = compilePatternAndBranches(call.pattern, call.literal)
        patternRx = compiled.full
        patternGlobal = compiled.fullGlobal
        branches = compiled.branches
        for (const branch of branches) {
          const bt = modelTokens(branch.text)
          if (bt.length > 0) {
            const key = bt.join('\u0000')
            if (!seenBranchTok.has(key)) {
              seenBranchTok.add(key)
              allBranchTokens.push(bt)
            }
          }
        }
      }
      for (const match of call.matches) {
        const path = normalizeToolPath(match.relative_path)
        if (!path || seenReadPaths.has(path) || !Number.isInteger(match.line) || match.line <= 0) continue
        lineCounts.set(path, (lineCounts.get(path) ?? 0) + 1)
        totalLines += 1
        if (call.pattern) {
          const t300 = match.text.slice(0, 300)
          const bs = new Set<number>()
          for (let bi = 0; bi < branches.length; bi += 1) {
            if (branches[bi]!.rx.test(t300)) {
              bs.add(bi)
              let fb = fileBranches.get(path)
              if (!fb) {
                fb = new Set()
                fileBranches.set(path, fb)
              }
              fb.add(bi)
            }
          }
          if (patternGlobal) {
            patternGlobal.lastIndex = 0
            let found: RegExpExecArray | null
            while ((found = patternGlobal.exec(t300)) !== null) {
              if (found[0].length === 0) {
                patternGlobal.lastIndex += 1
                continue
              }
              const surface = found[0].trim().toLowerCase()
              if (surface.length >= 2 && surface.length <= 60) {
                let fs = fileSurfaces.get(path)
                if (!fs) {
                  fs = new Set()
                  fileSurfaces.set(path, fs)
                }
                fs.add(surface)
              }
            }
          }
          lineBranches.set(`${path}\u0000${match.line}`, bs)
        }
      }
      if (call.pattern) {
        for (const path of dfPool) {
          for (const bi of fileBranches.get(path) ?? []) {
            branchDf.set(bi, (branchDf.get(bi) ?? 0) + 1)
          }
          for (const surface of fileSurfaces.get(path) ?? []) {
            surfaceDf.set(surface, (surfaceDf.get(surface) ?? 0) + 1)
          }
        }
      }
    }
    const lineDenom = Math.max(1, totalLines)

    for (const path of upaths) {
      const entry = ensureFile(path, call.checkScope)
      entry.sourceObs = 1
      entry.callIds.add(ci)
      if (exactOwn > entry.exactOwner) entry.exactOwner = exactOwn
      if (jacc > entry.ownerJacc) entry.ownerJacc = jacc
      if (hasSeen > entry.callHasSeen) entry.callHasSeen = hasSeen
      if (seenPositions.length > 0) {
        const pos = rawPos.get(path)!
        for (const seenPos of seenPositions) {
          if (Math.abs(pos - seenPos) <= 2) {
            entry.adj2Seen = 1
            break
          }
        }
      }
      const rankAll = uRank.get(path)!
      const uRr = 1 / rankAll
      const rankNonTest = untRank.get(path)
      const untRr = rankNonTest !== undefined ? 1 / rankNonTest : 0
      if (call.kind === 'grep') {
        obsGrepFiles.add(path)
        if (call.isCurrent) {
          entry.curGrepCnt += 1
          if (untRr > entry.curGrepUntRrMax) entry.curGrepUntRrMax = untRr
          entry.curGrepRlognSum += (rankNonTest !== undefined ? untRr : uRr * 0.25) * invLogN
          if (rankNonTest !== undefined && invUnt > entry.curGrepInvUntMax) entry.curGrepInvUntMax = invUnt
          if (rankAll === 1) entry.isTop1CurGrep = 1
        } else {
          entry.priGrepCnt += 1
        }
        if (rankNonTest !== undefined && nUnt <= 3) entry.isNarrowGrep = 1
        const share = (lineCounts.get(path) ?? 0) / lineDenom
        if (share > entry.hitShareMax) entry.hitShareMax = share
        const matchedBranches = fileBranches.get(path)
        if (branches.length > 0 && matchedBranches && matchedBranches.size > 0) {
          if (matchedBranches.size > entry.maxBrCnt) entry.maxBrCnt = matchedBranches.size
          for (const bi of matchedBranches) {
            const iff = Math.log1p(nDfPool / Math.max(1, branchDf.get(bi) ?? 0))
            if (iff > entry.brIffMax) entry.brIffMax = iff
          }
        }
        const matchedSurfaces = fileSurfaces.get(path)
        if (surfaceDf.size >= 2 && matchedSurfaces && matchedSurfaces.size > entry.surfCntMax) {
          entry.surfCntMax = matchedSurfaces.size
        }
      } else {
        if (call.isCurrent) {
          entry.curGlobCnt += 1
          if (untRr > entry.curGlobUntRrMax) entry.curGlobUntRrMax = untRr
          if (rankNonTest !== undefined && invUnt > entry.curGlobInvUntMax) entry.curGlobInvUntMax = invUnt
        } else {
          entry.priGlobCnt += 1
          if (uRr > entry.priGlobRrMax) entry.priGlobRrMax = uRr
        }
        if (rankNonTest !== undefined && nUnt <= 5) entry.isNarrowGlob = 1
      }
    }

    if (call.kind === 'grep') {
      for (const match of call.matches) {
        const path = normalizeToolPath(match.relative_path)
        const entry = files.get(path)
        if (!entry || !Number.isInteger(match.line) || match.line <= 0) continue
        const t300 = match.text.slice(0, 300)
        const bs = lineBranches.get(`${path}\u0000${match.line}`)
        let lineBranchIff = 0
        if (branches.length > 0 && bs && bs.size > 0) {
          for (const bi of bs) {
            lineBranchIff += Math.log1p(nDfPool / Math.max(1, branchDf.get(bi) ?? 0))
          }
        }
        entry.obsLines.push({
          line: match.line,
          t300,
          isCur: call.isCurrent,
          isFoc: call.isFocal,
          callIndex: ci,
          invLogN,
          role: classifyLine(t300, patternRx),
          lineBranchIff
        })
      }
    }
  }

  if (evidenceContext) {
    for (const path of explicitFiles) {
      const entry = ensureFile(path, '.')
      entry.exactOwner = 1
      entry.ownerJacc = 1
    }
    if (bareFileNames.size > 0 && indexStats) {
      for (const name of bareFileNames) {
        for (const path of indexStats.byBase.get(name) ?? []) {
          if (seenReadPaths.has(path)) continue
          const entry = ensureFile(path, '.')
          if (1.5 > entry.nameExt) entry.nameExt = 1.5
        }
      }
    }
  }

  // P2: expand unique or low-fanout definitions (<=4 files) from the warmed in-memory symbol index.
  const symbolIndex = peekFastContextSymbolIndex(root)
  if (symbolIndex) {
    for (const sym of allSyms) {
      const defs = symbolIndex.lookup(sym)
      if (defs.length === 0) continue
      const uniquePaths = new Set<string>()
      for (const def of defs) {
        const normalized = normalizeToolPath(def.path)
        if (normalized) uniquePaths.add(normalized)
      }
      if (uniquePaths.size >= 1 && uniquePaths.size <= MAX_SYMDEF_FILES) {
        const weight = 1 / uniquePaths.size
        for (const path of uniquePaths) {
          if (seenReadPaths.has(path)) continue
          const entry = ensureFile(path, '.')
          if (weight > entry.symDefSc) entry.symDefSc = weight
        }
      }
    }
  }

  // Retain bounded scope/glob basename fill when observed grep files alone do not fill the shortlist.
  let lineBackedCount = 0
  for (const entry of files.values()) {
    if (entry.obsLines.length > 0) lineBackedCount += 1
  }
  if (input.discoverRelatedFiles && lineBackedCount < maxAnchors && usableIndex) {
    const nameTerms = new Set([...terms.query, ...terms.pattern])
    for (const path of currentPaths.slice(0, 8)) {
      for (const word of fastContextWords(basename(path))) {
        if (word.length >= 4 && word !== 'test') nameTerms.add(word)
      }
    }
    if (nameTerms.size > 0) {
      const related: Array<{ path: string; score: number }> = []
      for (const rawPath of matchFastContextIndex(usableIndex, { searchRoot: scope, pattern: glob })) {
        const path = normalizeToolPath(rawPath)
        if (files.has(path) || seenReadPaths.has(path) || isFastContextDiscoveryExcluded(path, scope, bounds)) continue
        const words = new Set(fastContextWords(basename(path)))
        let overlap = 0
        for (const word of words) if (nameTerms.has(word)) overlap += 1
        if (overlap === 0) continue
        related.push({ path, score: overlap + scoreFastContextPath(path, terms) / 3 })
      }
      related.sort((left, right) => right.score - left.score || compareAscii(left.path, right.path))
      for (const { path } of related.slice(0, MAX_NAME_FILES)) {
        ensureFile(path, scope)
      }
    }
  }

  const allPaths = [...files.keys()]
  const nCands = allPaths.length
  if (nCands === 0) return []

  const effectiveStats = indexStats ?? buildIndexStats(allPaths)
  const stemTokCache = new Map<string, Set<string>>()
  const stemIdf = (term: string): number =>
    Math.log1p(effectiveStats.filesCount / (1 + (effectiveStats.stemDf.get(term) ?? 0)))

  const relReads: string[] = []
  const readDirs = new Set<string>()
  const readStemToks = new Set<string>()
  const readImpDirect = new Set<string>()
  const readPeers = new Set<string>()
  for (const seenPath of seenReadPaths) {
    for (const peer of implTestPeers(seenPath)) {
      if (!seenReadPaths.has(peer)) readPeers.add(peer)
    }
  }
  for (const priorRead of evidenceContext?.priorReads ?? []) {
    relReads.push(priorRead.path)
    const slash = priorRead.path.lastIndexOf('/')
    if (slash > 0) readDirs.add(priorRead.path.slice(0, slash))
    for (const tok of stemTokensOf(priorRead.path, stemTokCache)) {
      if (tok.length >= 3) readStemToks.add(tok)
    }
    for (const spec of priorRead.importSpecs) {
      const resolved = resolveRel(priorRead.path, spec, effectiveStats.knownFiles)
      if (resolved && !seenReadPaths.has(resolved)) readImpDirect.add(resolved)
    }
    for (const name of priorRead.bareFileNames) {
      for (const resolved of effectiveStats.byBase.get(name) ?? []) {
        if (!seenReadPaths.has(resolved)) readImpDirect.add(resolved)
      }
    }
  }

  // Smooth candidate-pool IDF derived strictly from observed grep lines (zero disk I/O).
  const obsDf = new Map<string, number>()
  let obsDocCount = 0
  for (const path of allPaths) {
    const ol = files.get(path)!.obsLines
    if (ol.length === 0) continue
    obsDocCount += 1
    const ftoks = new Set<string>()
    for (const item of ol) {
      for (const tok of modelTokens(item.t300)) ftoks.add(tok)
    }
    for (const tok of ftoks) {
      obsDf.set(tok, (obsDf.get(tok) ?? 0) + 1)
    }
  }
  const obsIdf = (term: string): number => Math.log1p((obsDocCount + 1) / (1 + (obsDf.get(term) ?? 0)))
  let obsQIdfSum = 0
  for (const tok of qToks) obsQIdfSum += obsIdf(tok)
  let obsPIdfSum = 0
  for (const tok of allPatToks) obsPIdfSum += obsIdf(tok)
  const obsQIdfTot = Math.max(1e-6, obsQIdfSum)
  const obsPIdfTot = Math.max(1e-6, obsPIdfSum)

  const pageStemDf = new Map<string, number>()
  for (const path of allPaths) {
    for (const tok of stemTokensOf(path, stemTokCache)) {
      pageStemDf.set(tok, (pageStemDf.get(tok) ?? 0) + 1)
    }
  }
  const dirGrepCnt = new Map<string, number>()
  for (const path of obsGrepFiles) {
    const slash = path.lastIndexOf('/')
    if (slash > 0) {
      const dir = path.slice(0, slash)
      dirGrepCnt.set(dir, (dirGrepCnt.get(dir) ?? 0) + 1)
    }
  }

  const obsRows: number[][] = []
  const isCurGrepFlags: number[] = []
  const rawObsQ: number[] = []
  const rawQStem: number[] = []
  for (const path of allPaths) {
    const e = files.get(path)!
    const parts = path.split('/')
    const base = parts[parts.length - 1]!
    const dot = base.lastIndexOf('.')
    const stem = dot > 0 ? base.slice(0, dot) : base
    const stemLow = stem.toLowerCase()
    const pdir = parts.length >= 2 ? parts.slice(0, -1).join('/') : ''
    const parentSeg = parts.length >= 2 ? parts[parts.length - 2]!.toLowerCase() : ''
    const stoks = stemTokensOf(path, stemTokCache)
    const ptoks = new Set(modelTokens(path))
    const isTest = TEST_PATH.test(path) ? 1 : 0
    const isDoc = DOC_PATH.test(path) ? 1 : 0
    const isData = DATA_PATH.test(path) ? 1 : 0
    const isGen = GEN_PATH.test(path) ? 1 : 0
    const isCode = CODE_EXTS.some((ext) => path.endsWith(ext)) ? 1 : 0
    const isExp = explicitFiles.has(path) ? 1 : 0
    let isBaseTask = (bareFileNames.has(base) || taskText.includes(base)) && isExp === 0 ? 1 : 0
    const isStemExact = stem.length >= 4 && taskLow.includes(stemLow) && isExp === 0 ? 1 : 0
    const pdirInTask = parentSeg.length >= 3 && taskLow.includes(parentSeg) ? 1 : 0
    let qStemSum = 0
    let qStemPidfSum = 0
    let qStemOverlap = 0
    let apatStemSum = 0
    for (const tok of stoks) {
      if (qToks.has(tok)) {
        qStemSum += stemIdf(tok)
        qStemPidfSum += Math.log1p(nCands / (pageStemDf.get(tok) ?? 1))
        qStemOverlap += 1
      }
      if (allPatToks.has(tok)) apatStemSum += stemIdf(tok)
    }
    let qPathSum = 0
    for (const tok of ptoks) {
      if (!stoks.has(tok) && qToks.has(tok)) qPathSum += stemIdf(tok)
    }
    let maxTaskStemRaw = 0
    for (const tt of perTaskToks) {
      let sum = 0
      for (const tok of stoks) {
        if (tt.has(tok)) sum += stemIdf(tok)
      }
      if (sum > maxTaskStemRaw) maxTaskStemRaw = sum
    }
    let qStemIdf = Math.min(1.5, qStemSum / 12)
    const qStemPidf = Math.min(1.5, qStemPidfSum / 10)
    let qStemCov = qStemOverlap / Math.max(1, stoks.size)
    const apatStemIdf = Math.min(1.5, apatStemSum / 12)
    let qPathIdf = Math.min(1.5, qPathSum / 14)
    const maxTaskStem = Math.min(1.5, maxTaskStemRaw / 12)
    if (isExp > 0.5) {
      qStemCov = Math.max(qStemCov, 0.85)
      qStemIdf = Math.max(qStemIdf, 0.35)
      qPathIdf = Math.max(qPathIdf, 0.4)
      isBaseTask = 1
    }

    let hasEfp = 0
    let hasEcp = 0
    let hasLfp = 0
    let hasMd = 0
    let allImp = 0
    let allIc = 0
    let exactSym = 0
    let nDist = 0
    const uq = new Set<string>()
    if (e.obsLines.length > 0) {
      let imps = 0
      let icmts = 0
      const seenLine = new Set<number>()
      for (const item of e.obsLines) {
        if (item.role === 'exp_fn_p') hasEfp = 1
        else if (item.role === 'exp_const_p') hasEcp = 1
        else if (item.role === 'loc_fn_p') hasLfp = 1
        else if (item.role === 'method') hasMd = 1
        if (seenLine.has(item.line)) continue
        seenLine.add(item.line)
        if (item.role === 'imp') {
          imps += 1
          icmts += 1
        } else if (item.role === 'cmt') {
          icmts += 1
        }
        for (const tok of modelTokens(item.t300)) {
          if (qToks.has(tok)) uq.add(tok)
        }
        if (!exactSym && taskSyms.size > 0) {
          for (const found of item.t300.matchAll(IDENT)) {
            if (taskSyms.has(found[0])) {
              exactSym = 1
              break
            }
          }
        }
      }
      nDist = seenLine.size
      allImp = imps === nDist ? 1 : 0
      allIc = icmts === nDist ? 1 : 0
    }
    let obsQSum = 0
    for (const tok of uq) obsQSum += obsIdf(tok)
    const obsQ = uq.size > 0 ? obsQSum / obsQIdfTot : 0
    rawObsQ.push(obsQ)
    rawQStem.push(qStemIdf)

    const totGrep = e.curGrepCnt + e.priGrepCnt
    const isCurGrep = e.curGrepCnt > 0 ? 1 : 0
    isCurGrepFlags.push(isCurGrep)
    const isPriGrep = e.curGrepCnt === 0 && e.priGrepCnt > 0 ? 1 : 0
    const isGlobCur = totGrep === 0 && e.curGlobCnt > 0 ? 1 : 0
    const isGlobPri = totGrep === 0 && e.curGlobCnt === 0 && e.priGlobCnt > 0 ? 1 : 0
    const isExpOnly = e.sourceObs === 0 && isExp > 0 ? 1 : 0
    const isExtOnly = e.sourceObs === 0 && isExp === 0 ? 1 : 0
    let readStemMatches = 0
    if (readStemToks.size > 0) {
      for (const tok of stoks) {
        if (readStemToks.has(tok)) readStemMatches += 1
      }
    }
    const readStOv = readStemToks.size > 0 ? Math.min(1.5, readStemMatches / 2) : 0
    let maxLcp = 0
    for (const readPath of relReads) {
      const shared = lcpSegments(path, readPath)
      if (shared > maxLcp) maxLcp = shared
    }
    const readLcp = relReads.length > 0 ? maxLcp / 5 : 0

    obsRows.push([
      isCurGrep, isPriGrep, isGlobCur, isGlobPri, isExpOnly, isExtOnly,
      e.callIds.size >= 2 ? 1 : 0,
      e.curGrepUntRrMax, Math.min(1.5, e.curGrepRlognSum), e.curGrepInvUntMax,
      e.curGlobUntRrMax, e.curGlobInvUntMax, e.priGlobRrMax,
      e.isTop1CurGrep, e.isNarrowGrep, e.isNarrowGlob,
      Math.log1p(e.maxBrCnt) / 2, Math.min(2, e.brIffMax / 2.5), Math.log1p(e.surfCntMax) / 2,
      hasEfp, hasEcp, hasLfp, hasMd, allImp, allIc,
      Math.log1p(nDist) / 3, e.hitShareMax, Math.min(1.5, obsQ * 2), exactSym,
      isExp, isBaseTask, isStemExact, pdirInTask,
      qStemIdf, qStemPidf, qStemCov, apatStemIdf, qPathIdf, maxTaskStem,
      isTest, isTest && testInt ? 1 : 0, isDoc, isDoc && docInt ? 1 : 0,
      isData, isData && dataInt ? 1 : 0, isGen, isCode,
      parts.length / 8, curArgDirs.has(pdir) ? 1 : 0, explicitDirs.has(pdir) ? 1 : 0,
      Math.log1p(dirGrepCnt.get(pdir) ?? 0) / 3,
      e.adj2Seen, e.callHasSeen, readDirs.has(pdir) ? 1 : 0, readStOv, readLcp,
      readPeers.has(path) ? 1 : 0, readImpDirect.has(path) ? 1 : 0,
      e.exactOwner, e.ownerJacc, e.symDefSc, e.nameExt
    ])
  }

  const maxObsQ = Math.max(0, ...rawObsQ)
  const maxQStem = Math.max(0, ...rawQStem)
  for (let i = 0; i < nCands; i += 1) {
    obsRows[i]!.push(maxObsQ > 0 ? rawObsQ[i]! / maxObsQ : 0)
    obsRows[i]!.push(maxQStem > 0 ? rawQStem[i]! / maxQStem : 0)
  }

  // Stage 1: zero-I/O observation model chooses at most 24 candidates for bounded prefix inspection.
  const obsScores = obsRows.map((row) => scoreLinearModel(FAST_CONTEXT_SHORTLIST_WEIGHTS.obsModel, row))
  const preRankOrder = Array.from({ length: nCands }, (_, index) => index).sort(
    (left, right) => obsScores[right]! - obsScores[left]! || compareAscii(allPaths[left]!, allPaths[right]!)
  )
  const bodyIndices = preRankOrder.slice(0, FAST_CONTEXT_RT_MAX_BODY_READS)
  const bodyCache = evidenceContext?.bodyCache
  const readScopeKey = evidenceContext?.readScopeKey ?? JSON.stringify(context.allowedReadPaths ?? null)
  const fetchedBodies = await mapWithConcurrency(
    bodyIndices,
    MAX_BODY_CONCURRENCY,
    context.abortSignal,
    (idx) => {
      const path = allPaths[idx]!
      return readFileBodySummary(root, path, files.get(path)!.checkScope, context, bounds, bodyCache, readScopeKey)
    },
    null
  )
  if (context.abortSignal.aborted) return []

  const summaries = new Array<FastContextFileBodySummary | null>(nCands).fill(null)
  const attemptedBody = new Set<number>()
  for (let k = 0; k < bodyIndices.length; k += 1) {
    const idx = bodyIndices[k]!
    attemptedBody.add(idx)
    summaries[idx] = fetchedBodies[k] ?? null
  }

  const bodyDf = new Map<string, number>()
  let nBodies = 0
  for (const summary of summaries) {
    if (!summary) continue
    nBodies += 1
    for (const tok of summary.tf.keys()) {
      bodyDf.set(tok, (bodyDf.get(tok) ?? 0) + 1)
    }
  }
  const bodyIdf = (term: string): number => Math.log1p((nBodies + 1) / (1 + (bodyDf.get(term) ?? 0)))
  const maxDf = nBodies >= 8 ? 0.85 * nBodies : nBodies + 1

  const qCnt = new Map<string, number>()
  for (const tok of modelTokens(taskText)) qCnt.set(tok, (qCnt.get(tok) ?? 0) + 1)
  for (const [term, alias] of MODEL_ALIASES) {
    if (taskText.includes(term)) qCnt.set(alias, (qCnt.get(alias) ?? 0) + 1)
  }
  const aCnt = new Map(qCnt)
  for (const pat of new Set(patStrs)) {
    for (const tok of modelTokens(pat)) aCnt.set(tok, (aCnt.get(tok) ?? 0) + 2)
  }
  const qWeights = new Map<string, number>()
  let qWeightSum = 0
  for (const [tok, cnt] of qCnt) {
    if ((bodyDf.get(tok) ?? 0) < maxDf) {
      const w = bodyIdf(tok) * (1 + Math.min(3, cnt) / 4)
      qWeights.set(tok, w)
      qWeightSum += w
    }
  }
  const aWeights = new Map<string, number>()
  for (const [tok, cnt] of aCnt) {
    if ((bodyDf.get(tok) ?? 0) < maxDf) {
      aWeights.set(tok, bodyIdf(tok) * (1 + Math.min(3, cnt) / 4))
    }
  }
  const qTot = Math.max(1e-6, qWeightSum)
  let bodyQIdfSum = 0
  for (const tok of qToks) bodyQIdfSum += bodyIdf(tok)
  const bodyQIdfTot = Math.max(1e-6, bodyQIdfSum)

  const bmaVals = new Array<number>(nCands).fill(0)
  const qcovVals = new Array<number>(nCands).fill(0)
  for (let i = 0; i < nCands; i += 1) {
    const summary = summaries[i]
    if (!summary || summary.dl === 0) continue
    const tf = summary.tf
    const denom = 1.2 * (0.25 + 0.75 * (summary.dl / AVG_BODY_TOKENS))
    let sa = 0
    for (const [tok, w] of aWeights) {
      const freq = tf.get(tok)
      if (freq) sa += w * (2.2 * freq) / (freq + denom)
    }
    let qc = 0
    for (const [tok, w] of qWeights) {
      if (tf.has(tok)) qc += w
    }
    bmaVals[i] = sa
    qcovVals[i] = qc / qTot
  }
  const maxBma = Math.max(0, ...bmaVals)
  const bmaOrder = Array.from({ length: nCands }, (_, index) => index).sort(
    (left, right) => bmaVals[right]! - bmaVals[left]! || left - right
  )
  const bmaRank = new Array<number>(nCands).fill(0)
  for (let rank = 0; rank < nCands; rank += 1) {
    bmaRank[bmaOrder[rank]!] = rank + 1
  }

  const bodyRows: number[][] = []
  const rawEq = new Array<number>(nCands).fill(0)
  const rawHq = new Array<number>(nCands).fill(0)
  for (let i = 0; i < nCands; i += 1) {
    const summary = summaries[i]
    if (!summary) {
      bodyRows.push(new Array<number>(FAST_CONTEXT_RT_BODY_DIM).fill(0))
      continue
    }
    const tf = summary.tf
    let bbr = 0
    if (allBranchTokens.length >= 2 && summary.dl > 0) {
      let covered = 0
      for (const bt of allBranchTokens) {
        if (bt.every((tok) => tf.has(tok))) covered += 1
      }
      bbr = covered / allBranchTokens.length
    }
    let eqSum = 0
    for (const tok of summary.expToks) {
      if (qToks.has(tok)) eqSum += bodyIdf(tok)
    }
    let hqSum = 0
    for (const tok of summary.headToks) {
      if (qToks.has(tok)) hqSum += bodyIdf(tok)
    }
    const eq = summary.expToks.size > 0 ? eqSum / bodyQIdfTot : 0
    const hq = summary.headToks.size > 0 ? hqSum / bodyQIdfTot : 0
    rawEq[i] = eq
    rawHq[i] = hq
    let declMatches = 0
    if (summary.declSyms.size > 0 && taskSyms.size > 0) {
      for (const sym of summary.declSyms) {
        if (taskSyms.has(sym)) declMatches += 1
      }
    }
    const bmaRel = maxBma > 0 ? bmaVals[i]! / maxBma : 0
    const bmaRr = bmaVals[i]! > 0 ? 1 / (1 + bmaRank[i]!) : 0
    const icg = isCurGrepFlags[i]!
    bodyRows.push([
      bmaRel,
      bmaRr,
      qcovVals[i]!,
      bmaRel * (1 - icg),
      bbr,
      Math.min(1.5, eq * 2.5),
      Math.min(1, declMatches / 2),
      Math.min(1.5, hq * 2.5),
      Math.min(1.5, hq * 2.5) * (1 - icg),
      Math.log1p(summary.prefixLines) / 7.5,
      0,
      0
    ])
  }
  const maxEq = Math.max(0, ...rawEq)
  const maxHq = Math.max(0, ...rawHq)
  for (let i = 0; i < nCands; i += 1) {
    if (!summaries[i]) continue
    bodyRows[i]![10] = maxEq > 0 ? rawEq[i]! / maxEq : 0
    bodyRows[i]![11] = maxHq > 0 ? rawHq[i]! / maxHq : 0
  }

  // Mean-impute the 12 body columns across unread candidates to match training-time deconfounding.
  const means = new Array<number>(FAST_CONTEXT_RT_BODY_DIM).fill(0)
  if (nBodies > 0) {
    for (let i = 0; i < nCands; i += 1) {
      if (!summaries[i]) continue
      const row = bodyRows[i]!
      for (let col = 0; col < FAST_CONTEXT_RT_BODY_DIM; col += 1) means[col] = means[col]! + row[col]!
    }
    for (let col = 0; col < FAST_CONTEXT_RT_BODY_DIM; col += 1) means[col] = means[col]! / nBodies
  }

  const fileScores = new Array<number>(nCands)
  for (let i = 0; i < nCands; i += 1) {
    const body = summaries[i] ? bodyRows[i]! : means
    fileScores[i] = scoreLinearModel(FAST_CONTEXT_SHORTLIST_WEIGHTS.fileModel, [...obsRows[i]!, ...body])
  }
  const rankedIndices = Array.from({ length: nCands }, (_, index) => index).sort(
    (left, right) => fileScores[right]! - fileScores[left]! || left - right
  )

  const result: FastContextAnchor[] = []
  let remaining = byteBudget
  let extraHeaderReads = 0
  for (const idx of rankedIndices) {
    if (result.length >= maxAnchors || context.abortSignal.aborted) break
    const path = allPaths[idx]!
    const entry = files.get(path)!
    let anchor: FastContextAnchor | null = null
    if (entry.obsLines.length > 0) {
      anchor = selectBestGrepAnchor(
        path,
        entry.obsLines,
        qToks,
        allPatToks,
        obsIdf,
        obsQIdfTot,
        obsPIdfTot,
        bounds.maxTextCharacters
      )
    } else {
      let summary = summaries[idx]
      if (!summary && !attemptedBody.has(idx) && extraHeaderReads < MAX_RELATED_FILE_READS) {
        extraHeaderReads += 1
        summary = await readFileBodySummary(root, path, entry.checkScope, context, bounds, bodyCache, readScopeKey)
      }
      if (summary?.firstNonEmpty) {
        anchor = {
          relative_path: path,
          line: summary.firstNonEmpty.line,
          text: summary.firstNonEmpty.text.slice(0, bounds.maxTextCharacters),
          source: 'related_file'
        }
      }
    }
    if (!anchor) continue
    const bytes = Buffer.byteLength(JSON.stringify(anchor)) + 1
    if (bytes > remaining) continue
    remaining -= bytes
    result.push(anchor)
  }
  return context.abortSignal.aborted ? [] : result
}
