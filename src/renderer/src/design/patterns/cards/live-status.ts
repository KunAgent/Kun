import type { PatternCard } from '../types'

export const liveStatus: PatternCard = {
  id: 'live-status',
  revision: 1,
  name: '动态状态指示',
  example: '为同步任务显示连接状态指示，区分在线、重连中、离线和未知。',
  counterexample: '静态品牌徽标不是动态状态指示，不为未知状态默认加绿色在线点。',
  matches: {
    object: ['任务', '服务', '连接', '同步', '设备', 'jobs', 'service', 'connection', 'sync', 'device'],
    intent: ['状态指示', '状态徽标', '状态徽章', '状态指示器', 'status indicator', 'status badge'],
    qualifier: ['实时', '在线', '离线', '重连', '状态更新', 'live', 'online', 'offline', 'reconnecting', 'status updates'],
    excludes: ['静态品牌', '不显示在线', 'static brand', 'without live status']
  },
  slots: ['有名称的实际状态', '需要时的更新时间或不确定性'],
  variants: ['紧凑图标加文字', '窄栏标签可换行'],
  states: ['online', 'reconnecting', 'offline', 'unknown'],
  rules: [
    '状态以实际已知数据为准；过期或未确认不显示为在线。用文字区分，不只靠颜色。',
    '动态更新仅对重要变化做非打断播报；无需让不可操作标记获得键盘焦点；减少动态时取消呼吸与循环。'
  ],
  checks: ['status-text', 'unknown-not-online', 'quiet-live-updates'],
  reference: { source: 'Libraries.dev', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
