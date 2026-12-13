import { REMOTE_MACHINE_LIMIT } from '@shared/account-computers'

const messages: Record<string, string> = {
  DEVICE_AUTHORIZATION_REQUIRED: '本机已从账号远控列表移除，请先到「账号远控电脑」重新加入。',
  INVALID_SYSTEM_LOGIN_ADDRESS: '请输入电脑的主机名或 IP 地址，可附端口号。',
  SYSTEM_VNC_UNAVAILABLE: '未能打开屏幕共享，请确认本机已安装可处理 VNC 连接的客户端。',
  SYSTEM_RDP_UNAVAILABLE: '未能打开远程桌面，请确认本机已安装可打开 .rdp 文件的客户端。',
  DESKTOP_CONTROLLER_REPLACED: '本机的连接已被另一个 Kun 实例替换。请关闭多余的实例后重新打开 Kun。',
  vip_computer_remote_required: '电脑与电脑远程桌面仅限有效 Max 会员，请升级或续费 Max 后重新连接。',
  ENTITLEMENTS_UNAVAILABLE: '暂时无法确认 Max 会员权益，请刷新会员状态后重试。',
  DESKTOP_GAME_UNAVAILABLE: '对端游戏串流当前不可用。请检查两端的 Kun 和控制包版本。',
  DESKTOP_AUDIO_UNAVAILABLE: '无法采集系统播放声音，请在被控机检查权限和音频输出。',
  DESKTOP_BUSY: '这台电脑正在进行另一条桌面连接，请先在被控端结束旧会话。',
  DESKTOP_VIEW_REQUIRED: '这台电脑当前没有查看对端桌面的权限。',
  DESKTOP_CONTROL_REQUIRED: '暂时不能接管，请确认控制许可和画面状态。',
  DESKTOP_DISABLED: '对端桌面访问已关闭。',
  DESKTOP_SOURCE_CHANGED: '对端显示器发生变化，请结束并重新连接。',
  SCREEN_PERMISSION_REQUIRED: '请在被控电脑允许 Kun 共享所选屏幕。',
  INPUT_PERMISSION_REQUIRED: '请在被控电脑允许 Kun 使用键鼠控制。',
  DESKTOP_ICE_UNAVAILABLE: '暂时无法准备远程连接，请稍后重试。',
  DESKTOP_CLEANUP_UNCONFIRMED: '本机已断开，对端停止状态尚未确认，请先核对停止。',
  COMPUTER_SERVER_UPDATE_REQUIRED: '当前服务端尚未开启电脑互控，请更新并配置服务端。',
  COMPUTER_HOST_UPDATE_REQUIRED: '对端暂不支持电脑远程桌面，请更新对端 Kun 和控制包。',
  CONTROL_UPDATING: '控制包正在切换版本，请稍后重新连接。',
  CONTROL_PROCESS_UNAVAILABLE: '控制包暂不可用，请到远程访问面板检查或更新控制包。',
  CONTROL_VIEWER_UPGRADE_REQUIRED: '当前控制包缺少兼容的电脑查看器，请检查控制包更新。',
  CONTROL_VIEWER_START_TIMEOUT: '控制窗口未能启动，请检查控制包更新后重试。',
  CONTROL_VIEWER_START_FAILED: '控制窗口启动失败，请检查控制包更新后重试。',
  AUTHORIZATION_REQUIRED: '未能建立同账号桌面连接。请确认两台电脑登录的是同一账号，且 Kun 均已更新。',
  AUTHORIZATION_NOT_READY: '对端的桌面连接尚未就绪，请稍后重试。',
  DEVICE_OFFLINE: '连接尚未就绪，请确认对端在线后刷新。',
  DESKTOP_WINDOW_INACTIVE: '请回到远程桌面窗口后重新接管。',
  DESKTOP_UNSUPPORTED: '当前系统的远控组件不可用，请检查安装包和本机权限。',
  LOGIN_REQUIRED: '请先登录 Kun 账号。',
  vip_mobile_remote_required: '远程访问需要 Plus、Pro 或 Max 会员。'
}
export function remoteMachineLimitMessage(zh: boolean) {
  return zh ? '已达到账号的远控电脑上限。请移除一台电脑后重试。'
    : 'Your account has reached its remote computer limit. Remove a computer and try again.'
}

export function computerError(error: unknown, zh = true) {
  const text = error instanceof Error ? error.message : String(error)
  if (text.includes(REMOTE_MACHINE_LIMIT)) return remoteMachineLimitMessage(zh)
  if (!zh && text.includes('DEVICE_AUTHORIZATION_REQUIRED')) return 'Add this computer again in Account remote computers.'
  const key = Object.keys(messages).find(key => text.includes(key))
  return zh ? key ? messages[key] : '连接未完成，请检查账号、授权和网络后重试。' : key ?? 'Connection failed. Check account, permissions and network, then retry.'
}
