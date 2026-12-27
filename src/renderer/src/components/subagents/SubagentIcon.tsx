import { createLucideIcon } from 'lucide-react'

/** 分枝: one task fans out. CollaborationIcon is the inverse, 汇流. */
export const SubagentIcon = createLucideIcon('Subagent', [
  ['circle', { cx: '5.75', cy: '12', r: '3', key: 'root' }],
  ['path', { d: 'M9 12C15 12 12.5 5.5 18.7 5.5M9 12C15 12 12.5 18.5 18.7 18.5', key: 'fork' }],
  ['circle', { cx: '5.75', cy: '12', r: '1.35', fill: 'currentColor', stroke: 'none', key: 'core' }],
  ['circle', { cx: '19.75', cy: '5.5', r: '2.15', fill: 'currentColor', stroke: 'none', key: 'upper' }],
  ['circle', { cx: '19.75', cy: '18.5', r: '2.15', fill: 'currentColor', stroke: 'none', key: 'lower' }]
])
