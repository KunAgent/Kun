export function desktopFailureMessage(code: string, zh: boolean) {
  switch (code) {
    case 'SCREEN_PERMISSION_REQUIRED': return zh ? '上次连接未成功：当前 Kun 尚未获得屏幕录制权限。' : 'Last connection failed: Kun needs Screen Recording permission.'
    case 'INPUT_PERMISSION_REQUIRED': return zh ? '上次接管未成功：当前 Kun 尚未获得键鼠控制权限。' : 'Last takeover failed: Kun needs Accessibility permission.'
    case 'DESKTOP_VIEW_REQUIRED': return zh ? '上次连接未成功：请为该手机保存桌面查看权限。' : 'Last connection failed: save desktop viewing permission for the phone.'
    case 'DESKTOP_ICE_UNAVAILABLE': return zh ? '上次连接未成功：暂时无法取得中继连接信息，请检查网络后重试。' : 'Last connection failed: relay information is unavailable. Check the network and retry.'
    case 'DESKTOP_CLEANUP_UNCONFIRMED': return zh ? '尚未确认远控资源已释放，请再次点击结束远控。' : 'Cleanup is not confirmed. End the desktop session again.'
    default: return zh ? '上次远控操作未完成，请在手机重试并查看具体提示。' : 'The last desktop action did not complete. Retry on the phone for details.'
  }
}
