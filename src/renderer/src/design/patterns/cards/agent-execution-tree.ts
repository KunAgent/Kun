import type { PatternCard } from '../types'

export const agentExecutionTree: PatternCard = {
  id: 'agent-execution-tree',
  revision: 1,
  name: '多代理执行树',
  example: '设计多智能体编排面板的代理执行树，展示父子任务委派关系、实时运行态与节点折叠展开。',
  counterexample: '不可把所有子代理平铺成无层级日志，也不能用纯装饰动画遮盖阻塞或失败节点。',
  matches: {
    object: ['代理树', '子代理树', '智能体树', '多智能体执行树', '编排树', 'agent tree', 'subagent tree', 'agent hierarchy', 'orchestration tree'],
    intent: ['设计', '展示', '监控', '展开', '折叠', 'design', 'show', 'inspect', 'expand', 'collapse'],
    qualifier: ['委派', '层级', '分支', '实时', '状态', 'delegation', 'branch', 'nested', 'live', 'parallel'],
    excludes: ['平铺日志', '不展示层级', 'flat log only', 'no hierarchy']
  },
  slots: ['根节点总览', '父子连接层级', '单节点状态与耗时', '节点详情抽屉'],
  variants: ['桌面端左树右详情分栏', '窄屏树节点内联手风琴展开'],
  states: ['running', 'delegated', 'blocked', 'completed', 'failed'],
  rules: [
    '每个树节点必须标明角色、当前状态、耗时或进度，并区分委派中、阻塞、成功与失败。',
    '节点展开与收起使用平滑高度/位移过渡，运行态使用克制的脉冲或流动指示且遵守 prefers-reduced-motion。',
    '支持键盘方向键与 Enter 切换节点焦点和展开状态，窄屏不出现横向裁剪。'
  ],
  checks: ['hierarchy-visible', 'node-status-distinct', 'keyboard-tree-navigation'],
  reference: { source: 'affectUI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
