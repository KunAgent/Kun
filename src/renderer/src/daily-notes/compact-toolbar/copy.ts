import type { CloudFailureKind, CompactLocalSave } from './cloud-status'

export type CompactToolbarCopy = {
  toolbar: {
    previousDay: string
    nextDay: string
    backToToday: string
    today: string
    chooseDate: string
    viewGroup: string
    dateNavigation: string
    listCaption: string
    listLabel: string
    viewList: string
    viewQuadrants: string
    viewCalendar: string
    pin: string
    unpin: string
    dock: string
    openDesktop: string
    expandShort: string
    collapse: string
    original: string
    originalAria: string
    closeSync: string
    toolbarLabel: string
  }
  local: Record<CompactLocalSave, string>
  cloud: {
    heading: string
    privacyHeading: string
    privacy: readonly string[]
    optIn: string
    lastSyncPrefix: string
    omitted: (count: number) => string
    enable: string
    resume: string
    pause: string
    recovery: string
    privacyAction: string
    chooseCloud: string
    keepLocal: string
    conflictGroup: string
    actionsGroup: string
    conflictLocal: string
    conflictCloud: string
    conflictMore: (count: number) => string
    retryStatus: string
    chips: {
      localOnly: string
      reading: string
      enabling: string
      pending: string
      syncing: string
      synced: string
      enabled: string
      conflict: string
      paused: string
      expired: string
      membershipRequired: string
      clientBlocked: string
      permission: string
      service: string
      account: string
      login: string
      unknown: string
    }
    states: {
      reading: { title: string; summary: string }
      signedOut: { title: string; summary: string }
      enabling: { title: string; summary: string }
      off: { title: string; summary: string }
      pending: { title: (count: number) => string; summary: string }
      syncing: { title: string; summary: string }
      synced: { title: string; summary: string }
      unsynced: { title: string; summary: string }
      conflict: { title: (count: number) => string; summary: string }
      paused: { title: string; summary: string }
    }
    failures: Record<CloudFailureKind, { title: string; detail: string; retryable: boolean }>
  }
}

const zh: CompactToolbarCopy = {
  toolbar: {
    previousDay: '前一天',
    nextDay: '后一天',
    backToToday: '回到今天',
    today: '今天',
    chooseDate: '选择日期',
    viewGroup: '切换视图',
    dateNavigation: '日期导航',
    listCaption: '待办',
    listLabel: '清单',
    viewList: '列表',
    viewQuadrants: '四象限',
    viewCalendar: '日历',
    pin: '窗口置顶',
    unpin: '取消置顶',
    dock: '停靠到工作台',
    openDesktop: '展开桌面待办',
    expandShort: '展开',
    collapse: '收起速记',
    original: '日记原文',
    originalAria: '查看日记原文',
    closeSync: '关闭同步状态',
    toolbarLabel: '日记待办工具栏'
  },
  local: {
    idle: '',
    saving: '保存中…',
    saved: '已保存到本机',
    error: '保存失败，草稿已保留',
    conflict: '本机有未合并草稿'
  },
  cloud: {
    heading: '待办同步',
    privacyHeading: '隐私说明',
    privacy: [
      '同步只包含待办标题、完成状态、日期、象限、备注、层级与顺序。',
      '含本机路径或超出同步限制的条目会保留在本机。'
    ],
    optIn: '开启前会先让你确认已有待办的处理方式。',
    lastSyncPrefix: '上次成功：',
    omitted: count => `${count} 项含本机内容或超出同步限制，已保留在本机。`,
    enable: '开启会员同步',
    resume: '恢复本机同步',
    pause: '暂停本机同步',
    recovery: '查看本机恢复草稿',
    privacyAction: '隐私说明',
    chooseCloud: '采用云端版本',
    keepLocal: '保留本机编辑',
    conflictGroup: '冲突处理',
    actionsGroup: '同步操作',
    conflictLocal: '本机编辑',
    conflictCloud: '云端版本',
    conflictMore: count => `另有 ${count} 项待处理。`,
    retryStatus: '刷新同步状态',
    chips: {
      localOnly: '仅本机',
      reading: '读取中',
      enabling: '开启中',
      pending: '待同步',
      syncing: '同步中',
      synced: '已同步',
      enabled: '已开启',
      conflict: '待处理',
      paused: '服务暂停',
      expired: '已到期',
      membershipRequired: '无权限',
      clientBlocked: '不支持',
      permission: '待确认',
      service: '暂不可用',
      account: '待确认',
      login: '需登录',
      unknown: '待确认'
    },
    states: {
      reading: { title: '正在读取同步状态', summary: '确认待办归属后才能打开清单。' },
      signedOut: {
        title: '当前未登录',
        summary: '本机待办和分类仍只保存在这台设备。'
      },
      enabling: { title: '正在等待确认', summary: '只会在你确认后开启，不会自动上传。' },
      off: { title: '待办同步', summary: '当前只在本机使用。待办和分类只保存在这台设备，不会显示到其他设备。' },
      pending: { title: count => `已开启 · ${count} 项等待上传`, summary: '有本机编辑尚未同步。' },
      syncing: { title: '正在同步', summary: '已开启，本轮同步正在进行。' },
      synced: { title: '已同步', summary: '上次成功同步后没有待传编辑。' },
      unsynced: { title: '已开启，尚未同步', summary: '已开启同步，但还没有成功同步记录。' },
      conflict: { title: count => `有 ${count} 项需要选择`, summary: '请选择保留哪一个版本。' },
      paused: { title: '本机同步已暂停', summary: '本机待办仍可查看和编辑，不会自动上传。' }
    },
    failures: {
      'permission-unconfirmed': {
        title: '暂时无法确认同步权限', detail: '本机待办仍可编辑。', retryable: true
      },
      'membership-required': {
        title: '会员同步未开启', detail: '当前账号没有待办云同步权限，本机待办仍可编辑。', retryable: false
      },
      expired: { title: '会员已到期', detail: '云端待办仍会保留，本机待办仍可编辑。', retryable: false },
      'client-blocked': {
        title: '此客户端暂不支持待办云同步', detail: '本机待办仍可编辑。', retryable: false
      },
      paused: {
        title: '同步服务暂时暂停', detail: '本机待办仍可编辑。若本机同步仍开启，稍后会自动重试。', retryable: true
      },
      'account-changed': {
        title: '账号已切换', detail: '请刷新同步状态，本机待办仍可编辑。', retryable: true
      },
      'login-required': {
        title: '需要重新登录', detail: '重新登录后可继续使用会员同步，本机待办仍可编辑。', retryable: false
      },
      'service-unavailable': {
        title: '暂时无法连接同步服务', detail: '本机待办仍可编辑。', retryable: true
      },
      unknown: { title: '暂时无法确认同步状态', detail: '本机待办仍可编辑。', retryable: true }
    }
  }
}

const en: CompactToolbarCopy = {
  toolbar: {
    previousDay: 'Previous day',
    nextDay: 'Next day',
    backToToday: 'Back to today',
    today: 'Today',
    chooseDate: 'Choose a date',
    viewGroup: 'Switch view',
    dateNavigation: 'Date navigation',
    listCaption: 'To-dos',
    listLabel: 'List',
    viewList: 'List',
    viewQuadrants: 'Quadrants',
    viewCalendar: 'Calendar',
    pin: 'Keep window on top',
    unpin: 'Stop keeping window on top',
    dock: 'Dock beside the sidebar',
    openDesktop: 'Open desktop to-dos',
    expandShort: 'Expand',
    collapse: 'Collapse quick notes',
    original: 'Note source',
    originalAria: 'Open the note source',
    closeSync: 'Close sync status',
    toolbarLabel: 'Daily notes toolbar'
  },
  local: {
    idle: '',
    saving: 'Saving…',
    saved: 'Saved on this device',
    error: 'Save failed; draft kept',
    conflict: 'Unmerged local draft'
  },
  cloud: {
    heading: 'To-do sync',
    privacyHeading: 'Privacy',
    privacy: [
      'Sync includes only to-do titles, completion, dates, quadrants, notes, nesting, and order.',
      'Items with local paths or beyond sync limits stay on this device.'
    ],
    optIn: 'Before enabling, you confirm how existing to-dos are handled.',
    lastSyncPrefix: 'Last success: ',
    omitted: count => `${count} item(s) contain local content or exceed sync limits and stay on this device.`,
    enable: 'Turn on member sync',
    resume: 'Resume sync on this device',
    pause: 'Pause sync on this device',
    recovery: 'Review local recovery drafts',
    privacyAction: 'Privacy details',
    chooseCloud: 'Use cloud version',
    keepLocal: 'Keep local edit',
    conflictGroup: 'Resolve conflict',
    actionsGroup: 'Sync actions',
    conflictLocal: 'Local edit',
    conflictCloud: 'Cloud version',
    conflictMore: count => `${count} more item(s) to review.`,
    retryStatus: 'Refresh sync status',
    chips: {
      localOnly: 'Local only',
      reading: 'Reading',
      enabling: 'Enabling',
      pending: 'To upload',
      syncing: 'Syncing',
      synced: 'Synced',
      enabled: 'On',
      conflict: 'Review',
      paused: 'Service paused',
      expired: 'Expired',
      membershipRequired: 'No access',
      clientBlocked: 'Unsupported',
      permission: 'Unconfirmed',
      service: 'Unavailable',
      account: 'Review',
      login: 'Sign in',
      unknown: 'Unconfirmed'
    },
    states: {
      reading: { title: 'Reading sync status', summary: 'Your list opens once the notebook is confirmed.' },
      signedOut: { title: 'Signed out', summary: 'Local to-dos and categories stay on this device.' },
      enabling: {
        title: 'Waiting for your confirmation', summary: 'Sync starts only after you confirm; nothing uploads automatically.'
      },
      off: { title: 'To-do sync', summary: 'Currently local-only. To-dos and categories stay on this device.' },
      pending: { title: count => `On · ${count} waiting to upload`, summary: 'Some local edits have not synced.' },
      syncing: { title: 'Syncing', summary: 'Member sync is on and this run is transferring.' },
      synced: { title: 'Synced', summary: 'No queued edits since the last successful sync.' },
      unsynced: { title: 'On, not synced yet', summary: 'Member sync is on, but there is no successful sync record yet.' },
      conflict: { title: count => `${count} item(s) need a choice`, summary: 'Choose which version to keep.' },
      paused: { title: 'Sync paused on this device', summary: 'Local to-dos stay editable and do not upload automatically.' }
    },
    failures: {
      'permission-unconfirmed': { title: 'Can’t confirm sync permission right now', detail: 'Local to-dos stay editable.', retryable: true },
      'membership-required': {
        title: 'Member sync isn’t enabled', detail: 'This account doesn’t include cloud to-dos. Local to-dos stay editable.', retryable: false
      },
      expired: { title: 'Membership expired', detail: 'Cloud to-dos are kept, and local to-dos stay editable.', retryable: false },
      'client-blocked': { title: 'This client can’t use cloud to-dos', detail: 'Local to-dos stay editable.', retryable: false },
      paused: {
        title: 'Sync service temporarily paused', detail: 'Local to-dos stay editable. If sync is still on, it will retry automatically.', retryable: true
      },
      'account-changed': { title: 'Account changed', detail: 'Refresh sync status. Local to-dos stay editable.', retryable: true },
      'login-required': { title: 'Sign-in required', detail: 'Sign in again to use member sync. Local to-dos stay editable.', retryable: false },
      'service-unavailable': { title: 'Can’t reach the sync service right now', detail: 'Local to-dos stay editable.', retryable: true },
      unknown: { title: 'Can’t confirm sync status right now', detail: 'Local to-dos stay editable.', retryable: true }
    }
  }
}

const copies: Record<'zh' | 'en', CompactToolbarCopy> = { zh, en }

export function compactToolbarCopy(locale: string): CompactToolbarCopy {
  return locale.toLowerCase().startsWith('en') ? copies.en : copies.zh
}
