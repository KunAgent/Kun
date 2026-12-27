import { executionLabel, issueLabel, permissionName, source } from '../../shared/orca-labels'
import type { ExtensionWorkbenchEnvironment } from '../ipc/extension-ipc-handler-options'
import type { ProtectedRoomDialogContent } from '../protected-room-dialog-html'
import { dialogDefaults } from '../workbench-confirmation'
import type { OrcaHost } from './service'

function presentation({ theme, locale }: ExtensionWorkbenchEnvironment) {
  const dark = theme.kind === 'dark' || (theme.kind === 'high-contrast' && theme.tokens.background === '#000000')
  const defaults = dialogDefaults(locale.language, dark)
  const copy = (zh: string, en: string) => defaults.language === 'zh' ? zh : en
  const nodeWarning = copy(
    '只启用可信插件。启用后，Node.js 可使用你的系统权限读写文件、访问网络和执行命令，不受下方宿主权限限制。',
    'Only enable plugins you trust. Node.js can read and write files, access the network and run commands as your OS user, regardless of host permissions.'
  )
  return { defaults, copy, nodeWarning }
}

function safePath(path: string) {
  return path.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 4096)
}

export function orcaApproval(
  environment: ExtensionWorkbenchEnvironment,
  ...[op, item, hash, origin]: Parameters<OrcaHost['approve']>
): ProtectedRoomDialogContent {
  const { defaults, copy, nodeWarning } = presentation(environment)
  const [verb, outcome] = {
    install: [copy('安装', 'Install'),
      copy('安装后默认停用。你可以在「已安装」中单独启用。', 'The plugin stays disabled until you enable it under Installed.')],
    update: [copy('更新', 'Update'),
      copy('更新后保持停用，需重新选择权限。', 'The plugin stays disabled. Review permissions again before enabling it.')],
    rollback: [copy('回滚', 'Roll back'),
      copy('从本地备份恢复后保持停用，需重新选择权限。', 'The local backup stays disabled after restore. Review permissions again.')],
    enable: [copy('启用', 'Enable'),
      copy('请核对插件来源和本次授予的权限。', 'Review the source and permissions before enabling this plugin.')],
    uninstall: [copy('卸载', 'Uninstall'),
      copy('将移除插件文件，保留插件设置和数据。', 'Plugin files will be removed. Settings and data will be kept.')]
  }[op]
  const risky = item.execution === 'trusted-worker' && op !== 'uninstall'
  const permissions = op === 'enable' ? item.grants ?? [] : [...new Set([...item.capabilities, ...(origin?.added ?? [])])]
  const crossWorkspace = permissions.some((cap) => cap === 'workspace:read' || cap === 'agent:read')
  const theme = item.execution === 'data' && item.kinds.length > 0 &&
    item.kinds.every(kind => ['themes', 'terminalThemes', 'iconThemes'].includes(kind))
  const mode = executionLabel(item.execution, copy)
  const subtitle = [`Orca ${source(item.tier, copy)}`, theme ? copy('主题', 'Theme') : mode]
  const facts = [{ label: copy('插件标识', 'Plugin ID'), value: item.id }]
  if (origin?.previousVersion) facts.push({ label: copy('版本变更', 'Version'), value: `${origin.previousVersion} → ${item.version}` })
  else subtitle.push(`v${item.version}`)
  if (item.execution === 'data') facts.push({ label: copy('执行方式', 'Execution'), value: theme
    ? copy('仅加载主题数据，不运行代码', 'Theme data only, no code execution') : copy('仅加载数据', 'Data only') })
  const label = op === 'enable' ? copy('本次授予的 Kun 权限', 'Host grants') : copy('申请权限', 'Requested permissions')
  if (!permissions.length) facts.push({ label, value: copy('无', 'None') })
  const grants = permissions.length ? { label, items: permissions.map(id => {
    return { id, name: permissionName(id, copy), added: !!origin?.added?.includes(id) }
  }) } : undefined
  // Keep the decision and actual grants above potentially long compatibility notes.
  const issues = item.issues.map((issue) => issueLabel(issue, copy))
  const visible = issues.slice(0, 3)
  const overflow = issues.length - visible.length
  if (overflow) visible.push(copy(`另有 ${overflow} 条，见详情`, `${overflow} more in details`))
  if (visible.length) facts.push({ label: copy('兼容性', 'Compatibility'), value: visible.join('\n') })
  const details = [
    `SHA-256: ${hash}`,
    origin?.commit ? `${copy('来源提交', 'Source commit')}: ${origin.commit}` : '',
    ...issues.slice(3, 35),
    issues.length > 35 ? copy('更多兼容信息请查看插件详情。', 'See the plugin page for additional notes.') : ''
  ]
  return {
    ...defaults, confirmLabel: op === 'enable' ? copy('允许并启用', 'Allow and enable') : verb,
    grants, danger: op === 'uninstall', width: risky ? 560 : 520,
    title: copy(`${verb}「${item.name}」？`, `${verb} “${item.name}”?`), subtitle: subtitle.join(' · '),
    section: op === 'install' ? copy('插件安装', 'Plugin installation') : op === 'enable'
      ? copy('插件授权', 'Plugin permissions') : copy('已安装插件', 'Installed plugins'),
    artwork: theme ? 'theme' : risky ? 'worker' : 'panel',
    warning: risky ? copy('高风险：此插件可直接访问本机', 'High risk: direct system access') : undefined,
    kind: risky ? 'permissions' : 'package', accent: risky,
    description: risky ? nodeWarning : '',
    bodyLabel: item.name, facts,
    workspace: origin?.directory ? safePath(origin.directory) : undefined,
    workspaceLabel: copy('来源目录', 'Source folder'),
    detailsLabel: copy('来源与校验信息', 'Source and checksum'),
    details: details.filter(Boolean).join('\n'),
    footnote: [outcome, crossWorkspace && op !== 'uninstall'
      ? copy('授权后，可读取当前及后续切换的工作区或会话状态。', 'Read access extends to future workspaces or sessions.') : ''].filter(Boolean).join(' ')
  }
}

export function orcaImportApproval(
  environment: ExtensionWorkbenchEnvironment,
  ...[root, packages, excluded]: Parameters<OrcaHost['approveImport']>
): ProtectedRoomDialogContent {
  const { defaults, copy, nodeWarning } = presentation(environment)
  const workers = packages.filter((item) => item.execution === 'trusted-worker').length
  const facts = packages.slice(0, 8).map((item) => ({
    label: executionLabel(item.execution, copy),
    emphasis: item.execution === 'trusted-worker',
    value: `${item.name} · ${item.version}\n${item.id}`
  }))
  if (packages.length > facts.length) facts.push({
    label: copy('其他插件', 'Others'), value: `+${packages.length - facts.length}`, emphasis: false
  })
  const skipped = excluded.slice(0, 8).map(({ id, status }) => {
    const label = status === 'existing' ? copy('已安装', 'Installed')
      : status === 'incompatible' ? copy('不兼容', 'Incompatible') : copy('校验失败', 'Invalid')
    return `${id} · ${label}`
  })
  if (excluded.length > skipped.length) skipped.push(`+${excluded.length - skipped.length}`)
  return {
    ...defaults, artwork: 'import', section: copy('插件迁移', 'Plugin import'), width: 560,
    warning: workers ? copy('高风险插件', 'High-risk plugins') : undefined,
    kind: workers ? 'permissions' : 'package', accent: workers > 0,
    title: copy(`从 Orca 导入 ${packages.length} 个插件？`, `Import ${packages.length} Orca plugin${packages.length === 1 ? '' : 's'}?`),
    subtitle: copy('只复制插件文件，不导入设置或授权。导入后默认停用，启用时需单独确认。',
      'Only plugin files are copied, not settings or permissions. Plugins remain disabled until separately approved.'),
    description: workers ? copy(`包含 ${workers} 个高风险 Worker。`, `High-risk Workers: ${workers}. `) + nodeWarning : '',
    bodyLabel: copy('将导入的插件', 'Plugins to import'), facts,
    workspaceLabel: copy('来源目录', 'Source folder'), workspace: safePath(root),
    detailsLabel: copy(`不导入（${excluded.length}）`, `Excluded (${excluded.length})`), details: skipped.join('\n'),
    confirmLabel: copy(`导入 ${packages.length} 个插件`, `Import (${packages.length})`)
  }
}
