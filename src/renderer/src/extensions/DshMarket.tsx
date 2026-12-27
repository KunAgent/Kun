import { useState, useRef } from 'react'
import type { DshRelease, DshReport, DshResource, DshResult } from '@shared/dsh-market'
import {
  auditMcpConfigSupplyChain,
  buildRemoteMcpServer,
  buildStdioMcpServer,
  mergeMcpJsonConfig,
  parseMcpJsonConfig,
  isJsonRecord
} from '../components/plugin-marketplace-config'

const control = 'min-w-0 rounded-lg border border-ds-border bg-ds-card px-3 py-2 text-ds-ink disabled:opacity-50'
const primary = 'rounded-lg bg-accent px-3 py-2 font-semibold text-white disabled:opacity-50'
const line = 'flex flex-wrap items-center gap-2'
export function mergeDshServer(content: string, resource: Extract<DshResource, { kind: 'mcp' }>) {
  const { server, id } = resource
  const config = 'url' in server ? buildRemoteMcpServer(server.url) : buildStdioMcpServer(server.command, server.args)
  const fragment = { servers: { [id]: { ...config, enabled: false } } }
  const audit = auditMcpConfigSupplyChain(fragment)
  if (!audit.ok) throw Error(audit.errors.join('\n'))
  const current = parseMcpJsonConfig(content)
  const nested =
    isJsonRecord(current.capabilities) && isJsonRecord(current.capabilities.mcp) ? current.capabilities.mcp : undefined
  if (current.servers !== undefined && nested?.servers !== undefined) throw Error('Ambiguous MCP config')
  const target = nested?.servers !== undefined ? nested : current
  if (target.servers !== undefined && !isJsonRecord(target.servers)) throw Error('Invalid servers')
  const merged = mergeMcpJsonConfig(JSON.stringify(target), fragment)
  if (merged.alreadyExists) throw Error(`Already installed / 已存在: ${id}`)
  if (target === current) return merged.text
  target.servers = parseMcpJsonConfig(merged.text).servers
  return JSON.stringify(current, null, 2) + '\n'
}
export function DshMarket({ workspaceRoot, zh }: { workspaceRoot: string; zh: boolean }) {
  const t = (cn: string, en: string) => (zh ? cn : en)
  const [query, setQuery] = useState(''),
    [index, setIndex] = useState(''),
    [custom, setCustom] = useState(false)
  const [results, setResults] = useState<Extract<DshResult, { items: unknown }>>()
  const [offset, setOffset] = useState(0)
  const [detail, setDetail] = useState<{ item: DshRelease; report: DshReport }>()
  const [resource, setResource] = useState<DshResource>()
  const [roots, setRoots] = useState<string[]>([]),
    [root, setRoot] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const lock = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  async function run(operation: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
    } catch (e) {
      setError((e instanceof Error ? e.message : String(e)).slice(0, 600))
    } finally {
      lock.current = false
      setBusy(false)
      body.current?.scrollTo?.(0, 0)
    }
  }
  function clear() {
    setResults(undefined)
    setError('')
    setNotice('')
  }
  function search(from: number) {
    return run(async () => {
      if (custom && !index.trim()) throw Error(t('请输入 HTTPS 索引地址', 'Enter an HTTPS index URL'))
      const result = await window.kunGui.dshMarket({
        op: 'search',
        query,
        index: custom ? index.trim() : undefined,
        locale: zh ? 'zh' : 'en',
        offset: from
      })
      if ('items' in result) {
        setResults(result)
        setOffset(from)
      }
    })
  }
  function inspect(item: DshRelease) {
    return run(async () => {
      const result = await window.kunGui.dshMarket({ op: 'inspect', release: item })
      if ('report' in result) setDetail({ item, report: result.report })
    })
  }
  function preview(r: DshResource) {
    return run(async () => {
      if (r.kind === 'skill') {
        const list = await window.kunGui.listSkillRoots(workspaceRoot || undefined)
        if (!list.ok) throw Error(list.message)
        const paths = list.roots.filter((x) => x.enabled && x.writable !== false).map((x) => x.path)
        setRoots(paths)
        setRoot('')
      }
      setResource(r)
    })
  }
  function save(r: DshResource) {
    return run(async () => {
      if (r.kind === 'skill') {
        if (!root || !roots.includes(root)) throw Error('Select a skill root')
        const result = await window.kunGui.saveSkillFile(root, r.id, r.content, undefined, true)
        if (!result.ok) throw Error(result.message)
        setNotice(t('已新建技能：', 'Skill created: ') + result.path)
      } else {
        const { content } = await window.kunGui.getKunConfigFile()
        await window.kunGui.setKunConfigFile(mergeDshServer(content, r), content)
        setNotice(
          t(
            '已保存为停用状态，请在 MCP 管理中复核后启用：',
            'Saved disabled. Review in MCP settings before enabling: '
          ) + r.id
        )
      }
      setResource(undefined)
    })
  }
  const report = detail?.report
  if (typeof window.kunGui?.dshMarket !== 'function')
    return <p className="p-5">{t('需要 Kun 桌面版', 'Requires Kun desktop')}</p>
  return (
    <div ref={body} className="min-h-0 flex-1 overflow-auto p-5 text-[12px] text-ds-muted [overflow-wrap:anywhere]">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className={line}>
          {detail && (
            <button
              className={control}
              disabled={busy}
              onClick={() => {
                setError('')
                setNotice('')
                if (resource) setResource(undefined)
                else setDetail(undefined)
              }}
            >
              ‹ {t('返回', 'Back')}
            </button>
          )}
          <h2 className="text-[16px] font-semibold text-ds-ink">
            {detail ? `${detail.item.name}@${detail.item.version}` : t('DSH 插件市场', 'DSH Marketplace')}
          </h2>
        </div>
        <p>
          {t(
            '仅检查包并提取独立资源，不执行安装脚本、不加载 DSH 插件。第三方索引和包内容未经 Kun 背书。',
            'Inspect packages and extract independent resources only. No install scripts or DSH plugins run. Listings and packages are untrusted.'
          )}
        </p>
        {busy && <p role="status">{t('正在处理…', 'Working…')}</p>}
        {error && (
          <p role="alert" className="text-ds-danger">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-ds-ink">
            {notice}
          </p>
        )}
        {resource ? (
          <div className="space-y-3">
            <h3 className="font-semibold text-ds-ink">
              {resource.path} · {resource.id}
            </h3>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-ds-subtle p-3 text-ds-ink">
              {resource.kind === 'skill'
                ? resource.content
                : JSON.stringify({ ...resource.server, enabled: false }, null, 2)}
            </pre>
            {resource.kind === 'skill' ? (
              <>
                <p>
                  {t(
                    '仅复制 SKILL.md，不复制脚本或附件。技能中的指令可能影响 Agent 行为，请核实内容。',
                    'Only SKILL.md is copied. Review instructions that may affect your agent.'
                  )}
                </p>
                <select
                  className={`${control} max-w-full`}
                  aria-label="Skill root"
                  disabled={busy}
                  value={root}
                  onChange={(e) => setRoot(e.target.value)}
                >
                  <option value="">
                    {roots.length
                      ? t('选择技能目录', 'Select skill root')
                      : t('没有已启用的可写目录', 'No enabled writable roots')}
                  </option>
                  {roots.map((path) => (
                    <option key={path}>{path}</option>
                  ))}
                </select>
              </>
            ) : (
              <p>
                {t(
                  '写入用户 MCP 配置，保持停用。启用后可能运行本机命令或连接外部服务。',
                  'Saved disabled in user MCP configuration. Enabling may execute commands or connect to external services.'
                )}
              </p>
            )}
            <div>
              <button
                className={primary}
                disabled={busy || (resource.kind === 'skill' && !root)}
                onClick={() => save(resource)}
              >
                {t('确认导入', 'Confirm import')}
              </button>
            </div>
          </div>
        ) : report && detail ? (
          <>
            <p>{detail.item.description}</p>
            <div className="space-y-1 rounded-xl bg-ds-subtle p-3">
              <p>{report.origin}</p>
              <p>{report.integrity}</p>
              <p>
                {t('对照 Kun 的 DSH 最低基线，并非本机版本', 'Kun DSH minimum baseline, not detected version')}{' '}
                {report.baseline} · {report.requirements.join(' / ') || '—'}
              </p>
              <p>Cordis · {report.plugins.join(', ') || '—'}</p>
              <details>
                <summary className="cursor-pointer">
                  {t('声明依赖（不安装）', 'Declared dependencies (not installed)')} · {report.dependencies.length}
                </summary>
                {report.dependencies.map((d, i) => (
                  <p key={i}>{d}</p>
                ))}
              </details>
            </div>
            {report.issues.map((issue, i) => (
              <p className="text-amber-700 dark:text-amber-300" key={i}>
                {issue}
              </p>
            ))}
            <h3 className="font-semibold text-ds-ink">
              {t('可单独审阅的资源', 'Resources for review')} · {report.resources.length}
            </h3>
            {!report.resources.length && (
              <p>
                {t(
                  '未找到可独立导入的 Skill 或 MCP 配置，不能直接安装整个插件。',
                  'No standalone Skill or MCP configuration. Full plugin installation is not supported.'
                )}
              </p>
            )}
            {report.resources.map((r, i) => (
              <div key={i} className={line}>
                <span className="mr-auto">
                  {r.kind.toUpperCase()} · {r.id} · {r.path}
                </span>
                <button className={control} disabled={busy} onClick={() => preview(r)}>
                  {t('预览导入', 'Preview import')}
                </button>
              </div>
            ))}
          </>
        ) : (
          <>
            <form
              className={line}
              onSubmit={(e) => {
                e.preventDefault()
                void search(0)
              }}
            >
              <select
                disabled={busy}
                className={control}
                aria-label={t('来源', 'Source')}
                value={custom ? 'index' : 'npm'}
                onChange={(e) => {
                  setCustom(e.target.value === 'index')
                  clear()
                }}
              >
                <option value="npm">npm · dsh-plugin</option>
                <option value="index">DSH JSON</option>
              </select>
              {custom && (
                <input
                  required
                  type="url"
                  disabled={busy}
                  className={`${control} flex-1 basis-64`}
                  placeholder="https://…/index.json"
                  aria-label="Index URL"
                  value={index}
                  onChange={(e) => {
                    setIndex(e.target.value)
                    clear()
                  }}
                />
              )}
              <input
                disabled={busy}
                type="search"
                maxLength={128}
                className={`${control} flex-1 basis-48`}
                placeholder={t('搜索插件，留空浏览全部', 'Search or leave blank to browse')}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  clear()
                }}
              />
              <button disabled={busy} className={primary}>
                {t('搜索', 'Search')}
              </button>
            </form>
            {!results ? (
              <p>
                {custom
                  ? t(
                      '支持 format 为 1 的公开 HTTPS 索引。仅检查 npm 官方源及固定提交的 GitHub 包。',
                      'Public HTTPS format: 1 indexes. Only npmjs.org and pinned GitHub releases can be inspected.'
                    )
                  : t(
                      '点击搜索访问 npm。搜索命中不代表插件可用，检查时才下载指定版本。',
                      'Search contacts npm. Matches are unverified; packages download only on inspection.'
                    )}
              </p>
            ) : (
              <>
                <div className={line}>
                  <span className="mr-auto">
                    {t('结果', 'Results')} {results.total} · {t('跳过', 'Skipped')} {results.skipped} ·{' '}
                    {Math.floor(offset / 24) + 1}
                  </span>
                  <button className={control} disabled={busy || !offset} onClick={() => search(offset - 24)}>
                    {t('上一页', 'Previous')}
                  </button>
                  <button
                    className={control}
                    disabled={busy || offset + 24 >= results.total}
                    onClick={() => search(offset + 24)}
                  >
                    {t('下一页', 'Next')}
                  </button>
                </div>
                <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr))]">
                  {results.items.map((item, i) => (
                    <article className="flex min-w-0 flex-col gap-2 rounded-xl border border-ds-border p-4" key={i}>
                      <h3 className="text-[14px] font-semibold text-ds-ink">{item.title}</h3>
                      <p>
                        {item.name}@{item.version}
                      </p>
                      <p className="line-clamp-3">{item.description}</p>
                      <p className="mt-auto">
                        {item.source.type === 'npm'
                          ? (item.source.registry ?? 'registry.npmjs.org')
                          : `${item.source.url} #${item.source.commit} ${item.source.path ?? ''}`}
                      </p>
                      <button disabled={busy} className={control} onClick={() => inspect(item)}>
                        {t('下载并检查', 'Download and inspect')}
                      </button>
                    </article>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
