const { execFileSync } = require('node:child_process')
const { lstatSync, mkdtempSync, renameSync, rmSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

function allocatedKiB(path) {
  return Number(execFileSync('/usr/bin/du', ['-sk', path], { encoding: 'utf8' }).split(/\s+/u, 1)[0])
}

function compressMacApp(appPath, verify) {
  if (!lstatSync(appPath).isDirectory()) throw new Error(`Expected a macOS app directory: ${appPath}`)
  const before = allocatedKiB(appPath)
  // Keep both renames on the same filesystem, and never expose an unverified copy to the packager.
  const stage = mkdtempSync(join(dirname(appPath), '.kun-compression-'))
  const candidate = join(stage, basename(appPath))
  const original = join(stage, 'original.app')
  let preserveStage = false
  try {
    execFileSync('/usr/bin/ditto', ['--hfsCompression', appPath, candidate], { stdio: 'inherit' })
    const after = allocatedKiB(candidate)
    if (after >= before) {
      console.log('[mac-compression] No additional disk savings; keeping the original app.')
      return
    }
    verify(candidate)
    renameSync(appPath, original)
    try {
      renameSync(candidate, appPath)
    } catch (error) {
      try {
        renameSync(original, appPath)
      } catch (restoreError) {
        preserveStage = true
        throw new AggregateError([error, restoreError], `Could not restore original app; it is in ${original}`)
      }
      throw error
    }
    const mib = value => (value / 1024).toFixed(1)
    console.log(`[mac-compression] App disk space: ${mib(before)} → ${mib(after)} MiB`)
  } finally {
    if (!preserveStage) rmSync(stage, { recursive: true, force: true })
  }
}

module.exports = { compressMacApp }
