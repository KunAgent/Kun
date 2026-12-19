// Only whole, short control phrases have local authority. Dictating a title
// such as “停止计时器” or “do not stop” must not dispatch a control command.
const commands = {
  stop: ['停', '停下', '停止', '别动', '取消', '结束操控', '停止操作', '停止操控', '取消任务', '结束任务',
    'stop', 'stop now', 'cancel', 'cancel task', '止めて', 'キャンセル', '중지', '취소', 'стоп', 'отмена', 'रुको', 'หยุด'],
  pause: ['暂停', '先暂停', '暂停一下', '停一下', '等一下', '等等', '等一等', '先别动', '先别操作',
    'pause', 'hold on', 'wait', 'wait a second', '一時停止', '待って', '일시정지', '일시 정지', 'пауза', 'подожди', 'ठहरो', 'พัก'],
  resume: ['继续', '继续吧', '继续操作', '恢复', '恢复操作', 'resume', 'continue', 'carry on', '再開', '続けて',
    '계속', 'продолжай', 'продолжить', 'जारी रखो', 'ทำต่อ']
}
export type DriveCommand = keyof typeof commands
const commandByPhrase = new Map<string, DriveCommand>()
for (const command of ['stop', 'pause', 'resume'] as const) {
  for (const word of commands[command]) commandByPhrase.set(word.normalize('NFKC'), command)
}

function controlPhrase(input: string): DriveCommand | undefined {
  const phrase = input.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim()
    .replace(/^(?:请|麻烦你|哎|诶|欸|嗯|please\s+)\s*/u, '')
    .replace(/\s+please$/u, '').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
  if (/^(?:停){2,3}$|^stop(?: stop){1,2}$/u.test(phrase)) return 'stop'
  return commandByPhrase.get(phrase) ?? commandByPhrase.get(phrase.replace(/^先/u, ''))
}

export function driveCommand(input: string): DriveCommand | undefined {
  const command = controlPhrase(input)
  if (command) return command
  // A user can interrupt their own sentence without leaving enough silence
  // for the microphone to start a new segment. Only brakes are valid suffixes.
  const last = input.split(/[。！？；，!?;,.]+/u).filter(part => part.trim()).at(-1)
  const tail = last && controlPhrase(last)
  if (tail === 'stop' || tail === 'pause') return tail
  return undefined
}

const correction = /(?:^|[，。！？,!?]\s*)(?:不对|说错了|我是说|(?:actually|i mean|instead)\b)[，,。\s]*/iu
const revise = /^(?:改成|改为|换成|换为|换做|更正为|改一下|重新|change (?:that|it) to\b|make (?:that|it)\b)/iu
const continuation = /^(?:然后|接着|再把|并且|同时|还有|而且|and\b|then\b|also\b)/iu
const boundary = /[。！？；，!?;]|[.,](?=\s|$)|(?=然后|接着|并且|再把|\band then\b)/iu

// A silence boundary may fall between the verb and the target or literal.
// Keep these fragments local until there is something the model can act on.
export function incompletePhrase(text: string) {
  return /(?:然后|接着|帮我|把|将|改成|改为|换成|换为|输入|打开|点击|搜索|\b(?:and|or|the|to|into|for|open|click|search|type|then))[。！？；，!?,;.\s]*$/iu.test(text)
}

export function isRevision(text: string) {
  return revise.test(text) || correction.test(text)
}

// Speculate on a single completed clause only after two successive cumulative
// hypotheses agree on it. Never dispatch individual tokens or an unfinished value.
export function stableClause(previous: string, current: string) {
  const end = current.search(boundary)
  if (end < 0) return
  const clause = current.slice(0, end).trim()
  if (clause.length < 3 || !previous.startsWith(clause) || driveCommand(clause) || isRevision(current)) return
  if (previous.length > end && previous.search(boundary) !== end) return
  if (incompletePhrase(clause)) return
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(clause) &&
      !/\S\s+\S/u.test(clause)) return
  return clause
}

// Send the corrected literal without the superseded value. A follow-up can
// still refer to the field being edited, e.g. “把标题改成周报” → “不对，改成月报”.
export function updatedInstruction(previous: string, phrase: string) {
  const parts = phrase.trim().split(correction)
  const latest = parts.at(-1)!.trim()
  if (!latest) return ''
  const before = parts.length > 1 ? parts.at(-2)!.trim() || previous : previous
  if (revise.test(latest)) {
    const target = before.match(/^([^，。！？,!?\n]{1,80}?)(?:改成|改为|换成|换为|更正为)/u)
    if (target && /^(?:改成|改为|换成|换为|更正为)/u.test(latest)) return target[1] + latest
  }
  if (parts.length === 1 && previous && continuation.test(latest)) return previous + '\n' + latest
  return latest
}
