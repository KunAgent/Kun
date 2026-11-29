'use strict'

const { readInstalledAppVersion } = require('./packaged-app-version.cjs')

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Expected one installed app.asar path.')
    process.stdout.write(`${readInstalledAppVersion(process.argv[2])}\n`)
  } catch (error) {
    console.error(`[installer-smoke] ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = { readInstalledAppVersion }
