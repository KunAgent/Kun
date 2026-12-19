import type { PatternCard } from '../types'

export const toolCallTrace: PatternCard = {
  id: 'tool-call-trace',
  revision: 1,
  name: '工具调用追踪瀑布流',
  example: '设计 Agent 工具调用链路瀑布流，按时间轴对齐每个 span 耗时，点击可展开参数与输出。',
  counterexample: '不可只堆砌原始 JSON 日志而不展示耗时分布，也不能让超长 payload 撑爆布局。',
  matches: {
    object: ['调用链路', '追踪瀑布', '耗时瀑布', 'trace waterfall', 'tool trace', 'span timeline', 'agent trace'],
    intent: ['设计', '展示', '排查', '分析', '对比', 'design', 'show', 'inspect', 'debug', 'trace'],
    qualifier: ['耗时', '参数', '瀑布', '流式', '重试', 'latency', 'duration', 'payload', 'waterfall', 'span'],
    excludes: ['只要摘要', '不展示耗时', 'summary only', 'hide timing']
  },
  slots: ['总耗时与筛选栏', '时间轴瀑布条', '参数与返回值面板', '错误与重试标记'],
  variants: ['宽屏瀑布流配右侧 payload 检查器', '窄屏点击 span 向下展开参数与输出'],
  states: ['streaming', 'succeeded', 'retried', 'timed-out', 'failed'],
  rules: [
    '按相对起止时间绘制 span 瀑布条，明确标注工具名、耗时、重试次数与状态色。',
    '流式执行态展示实时推进反馈，点击任意 span 平滑展开折叠的入参、出参与错误堆栈，并支持一键复制。',
    '超长 JSON 或日志默认限高滚动，保持瀑布主干对齐与 prefers-reduced-motion 兼容。'
  ],
  checks: ['timeline-scale-aligned', 'payload-collapsible', 'error-span-highlighted'],
  reference: { source: 'affectUI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
