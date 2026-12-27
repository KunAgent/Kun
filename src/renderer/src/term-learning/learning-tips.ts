import { normalizePhrase, type TermFields } from './term-book'
import { contains, negated } from './term-recall'

// Local fallback for surfaces without Code's in-answer guidance.
type Lesson = TermFields & {
  evidence: RegExp
  explanation: string
  requiresJump?: boolean
  // A broad phrase can introduce a lesson, but isn't safe as a recall alias.
  introduction?: string
}
export type LearningTip = Omit<Lesson, 'evidence'> & { phrase: string; subject: string; observer?: boolean }

const lessons: Lesson[] = [
  {
    term: '圆角半径', aliases: ['再圆一点', '圆润一点', '柔和一点', '圆一些', '更圆一点', '更圆润'],
    contexts: ['按钮', '卡片', '弹窗', '输入框', '面板', '边角'], evidence: /圆角|border-radius|corner radius/i,
    explanation: '圆角半径越大，按钮或卡片的转角就越圆。'
  },
  {
    term: '内边距', aliases: ['别贴得这么近', '离边缘远一点', '里面太挤', '里面松一点', '贴边了', '里面留点空'],
    contexts: ['按钮', '卡片', '弹窗', '输入框', '容器'], evidence: /内边距|内间距|padding/i,
    explanation: '内边距决定内容离容器边缘有多远，间隔决定相邻元素离得有多远。'
  },
  {
    term: '视觉层级', aliases: ['重点不突出', '看不出重点', '重点不够突出', '主次不清'],
    contexts: ['页面', '界面', '卡片', '标题', '海报'], evidence: /视觉层级|主次|层次|信息层级/i,
    explanation: '字号、字重和对比度共同形成视觉层级，决定读者先看到哪里。'
  },
  {
    term: '白模', aliases: ['用方块搭', '先用方块', '用简单几何体', '先试玩法', '先搭个积木'],
    introduction: '好玩', contexts: ['游戏', '关卡', '跳跃', '平台'], evidence: /白模|灰盒|blockout|greybox|graybox/i,
    explanation: '用简单形状搭出的白模，可以在制作美术素材前先验证跳跃距离是否合适。', requiresJump: true
  },
  {
    term: '游戏手感', aliases: ['玩起来不够爽', '操作有点飘', '不跟手', '跳起来太飘'],
    contexts: ['角色', '跳跃', '游戏', '移动'], evidence: /手感|反馈延迟|起跳速度|落地反馈/,
    explanation: '按下按键到角色做出反应的延迟越小，游戏手感就越跟手。'
  },
  {
    term: '防抖', aliases: ['等我输完', '停下来再', '打完字再', '等输入完', '停止输入后'],
    contexts: ['搜索', '请求', '查询', '筛选'], evidence: /防抖|debounc/i,
    explanation: '防抖会在每次输入时重新计时，等输入停下来才执行。'
  },
  {
    term: 'Corner radius', aliases: ['a little rounder', 'more rounded', 'rounder', 'softer corners'],
    contexts: ['button', 'card', 'dialog', 'input', 'panel'], evidence: /corner radius|border-radius|rounded the corners/i,
    explanation: 'A larger corner radius rounds off more of each corner.'
  },
  {
    term: 'Padding', aliases: ['too cramped inside', 'too close to the edge', 'more breathing room inside'],
    contexts: ['button', 'card', 'dialog', 'input', 'panel'], evidence: /padding|inner spacing/i,
    explanation: 'Padding separates content from the edge of its container, while a gap separates neighboring elements.'
  },
  {
    term: 'Blockout', aliases: ['use simple shapes', 'use cubes', 'test the gameplay first'], introduction: 'fun',
    contexts: ['game', 'level', 'platformer'], evidence: /blockout|gr[ea]ybox/i,
    explanation: 'A blockout uses simple shapes to test jump distances before making art.', requiresJump: true
  },
  {
    term: 'Debounce', aliases: ['wait until i stop typing', 'after i finish typing', 'when typing stops'],
    contexts: ['search', 'query', 'request', 'filter'], evidence: /debounc/i,
    explanation: 'Debouncing resets a timer on each keystroke and runs the action only after a pause.'
  }
]

export function eligibleDelivery(request: string, answer: string, delivered = false): boolean {
  if (!request || request.length > 1500 || !answer.trim()) return false
  const text = normalizePhrase(request)
  if (/^(?:\/|!)|```|https?:\/\//.test(text) || negated(text) || /[?？]\s*$|未完成|没能|无法|失败了|请确认|还需要你|待确认|尚未|下一步我会|\b(?:failed|couldn['’]t|unable to|please confirm|blocked|not yet)\b/i.test(answer)) return false
  if (!delivered && !/已(?:经|完成|将|把|为|改|调|做|实现|添加|创建|更新|增加|加入|提供|搭|生成|修|给|换|用)|(?:改|调|加|做|搭)好了|\b(?:done|implemented|built|added|made|updated|changed|increased|created|adjusted|finished)\b/i.test(answer)) return false
  return true
}

export function pickLearningTip(request: string, answer: string, delivered = false): LearningTip | null {
  if (!eligibleDelivery(request, answer, delivered)) return null
  const text = normalizePhrase(request)
  const matches: LearningTip[] = []
  for (const lesson of lessons) {
    if (!lesson.evidence.test(answer) || contains(text, lesson.term)) continue
    const subject = lesson.contexts.find(word => contains(text, word))
    const phrase = lesson.aliases.find(word => contains(text, word)) ?? lesson.introduction
    if (!subject || !phrase || !contains(text, phrase)) continue
    if (lesson.requiresJump && !/跳跃|平台|跳台|jump|platform/i.test(`${text} ${answer}`)) continue
    matches.push({ ...lesson, subject, phrase })
  }
  return matches.length === 1 ? matches[0] : null
}
