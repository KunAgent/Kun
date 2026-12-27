import { requestText } from './request-text.js'
import { delegationRestriction, executionConstraints, ultraRestriction } from '../shared/ultra-routing.js'

export { ultraRestriction }
export type UltraIntent = 'direct' | 'focused' | 'complex' | 'alternatives'

const targets = [
  /\b(?:repos?|repositor(?:y|ies)|source code|codebases?|code|modules?|packages?|components?|functions?|methods?|classes?|config(?:uration)?|readme|dependencies|ci|lint|tests?|specs?|plugins?|software architecture|system architecture)\b/i,
  /\b(?:bugs?|regression|crash(?:es)?|deadlock|race condition|memory leak|latency|build failure|build error|hangs?|freezes?)\b/i,
  /\b(?:ui|buttons?|dialogs?|sidebar|login|auth|api|sdk|cli|frontend|backend|server|client|database|schema|cache|storage|router|parser|scheduler|queue|runtime|typescript|javascript|python|react|sql|redis|sqlite)\b/i,
  /仓库|源码|源代码|代码|模块|组件|函数|配置|依赖|编译|构建失败|单测|测试|用例|报错|崩溃|闪退|卡顿|卡死|死锁|竞态|内存泄漏/,
  /界面|页面|按钮|弹窗|侧栏|登录|鉴权|认证|接口|前端|后端|服务端|客户端|数据库|缓存|存储|路由|解析器|调度|队列|插件|系统架构/
]
const explanation = /^(?:please |请|帮我)?(?:explain\b|translate\b|summari[sz]e\b|what (?:is|are|does)\b|how (?:do i|to)\b|解释|翻译|总结|什么是|如何使用)/i
const change = /\b(?:fix|patch|edit|change|update|modify|adjust|rename|replace|remove|delete|add|implement|create|write|build|optimi[sz]e|improve|support|move|upgrade|enable|disable)\b|修复|修正|修好|解决|修改|改成|改为|改一下|更改|调整|更新|重命名|替换|移除|删除|新增|添加|增加|加个|加上|补充|补上|补个|实现|编写|优化|支持|升级|开发/i
const fault = /\b(?:diagnose|debug|troubleshoot|regression|deadlock|crash(?:es)?|root cause|race condition)\b|排查|诊断|调试|根因|崩溃|死锁|闪退|卡死|竞态/i
const sourceComparison = /\b(?:repos?|repositor(?:y|ies)|source(?: code)?|codebases?|implementations?)\b|源码|源代码|仓库|代码库/i
const investigation = /\b(?:investigate|diagnose|debug|troubleshoot|trace|audit|root cause|refactor|restructure|rewrite|migrate)\b|排查|调查|调研|诊断|调试|追踪|定位|根因|重构|重写|迁移/i
const broad = /\b(?:(?:cross|multi|multiple|several|across|all|two|three|[2-9])[ -](?:files?|modules?|packages?|services?|components?)|repo[- ]wide|codebase[- ]wide|end[- ]to[- ]end|front[ -]?end and back[ -]?end)\b|(?:跨|多|多个|所有)(?:文件|模块|服务|组件|包)|全仓|整个项目|前后端|端到端/i
const alternatives = /\b(?:trade[ -]?offs?|alternatives?|pros and cons|compare|weigh|choose between|(?:two|three|multiple|different|[2-9]) (?:approaches|designs|options|solutions))\b|权衡|取舍|利弊|优缺点|选型|对比|比较|(?:多|两|几|三|[2-9])(?:种|套|个)方案/i
const design = /\b(?:design|redesign|architect)\b|设计|规划/i
const system = /\b(?:architecture|distributed|scalable|concurrent|fault[ -]tolerant|migration|protocol|infrastructure|data model)\b|架构|分布式|高并发|可扩展|容错|迁移方案|协议|数据模型/i

/** Only promote explicit repository work; length and conversational context are not evidence. */
export function classifyUltraIntent(prompt: string): UltraIntent {
  const policy = executionConstraints(prompt)
  // Avoid proposing automatic checks for a restricted request, without treating
  // a test or command constraint as a general delegation veto.
  if (delegationRestriction(policy) || !policy.allowTests || !policy.allowShell) return 'direct'
  const text = requestText(prompt)
  if (!text || explanation.test(text)) return 'direct'
  const wideScope = broad.test(text)
  if (!wideScope && !targets.some(pattern => pattern.test(text))) return 'direct'

  if (alternatives.test(text) || (design.test(text) && (system.test(text) || wideScope))) return 'alternatives'
  if (investigation.test(text) || (fault.test(text) && change.test(text)) ||
      (sourceComparison.test(text) && /分析|梳理|研究|核查|\b(?:analy[sz]e|research|review)\b/i.test(text))) return 'complex'
  if (!change.test(text)) return 'direct'
  return wideScope ? 'complex' : 'focused'
}

/** Non-authoritative signals. Never treat quoted code, logs or pasted examples as a dispatch request. */
export function ultraWorkShape(prompt: string) {
  const text = requestText(prompt)
  const multipleSources = /(?:两个|两份|两套|双方|跨)\s*(?:仓库|代码库|源码|项目)|\b(?:two|both|across) (?:repos|repositories|codebases|implementations)\b/i.test(text)
  const comparison = multipleSources || (alternatives.test(text) && sourceComparison.test(text) &&
    !/(?:两|多|几|[2-9])(?:种|套|个)方案|\b(?:approaches|options|designs|solutions)\b/i.test(text))
  const architecture = design.test(text) && system.test(text)
  const readOnly = /只读|仅调研|不(?:直接)?(?:改|写|修改)|\bread[- ]only\b|\bno edits?\b/i.test(text)
  // “源码实现” describes the object of a review, not permission to edit it.
  const actions = text.replace(/(?:源码|代码|现有|当前|各自|具体|底层|内部|调度|的)实现|实现(?:方式|原理|细节|机制|差异|逻辑|路径|链路|方案)/g, ' ')
  const implementation = !readOnly && (change.test(actions) || /重构|重写|迁移|开发|\b(?:refactor|rewrite|migrate)\b/i.test(actions))
  const independentWrites = implementation && broad.test(text) &&
    /独立|分别|并行|互不依赖|\b(?:separate|independent|parallel|disjoint)\b/i.test(text)
  const staged = /(?:依赖|阶段|分支).*(?:重试|验收|条件)|\b(?:dag|dependency graph|dependent stages|conditional branches)\b/i.test(text)
  const roles = comparison ? ['source', 'counterpart'] as const
    : fault.test(text) ? ['trace', 'tests'] as const
      : architecture ? ['explore', 'alternatives', 'risk'] as const
        : ['explore', 'alternatives'] as const
  return { roles, independentWrites, staged, researchReview: !implementation && (comparison || architecture || investigation.test(text) || sourceComparison.test(text)) }
}

/** Conservative first pass. Ambiguity is a reason to gather evidence, not to start children. */
export function assessUltraRequest(prompt: string): import('../contracts/ultra-plan.js').UltraAssessment {
  const text = requestText(prompt)
  const tier = classifyUltraIntent(prompt)
  if (!text || /^(?:hi|hello|hey|thanks|你好|谢谢|在吗|早上好)[!.?。！？\s]*$/i.test(text) || explanation.test(text)) {
    return { intent: explanation.test(text) ? 'explanation' : 'conversation', complexity: 'trivial', uncertainty: 'low', strategy: 'direct' }
  }
  if (tier === 'complex' || tier === 'alternatives') {
    return { intent: tier === 'alternatives' ? 'architecture' : change.test(text) ? 'implementation' : 'investigation',
      complexity: 'large', uncertainty: 'medium', strategy: 'parallel_research' }
  }
  const unclear = /不生效|没(?:有)?(?:调用|触发|反应|启动)|不更新|为什么|怎么回事|好像|偶尔|偶发|排查|\b(?:why|intermittent|not (?:working|updating|starting)|doesn['’]t work)\b/i.test(text)
  const multiple = /(?:还有|另外|同时|以及|并且|\b(?:also|additionally|as well as)\b)/i.test(text) &&
    (change.test(text) || targets.some(pattern => pattern.test(text)))
  if (unclear || multiple || /(?:全面|整体)优化|\boptimi[sz]e (?:startup|performance)\b/i.test(text)) {
    return { intent: multiple ? 'mixed' : 'investigation', complexity: 'medium', uncertainty: 'high', strategy: 'explore' }
  }
  return { intent: tier === 'focused' ? 'implementation' : 'unknown', complexity: 'small',
    uncertainty: tier === 'focused' ? 'low' : 'medium', strategy: 'direct' }
}
