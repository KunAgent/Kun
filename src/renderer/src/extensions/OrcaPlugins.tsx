import { OrcaMarketCard, categories, categoryOf } from './OrcaMarketCard'
import type { OrcaExecution, OrcaInstalled, OrcaListing, OrcaRequest, OrcaResult, OrcaTier } from '@shared/orca'
import { AlertTriangle, Download, FolderCode, Import, PanelTop, RefreshCw, Terminal, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { boundedPlainText } from './safe-text'
import { executionLabel, issueLabel, permissionLabel, source } from '@shared/orca-labels'

type Copy = (zh: string, en: string) => string
type Run = (request: OrcaRequest) => Promise<OrcaResult | undefined>
const pageSize = 40
const button =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-ds-border px-2.5 py-1.5 text-[11px] font-semibold hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-45'
const field = 'min-w-0 rounded-lg border border-ds-border bg-ds-main px-2.5 py-1.5 text-[12px] text-ds-ink'
const warning = 'text-amber-800 dark:text-amber-200'
const tiers: OrcaTier[] = ['official', 'community', 'local']
const executions: OrcaExecution[] = ['data', 'declarative', 'sandboxed-ui', 'trusted-worker']

export { executionLabel, source }

// Keep the request lock and downloaded catalog across tab switches. Every operation returns
// an installed snapshot, so never race a second list against an outstanding confirmation.
export function useOrcaPlugins(active: boolean, copy: Copy) {
  const inFlight = useRef(false)
  const [busy, setBusy] = useState<OrcaRequest['op'] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [installed, setInstalled] = useState<OrcaInstalled[]>()
  const [catalog, setCatalog] = useState<OrcaListing[]>()
  const [catalogWarnings, setCatalogWarnings] = useState<string[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [browsing, setBrowsing] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const [report, setReport] = useState<Pick<OrcaResult, 'importSummary' | 'importItems'>>()
  const [importRevision, setImportRevision] = useState(0)

  const run = useCallback(
    async (request: OrcaRequest): Promise<OrcaResult | undefined> => {
      if (inFlight.current) return
      inFlight.current = true
      setBusy(request.op)
      setError(null)
      setCancelled(false)
      setReport(undefined)
      try {
        if (!window.kunGui || !('orcaPlugins' in window.kunGui) || typeof window.kunGui.orcaPlugins !== 'function') {
          setError(copy('此版本未提供 Orca 插件服务。', 'Orca plugins are unavailable in this version.'))
          return
        }
        const result: OrcaResult = await window.kunGui.orcaPlugins(request)
        if (result.action) window.dispatchEvent(new CustomEvent('kun:orca-action', { detail: result.action }))
        setCancelled(Boolean(result.cancelled))
        setInstalled(result.installed)
        if (result.importSummary) setReport({ importSummary: result.importSummary, importItems: result.importItems })
        if (result.importSummary?.imported) setImportRevision((value) => value + 1)
        if (request.op === 'catalog' && !result.cancelled && result.catalog) {
          setCatalog(result.catalog)
          setCatalogWarnings(result.warnings ?? [])
          setWarnings([])
          setBrowsing(true)
        } else {
          setWarnings(result.warnings ?? [])
          if (!result.cancelled && (request.op === 'import' || request.op === 'importOrca' || request.op === 'list'))
            setBrowsing(false)
        }
        return result
      } catch (cause) {
        setError(
          boundedPlainText(cause instanceof Error ? cause.message : String(cause), 4096) ||
            copy('请重试。', 'Please retry.')
        )
      } finally {
        inFlight.current = false
        setBusy(null)
      }
    },
    [copy]
  )

  useEffect(() => {
    if (!active) return
    setBrowsing(false)
    void run({ op: 'list' })
  }, [active, run])

  const installedById = useMemo(() => new Map(installed?.map((item) => [item.id, item])), [installed])
  const messages = new Set(
    browsing
      ? [
          ...catalogWarnings.map((message) => {
            const tier = message.startsWith('community:')
              ? 'community'
              : message.startsWith('official:')
                ? 'official'
                : null
            if (!tier || message.includes('invalid entries skipped')) return message
            return `${source(tier, copy)}${copy('目录加载失败', ' catalog unavailable')} · ${message.slice(message.indexOf(':') + 1)}`
          }),
          ...warnings
        ]
      : warnings
  )
  return {
    installed,
    installedById,
    catalog,
    browsing,
    setBrowsing,
    run,
    busy,
    error,
    cancelled,
    messages,
    report,
    importRevision
  }
}

export function OrcaPlugins({ active, copy }: { active: boolean; copy: Copy }): ReactElement | null {
  const {
    installed,
    installedById,
    catalog,
    browsing,
    setBrowsing,
    run,
    busy,
    error,
    cancelled,
    messages,
    report,
    importRevision
  } = useOrcaPlugins(active, copy)
  if (!active) return null
  const summary = report?.importSummary
  const loading = busy !== null
  return (
    <section
      aria-label={copy('Orca 插件', 'Orca plugins')}
      aria-busy={loading}
      className="min-h-0 flex-1 overflow-auto p-5 text-[12px] text-ds-muted"
    >
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-[14px] font-semibold text-ds-ink">
            {browsing ? copy('Orca 插件市场', 'Orca Marketplace') : copy('Orca 插件', 'Orca plugins')}
          </h2>
          <button
            className={`${button} bg-ds-subtle text-ds-ink`}
            type="button"
            disabled={loading}
            onClick={() => void run({ op: 'importOrca' })}
            title={copy('复制本机 Orca 已安装的插件，默认禁用', 'Copy installed Orca plugins without enabling them')}
          >
            <Import aria-hidden size={14} />
            {copy('从 Orca 一键导入', 'Import from Orca')}
          </button>
          <button className={button} type="button" disabled={loading} onClick={() => void run({ op: 'import' })}>
            <FolderCode aria-hidden size={14} />
            {copy('导入本地文件夹', 'Import local folder')}
          </button>
          <button className={button} type="button" disabled={loading} onClick={() => void run({ op: 'catalog' })}>
            <Download aria-hidden size={14} />
            {catalog ? copy('刷新目录', 'Refresh catalog') : copy('插件市场', 'Marketplace')}
          </button>
          <button className={button} type="button" disabled={loading} onClick={() => void run({ op: 'list' })}>
            <RefreshCw aria-hidden size={14} />
            {copy('刷新已安装', 'Refresh installed')}
          </button>
        </div>
        <div className="flex items-start gap-3 rounded-xl border border-amber-300/60 bg-amber-50/70 p-3 text-[11.5px] leading-5 text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/20 dark:text-amber-100">
          <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            {copy(
              '目录仅列出候选插件，不代表安全或兼容。Worker 会执行第三方代码，不是安全沙箱。请只安装可信来源的插件，启用前核对权限。',
              'Catalog entries are candidates, not assurances of safety or compatibility. Workers run third-party code and are not security sandboxes. Install only from trusted sources and review permissions before enabling.'
            )}
          </p>
        </div>
        {loading && (
          <p role="status">
            {busy === 'catalog'
              ? copy('正在下载目录…', 'Downloading catalog…')
              : busy === 'list'
                ? copy('正在读取已安装插件…', 'Loading installed plugins…')
                : busy === 'install'
                  ? copy('正在下载并校验…', 'Downloading and checking…')
                  : copy('正在处理…', 'Working…')}
          </p>
        )}
        {cancelled && <p role="status">{copy('操作已取消。', 'Operation cancelled.')}</p>}
        {summary && (
          <p role="status" className="text-ds-ink">
            {copy(
              `已导入 ${summary.imported} 个，已安装跳过 ${summary.existing} 个，失败 ${summary.failed} 个。`,
              `Imported: ${summary.imported}. Already installed: ${summary.existing}. Failed: ${summary.failed}.`
            )}
            {summary.imported > 0 &&
              copy('新插件默认禁用，请按需启用。', ' New plugins are disabled until you enable them.')}
          </p>
        )}
        {error !== null && (
          <p role="alert" className="break-words text-ds-danger">
            {copy('Orca 操作失败：', 'Orca request failed: ')}
            {error}
          </p>
        )}
        {messages.size > 0 && (
          <ul role="status" className={`max-h-32 overflow-auto break-words ${warning}`}>
            {[...messages].map((message) => (
              <li key={message}>
                {copy('警告：', 'Warning: ')}
                {boundedPlainText(message, 2048)}
              </li>
            ))}
          </ul>
        )}
        {catalog && (
          <div className="flex flex-wrap gap-2">
            {([false, true] as const).map((showCatalog) => (
              <button
                key={String(showCatalog)}
                type="button"
                disabled={loading}
                aria-pressed={browsing === showCatalog}
                onClick={() => setBrowsing(showCatalog)}
                className={`${button} ${browsing === showCatalog ? 'bg-ds-subtle text-ds-ink' : ''}`}
              >
                {showCatalog ? copy('插件市场', 'Marketplace') : copy('已安装', 'Installed')} (
                {showCatalog ? catalog.length : installed?.length})
              </button>
            ))}
          </div>
        )}
        {installed && (
          <OrcaList
            key={browsing ? 'catalog' : `installed-${importRevision}`}
            items={browsing ? (catalog ?? []) : installed}
            catalog={browsing}
            installedById={installedById}
            busy={loading}
            run={run}
            copy={copy}
          />
        )}
      </div>
    </section>
  )
}

type Controls = { busy: boolean; run: Run; copy: Copy }

export function OrcaList({
  compact = false,
  items,
  catalog,
  installedById,
  busy,
  run,
  copy
}: Controls & {
  compact?: boolean
  items: OrcaListing[]
  catalog: boolean
  installedById: Map<string, OrcaInstalled>
}): ReactElement {
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState('')
  const [execution, setExecution] = useState('')
  const [page, setPage] = useState(0)
  const [preflight, setPreflight] = useState(catalog ? 'candidate' : '')
  const [category, setCategory] = useState('')
  const [detail, setDetail] = useState('')
  const [added, setAdded] = useState('')
  const anchor = useRef<HTMLDivElement>(null)
  const selected = installedById.get(detail) ?? items.find((i) => i.id === detail)
  const show = (id: string) => {
    setDetail(id)
    if (id) anchor.current?.scrollIntoView?.({ block: 'start' })
  }
  async function marketRun(req: OrcaRequest) {
    setAdded('')
    const result = await run(req)
    if (!result || result.cancelled) return
    if (req.op === 'install') {
      setAdded(req.id)
      anchor.current?.scrollIntoView?.({ block: 'start' })
    }
    if (req.op === 'uninstall') setDetail('')
  }
  const reset = () => {
    setTier('')
    setQuery('')
    setExecution('')
    setCategory('')
    setPreflight(catalog ? 'candidate' : '')
    setPage(0)
  }
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase()
    return items.filter(
      (item) =>
        (!category || categoryOf(item).en === category) &&
        (!tier || tier === item.tier) &&
        (!execution || execution === item.execution) &&
        (!preflight || item.blocked === (preflight === 'blocked')) &&
        (!term ||
          [item.name, item.id, item.description, ...item.kinds].some((value) => value.toLowerCase().includes(term)))
    )
  }, [items, query, tier, execution, preflight, category])
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1)
  const current = Math.min(page, lastPage)
  const start = current * pageSize
  const search = copy('搜索名称、ID、描述或类型', 'Search name, ID, description or kind')
  if (!items.length)
    return (
      <p>
        {catalog
          ? copy('目录中没有候选插件。', 'No candidates in the catalog.')
          : copy('尚未安装 Orca 插件。', 'No Orca plugins installed.')}
      </p>
    )
  return (
    <div
      ref={anchor}
      className={catalog ? 'om-market space-y-3' : 'space-y-3'}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && detail) {
          e.stopPropagation()
          show('')
        }
      }}
    >
      {catalog && added && installedById.has(added) && (
        <div role="status" className="rounded-lg bg-emerald-500/10 p-2 text-ds-ink">
          {copy('已安装，默认停用：', 'Installed, disabled: ')}
          {boundedPlainText(installedById.get(added)?.name, 200)}{' '}
          {detail !== added && (
            <button className="om-cta" onClick={() => show(added)}>
              {copy('查看并启用', 'Review and enable')}
            </button>
          )}
        </div>
      )}
      {catalog && selected ? (
        <>
          <button type="button" className={button} onClick={() => show('')}>
            {copy('‹ 返回市场', '‹ Back to market')}
          </button>
          {selected.execution === 'trusted-worker' && (
            <p className={warning}>
              {copy(
                'Worker 可读写本机文件、联网和执行命令，宿主授权不能限制 Node 访问。',
                'Workers can read and write files, use the network and run commands regardless of host grants.'
              )}
            </p>
          )}
          <OrcaCard
            item={selected}
            installed={installedById.get(detail)}
            catalog={!installedById.has(detail)}
            busy={busy}
            run={marketRun}
            copy={copy}
          />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${field} flex-1 basis-52`}
              type="search"
              aria-label={search}
              placeholder={search}
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value)
                setPage(0)
              }}
            />
            <select
              className={field}
              aria-label={copy('来源', 'Source')}
              value={tier}
              onChange={(event) => {
                setTier(event.currentTarget.value)
                setPage(0)
              }}
            >
              <option value="">{copy('全部来源', 'All sources')}</option>
              {tiers
                .filter((t) => !catalog || t !== 'local')
                .map((value) => (
                  <option key={value} value={value}>
                    {source(value, copy)}
                  </option>
                ))}
            </select>
            {!compact && (
              <select
                className={field}
                aria-label={copy('执行方式', 'Execution')}
                value={execution}
                onChange={(event) => {
                  setExecution(event.currentTarget.value)
                  setPage(0)
                }}
              >
                <option value="">{copy('全部执行方式', 'All execution modes')}</option>
                {executions.map((value) => (
                  <option key={value} value={value}>
                    {executionLabel(value, copy)}
                  </option>
                ))}
              </select>
            )}
            {catalog && !compact && (
              <select
                className={field}
                aria-label={copy('兼容性预检', 'Preflight')}
                value={preflight}
                onChange={(event) => {
                  setPreflight(event.currentTarget.value)
                  setPage(0)
                }}
              >
                <option value="">{copy('全部预检结果', 'All preflight results')}</option>
                <option value="candidate">{copy('通过预检（待验证）', 'Passed preflight (unverified)')}</option>
                <option value="blocked">{copy('已阻止', 'Blocked')}</option>
              </select>
            )}
            {catalog && (
              <div className="om-categories flex w-full flex-wrap items-center gap-1 border-b border-ds-border-muted pb-2">
                {[{ zh: '全部', en: '' }, ...categories].map((c) => (
                  <button
                    key={c.en}
                    aria-pressed={category === c.en}
                    onClick={() => {
                      setCategory(c.en)
                      setPage(0)
                    }}
                  >
                    {copy(c.zh, c.en || 'All')}
                  </button>
                ))}
              </div>
            )}
            {compact && (
              <label className="inline-flex items-center gap-1 text-[11px]">
                <input
                  type="checkbox"
                  checked={preflight === 'candidate'}
                  onChange={(e) => {
                    setPreflight(e.target.checked ? 'candidate' : '')
                    setPage(0)
                  }}
                />
                {copy('仅看通过预检', 'Passed only')}
              </label>
            )}
            <span aria-live="polite" className="text-[11px] tabular-nums">
              {matches.length
                ? `${start + 1}–${Math.min(start + pageSize, matches.length)} / ${matches.length}`
                : copy('无匹配结果', 'No matches')}
            </span>
            {lastPage > 0 && (
              <>
                <button type="button" className={button} disabled={!current} onClick={() => setPage(current - 1)}>
                  {copy('上一页', 'Previous')}
                </button>
                <button
                  type="button"
                  className={button}
                  disabled={current === lastPage}
                  onClick={() => setPage(current + 1)}
                >
                  {copy('下一页', 'Next')}
                </button>
              </>
            )}
          </div>
          {catalog && (
            <p className="text-[11px]">
              {copy(
                `共 ${items.length} 个 · ${items.filter((i) => !i.blocked).length} 个通过预检`,
                `Total ${items.length} · ${items.filter((i) => !i.blocked).length} passed`
              )}
              {compact && copy('，不保证安全或完全兼容。', ' · Safety and compatibility not guaranteed.')}
            </p>
          )}
          {!matches.length && (
            <button className={button} onClick={reset}>
              {copy('重置筛选', 'Reset filters')}
            </button>
          )}
          <div className={catalog ? 'om-grid' : 'space-y-3'}>
            {matches
              .slice(start, start + pageSize)
              .map((item) =>
                catalog ? (
                  <OrcaMarketCard
                    key={item.id}
                    item={item}
                    installed={installedById.has(item.id)}
                    busy={busy}
                    copy={copy}
                    origin={source(item.tier, copy)}
                    execution={executionLabel(item.execution, copy)}
                    open={() => show(item.id)}
                    install={() => marketRun({ op: 'install', id: item.id })}
                  />
                ) : (
                  <OrcaCard
                    key={item.id}
                    item={item}
                    catalog={false}
                    installed={installedById.get(item.id)}
                    busy={busy}
                    run={run}
                    copy={copy}
                  />
                )
              )}
          </div>
        </>
      )}
    </div>
  )
}

export function OrcaCard({
  item,
  catalog,
  installed,
  busy,
  run,
  copy
}: Omit<Controls, 'run'> & {
  run: (request: OrcaRequest) => void
  item: OrcaListing
  catalog: boolean
  installed?: OrcaInstalled
}): ReactElement {
  const { id, blocked } = item
  const plugin = catalog ? undefined : installed
  const runnable = plugin?.enabled && !plugin.error && !blocked
  return (
    <article
      data-orca-id={id}
      className="space-y-2 break-words rounded-xl border border-ds-border bg-ds-card p-4 text-[11px] leading-5"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="text-[13px] font-semibold text-ds-ink">
            <bdi>{boundedPlainText(item.name, 200) || id}</bdi>
          </h3>
          <div className="flex flex-wrap gap-x-3 text-ds-faint">
            <bdi>{boundedPlainText(id, 512)}</bdi>
            <span>v{boundedPlainText(item.version, 80)}</span>
            <span>{source(item.tier, copy)}</span>
            <span className={item.execution === 'trusted-worker' ? warning : ''}>
              {executionLabel(item.execution, copy)}
            </span>
            {item.license && <span>{boundedPlainText(item.license, 120)}</span>}
            {item.minimumOrca && <span>Orca ≥ {boundedPlainText(item.minimumOrca, 64)}</span>}
            <span>{boundedPlainText(item.kinds.join(' · '), 512)}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {blocked && <strong className="text-ds-danger">{copy('已阻止', 'Blocked')}</strong>}
          {plugin ? (
            <>
              <span
                className={`rounded-lg px-2 py-1 font-semibold ${runnable ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-ds-subtle'}`}
              >
                {plugin.enabled ? copy('已启用', 'Enabled') : copy('已禁用', 'Disabled')}
              </span>
              <button
                type="button"
                className={button}
                disabled={busy || (blocked && !plugin.enabled)}
                onClick={() => run({ op: plugin.enabled ? 'disable' : 'enable', id })}
              >
                {plugin.enabled ? copy('禁用', 'Disable') : copy('启用', 'Enable')}
              </button>
              <button
                type="button"
                className={`${button} text-ds-danger`}
                disabled={busy}
                onClick={() => run({ op: 'uninstall', id })}
              >
                <Trash2 aria-hidden size={13} />
                {copy('卸载', 'Uninstall')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={button}
              disabled={busy || blocked || Boolean(installed)}
              onClick={() => run({ op: 'install', id })}
            >
              {installed ? copy('已安装', 'Installed') : copy('安装', 'Install')}
            </button>
          )}
        </div>
      </div>
      {item.description && <p>{boundedPlainText(item.description, 1024)}</p>}
      {item.capabilities?.length && (!plugin || blocked) ? (
        <p className="whitespace-pre-line">
          {copy('声明权限：', 'Requested permissions: ')}
          {boundedPlainText(item.capabilities.map(cap => permissionLabel(cap, copy)).join('\n'), 2048)}
        </p>
      ) : null}
      {plugin && !blocked && plugin.capabilities.length > 0 && (
        <fieldset disabled={busy || plugin.enabled} className="flex flex-wrap gap-3">
          <legend>
            {copy('宿主授权（禁用后可修改，启用时确认）', 'Host grants (disable to edit, confirm on enable)')}
          </legend>
          {plugin.capabilities.map((cap) => {
            const grants = plugin.grants ?? plugin.capabilities
            return (
              <label key={cap} className="inline-flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={grants.includes(cap)}
                  onChange={(e) =>
                    run({
                      op: 'grants',
                      id,
                      grants: e.currentTarget.checked ? [...grants, cap] : grants.filter((g) => g !== cap)
                    })
                  }
                />
                {permissionLabel(cap, copy)}
              </label>
            )
          })}
          {item.execution === 'trusted-worker' && (
            <p className={warning}>
              {copy('关闭宿主权限不能限制 Node 直接访问系统。', 'Host grants do not restrict Node system access.')}
            </p>
          )}
        </fieldset>
      )}
      {plugin && (plugin.updateVersion || plugin.canRollback) && (
        <div className="flex flex-wrap items-center gap-2">
          {plugin.updateVersion && (
            <button
              type="button"
              className={button}
              disabled={busy || plugin.enabled}
              onClick={() => run({ op: 'update', id })}
            >
              {copy('更新至', 'Update to')} {plugin.updateVersion}
            </button>
          )}
          {plugin.canRollback && (
            <button
              type="button"
              className={button}
              disabled={busy || plugin.enabled}
              onClick={() => run({ op: 'rollback', id })}
            >
              {copy('回滚上个版本', 'Restore previous version')}
            </button>
          )}
          {copy('先禁用，切换版本后需重新选择权限。', 'Disable first. Select grants again after switching.')}
        </div>
      )}
      {item.issues.map((issue, index) => (
        <p key={index} className={warning}>
          {copy('问题：', 'Issue: ')}
          {boundedPlainText(issueLabel(issue, copy), 2048)}
        </p>
      ))}
      {plugin?.error && (
        <p className="text-ds-danger">
          {copy('错误：', 'Error: ')}
          {boundedPlainText(plugin.error, 4096)}
        </p>
      )}
      {plugin && (plugin.panels.length > 0 || plugin.commands.length > 0) && (
        <div className="flex flex-wrap gap-2 border-t border-ds-border-muted pt-2">
          {(['panel', 'command'] as const).map((op) =>
            (op === 'panel' ? plugin.panels : plugin.commands).map((action) => (
              <button
                key={`${op}:${action.id}`}
                type="button"
                className={button}
                disabled={busy || !runnable}
                onClick={() => run({ op, id, action: action.id })}
              >
                {op === 'panel' ? <PanelTop aria-hidden size={13} /> : <Terminal aria-hidden size={13} />}
                {op === 'panel' ? copy('打开面板：', 'Open panel: ') : copy('运行命令：', 'Run command: ')}
                <bdi>{boundedPlainText(action.title || action.id, 200)}</bdi>
              </button>
            ))
          )}
        </div>
      )}
    </article>
  )
}
