import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PRODUCTION_APP_NAME,
  appIdentityForFlavor,
  isAppFlavor,
  resolveAppFlavor,
  type AppIdentity
} from '../shared/app-environment'

/** Kept for production branding and compatibility tests. */
export const APP_PRODUCT_NAME = PRODUCTION_APP_NAME

export function configureDesktopSmokeAppDataPath(
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (env.KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE !== '1') return undefined
  const appDataPath = env.APPDATA?.trim()
  if (!appDataPath) {
    throw new Error('The isolated desktop smoke requires an APPDATA path')
  }
  app.setPath('appData', appDataPath)
  return appDataPath
}

const KUNDIVE_ACCEPTANCE_ID = 'com.xingyuzhong.deepseekgui.kundive.acceptance'

/** Startup and NSIS recovery must agree on the application that owns this profile. */
export function resolveDesktopAppIdentity(options: {
  appPath?: string
  platform?: NodeJS.Platform
  argv?: readonly string[]
  env?: NodeJS.ProcessEnv
}): AppIdentity {
  const metadata = options.appPath ? readPackageMetadata(options.appPath) : undefined
  // The dedicated builder sets this package name. Never let an inherited
  // KUN_APP_FLAVOR or a command-line flag redirect it to Kun or kun-dv.
  const platform = options.platform ?? process.platform
  if ((platform === 'win32' || platform === 'darwin') && metadata?.name === 'kundive-acceptance') {
    return {
      ...appIdentityForFlavor('development'),
      appName: 'KunDive Acceptance',
      appId: KUNDIVE_ACCEPTANCE_ID
    }
  }
  return appIdentityForFlavor(resolveAppFlavor({
    argv: options.argv,
    env: options.env,
    packagedFlavor: isAppFlavor(metadata?.kunAppFlavor) ? metadata.kunAppFlavor : undefined
  }))
}

export function shouldRegisterKunProtocol(
  identity: AppIdentity, isPackaged: boolean, env: NodeJS.ProcessEnv = process.env
): boolean {
  return identity.appId !== KUNDIVE_ACCEPTANCE_ID &&
    env.KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE !== '1' &&
    (isPackaged || env.KUN_DEV_REGISTER_PROTOCOL === '1')
}

export function configureAppIdentity(options: {
  identity?: AppIdentity
  appDataPath?: string
} = {}): AppIdentity {
  const identity = options.identity ?? appIdentityForFlavor('production')
  app.setName(identity.appName)
  if (identity.flavor === 'development') {
    const appDataPath = options.appDataPath ?? app.getPath('appData')
    app.setPath('userData', join(appDataPath, identity.appName))
  }
  return identity
}

function readPackageMetadata(appPath: string): { name?: unknown; kunAppFlavor?: unknown } | undefined {
  try {
    return JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8'))
  } catch {
    return undefined
  }
}
