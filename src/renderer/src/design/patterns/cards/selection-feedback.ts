import type { PatternCard } from '../types'

export const selectionFeedback: PatternCard = {
  id: 'selection-feedback',
  revision: 1,
  name: '选中反馈与静态替代',
  example: '为分段控件增加选中反馈和减少动态时的静态指示。',
  counterexample: '不能为静态卡片擅自加选中动效，也不能用移动动画替代选中语义。',
  matches: {
    object: ['分段控件', '选项卡', '选项组', '单选', 'segmented control', 'tab bar', 'tabs', 'radio group', 'option group'],
    intent: ['选中反馈', '选择反馈', '选中指示', '选中态', 'selection feedback', 'selected feedback', 'selection indicator', 'selected state'],
    qualifier: ['动效', '动画', '减少动态', '静态', '指示', 'animation', 'motion', 'transition', 'indicator', 'static'],
    excludes: ['无需选中反馈', '不要选中反馈', 'without selection feedback']
  },
  slots: ['唯一选中项', '可见焦点', '选中指示'],
  variants: ['宽栏保留标签', '窄栏自适应且不裁切指示'],
  states: ['unselected', 'selected', 'focused', 'disabled'],
  rules: [
    '只在已提交的选中项变化时反馈，焦点、悬停、禁用不冒充选中；用原生或等效可读语义公布状态。',
    '视觉反馈不改变布局或阻塞键盘；减少动态下立即更新静态指示，选中不只靠颜色表达。'
  ],
  checks: ['selected-semantics', 'static-selection-fallback'],
  reference: { source: 'Animate UI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
