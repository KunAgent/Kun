import { useId, useState, type Dispatch, type ReactElement, type ReactNode, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Plug, Search, Sparkles, Wrench, type LucideIcon } from 'lucide-react'
import type { KunSubagentProfileV1 } from '@shared/app-settings'
import { BUILTIN_TOOL_NAMES, type CapabilityCatalog } from './subagent-settings-support'

const scopes = ['readOnly', 'all', 'custom'] as const
export type ProfileScope = typeof scopes[number]
type DenyList = 'blockedTools' | 'blockedMcpServers' | 'blockedSkills'

export function profileScope(profile: KunSubagentProfileV1): ProfileScope {
  if (profile.toolPolicy === 'readOnly') return 'readOnly'
  return profile.blockedTools?.length || profile.blockedMcpServers?.length || profile.blockedSkills?.length
    ? 'custom' : 'all'
}

function uniqueEntries<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()]
}

export function ProfilePermissions({
  profile, setProfile, scope, setScope, labels, catalog
}: {
  profile: KunSubagentProfileV1
  setProfile: Dispatch<SetStateAction<KunSubagentProfileV1>>
  scope: ProfileScope
  setScope: (value: ProfileScope) => void
  labels: Record<ProfileScope, string>
  catalog: CapabilityCatalog | null
}): ReactElement {
  const { t } = useTranslation('common')
  const group = useId()
  const [query, setQuery] = useState('')
  const choose = (next: ProfileScope): void => {
    setScope(next)
    setProfile((p) => ({
      ...p, toolPolicy: next === 'readOnly' ? 'readOnly' : 'inherit',
      ...(next === 'all' ? { blockedTools: undefined, blockedMcpServers: undefined, blockedSkills: undefined } : {})
    }))
  }
  const toggle = (key: DenyList, id: string): void => {
    setScope('custom')
    setProfile((p) => {
      // Preserve exclusions for temporarily unavailable servers, skills and legacy tools.
      const blocked = new Set(p[key])
      if (blocked.has(id)) blocked.delete(id)
      else blocked.add(id)
      return { ...p, [key]: blocked.size ? [...blocked] : undefined }
    })
  }

  const q = query.trim().toLowerCase()
  const matches = (text: string): boolean => text.toLowerCase().includes(q)
  const tools = BUILTIN_TOOL_NAMES.filter(matches)
  const servers = uniqueEntries(catalog?.mcpServers ?? [])
  const skills = uniqueEntries(catalog?.skills ?? [])
  const visibleServers = servers.filter((server) => matches(server.id))
  const visibleSkills = skills.filter((skill) => matches(skill.id) || matches(skill.name))
  const allowed = (name: string): boolean => !profile.allowedTools || profile.allowedTools.includes(name)
  const toolOn = (name: string): boolean => allowed(name) && !profile.blockedTools?.includes(name)
  const serverOn = ({ id }: { id: string }): boolean => !profile.blockedMcpServers?.includes(id)
  const skillOn = ({ id }: { id: string }): boolean => !profile.blockedSkills?.includes(id)
  const searchLabel = t('agentsView.permSearch', 'Search tools / MCP / skills…')

  return (
    <>
      <fieldset aria-describedby={`${group}-hint`} className="min-w-0">
        <legend className="mb-1.5 text-xs font-medium text-ds-muted">{t('agentsView.permScope', 'Capability scope')}</legend>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-ds-subtle p-1">
          {scopes.map((key) => (
            <label key={key} className="min-w-0 cursor-pointer">
              <input name={group} type="radio" className="peer sr-only" value={key}
                checked={scope === key} onChange={() => choose(key)} />
              <span className="flex items-center justify-center gap-1.5 rounded-[9px] px-1 py-2 text-[13px] font-medium text-ds-muted transition hover:text-ds-ink peer-checked:bg-[var(--ds-surface-elevated)] peer-checked:text-accent peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
                <span aria-hidden className={`hidden h-3.5 w-3.5 shrink-0 rounded-full min-[380px]:block ${scope === key ? 'border-[4px] border-accent' : 'border border-ds-border'}`} />
                {labels[key]}
              </span>
            </label>
          ))}
        </div>
        <p id={`${group}-hint`} className="mt-2 text-xs leading-5 text-ds-muted">
          {scope === 'readOnly' ? t('subagentProfile.readOnlyNote', 'Read-only tools only. No file edits or commands.')
            : scope === 'all' ? t('agentsView.permScopeAllNote', 'Inherits every capability the main agent has.')
              : t('subagentProfile.customNote', 'Choose the capabilities this role can use within the main agent’s permissions.')}
          {profile.allowedTools && scope !== 'readOnly' && ` ${t('subagentProfile.allowListNote', 'The existing tool allowlist still applies.')}`}
        </p>
      </fieldset>

      {scope !== 'readOnly' && (
        <>
          <label className="flex items-center gap-2 rounded-[10px] border border-ds-border bg-[var(--ds-surface-elevated)] px-3 py-2 focus-within:border-accent">
            <Search size={15} aria-hidden className="shrink-0 text-ds-faint" />
            <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-ds-faint" />
          </label>
          {tools.length > 0 && (
            <Section title={t('agentsView.permSecTools', 'Built-in tools')} icon={Wrench}
              active={BUILTIN_TOOL_NAMES.filter(toolOn).length} total={BUILTIN_TOOL_NAMES.length} query={q}>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 min-[480px]:grid-cols-3">
                {tools.map((name) => (
                  <label key={name} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md py-1 text-xs hover:text-accent has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
                    <input type="checkbox" value={name} disabled={!allowed(name)} checked={toolOn(name)}
                      onChange={() => toggle('blockedTools', name)} className="h-3.5 w-3.5 shrink-0 accent-[var(--ds-accent)]" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                  </label>
                ))}
              </div>
            </Section>
          )}
          {!catalog ? <p role="status" className="text-xs text-ds-muted">{t('agentsView.permLoading', 'Loading capabilities…')}</p> : (
            <>
              {(!q || visibleServers.length > 0) && (
                <Section title={t('agentsView.permSecMcp', 'MCP servers')} icon={Plug}
                  active={servers.filter(serverOn).length} total={servers.length} query={q}>
                  {visibleServers.map((server) => (
                    <CapabilitySwitch key={server.id} label={server.id} checked={serverOn(server)}
                      detail={`${server.toolCount} ${t('agentsView.permToolsWord', 'tools')}`}
                      onToggle={() => toggle('blockedMcpServers', server.id)} />
                  ))}
                  {!servers.length && <p className="text-xs text-ds-muted">{t('agentsView.permNoMcp', 'No MCP servers configured.')}</p>}
                </Section>
              )}
              {(!q || visibleSkills.length > 0) && (
                <Section title={t('agentsView.permSecSkills', 'Skills')} icon={Sparkles}
                  active={skills.filter(skillOn).length} total={skills.length} query={q}>
                  {visibleSkills.map((skill) => (
                    <CapabilitySwitch key={skill.id} label={skill.name || skill.id} detail={skill.description}
                      checked={skillOn(skill)} onToggle={() => toggle('blockedSkills', skill.id)} />
                  ))}
                  {!skills.length && <p className="text-xs text-ds-muted">{t('agentsView.permNoSkills', 'No skills discovered.')}</p>}
                </Section>
              )}
              {!tools.length && !visibleServers.length && !visibleSkills.length && (
                <p role="status" className="py-5 text-center text-xs text-ds-muted">{t('subagentProfile.noMatches', 'No matching tools, MCP servers or skills')}</p>
              )}
            </>
          )}
        </>
      )}
    </>
  )
}

function Section({ title, icon: Icon, active, total, query, children }: {
  title: string
  icon: LucideIcon
  active: number
  total: number
  query: string
  children: ReactNode
}): ReactElement {
  const id = useId()
  const [collapsedFor, setCollapsedFor] = useState<string | null>(null)
  const expanded = collapsedFor !== query
  return (
    <div className="rounded-xl border border-ds-border bg-ds-card">
      <button type="button" aria-expanded={expanded} aria-controls={id}
        onClick={() => setCollapsedFor(expanded ? query : null)}
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-[13px] font-medium hover:bg-ds-hover">
        <Icon size={15} className="text-ds-muted" aria-hidden />
        {title}
        <span className="ml-auto rounded-md bg-ds-subtle px-2 py-0.5 text-[11px] tabular-nums text-ds-muted">{active} / {total}</span>
        <ChevronDown size={14} aria-hidden className={`text-ds-muted transition-transform ${expanded ? '' : '-rotate-90'}`} />
      </button>
      <div id={id} hidden={!expanded} className="border-t border-ds-border px-3 py-2">{children}</div>
    </div>
  )
}

function CapabilitySwitch({ label, detail, checked, onToggle }: {
  label: string
  detail?: string
  checked: boolean
  onToggle: () => void
}): ReactElement {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={checked} onClick={onToggle}
      className="flex w-full items-center gap-2 rounded-lg py-1.5 text-left hover:bg-ds-hover">
      <span className="min-w-0 flex-1 truncate text-[13px]" title={label}>{label}</span>
      {detail && <span className="max-w-[45%] truncate text-[11.5px] text-ds-muted" title={detail}>{detail}</span>}
      <span aria-hidden className={`flex h-[18px] w-8 shrink-0 items-center rounded-full p-0.5 transition-colors ${checked ? 'bg-accent' : 'bg-ds-faint'}`}>
        <span className={`h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${checked ? 'translate-x-3.5' : ''}`} />
      </span>
    </button>
  )
}
