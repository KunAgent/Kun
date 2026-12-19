export function supportsKundive(platform?: string): platform is 'darwin' | 'win32' {
  return platform === 'darwin' || platform === 'win32'
}

export function localKundivePlatform() {
  const gui = typeof window === 'undefined' ? undefined : window.kunGui
  return gui && !gui.isRemoteWeb && supportsKundive(gui.platform) ? gui.platform : undefined
}
