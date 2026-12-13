import type { PatternCard } from '../types'

export const artifactDisclosure: PatternCard = {
  id: 'artifact-disclosure',
  revision: 1,
  name: '产物摘要与展开',
  example: '设计附件产物可展开卡，折叠时显示数量，预览文件不改变手动开合选择。',
  counterexample: '新缩略图到达时不可擅自展开，点击文件预览不可触发折叠。',
  matches: {
    object: ['产物', '交付物', '附件', '文件卡', 'artifact', 'artifacts', 'attachment', 'attachments', 'deliverables', 'file card'],
    intent: ['展开', '折叠', '收起', 'expand', 'collapse', 'disclosure', 'expandable', 'collapsible'],
    qualifier: ['预览', '计数', '缩略图', '摘要', '列表', 'preview', 'count', 'summary', 'thumbnails', 'list'],
    excludes: ['永久展开', '禁止折叠', 'always expanded', 'never collapse']
  },
  slots: ['标题与计数', '单件预览或多件清单', '独立开合与产物操作'],
  variants: ['单件预览', '窄栏堆叠列表，计数和操作可读'],
  states: ['collapsed', 'expanded', 'previewing'],
  rules: [
    '折叠保留标题、计数和摘要；隐藏内容不能聚焦。开合按钮暴露其状态和受控区域。',
    '预览、下载和开合相互独立；用户手动状态优先，缩略图或列表更新不能自动展开。',
    '键盘可以触发开合；若焦点在被隐藏区域，回到开合按钮。减少动态时立即切换。'
  ],
  checks: ['disclosure-relationship', 'focus-exclusion', 'preview-isolation'],
  reference: { source: 'Motion Primitives', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
