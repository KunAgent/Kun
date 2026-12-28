import type { OrcaInstalled, OrcaListing, OrcaRequest } from '@shared/orca'
import { ArrowRight, ChevronLeft, Ellipsis, FolderOpen, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { OrcaCard, OrcaList, executionLabel, source, useOrcaPlugins } from './OrcaPlugins'
import { boundedPlainText } from './safe-text'
import './orca-side.css'

type Copy = (zh: string, en: string) => string
const page = 40

export default function OrcaSidePanel({ active }: { active: boolean }) {
  const { i18n } = useTranslation()
  const zh = i18n.language.toLowerCase().startsWith('zh')
  const copy = useCallback((chinese: string, english: string) => (zh ? chinese : english), [zh])
  const state = useOrcaPlugins(active, copy)
  return active ? <Toolbox state={state} copy={copy} /> : null
}

function Toolbox({ state, copy }: { state: ReturnType<typeof useOrcaPlugins>; copy: Copy }) {
  const { installed, installedById, catalog, browsing, busy, error, messages, report, cancelled } = state
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState('')
  const [limit, setLimit] = useState(page)
  const [detail, setDetail] = useState('')
  const [menu, setMenu] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [feedback, setFeedback] = useState('')
  const locked = busy !== null
  const selected = installedById.get(detail)
  const summary = !dismissed && report?.importSummary
  const reset = () => {
    setQuery('')
    setTier('')
    setLimit(page)
  }
  const home = (discover: boolean) => {
    if (discover && !catalog && !locked) void run({ op: 'catalog' })
    state.setBrowsing(discover)
    setDetail('')
    setMenu(false)
    setFeedback('')
    reset()
  }
  async function run(request: OrcaRequest) {
    setMenu(false)
    setFeedback('')
    setDismissed(false)
    const result = await state.run(request)
    if (!result || result.cancelled) return
    switch (request.op) {
      case 'import':
      case 'importOrca':
        home(false)
        if (!result.importSummary) setFeedback(copy('已安装，请按需启用。', 'Installed. Enable when ready.'))
        break
      case 'uninstall':
      case 'enable':
      case 'disable':
        setDetail('')
        setFeedback(
          request.op === 'enable'
            ? copy('已启用', 'Enabled')
            : request.op === 'disable'
              ? copy('已停用', 'Disabled')
              : copy('已卸载', 'Uninstalled')
        )
        break
      case 'list':
      case 'catalog':
        if (request.op === 'list') setFeedback(copy('已刷新', 'Refreshed'))
    }
  }
  const term = query.trim().toLowerCase()
  const matches =
    installed?.filter(
      (item) =>
        (!tier || item.tier === tier) &&
        (!term || [item.name, item.id, item.description, ...item.kinds].some((v) => v.toLowerCase().includes(term)))
    ) ?? []
  function group(label: string, items: OrcaListing[], enabled = false) {
    if (!items.length) return null
    return (
      <section>
        <h3 className="orca-label">
          {enabled && <i />}
          {label} <span>{items.length}</span>
        </h3>
        {items.slice(0, limit).map((item) => (
          <PluginRow
            key={item.id}
            item={item}
            plugin={installedById.get(item.id)}
            copy={copy}
            locked={locked}
            open={() => setDetail(item.id)}
            run={run}
          />
        ))}
        {items.length > limit && (
          <button className="orca-link" onClick={() => setLimit(limit + page)}>
            {copy('显示更多', 'Show more')}
          </button>
        )}
      </section>
    )
  }
  const title = browsing ? copy('插件市场', 'Marketplace') : copy('已安装', 'Installed')
  const importLabel = copy('从 Orca 一键导入', 'Import from Orca')
  const local = copy('导入本地文件夹…', 'Import local folder…')
  const refresh = browsing ? copy('刷新目录', 'Refresh catalog') : copy('刷新列表', 'Refresh list')
  return (
    <section
      className="orca-tools flex h-full min-h-0 min-w-0 flex-col text-ds-muted"
      aria-label={copy('插件', 'Plugins')}
      aria-busy={locked}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (menu || selected)) {
          e.stopPropagation()
          if (menu) setMenu(false)
          else setDetail('')
        }
      }}
    >
      <header className="border-b border-ds-border-muted">
        {selected ? (
          <button onClick={() => setDetail('')}>
            <ChevronLeft size={15} />
            {title}
          </button>
        ) : (
          <>
            <button aria-pressed={!browsing} disabled={locked} onClick={() => home(false)}>
              {copy('已安装', 'Installed')}{' '}
              <span className="rounded-md bg-ds-subtle px-1.5 text-[11px]">{installed?.length ?? '–'}</span>
            </button>
            <button
              aria-pressed={browsing}
              disabled={locked}
              onClick={() => home(true)}
              title={copy('从 GitHub 加载官方与社区目录', 'Load official and community catalogs from GitHub')}
            >
              {copy('插件市场', 'Marketplace')}
            </button>
            <div
              className="relative ml-auto"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false)
              }}
            >
              <button
                className="orca-icon"
                aria-label={copy('更多操作', 'More actions')}
                aria-expanded={menu}
                disabled={locked}
                onClick={() => setMenu(!menu)}
              >
                <Ellipsis size={17} />
              </button>
              {menu && (
                <div className="orca-menu absolute right-0 z-10 rounded-xl border border-ds-border bg-ds-card p-1 shadow-lg">
                  <button onClick={() => run({ op: 'importOrca' })}>{importLabel}</button>
                  <button onClick={() => run({ op: 'import' })}>{local}</button>
                  <button onClick={() => run({ op: browsing ? 'catalog' : 'list' })}>{refresh}</button>
                </div>
              )}
            </div>
          </>
        )}
      </header>
      <div key={selected?.id ?? String(browsing)} className="orca-body min-h-0 flex-1 overflow-auto">
        {error !== null && (
          <p role="alert" className="text-ds-danger">
            {error}
          </p>
        )}
        {(locked || cancelled || feedback) && (
          <p role="status">
            {locked
              ? busy === 'importOrca'
                ? copy('正在检查 Orca 插件…', 'Checking Orca plugins…')
                : busy === 'catalog'
                  ? copy('正在加载官方与社区目录…', 'Loading official and community listings…')
                  : busy === 'install'
                    ? copy('正在下载并校验…', 'Downloading and checking…')
                    : copy('处理中…', 'Working…')
              : cancelled
                ? copy('操作已取消', 'Operation cancelled')
                : feedback}
          </p>
        )}
        {messages.size > 0 && !report?.importItems?.length && (
          <ul role="status" className="max-h-32 overflow-auto text-amber-800 dark:text-amber-200">
            {browsing && catalog && (
              <li>
                <button className="orca-action" disabled={locked} onClick={() => run({ op: 'catalog' })}>
                  {copy('重试', 'Retry')}
                </button>
              </li>
            )}
            {[...messages].map((m) => (
              <li key={m}>{boundedPlainText(m, 2048)}</li>
            ))}
          </ul>
        )}
        {browsing ? (
          catalog ? (
            <OrcaList
              compact
              items={catalog}
              catalog
              installedById={installedById}
              busy={locked}
              run={state.run}
              copy={copy}
            />
          ) : (
            !locked && (
              <button className="orca-action" onClick={() => run({ op: 'catalog' })}>
                {copy('重试', 'Retry')}
              </button>
            )
          )
        ) : selected ? (
          <>
            {selected.execution === 'trusted-worker' && (
              <p className="mb-3 rounded-lg bg-amber-500/10 p-3 text-amber-800 dark:text-amber-200">
                {copy(
                  '仅启用你信任的代码。Worker 可直接读写文件、联网和执行命令，宿主授权无法限制 Node 权限。',
                  'Only enable trusted code. Workers can read and write files, use the network and run commands regardless of host grants.'
                )}
              </p>
            )}
            <OrcaCard
              item={selected}
              installed={installedById.get(detail)}
              catalog={browsing}
              copy={copy}
              busy={locked}
              run={run}
            />
          </>
        ) : (
          <>
            {!browsing &&
              (summary ? (
                <div className="orca-result rounded-xl bg-emerald-500/10 p-3">
                  <button
                    className="orca-icon float-right"
                    aria-label={copy('关闭', 'Dismiss')}
                    onClick={() => setDismissed(true)}
                  >
                    <X size={14} />
                  </button>
                  <p role="status" className="font-semibold text-ds-ink">
                    {copy(
                      `已导入 ${summary.imported} 个，跳过 ${summary.existing} 个，未导入 ${summary.failed} 个。`,
                      `Imported: ${summary.imported}. Already installed: ${summary.existing}. Failed: ${summary.failed}.`
                    )}
                  </p>
                  {summary.imported > 0 && copy('新插件默认停用。', 'New plugins are disabled.')}
                  {report?.importItems?.length ? (
                    <details open>
                      <summary className="cursor-pointer">{copy('查看结果', 'View results')}</summary>
                      <ul className="max-h-40 overflow-auto">
                        {report.importItems.map((entry) => (
                          <li key={entry.id} className="py-1">
                            {entry.status === 'imported' ? (
                              <button className="orca-link" onClick={() => setDetail(entry.id)}>
                                {entry.id}
                              </button>
                            ) : (
                              entry.id
                            )}{' '}
                            ·{' '}
                            {
                              {
                                existing: copy('已安装，跳过', 'Skipped'),
                                imported: copy('已导入', 'Imported'),
                                failed: copy('失败', 'Failed'),
                                incompatible: copy('不兼容', 'Incompatible')
                              }[entry.status]
                            }
                            {'reason' in entry && <p>{boundedPlainText(entry.reason, 256)}</p>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              ) : (
                <button
                  className="orca-promo"
                  aria-label={importLabel}
                  disabled={locked}
                  onClick={() => run({ op: 'importOrca' })}
                >
                  <b>
                    {importLabel}
                    <ArrowRight size={15} />
                  </b>
                  <small>{copy('复制本机插件，默认不启用', 'Copy local plugins, disabled by default')}</small>
                </button>
              ))}
            {!browsing && (
              <>
                <div className="flex gap-2">
                  <label className="flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-lg bg-ds-subtle px-2.5 focus-within:ring-1 focus-within:ring-indigo-400">
                    <Search size={15} />
                    <input
                      className="min-w-0 flex-1 bg-transparent text-ds-ink outline-none"
                      type="search"
                      aria-label={copy('搜索插件', 'Search plugins')}
                      placeholder={copy('搜索插件', 'Search plugins')}
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value)
                        setLimit(page)
                      }}
                    />
                  </label>
                  <label className="relative grid size-[34px] place-items-center rounded-lg border border-ds-border focus-within:ring-1 focus-within:ring-indigo-400">
                    <SlidersHorizontal size={15} className={tier ? 'orca-link' : ''} />
                    <select
                      aria-label={copy('来源', 'Source')}
                      className="absolute inset-0 w-full cursor-pointer opacity-0"
                      value={tier}
                      onChange={(e) => {
                        setTier(e.target.value)
                        setLimit(page)
                      }}
                    >
                      <option value="">{copy('全部来源', 'All sources')}</option>
                      {(['official', 'community', 'local'] as const).map((t) => (
                        <option key={t} value={t}>
                          {source(t, copy)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {group(
                  copy('已启用', 'Enabled'),
                  matches.filter((i) => installedById.get(i.id)?.enabled),
                  true
                )}
                {group(
                  copy('已停用', 'Disabled'),
                  matches.filter((i) => !installedById.get(i.id)?.enabled)
                )}
                {!matches.length && installed && (
                  <div className="py-10 text-center">
                    <h3 className="mb-2 font-semibold text-ds-ink">
                      {query || tier
                        ? copy('没有匹配的插件', 'No matching plugins')
                        : browsing
                          ? copy('目录为空', 'Empty catalog')
                          : copy('还没有插件', 'No plugins yet')}
                    </h3>
                    {query || tier ? (
                      <button className="orca-link" onClick={reset}>
                        {copy('重置筛选', 'Reset filters')}
                      </button>
                    ) : (
                      !browsing && (
                        <button
                          className="orca-link"
                          onClick={() => home(true)}
                          title={copy(
                            '从 GitHub 加载官方与社区目录',
                            'Load official and community catalogs from GitHub'
                          )}
                        >
                          {copy('浏览插件市场', 'Browse marketplace')}
                        </button>
                      )
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
      {!selected && (
        <footer className="flex items-center justify-between border-t border-ds-border-muted">
          {browsing ? (
            <span>{copy('Orca 公开目录', 'Orca public catalog')}</span>
          ) : (
            <button disabled={locked} onClick={() => run({ op: 'import' })}>
              <FolderOpen size={14} />
              {local}
            </button>
          )}
          <button
            className="orca-icon"
            aria-label={refresh}
            title={refresh}
            disabled={locked}
            onClick={() => run({ op: browsing ? 'catalog' : 'list' })}
          >
            <RefreshCw size={14} />
          </button>
        </footer>
      )}
    </section>
  )
}

function PluginRow({
  item,
  plugin,
  copy,
  locked,
  open,
  run
}: {
  item: OrcaListing
  plugin?: OrcaInstalled
  copy: Copy
  locked: boolean
  open: () => void
  run: (request: OrcaRequest) => void
}) {
  const { id, blocked, execution } = item
  const name = boundedPlainText(item.name, 200) || id
  const panel = plugin?.panels[0]
  const action = panel ?? plugin?.commands[0]
  const enabled = plugin?.enabled
  const worker = execution === 'trusted-worker'
  const problem = blocked ? copy('不兼容', 'Incompatible') : plugin?.error ? copy('启动失败', 'Startup failed') : ''
  const label =
    action &&
    (panel ? copy('打开面板：', 'Open panel: ') : copy('运行命令：', 'Run command: ')) +
      boundedPlainText(action.title || action.id, 200)
  return (
    <article className="orca-row border-b border-ds-border-muted last:border-0">
      <button className="orca-entry" onClick={open} title={name}>
        <span className="orca-tile" data-mode={execution}>
          {Array.from(name)[0]}
        </span>
        <span className="min-w-0">
          <b className="block truncate text-[13px] font-semibold text-ds-ink">{name}</b>
          <small className={`block truncate ${problem || worker ? 'text-amber-700 dark:text-amber-300' : ''}`}>
            {problem || executionLabel(execution, copy)} · {source(item.tier, copy)}
          </small>
        </span>
      </button>
      {!enabled ? (
        <button
          className="orca-action"
          disabled={locked || blocked}
          onClick={worker ? open : () => run({ op: 'enable', id })}
        >
          {worker ? copy('授权', 'Review') : copy('启用', 'Enable')}
        </button>
      ) : null}
      {enabled && action && (
        <button
          className="orca-action"
          disabled={locked || !enabled || !!problem}
          title={label}
          aria-label={label}
          onClick={() => run({ op: panel ? 'panel' : 'command', id, action: action.id })}
        >
          {panel ? copy('打开', 'Open') : copy('运行', 'Run')}
        </button>
      )}
      <button className="orca-icon" aria-label={`${copy('插件详情', 'Details')}: ${name}`} onClick={open}>
        <Ellipsis size={16} />
      </button>
    </article>
  )
}
