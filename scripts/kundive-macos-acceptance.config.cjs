'use strict'

// Only the opt-in, isolated build may load this configuration.
if (process.platform !== 'darwin' || process.env.KUN_BUILD_KUNDIVE_M3 !== 'accepted' ||
    process.env.KUN_APP_FLAVOR !== 'development' || process.env.CSC_IDENTITY_AUTO_DISCOVERY !== 'false') {
  throw new Error('Use node scripts/build-kundive-macos-acceptance.cjs on macOS')
}
const base = require('../electron-builder.config.cjs')
const productName = 'KunDive Acceptance'
module.exports = {
  ...base,
  appId: 'com.xingyuzhong.deepseekgui.kundive.acceptance',
  productName,
  extraMetadata: { ...base.extraMetadata, name: 'kundive-acceptance', productName, kunAppFlavor: 'development' },
  directories: { ...base.directories, output: 'acceptance-dist' },
  protocols: [], publish: null,
  mac: { ...base.mac, target: ['dir'], identity: null, notarize: false }
}
