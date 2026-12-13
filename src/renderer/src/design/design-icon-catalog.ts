import { KUBAI_LINE_DATA, type KubaiLineIconName } from '../components/icons/kubai-line-data'

export const iconLibraries = {
  'kubai-line': 'Kubai', lucide: 'Lucide', heroicons: 'Heroicons', 'radix-icons': 'Radix Icons',
  tabler: 'Tabler Icons', ph: 'Phosphor', bi: 'Bootstrap Icons'
} as const

export type DesignIconEntry = {
  id: string
  name: string
  collection: keyof typeof iconLibraries
  component: string
  keywords: string
}

// These exports use workbench names rather than the names of their source drawings.
const kubaiComponentAliases: Partial<Record<KubaiLineIconName, string>> = {
  'chart-bar': 'KubaiBarChart',
  'message-square-plus': 'KubaiMessagePlus',
  'panel-left-close': 'KubaiPanelLeft',
  'rotate-cw': 'KubaiRefresh',
  'triangle-alert': 'KubaiAlertTriangle'
}

const kubaiKeywords: Record<KubaiLineIconName, string> = {
  activity: '活动 活跃 心跳 脉搏 pulse heartbeat',
  'app-window': '应用窗口 窗口 浏览器 app browser window',
  'arrow-up': '向上 上箭头 上移 upload up',
  bell: '铃铛 通知 提醒 notification reminder',
  'bell-ring': '响铃 铃声 通知 提醒 ring notification',
  blocks: '积木 模块 组件 blocks components modules',
  bot: '机器人 助手 智能体 robot assistant agent ai',
  briefcase: '公文包 工作 商务 work business portfolio',
  'chart-bar': '柱状图 条形图 图表 统计 bar-chart analytics statistics',
  'check-check': '双勾 双对勾 已读 完成 double-check read done',
  'circle-help': '帮助 问号 疑问 help question faq',
  'clipboard-list': '剪贴板 清单 任务 clipboard checklist',
  clock: '时钟 时间 历史 time history',
  cloud: '云 云端 云朵 云服务 cloud',
  code: '代码 编程 开发 括号 coding programming',
  columns: '分栏 栏目 列 双栏 columns split layout',
  download: '下载 保存 导出 save export',
  eye: '眼睛 查看 显示 可见 预览 view visible preview',
  'file-diff': '文件差异 差异 对比 diff compare changes',
  'file-plus': '新建文件 添加文件 new-file add-file',
  'file-text': '文档 文件 文本 document text',
  files: '多个文件 文件 复制副本 documents duplicate',
  focus: '聚焦 对焦 专注 对准 target aim',
  folder: '文件夹 目录 directory',
  'folder-open': '打开文件夹 打开目录 文件夹 open-directory',
  'folder-plus': '新建文件夹 添加目录 文件夹 new-folder add-folder',
  folders: '多个文件夹 文件夹 目录 directories',
  gauge: '仪表盘 仪表 速度 性能 dashboard speedometer performance',
  'git-branch': '分支 版本控制 branch vcs',
  'git-compare': '比较 对比 版本差异 compare diff',
  'git-fork': '派生 分叉 复刻 fork',
  globe: '地球 全球 网络 语言 world web language',
  hand: '手 手掌 抓手 平移 拖拽 palm pan drag',
  'id-badge': '身份 工牌 证件 徽章 badge identity id-card',
  layers: '图层 层叠 堆栈 stack layers',
  'layout-grid': '网格 布局 宫格 grid layout dashboard',
  library: '图书馆 资料库 书库 资源库 books collection',
  'list-todo': '待办 任务列表 清单 todo checklist tasks',
  'lock-keyhole': '锁 锁定 加密 安全 lock locked security',
  'lock-keyhole-open': '解锁 开锁 未锁定 unlock unlocked',
  mail: '邮件 邮箱 信封 email envelope',
  'message-circle': '消息 对话 聊天 气泡 chat comment bubble',
  'message-square-plus': '新建对话 添加消息 新建聊天 message-plus new-chat add-message',
  'messages-square': '多条消息 会话 聊天 对话 chat conversation',
  mic: '麦克风 话筒 录音 语音 microphone audio voice record',
  moon: '月亮 夜晚 深色 暗色 night dark-mode',
  'panel-left-close': '关闭左栏 收起侧栏 左侧栏 侧边栏 panel-left collapse-sidebar',
  'panel-right': '右侧栏 侧边栏 面板 right-sidebar pane',
  'panel-right-close': '关闭右栏 收起右栏 右侧栏 collapse-sidebar right-sidebar',
  plus: '加号 添加 新增 新建 add create new',
  puzzle: '拼图 插件 扩展 积木 plugin extension jigsaw',
  radio: '广播 电台 无线 收音机 broadcast wireless',
  'rotate-cw': '刷新 重载 重试 顺时针旋转 refresh reload retry rotate-clockwise',
  search: '搜索 查找 放大镜 查询 find magnifier lookup',
  send: '发送 提交 纸飞机 submit paper-plane',
  settings: '设置 齿轮 配置 偏好 gear preferences configuration',
  shapes: '形状 图形 几何 geometry shapes',
  shirt: '衬衫 衣服 服装 主题 shirt clothing theme',
  signal: '信号 强度 网络 signal reception network',
  sliders: '滑块 调节 筛选 设置 controls adjust filter',
  smartphone: '手机 移动设备 电话 mobile phone device',
  sparkles: '星光 闪耀 火花 魔法 人工智能 magic ai stars',
  'square-pen': '编辑 铅笔 撰写 修改 edit pencil write compose',
  sun: '太阳 白天 日间 浅色 明亮 daylight light-mode',
  terminal: '终端 命令行 控制台 console shell cli',
  'triangle-alert': '警告 提醒 感叹号 危险 alert-triangle warning caution error',
  workflow: '工作流 流程 流程图 automation pipeline flowchart',
  zap: '闪电 电力 快速 lightning bolt power instant'
}

const lucideKeywords: Readonly<Partial<Record<string, string>>> = {
  house: '首页 主页 主屏幕 房屋 home homepage',
  home: '首页 主页 主屏幕 房屋 house homepage',
  user: '用户 个人 账户 头像 person account profile avatar',
  'user-round': '用户 个人 账户 头像 user person account profile avatar',
  users: '用户组 成员 团队 群组 group team people',
  'users-round': '用户组 成员 团队 群组 users group team people',
  'circle-user': '用户 账户 个人资料 头像 account profile avatar',
  'circle-user-round': '用户 账户 个人资料 头像 account profile avatar',
  delete: '删除 退格 清除 backspace erase remove',
  trash: '删除 移除 清除 垃圾桶 delete remove bin',
  'trash-2': '删除 移除 清除 垃圾桶 delete remove bin',
  copy: '复制 拷贝 副本 duplicate clone clipboard',
  'copy-plus': '复制 添加副本 拷贝 duplicate clone',
  clipboard: '剪贴板 粘贴 paste',
  'clipboard-paste': '剪贴板 粘贴 paste',
  check: '确认 勾选 对勾 完成 tick done confirm',
  x: '关闭 取消 叉号 close cancel',
  minus: '减号 减少 最小化 subtract minimize',
  menu: '菜单 导航 hamburger navigation',
  ellipsis: '更多 省略号 三点 more options dots',
  'ellipsis-vertical': '更多 省略号 三点 more options dots',
  filter: '筛选 过滤 漏斗 funnel',
  funnel: '筛选 过滤 漏斗 filter',
  heart: '爱心 喜欢 收藏 love like favorite',
  star: '星星 收藏 评分 favorite rating bookmark',
  bookmark: '书签 收藏 favorite save',
  'log-in': '登录 登入 login sign-in',
  'log-out': '退出 注销 登出 logout sign-out',
  arrow: '箭头 方向 direction',
  'arrow-left': '左箭头 返回 后退 back previous',
  'arrow-right': '右箭头 向前 下一步 forward next',
  'chevron-left': '左箭头 返回 上一页 back previous',
  'chevron-right': '右箭头 前进 下一页 next forward',
  'chevron-down': '向下 下拉 展开 dropdown expand',
  'chevron-up': '向上 收起 折叠 collapse',
  upload: '上传 导入 import',
  save: '保存 存储 disk',
  share: '分享 共享 share',
  'share-2': '分享 共享 share',
  link: '链接 超链接 hyperlink url',
  'link-2': '链接 超链接 hyperlink url',
  'external-link': '外部链接 跳转 open-external',
  pencil: '铅笔 编辑 撰写 修改 edit write',
  image: '图片 图像 照片 photo picture',
  camera: '相机 摄像头 拍照 photo capture',
  video: '视频 摄像 录像 movie recording',
  calendar: '日历 日期 日程 date schedule',
  'calendar-days': '日历 日期 日程 date schedule',
  map: '地图 导航 navigation',
  'map-pin': '地图图钉 定位 地址 location marker pin',
  navigation: '导航 方向 定位 location direction',
  info: '信息 详情 提示 details information',
  'circle-alert': '警告 提示 感叹号 warning exclamation',
  loader: '加载 等待 loading spinner',
  'loader-circle': '加载 等待 loading spinner',
  'eye-off': '隐藏 不可见 hide invisible',
  lock: '锁 锁定 安全 locked security',
  'lock-open': '解锁 开锁 unlock unlocked',
  play: '播放 开始 start',
  pause: '暂停 停顿 playback',
  'volume-2': '音量 声音 扬声器 audio speaker sound',
  'volume-x': '静音 关闭声音 mute silent',
  wifi: '无线网络 无线网 network wireless',
  'qr-code': '二维码 扫码 qr scan',
  'scan-qr-code': '二维码 扫码 qr scan',
  'grid-2x2': '网格 布局 宫格 grid layout',
  'grid-3x3': '网格 布局 九宫格 grid layout'
}

export function sharedIconKeywords(name: string): string {
  const local = Object.hasOwn(kubaiKeywords, name) ? kubaiKeywords[name as KubaiLineIconName] : ''
  const extra = Object.hasOwn(lucideKeywords, name) ? lucideKeywords[name] : ''
  return [local, extra].filter(Boolean).join(' ')
}

function makeEntry(
  collection: DesignIconEntry['collection'],
  name: string,
  component: string,
  keywords: string
): DesignIconEntry {
  return { id: `${collection}:${name}`, name, collection, component, keywords }
}

export const kubaiIcons: DesignIconEntry[] = (Object.keys(KUBAI_LINE_DATA) as KubaiLineIconName[]).map(
  (name) => {
    const pascalName = name
      .split('-')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join('')
    const component = kubaiComponentAliases[name] ?? `Kubai${pascalName}`
    return makeEntry('kubai-line', name, component, kubaiKeywords[name])
  }
)

function splitPascalCase(value: string): string {
  return value.replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').replace(/([a-z\d])([A-Z])/g, '$1-$2')
}

export function lucideIcons(names: readonly string[]): DesignIconEntry[] {
  return [...new Set(names)]
    .filter((name) => /^[A-Z][A-Za-z\d]*$/.test(name))
    .map((component) => {
      const name = splitPascalCase(component)
        .replace(/([a-z])(\d)/gi, '$1-$2')
        // Lucide spells dimension suffixes as 2x2 and 3d, not 2-x-2 and 3-d.
        .replace(/(\d)-?x-(?=\d)/gi, '$1x')
        .replace(/(\d)-d(?=-|$)/gi, '$1d')
        .toLowerCase()
        .replace(/^(arrow-(?:up|down)-)([01])([01])$/, '$1$2-$3')
      return makeEntry('lucide', name, component, sharedIconKeywords(name))
    })
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase()
}

function tokens(value: string): string[] {
  return normalize(value).match(/[a-z\d]+|\p{Script=Han}+/gu) ?? []
}

function isSubsequence(term: string, word: string): boolean {
  let index = 0
  for (const char of word) {
    if (char === term[index] && ++index === term.length) return true
  }
  return false
}

function termScore(term: string, words: string[]): number {
  let best = 0
  for (const word of words) {
    if (word === term) return 4
    if (word.startsWith(term)) best = Math.max(best, 3)
    else if (word.includes(term)) best = Math.max(best, 2)
    else if (/^[a-z]{3,}$/.test(term) && isSubsequence(term, word)) best = Math.max(best, 1)
  }
  return best
}

export function searchDesignIcons<T extends DesignIconEntry>(entries: readonly T[], query: string): T[] {
  const normalized = normalize(query)
  if (!normalized) return [...entries]

  const prefix = normalized.split(':', 1)[0]
  const collection = normalized.includes(':') && Object.hasOwn(iconLibraries, prefix) ? prefix : undefined
  const text = collection ? normalized.slice(collection.length + 1) : normalized
  const terms = tokens(text)
  if (!terms.length) {
    return collection && !text.trim() ? entries.filter((entry) => entry.collection === collection) : []
  }
  const compact = terms.join('')

  return entries
    .flatMap((entry) => {
      if (collection && entry.collection !== collection) return []
      if (normalize(entry.id) === normalized) return [{ entry, rank: 3, score: 0 }]

      const nameWords = tokens(entry.name)
      const componentWords = tokens(splitPascalCase(entry.component))
      const aliases = entry.keywords.split(/\s+/).map((word) => tokens(word).join(''))
      const names = [nameWords.join(''), componentWords.join('')]
      if (names.includes(compact)) return [{ entry, rank: 2, score: 0 }]
      if (aliases.includes(compact)) return [{ entry, rank: 1, score: 0 }]

      const words = [
        ...nameWords,
        ...componentWords,
        ...tokens(entry.id),
        ...tokens(entry.keywords),
        ...names,
        ...aliases
      ]
      const scores = terms.map((term) => termScore(term, words))
      if (scores.includes(0)) return []
      return [{ entry, rank: 0, score: scores.reduce((sum, score) => sum + score, 0) }]
    })
    .sort((a, b) =>
      b.rank - a.rank || b.score - a.score ||
      Number(b.entry.collection === 'kubai-line') - Number(a.entry.collection === 'kubai-line')
    )
    .map(({ entry }) => entry)
}
