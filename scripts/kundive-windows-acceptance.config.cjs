'use strict'

// Loaded only by the dedicated builder, in its clean source snapshot. Never
// inherit the migration include: it looks for earlier production installations.
if (process.platform !== 'win32' || process.arch !== 'x64' ||
    process.env.KUN_BUILD_KUNDIVE_WINDOWS !== 'accepted' || process.env.KUN_APP_FLAVOR !== 'development') {
  throw new Error('Use node scripts/build-kundive-windows-acceptance.cjs on Windows x64')
}
const base = require('../electron-builder.config.cjs')
const productName = 'KunDive Acceptance'
module.exports = {
  ...base,
  appId: 'com.xingyuzhong.deepseekgui.kundive.acceptance',
  productName,
  extraMetadata: { ...base.extraMetadata, name: 'kundive-acceptance', productName, kunAppFlavor: 'development' },
  directories: { ...base.directories, output: 'acceptance-dist' },
  artifactName: 'Kun-KunDive-Acceptance-${version}-win-x64.${ext}',
  // [] still lets electron-builder infer a GitHub updater from repository metadata.
  publish: null,
  protocols: [],
  win: { ...base.win, signExecutable: false, target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: {
    ...base.nsis,
    include: null,
    shortcutName: productName,
    uninstallDisplayName: productName,
    allowElevation: false,
    runAfterFinish: false,
    differentialPackage: false
  }
}
