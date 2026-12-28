/** Local bilingual topic features, never fact equivalence, permissions, or translated
 * answers. Only these bounded identifiers can enter the auxiliary FTS channel.
 * Bump the memory projection version when changing the vocabulary. */
const topics: Record<string, RegExp> = {
  package: /\b(?:package managers?|package management|dependency manager|install dependencies|pnpm|yarn|npm|bun)\b|包管理|安装依赖|依赖管理/u,
  tests: /\b(?:test commands?|run (?:the )?tests?|test suite|unit tests?|vitest|pytest|jest)\b|测试命令|运行测试|跑测试|单元测试/u,
  theme: /\b(?:theme|dark mode|light mode|color scheme)\b|主题|配色|深色模式|浅色模式/u,
  language: /\b(?:answer|respond|reply|write|speak) in (?:english|chinese|mandarin)|\b(?:response|preferred|reply) language\b|回答语言|回复语言|用(?:中|英)文|[中英]文(?:回答|回复)/u,
  style: /\b(?:concise|brevity|verbose|verbosity|terse|succinct|(?:short|brief|detailed|long) (?:answers?|responses?|replies)|(?:answer|reply|writing|response) (?:style|length))\b|啰嗦|啰唆|冗长|简洁|言简意赅|长话短说|(?:回答|回复|表达|行文|写作|平时|喜欢的)(?:的)?(?:风格|篇幅|长度|简短|简练|详细)/u,
  example: /\b(?:examples?|code samples?|illustrative snippets?)\b|示例|举例|例子|样例/u,
  appendix: /\b(?:appendix|appendices|supplementary material)\b|附录|补充材料/u,
  timezone: /\b(?:time ?zones?|utc|gmt|local time|beijing time)\b|时区|北京时间|本地时间/u,
  schedule: /\b(?:scheduling|schedules?|scheduled|calendar|timetable)\b|排期|日程|调度/u,
  timestamp: /\b(?:timestamps?|date format|iso[ -]?8601)\b|时间戳|日期格式|界面日期/u,
  oncall: /\b(?:on[ -]?call|shift rotation|duty roster)\b|值班|轮班|排班/u,
  alarm: /\b(?:alerts?|alerting|paging|pager|severity|sev[0-9]|p[0-2] incidents?|customer.impacting|internal degradation)\b|告警|警报|故障等级|内部降级|严重级别/u,
  incident: /\b(?:incidents?|outages?|disruption|service interruption|war room)\b|事故|故障|宕机|中断响应/u,
  rollback: /\b(?:roll[ -]?back|revert|back out|undo|restore (?:the )?(?:last|previous))\b|回滚|回退|退回上|恢复上一/u,
  release: /\b(?:deploy(?:ments?|ed|ing)?|releases?|rollout|ship to production)\b|部署|发布|上线/u,
  postmortem: /\b(?:post[ -]?mortem|retrospective|root cause|incident review)\b|复盘|根因分析/u,
  limits: /\b(?:rate limit\w*|throttl\w*|quota|requests? (?:per|a) (?:minute|second|hour)|rpm|rps)\b|限额|限流|请求上限|配额|每(?:分钟|秒).{0,12}请求/u,
  api: /\b(?:apis?|endpoints?)\b|接口|端点/u,
  data: /\b(?:databases?|data store|durable (?:storage|data)|persistent storage|postgres(?:ql)?|mysql|sqlite|mariadb)\b|数据库|持久化|长期存储|业务数据|长期保存/u,
  cache: /\b(?:cach(?:e[ds]?|ing)|redis|memcached|ephemeral storage)\b|缓存|短期存储/u,
  backup: /\b(?:backups?|backing up|disaster recovery|snapshots?)\b|备份|容灾|灾备|快照/u,
  encryption: /\b(?:encryption|encrypted|encrypting|ciphertext)\b|加密|密文/u,
  keymanagement: /\b(?:kms|key management|key vault|(?:encryption|cryptographic) keys?|keys? (?:that |are )?(?:protect|encrypt|manage|rotate))\b|密钥|金钥/u,
  rotation: /\b(?:rotate[ds]?|rotation|rotating|credential renewal)\b|轮换|轮转|定期更换/u,
  logging: /\b(?:logs?|logging|log retention|audit trail)\b|日志|审计记录/u,
  maintenance: /\b(?:maintenance|planned downtime)\b|维护窗口|例行维护|计划停机/u,
  region: /\b(?:primary region|production region|availability zone|data cent(?:er|re))\b|生产区域|主区域|可用区|数据中心/u,
  review: /\b(?:reviewers?|code reviews?|reviews|pull requests?|approvals?|maintainers?|before merg(?:e|ing))\b|审查|评审|审阅|合并前|维护者/u,
  ci: /\b(?:ci|continuous integration|github actions|jenkins|build pipeline)\b|持续集成|构建流水线/u,
  browser: /\b(?:browsers?|playwright|selenium|end.to.end tests?|e2e)\b|浏览器|端到端验收/u,
  access: /\b(?:accessibility|a11y|keyboard|screen readers?|focus trap|tab order|wcag)\b|无障碍|键盘|读屏|屏幕阅读器|焦点顺序/u,
  dialog: /\b(?:dialogs?|modals?|settings panel)\b|对话框|弹窗|模态框|设置面板/u,
  formatting: /\b(?:formatters?|formatting|indentation|prettier|tabs? vs spaces?)\b|格式化|缩进/u,
  meeting: /\b(?:meetings?|stand[ -]?up|weekly sync)\b|会议|例会|早会|周会/u,
  diet: /\b(?:dietary|allergies|allergic|vegan|vegetarian|food restrictions?)\b|忌口|过敏|素食|饮食限制/u
}

const rules = Object.entries(topics)
const privateRequest = /\b(?:passwords?|passcodes?|secrets?|salar(?:y|ies)|payroll|private keys?|access tokens?|api keys?|customer names?)\b|密码|口令|工资|薪资|客户名单|私钥|访问令牌/u

export function memoryConcepts(text: string): string[] {
  const normalized = text.slice(0, 8192).normalize('NFKC').toLowerCase()
  return rules.filter(([, pattern]) => pattern.test(normalized)).map(([key]) => `s${key}`).slice(0, 16)
}

export function queryConcepts(query: string): string[] {
  // Never expand requests for secrets into a broad topic lookup.
  if (query.length > 8192 || privateRequest.test(query.normalize('NFKC').toLowerCase())) return []
  return memoryConcepts(query)
}

export function conceptRelevance(query: readonly string[], content: string): number {
  if (!query.length) return 0
  const record = new Set(memoryConcepts(content))
  const matches = query.filter(topic => record.has(topic)).length
  if (!matches) return 0
  // Encryption or backup alone is weak evidence for who controls a key.
  if (query.includes('skeymanagement') && !record.has('skeymanagement')) return 0
  // A generic release/API match alone cannot answer a more specific question.
  if (matches === 1 && query.length > 1 && (record.has('srelease') && query.includes('srelease') ||
      record.has('sapi') && query.includes('sapi'))) return 0
  return Math.min(0.87, 0.42 + 0.32 * matches / query.length + 0.08 * (matches - 1))
}
