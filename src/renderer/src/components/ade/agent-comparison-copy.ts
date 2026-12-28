import { useTranslation } from 'react-i18next'
import type { AgentTask, Requirement, Support, Verdict } from './agent-comparison'

const labels = {
  compare: ['能力对照与推荐', 'Compare & recommend'],
  summary: ['对照第三方 Agent 的已保存连接。仅在本地筛选，不切换 Agent、不发请求、不消耗额度。', 'Compare saved third-party connections locally. No switching, requests or quota use.'],
  task: ['选择任务或勾选必需能力', 'Choose a task or required capabilities'],
  plan: ['制定计划', 'Create a plan'], review: ['审阅附件并转交审批', 'Review files with approval requests'],
  screenshot: ['分析截图', 'Analyze a screenshot'], resume: ['恢复原生会话', 'Resume a native session'],
  tools: ['调用 Kun 工具', 'Use Kun tools'], supervise: ['中途指导与停止', 'Steer and stop a turn'],
  folders: ['跨目录协作', 'Work across folders'],
  strict: ['仅匹配已验证能力', 'Require verified capabilities'], more: ['必需能力（全部满足）', 'Required capabilities (match all)'],
  scope: ['当前工作区目录数', 'Current workspace folders'], noWorkspace: ['工作区未知，暂不推荐', 'Workspace unknown; no recommendation'],
  recommendation: ['推荐', 'Recommended'], none: ['没有符合全部条件的 Agent', 'No Agent meets all requirements'],
  basis: ['仅推荐已启用、就绪凭证有效、协议与身份通过检查的连接。优先匹配已验证能力；声明不保证当前模型支持。', 'Only enabled connections with current readiness, protocol and authentication checks qualify. Verified matches rank first. Declarations do not guarantee model support.'],
  mismatch: ['未满足', 'Unmet'], inspect: ['查看连接与复检', 'Connection & recheck'],
  state: ['推荐资格', 'Eligibility'], version: ['检测版本', 'Detected version'], auth: ['凭据', 'Credentials'], protocol: ['协议', 'Protocol'],
  compatibility: ['兼容性', 'Compatibility'], report: ['复制脱敏报告', 'Copy redacted report'], checked: ['上次检查', 'Last check'],
  unknown: ['未知', 'Unknown'], verified: ['已验证', 'Verified'], declared: ['声明支持', 'Declared'], unsupported: ['不支持', 'Unsupported'],
  unverified: ['未验证', 'Unverified'], login: ['需登录', 'Sign in required'], missing: ['缺少凭据', 'Credentials missing'], failed: ['检查失败', 'Check failed'],
  changed: ['版本变化，需复检', 'Version changed; recheck'], disabled: ['未启用', 'Disabled'], checking: ['检查或更新中', 'Checking or updating'],
  recheck: ['需复检', 'Recheck required'], notInstalled: ['未安装', 'Not installed'], ready: ['就绪', 'Ready'], detected: ['已检测', 'Detected'], timeout: ['握手超时', 'Handshake timed out'], notRequired: ['无需登录', 'Not required'],
  additionalRoots: ['多目录', 'Multiple folders'], nativeResume: ['原生恢复', 'Native resume'], fork: ['分叉', 'Fork'], rewind: ['回退', 'Rewind'],
  structuredStreaming: ['结构化流式输出', 'Structured streaming'], reasoningStream: ['推理流', 'Reasoning stream'], abort: ['停止', 'Stop'], sameTurnSteer: ['回合内指导', 'In-turn guidance'],
  switchModelMidSession: ['会话中切换模型', 'Switch model mid-session'], setPermissionModeMidSession: ['会话中更改权限', 'Change permissions mid-session'],
  effort: ['推理强度', 'Effort'], planMode: ['计划模式', 'Plan mode'], manualCompact: ['手动压缩', 'Manual compaction'], kunTools: ['Kun 工具', 'Kun tools'],
  externalApproval: ['外部审批', 'External approval'], nativeToolInterception: ['原生工具拦截', 'Native tool interception'], fsMediated: ['文件操作托管', 'Mediated file access'],
  terminalMediated: ['终端托管', 'Mediated terminal'], nativeContextTelemetry: ['原生上下文统计', 'Native context usage'], imageInput: ['图片输入', 'Image input'],
  fileInput: ['文件输入', 'File input'], nativeCommands: ['原生命令', 'Native commands'], modes: ['会话模式', 'Session modes'], userInput: ['询问用户', 'User input']
} satisfies Record<Verdict | Support | Requirement | AgentTask, [string, string]> & Record<string, [string, string]>

export function useComparisonCopy() {
  const { i18n } = useTranslation('common')
  const zh = (i18n?.resolvedLanguage ?? i18n?.language)?.startsWith('zh')
  return (key: keyof typeof labels): string => labels[key][zh ? 0 : 1]
}
