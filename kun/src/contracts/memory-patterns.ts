/** Pure, deliberately closed grammar shared by the capture, review and retrieval surfaces.
 * A similarity match is never enough to establish identity. No free text is returned as a value. */
export type SingleFact = { key: string; value: string }
export const memoryUseSignals = ['used', 'helpful', 'ignored', 'contradicted', 'taskSuccess', 'taskFailure', 'stale'] as const

// Deliberately anchored. Negation, conditions, multiple clauses and named subprojects
// are not evidence of a single workspace-wide value. No model-supplied labels required.
const packageEn = /^(?:(?:the |this )?(?:project |workspace |default )?(?:package manager|package management tool)\s*(?:is |[:=]\s*)|(?:(?:this |the )?(?:project|workspace) (?:uses|switched to) |(?:we |i )?(?:use|prefer) ))(npm|pnpm|yarn|bun)(?: for (?:this |the )?(?:project|workspace|package management|installs|dependencies))?$/u
const packageZh = /^(?:(?:本|当前|这个)?(?:项目|工作区))?(?:的)?(?:默认)?(?:包管理(?:器|工具))?(?:已经|已|统一)?(?:使用|用|采用|改用|换成|切换到|是|为|[:=])\s*(npm|pnpm|yarn|bun)$/u
const themeEn = /^(?:(?:the )?user (?:now )?prefers (?:a )?|i prefer (?:a )?|use (?:a )?)(dark|light) editor theme$/u
const themeZh = /^(?:(?:用户|我)?偏好|使用)?编辑器(?:的)?(?:主题)?(?:偏好|使用|用|是|为|[:=])?(深色|浅色)(?:主题|模式)?$/u
const language = /^(?:(?:please |always )?(?:answer|respond|reply) in (english|chinese)|(?:请|默认|始终)?(?:用|使用)(中文|英文)(?:回答|回复))$/u

export function inferSingleFact(content: string): SingleFact | undefined {
  if (content.length > 240 || /[\r\n]/u.test(content)) return
  const text = content.normalize('NFKC').trim().toLowerCase().replace(/[.。!]$/u, '')
    .replace(/(?:\*\*|`)([a-z]+)(?:\*\*|`)/gu, '$1').replace(/\s+/gu, ' ')
  const manager = packageEn.exec(text) ?? packageZh.exec(text)
  if (manager) return { key: 'package-manager', value: manager[1] }
  const theme = themeEn.exec(text) ?? themeZh.exec(text)
  if (theme) return { key: 'editor-theme', value: ['dark', '深色'].includes(theme[1]) ? 'dark' : 'light' }
  const reply = language.exec(text)
  if (reply) return { key: 'reply-language', value: ['english', '英文'].includes(reply[1] ?? reply[2]) ? 'en' : 'zh' }
  const test = /^(?:(?:the )?(?:workspace |project )?test command|(?:项目|工作区)?测试命令)\s*(?:is |为|是|[:=])\s*([a-z0-9_-]+(?: [a-z0-9_-]+)*)$/u.exec(text)
  if (test && /^(?:npm|pnpm|yarn|bun|cargo|go|make|pytest|vitest)(?: run)?(?: test| tests)?$/u.test(test[1])) {
    return { key: 'test-command', value: test[1] }
  }
  return inferPreferenceOrStack(content)
}

const lengthZh = /^(?:(?:用户|我)(?:偏好|喜欢|希望|要求))?(?:(?:回答|回复|答复)(?:问题)?(?:请|要|尽量)?(?:保持)?(简洁|简短|精简|简练|详细|详尽)(?:一点)?|(简洁|简短|精简|简练|详细|详尽)(?:的)?(?:回答|回复|答复)|(?:回答|回复)(不要太啰嗦|不要啰嗦|别太啰嗦))$/u
const lengthEn = /^(?:(?:the )?user prefers |i prefer |please |always )?(?:(?:keep )?(?:answers|replies|responses) (concise|short|brief|detailed)|(concise|short|brief|detailed) (?:answers|replies|responses))$/u
const database = /^(?:(?:(?:本|当前|这个)?项目(?:的)?)?(?:主数据库|默认数据库|数据库)(?:是|为|使用|采用|改用|切换到|:|=) *|(?:the |this )?(?:project )?(?:primary |default )?database (?:is|uses|switched to) +)(postgresql|postgres|mysql|sqlite|mariadb)$/u
const framework = /^(?:(?:项目|本项目)?(?:前端框架|界面框架)(?:是|为|使用|采用|改用|:|=) *|(?:the )?(?:frontend|ui) framework (?:is|uses) +)(react|vue|svelte|angular)$/u
const preference = /^(?:(?:用户|我)?(?:喜欢|偏好)(浅色|深色)(?:主题|界面|模式)|(?:i prefer|(?:the )?user prefers) (?:a )?(light|dark) (?:theme|interface|mode))$/u

export function inferPreferenceOrStack(content: string): SingleFact | undefined {
  if (content.length > 240 || /[\r\n]/u.test(content)) return
  const text = content.normalize('NFKC').trim().toLowerCase().replace(/[.。!]$/u, '').replace(/ +/gu, ' ')
  if (lengthZh.test(text) || lengthEn.test(text)) {
    return { key: 'reply-length', value: /详细|详尽|detailed/u.test(text) ? 'detailed' : 'concise' }
  }
  const db = database.exec(text)?.[1]
  if (db) return { key: 'database', value: db === 'postgres' ? 'postgresql' : db }
  const ui = framework.exec(text)?.[1]
  if (ui) return { key: 'ui-framework', value: ui }
  if (preference.test(text)) return { key: 'interface-theme', value: /浅色|light/u.test(text) ? 'light' : 'dark' }
}
