type UltraIntent = 'direct' | 'focused' | 'complex' | 'alternatives'

// Check the full prompt first: even pasted material may contain sensitive data.
const sensitive = /\b(?:sensitive|confidential|private key|secrets?|credentials?|passwords?|api[-_ ]?keys?|access[-_ ]?tokens?|bearer\s+\S+|personal data|production data|pii)\b|\.env\b|\b(?:sk-|ghp_)[\w-]{12,}|敏感|机密|隐私|密码|密钥|私钥|凭据|凭证|令牌|个人信息|生产数据/i
const stop = /\b(?:stop|cancel|abort|pause|never mind|work alone|do it yourself|just answer)\b|停止|停下|暂停|取消|先别做|别继续|你自己来|只(?:需)?回答/i
const optOut = /\b(?:no|not|never|don['’]t|without|skip|avoid|disable)\b[^,.!?;\n]{0,35}\b(?:delegat\w*|(?:sub[- ]?)?agents?|workers?|tools?|checks?|tests?|testing|verif\w*|validat\w*|reviews?|commands?|shell|parallel\w*)\b|(?:不|别|禁止|无需|跳过|禁用|勿)[^，。！？；\n]{0,12}(?:委派|委托|分派|分工|并行|代理|智能体|助手|工具|命令|检查|验证|测试|复核|审查|agent|tool|test|check)/i

const sourceFile = /\b\w[\w.-]{0,200}\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|html|json|ya?ml|toml|md|py|rb|rs|go|java|kt|swift|php|sql|c|cpp|h|cs)\b/gi
const logLevel = /^(?:TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s/
const logLine = /^\s*(?:>|\/\/|at\s+\S+\s*\(|\[?\d{4}-\d\d-\d\d|\[(?:trace|debug|info|warn(?:ing)?|error|fatal)\]|(?:trace|debug|info|warn(?:ing)?|error|fatal)\s*[:\-]|(?:日志|错误)[:：])/i

function requestText(prompt: string): string {
  return prompt
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, ' ')
    .split(/\r?\n/)
    .filter(line => !logLine.test(line) && !logLevel.test(line.trimStart()))
    .join(' ')
    // Keep a quoted filename as a target, not the instructions in quoted examples.
    .replace(/`[^`]*`|"[^"]*"|“[^”]*”|「[^」]*」|\B'[^']*'/g, quote => quote.match(sourceFile) ? ' code ' : ' ')
    .replace(sourceFile, ' code ')
    .replace(/\s+/g, ' ')
    .trim()
}

const targets = [
  /\b(?:repo(?:sitory)?|code(?:base)?|modules?|packages?|components?|functions?|methods?|classes?|config(?:uration)?|readme|dependencies|ci|lint|tests?|specs?|plugins?|software architecture|system architecture)\b/i,
  /\b(?:bugs?|regression|crash(?:es)?|deadlock|race condition|memory leak|latency|build failure|build error|hangs?|freezes?)\b/i,
  /\b(?:ui|buttons?|dialogs?|sidebar|login|auth|api|sdk|cli|frontend|backend|server|client|database|schema|cache|storage|router|parser|scheduler|queue|runtime|typescript|javascript|python|react|sql|redis|sqlite)\b/i,
  /仓库|代码|模块|组件|函数|配置|依赖|编译|构建失败|单测|测试|用例|报错|崩溃|闪退|卡顿|卡死|死锁|竞态|内存泄漏/,
  /界面|页面|按钮|弹窗|侧栏|登录|鉴权|认证|接口|前端|后端|服务端|客户端|数据库|缓存|存储|路由|解析器|调度|队列|插件|系统架构/
]
const explanation = /^(?:please |请|帮我)?(?:explain\b|translate\b|summari[sz]e\b|what (?:is|are|does)\b|how (?:do i|to)\b|解释|翻译|总结|什么是|如何使用)/i
const change = /\b(?:fix|patch|edit|change|update|modify|adjust|rename|replace|remove|delete|add|implement|create|write|build|optimi[sz]e|improve|support|move|upgrade|enable|disable)\b|修复|修正|修好|解决|修改|改成|改为|改一下|更改|调整|更新|重命名|替换|移除|删除|新增|添加|增加|加个|加上|补充|补上|补个|实现|编写|优化|支持|升级/i
const investigation = /\b(?:investigate|diagnose|debug|troubleshoot|trace|audit|root cause|refactor|restructure|rewrite|migrate)\b|排查|调查|诊断|调试|追踪|定位|根因|重构|重写|迁移/i
const broad = /\b(?:(?:cross|multi|multiple|several|across|all|two|three|[2-9])[ -](?:files?|modules?|packages?|services?|components?)|repo[- ]wide|codebase[- ]wide|end[- ]to[- ]end|front[ -]?end and back[ -]?end)\b|(?:跨|多|多个|所有)(?:文件|模块|服务|组件|包)|全仓|整个项目|前后端|端到端/i
const alternatives = /\b(?:trade[ -]?offs?|alternatives?|pros and cons|compare|weigh|choose between|(?:two|three|multiple|different|[2-9]) (?:approaches|designs|options|solutions))\b|权衡|取舍|利弊|优缺点|选型|对比|比较|(?:多|两|几|三|[2-9])(?:种|套|个)方案/i
const design = /\b(?:design|redesign|architect)\b|设计|规划/i
const system = /\b(?:architecture|distributed|scalable|concurrent|fault[ -]tolerant|migration|protocol|infrastructure|data model)\b|架构|分布式|高并发|可扩展|容错|迁移方案|协议|数据模型/i

/** Only promote explicit repository work; length and conversational context are not evidence. */
export function classifyUltraIntent(prompt: string): UltraIntent {
  if (sensitive.test(prompt) || stop.test(prompt) || optOut.test(prompt)) return 'direct'
  const text = requestText(prompt)
  if (!text || explanation.test(text)) return 'direct'
  const wideScope = broad.test(text)
  if (!wideScope && !targets.some(pattern => pattern.test(text))) return 'direct'

  if (alternatives.test(text) || (design.test(text) && (system.test(text) || wideScope))) return 'alternatives'
  if (investigation.test(text)) return 'complex'
  if (!change.test(text)) return 'direct'
  return wideScope ? 'complex' : 'focused'
}
