import { usesWindowsFusedTitleBar } from '@shared/desktop-title-bar'
import { ExtensionWorkbenchLifecycle } from './extensions/ExtensionWorkbenchLifecycle'
import { MiniWindowOverlay } from './components/MiniWindowOverlay'
import { WindowsTitleBar } from './components/WindowsTitleBar'
import { useWindowMiniMode } from './lib/use-window-mini-mode'

export function DesktopShellChrome({ platform, titleBar }: {
  platform: string
  titleBar: boolean
}): React.ReactElement {
  const miniWindowMode = useWindowMiniMode()
  // In Windows mini mode, MiniWindowOverlay owns the single 36px drag strip
  // beside the native titleBarOverlay caption controls.
  const hideForWindowsMini = miniWindowMode && usesWindowsFusedTitleBar(platform)
  return <>
    {titleBar && !hideForWindowsMini ? <WindowsTitleBar platform={platform} /> : null}
    {miniWindowMode ? <MiniWindowOverlay /> : null}
    <ExtensionWorkbenchLifecycle />
  </>
}
