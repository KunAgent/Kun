import type { PatternCard } from '../types'

export const contextToolbar: PatternCard = {
  id: 'context-toolbar',
  revision: 1,
  name: '选区上下文工具栏',
  example: '在表格批量选择时提供上下文工具栏，取消选择后恢复默认工具栏。',
  counterexample: '固定导航不是上下文工具栏，未选中时不能显示可用的选区动作。',
  matches: {
    object: ['表格', '列表', '画布', '编辑器', 'table', 'list', 'canvas', 'editor'],
    intent: ['上下文工具栏', '浮动工具栏', '批量操作栏', 'contextual toolbar', 'context toolbar', 'floating toolbar', 'bulk actions'],
    qualifier: ['选中', '选区', '批量', '多选', 'selection', 'selected', 'multi-select', 'bulk'],
    excludes: ['固定导航', '无需上下文操作', 'global navigation', 'always visible toolbar']
  },
  slots: ['选中计数', '已授权的上下文动作', '退出选区'],
  variants: ['宽栏内联', '窄栏保留主要操作，其余用有名称的更多入口'],
  states: ['no-selection', 'selection-active', 'action-unavailable'],
  rules: [
    '工具栏随有效选区出现，不遮住选区内容或键盘焦点；动作仅对当前选中项并遵守现有权限。',
    '明确区分禁用原因和可用动作；关闭或清空选中时，焦点回到可操作的来源，不跳到页面开头。'
  ],
  checks: ['selection-scoped-actions', 'toolbar-focus-return'],
  reference: { source: 'Cult UI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
