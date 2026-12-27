import { app, dialog } from 'electron'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync } from 'node:fs'
import { posix } from 'node:path'
import { DEVELOPMENT_APP_NAME, PRODUCTION_APP_NAME } from '../shared/app-environment'

// Gatekeeper can launch a quarantined app from a randomized path. A downloaded
// ZIP can be translocated too, so only accept an original path on our DMG.
function originalBundlePath(bundle: string): string {
  if (!bundle.includes('/AppTranslocation/')) return bundle
  try {
    return execFileSync('/usr/bin/security', ['translocate-original-path', bundle], {
      encoding: 'utf8', timeout: 1500
    }).trim().split('\n').at(-1)?.trim() ?? ''
  } catch {
    return ''
  }
}

export function isMacDmgLaunch({
  platform, execPath, argv, env
}: Pick<NodeJS.Process, 'platform' | 'execPath' | 'argv' | 'env'> = process): boolean {
  if (platform !== 'darwin' || !app.isPackaged || env.KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE === '1' ||
      argv.includes('--gui-schedule-mcp-server') || argv.includes('--claw-schedule-mcp-server')) return false

  const name = posix.basename(execPath)
  if (name !== PRODUCTION_APP_NAME && name !== DEVELOPMENT_APP_NAME) return false
  if (!execPath.endsWith(`/${name}.app/Contents/MacOS/${name}`)) return false
  const source = originalBundlePath(posix.resolve(execPath, '../../..'))
  const volume = posix.dirname(source)
  // Matches electron-builder.config.cjs, including duplicate mounts with a numeric suffix.
  return posix.dirname(volume) === '/Volumes' && posix.basename(volume).startsWith(`${name} Installer `) &&
    posix.basename(source) === `${name}.app` && !app.isInApplicationsFolder()
}

export async function installFromMacDmg(): Promise<void> {
  await app.whenReady()
  const name = posix.basename(process.execPath)
  const version = `${name} ${app.getVersion()}`
  const zh = app.getLocale().startsWith('zh')
  const destination = `/Applications/${name}.app`
  const manual = zh
    ? `请将安装盘中的 ${name} 拖到右侧的 Applications 文件夹。`
    : `Drag ${name} to the Applications folder on the right of the disk image.`
  let running = false
  try {
    const existing = lstatSync(destination, { throwIfNoEntry: false })
    if (existing) {
      // Electron's privileged overwrite path skips conflictHandler, even for a
      // running app. Leave that case (and symlinks) to Finder instead.
      if (!existing.isDirectory()) throw new Error(`Unexpected install target: ${destination}`)
      accessSync('/Applications', constants.W_OK)
      accessSync(destination, constants.W_OK)
    }
    const { response } = await dialog.showMessageBox({
      type: existing ? 'warning' : 'question',
      message: existing
        ? (zh ? `用 ${version} 替换“应用程序”中的 ${name} 吗？` : `Replace ${name} in Applications with ${version}?`)
        : (zh ? `将 ${version} 安装到“应用程序”吗？` : `Install ${version} in Applications?`),
      detail: zh ? `安装完成后将从“应用程序”打开 ${name}。` : `${name} will open from Applications after installation.`,
      buttons: zh ? [existing ? '替换并打开' : '安装并打开', '取消'] : [existing ? 'Replace and Open' : 'Install and Open', 'Cancel'],
      defaultId: existing ? 1 : 0,
      cancelId: 1
    })
    if (response !== 0) return app.quit()

    const moved = app.moveToApplicationsFolder({
      conflictHandler(conflict) {
        running = conflict === 'existsAndRunning'
        return conflict === 'exists' && Boolean(existing)
      }
    })
    if (moved) return // Electron quits the DMG process and relaunches the installed copy.
  } catch (error) {
    console.error('[kun-gui] macOS installation failed:', error)
  }

  await dialog.showMessageBox({
    type: running ? 'info' : 'warning',
    message: running
      ? (zh ? `${name} 正在运行，未替换。` : `${name} is running and was not replaced.`)
      : (zh ? `未能安装 ${name}` : `${name} was not installed`),
    detail: running
      ? (zh ? `请保存工作并按 ⌘Q 退出 ${name}，然后重新双击安装。` : `Save your work and quit ${name} with ⌘Q, then double-click to install again.`)
      : manual,
    buttons: [zh ? '好' : 'OK']
  })
  app.quit()
}
