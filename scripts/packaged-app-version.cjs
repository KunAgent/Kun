'use strict'

const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { join } = require('node:path')

// Use the packager's ASAR implementation even when npm nests it under app-builder-lib.
const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
const appBuilderRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'))
const { extractFile, uncache } = appBuilderRequire('@electron/asar')
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

function readInstalledAppVersion(archivePath) {
  if (!archivePath) throw new Error('An installed app.asar path is required.')
  uncache(archivePath)
  const metadata = JSON.parse(extractFile(archivePath, 'package.json').toString('utf8'))
  const version = metadata?.version
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error('The installed app.asar has no valid package version.')
  }
  return version
}

function assertPackagedAppVersion(resourcesDir, expectedVersion) {
  const targetVersion = typeof expectedVersion === 'string' ? expectedVersion.trim() : ''
  if (!SEMVER.test(targetVersion)) {
    throw new Error('A valid expected desktop release version is required.')
  }
  const desktopVersion = readInstalledAppVersion(join(resourcesDir, 'app.asar'))
  const runtime = JSON.parse(readFileSync(
    join(resourcesDir, 'app.asar.unpacked', 'kun', 'dist', 'runtime-build.json'), 'utf8'
  ))
  for (const [component, actual] of [
    ['desktop app.asar', desktopVersion], ['bundled runtime', runtime?.serviceVersion]
  ]) {
    if (actual !== targetVersion) {
      throw new Error(`Packaged ${component} version ${actual} does not match release target ${targetVersion}.`)
    }
  }
  console.log(`[packaged-version] Desktop and runtime both report ${targetVersion}.`)
  return { desktopVersion, runtimeVersion: runtime.serviceVersion }
}

module.exports = { readInstalledAppVersion, assertPackagedAppVersion }
