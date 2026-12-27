// Offline visual fixture. No chat store, runtime connection or settings persistence.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, CircleAlert, FolderClosed, Moon, Sun } from 'lucide-react'
import { DEFAULT_UI_FONT_SCALE } from '../../src/shared/app-settings-types-provider'
import '../../src/renderer/src/index.css'
import '../../src/renderer/src/styles/base-shell.css'
import '../../src/renderer/src/styles/markdown-code.css'
import '../../src/renderer/src/styles/neutral-polish.css'
import '../../src/renderer/src/styles/settings-layout.css'
import '../../src/renderer/src/styles/settings-chrome.css'
import '../../src/renderer/src/styles/settings-controls.css'
import '../../src/renderer/src/components/chat/translation/translation.css'
import '../../src/renderer/src/components/chat/tool-trajectory.css'
import { PassiveAssistantMarkdown } from '../../src/renderer/src/components/chat/PassiveAssistantMarkdown'
import { splitAssistantMarkdown } from '../../src/renderer/src/components/chat/assistant-markdown-blocks'
import { Streamdown } from 'streamdown'
import 'streamdown/styles.css'
import { SidebarTreeRow } from '../../src/renderer/src/components/sidebar/SidebarPrimitives'
import { SettingRow, SettingsCard, SettingsReveal, Toggle } from '../../src/renderer/src/components/settings-controls'
import '../../src/renderer/src/styles/settings-features.css'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import approvalCopy from '../../src/renderer/src/locales/zh/common/composer-approval.json'
import activityCopy from '../../src/renderer/src/locales/zh/common/session-activity.json'
import toolCopy from '../../src/renderer/src/locales/zh/common/tool-states.json'
import { WorkMetaRow } from '../../src/renderer/src/components/chat/WorkMetaRow'
import { approvalOptionRows } from '../../src/renderer/src/components/chat/approval-card-options'
import { ApprovalOptionDescriptionText } from '../../src/renderer/src/components/chat/ApprovalOptionDescriptionText'
import { InterruptCard, InterruptCardBody, InterruptOptionList, InterruptOptionRow } from '../../src/renderer/src/components/chat/interrupt-card/interrupt-card-primitives'
import { useInterruptOptionNavigation } from '../../src/renderer/src/components/chat/interrupt-card/use-interrupt-option-navigation'
import './typography.css'

const copy = createInstance()
void copy.init({
  lng: 'zh', defaultNS: 'common', fallbackLng: false, initAsync: false,
  resources: { zh: { common: { ...approvalCopy, ...activityCopy, ...toolCopy } } }
})

const samples = [
  {
    name: '优化 API 重试策略', when: '现在',
    question: '检查一下客户端的重试逻辑，避免所有请求同时重发。',
    progress: '我会先检查 fetch 的调用点，再跑一遍超时测试。',
    actions: ['读取 6 个 TypeScript 文件', '修改 retry.ts 和 client.ts', '12 项测试通过'],
    answer: `### 请求会错开重试时间

之前，100 个客户端在同一秒收到超时错误时，都会等待 1 秒再发出请求。现在每个客户端会从同一个时间窗口内随机选择重试时刻，服务恢复时就不必同时处理这 100 个请求。

保留了原有的 **3 次重试上限**。如果服务端指定了 \`Retry-After\`，客户端仍会优先遵守。

~~~ts
const delayMs = Math.floor(Math.random() * Math.min(8000, 1000 * 2 ** attempt))
~~~`
  },
  {
    name: 'Workspace 迁移检查', when: '8 分钟前',
    question: '整理迁移结果，告诉我哪些变更需要确认。',
    progress: '我会核对文件清单和未提交的改动。',
    actions: ['读取了 12 个文件', '搜索了 4 次', '修改了 3 个文件', '运行了 5 条命令'],
    issue: '自动合并 translation.css 失败，等待确认',
    answer: `### 有一个文件需要你确认

工作区内的本地改动已保留。迁移前，请确认是否要把 \`src/renderer/src/components/chat/translation/translation.css\` 与新版本合并。

| 文件 | 类型 | 状态 |
| --- | --- | --- |
| index.ts | TypeScript | 已合并 |
| translation.css | CSS | 等待确认 |

没有覆盖你的本地文件。`
  },
  {
    name: '中英文文案与数字对齐', when: '昨天',
    tail: [' 在日志中搜索', ' I1l_O0，', '再检查数字和英文标识符', '是否与原文一致。'],
    question: '帮我看看发布说明里的中英文混排。',
    progress: '我会对照中文和英文版本。',
    actions: ['检查 README.md', '核对 3 处版本号'],
    answer: `### Kun 2.1 发布说明

新版本支持在 Windows、macOS 和 Linux 上同时打开多个 Workspace。中文、English和数字123可以直接混排，内联代码 \`npm run build\` 则保留原始空格。

Switch between workspaces without losing your place. Changes in the editor stay with the original project, even when a task finishes in another window.

- 当前进度：86%（43 / 50）
- 剩余时间：约 1 分 24 秒

## 更新说明

已检查 Workspace 中的 12 个 TypeScript 文件。识别 I、l、1 和 O、0 时，注意 g、p、y 的下伸部。

第二段保留普通段间距，和上方的标题间距对照。

### 验证命令

复制 \`pnpm  --filter @kun/app test -- --grep I1l_O0\` 后核对连续空格。

#### 使用限制

切换字体和界面缩放后，请再次确认选项与命令。`
  }
]

// Only a local selection: no request, IPC, persistence or action handler.
function ScopePreview() {
  const { rows, deny } = approvalOptionRows('edit', [
    { kind: 'allow_once', optionId: 'once', name: 'Allow' },
    ...['translation', 'transcript'].map(name => ({
      kind: 'allow_always' as const, optionId: name,
      name: `Allow edits in "src/renderer/src/components/chat/${name}/" for this session`
    })),
    { kind: 'reject_once', optionId: 'no', name: 'Reject' }
  ], key => copy.t(key))
  const choices = [...rows, deny]
  const nav = useInterruptOptionNavigation({ optionCount: choices.length })
  return <InterruptCard ariaLabel="模拟审批" autoFocus={false} onKeyDown={nav.onKeyDown}>
    <p className="lab-approval-prompt">允许修改哪个目录？</p>
    <InterruptCardBody>
      <InterruptOptionList id="lab-scopes" label="授权范围预览" activeIndex={nav.activeIndex} listboxRef={nav.listboxRef}>
        {choices.map(({ label, description }, index) => <InterruptOptionRow
          key={index} listId="lab-scopes" index={index} label={label} data-approval-choice={index + 1}
          active={nav.activeIndex === index} selected={nav.activeIndex === index}
          description={description && <ApprovalOptionDescriptionText description={description} />}
          onSelect={() => nav.setActiveIndex(index)}
        />)}
      </InterruptOptionList>
    </InterruptCardBody>
    <p className="lab-approval-hint">用 ↑ ↓ 对比路径，仅预览，不会提交授权。</p>
  </InterruptCard>
}

function Preferences() {
  const [sound, setSound] = useState(true)
  const [enabled, setEnabled] = useState([true, true, false])
  const rows = [
    ['启动与通知', '启动时恢复会话', '重新打开 Kun 时，回到上次使用的工作区。'],
    ['启动与通知', '桌面通知', '当 Agent 完成任务或需要你确认时发送通知。'],
    ['界面', '紧凑侧边栏', '隐藏部分辅助信息，给会话标题留出更多空间。']
  ]
  return <section className="ds-settings-surface lab-content">
    <header className="ds-settings-page-header"><h1 className="ds-settings-page-title">通用设置</h1></header>
    <div className="ds-settings-page">
      {['启动与通知', '界面'].map(title => <SettingsCard key={title} title={title}>
        {rows.map(([group, name, description], index) => group === title &&
          <SettingRow key={name} title={name} description={description} control={
            <Toggle checked={enabled[index]} onChange={value => setEnabled(enabled.map((old, i) => i === index ? value : old))} />
          } />)}
        {title === '启动与通知' && <SettingsReveal open={enabled[1]}>
          <SettingRow title="提示音" description="只在任务结束或等待你确认时播放提示音。关闭桌面通知后，此项会收起。"
            control={<Toggle checked={sound} onChange={setSound} />} />
        </SettingsReveal>}
      </SettingsCard>)}
    </div>
    <p className="lab-note">开关仅用于预览，不会修改 Kun 设置。</p>
  </section>
}

// Exercise the real fragment boundaries without loading workspace actions or a runtime.
function FragmentedAnswer({ text, busy }: { text: string; busy: boolean }) {
  const { blocks, tail } = splitAssistantMarkdown(text)
  return <div aria-busy={busy || undefined}>
    {[...blocks, tail].map(block => <Streamdown key={block.start} mode="static" parseIncompleteMarkdown={false}>
      {block.text}
    </Streamdown>)}
  </div>
}

function Conversation({ sample }: { sample: typeof samples[number] }) {
  const [expanded, setExpanded] = useState(!sample.issue)
  const [step, setStep] = useState(-1)
  const tail = sample.tail
  const busy = !!tail && step >= 0 && step < tail.length
  useEffect(() => {
    if (!busy) return
    const timer = window.setTimeout(() => setStep(step + 1), 500)
    return () => window.clearTimeout(timer)
  }, [busy, step])
  return <section className="lab-content lab-chat" aria-label="模拟对话">
    <p className="lab-question">{sample.question}</p>
    <div className="ds-process-segment flex min-w-0 flex-col gap-1">
      <div className="ds-markdown ds-process-prose">{sample.progress}</div>
      <WorkMetaRow expanded={expanded} processing={false} durationMs={18_000} onToggle={() => setExpanded(!expanded)}
        summary={{ activity: sample.actions.join(' · '), outcomes: sample.issue ? [copy.t('toolSummaryFailed', { count: 1 })] : [] }} />
      {expanded && <div className="ds-work-steps">
        {sample.actions.map(action => <div key={action} className="ds-type-secondary lab-step text-ds-faint"><Check size={14} aria-hidden />{action}</div>)}
        {sample.issue && <div className="ds-type-secondary lab-step text-orange-700 dark:text-orange-300"><CircleAlert size={14} aria-hidden />{sample.issue}</div>}
      </div>}
      {tail && <button className="lab-play" type="button" aria-pressed={step >= 0}
        onClick={() => setStep(step < 0 ? 0 : -1)}>{step < 0 ? '模拟流式追加' : '恢复静态原文'}</button>}
    </div>
    <div data-timeline-block-id={busy ? 'live-assistant' : 'result'}>
      <div className="ds-markdown ds-chat-answer">
        {tail && step >= 0 ? <FragmentedAnswer text={sample.answer + tail.slice(0, step).join('')} busy={busy} />
          : <PassiveAssistantMarkdown text={sample.answer} />}
      </div>
    </div>
    {sample.issue && <ScopePreview />}
    <textarea rows={2} aria-label="输入框预览" placeholder="试试中文、English 和 123…（仅预览）" className="ds-composer-textarea ds-type-body" />
  </section>
}

function Playground() {
  const [variant, setVariant] = useState<'before' | 'after' | 'narrow'>('after')
  const [settings, setSettings] = useState(false)
  const version = settings && variant === 'narrow' ? 'after' : variant
  const [selected, setSelected] = useState(0)
  const [dark, setDark] = useState(false)
  const [zoom, setZoom] = useState<number>(DEFAULT_UI_FONT_SCALE)
  const [metrics, setMetrics] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    const target = stage.current?.querySelector<HTMLElement>(settings ? '.ds-setting-row-label' : '.ds-chat-answer p')
    if (!target) return
    const update = () => {
      const style = getComputedStyle(target)
      const leading = parseFloat(style.lineHeight) / parseFloat(style.fontSize)
      if (!Number.isFinite(leading) || !target.offsetWidth) return setMetrics('')
      const label = `${settings ? '设置项' : '正文'} ${style.fontSize} · 行高 ${leading.toFixed(2)}`
      setMetrics(settings ? label : `${label} · 实际栏宽 ${target.offsetWidth}px`)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(target)
    return () => observer.disconnect()
  }, [version, selected, settings, zoom])
  return <>
    <header className="lab-head">
      <h1><b>Kun</b>排版实验场</h1>
      <div className="lab-select" role="group" aria-label="场景">
        <button aria-pressed={!settings} onClick={() => setSettings(false)}>对话与工具</button>
        <button aria-pressed={settings} onClick={() => setSettings(true)}>设置</button>
      </div>
      <div className="lab-select" role="group" aria-label="排版版本">
        <button aria-pressed={version === 'before'} onClick={() => setVariant('before')}>调整前</button>
        <button aria-pressed={version === 'after'} onClick={() => setVariant('after')}>调整后</button>
        {!settings && <button aria-pressed={version === 'narrow'} onClick={() => setVariant('narrow')}>试读 640px</button>}
      </div>
      <select aria-label="界面缩放" value={zoom} onChange={event => setZoom(Number(event.target.value))}>
        {[0.7, DEFAULT_UI_FONT_SCALE, 1, 1.2, 1.4].map(value => <option key={value} value={value}>
          {Math.round(value * 100)}%{value === DEFAULT_UI_FONT_SCALE ? ' · 默认' : ''}
        </option>)}
      </select>
      <button className="lab-theme" aria-label="深色外观" aria-pressed={dark} onClick={() => setDark(!dark)}>
        {dark ? <Sun size={16} /> : <Moon size={16} />}
      </button>
    </header>
    <main className="lab-main">
      <div className="lab-caption"><span>{settings ? '设置分组' : '会话与执行记录'} / {version === 'before' ? '调整前' : version === 'narrow' ? '窄栏试读' : '调整后'}</span><output>{metrics}</output></div>
      <div ref={stage} className="lab-stage" data-version={version} style={{ zoom }}>
        <div className="lab-workspace">
          <nav aria-label="切换对话样例" className="ds-sidebar-shell">
            <div className="sidebar-projects-title">会话样例</div>
            <div className="lab-project ds-type-ui"><FolderClosed size={16} />Kun Desktop</div>
            {samples.map(({ name, when }, index) => {
              const active = !settings && selected === index
              return <SidebarTreeRow key={name} active={active} onClick={() => { setSelected(index); setSettings(false) }}>
                <span className={`ds-type-ui min-w-0 flex-1 truncate ${active ? 'font-medium' : 'font-normal'}`}>{name}</span>
                <span className="ds-type-caption text-ds-faint tabular-nums">{when}</span>
              </SidebarTreeRow>
            })}
          </nav>
          {settings ? <Preferences /> : <Conversation key={selected} sample={samples[selected]} />}
        </div>
      </div>
    </main>
  </>
}

createRoot(document.getElementById('lab')!).render(<I18nextProvider i18n={copy}><Playground /></I18nextProvider>)
