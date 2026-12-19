#!/usr/bin/env node
'use strict'
// Use a private copy of Electron and built UI, never an installed app or the user's profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildSync } = require('esbuild')
const { buildKundiveHelper, speechUsage } = require('./build-kundive-helper.cjs')

assert.equal(process.platform, 'darwin')
const root = path.resolve(__dirname, '..')
const out = path.resolve(root, process.argv[2] || 'out')
const background = process.argv[3] === '--background'
for (const asset of ['preload/index.cjs', 'preload/kundive.cjs', 'renderer/kundive.html']) {
  assert(fs.statSync(path.join(out, asset)).isFile(), `Build with electron-vite first: ${asset}`)
}
process.umask(0o077)
const cache = path.join(root, '.cache/kundive-panel')
fs.mkdirSync(cache, { recursive: true })
assert.equal(fs.realpathSync(cache), cache)
const run = fs.mkdtempSync(path.join(cache, 'run-'))
const bundle = path.join(run, 'KundiveQA.app')
const contents = path.join(bundle, 'Contents')
const resources = path.join(contents, 'Resources')
const app = path.join(resources, 'app')
const exec = (file, args) => execFileSync(file, args, { cwd: run, stdio: 'inherit', timeout: 60_000 })
try {
  const helper = buildKundiveHelper({ dir: path.join(run, 'build') })
  const electron = require('electron')
  exec('/usr/bin/ditto', [path.resolve(electron, '../../..'), bundle])
  const bin = path.join(contents, 'MacOS/KundiveQA')
  fs.renameSync(path.join(contents, 'MacOS/Electron'), bin)
  for (const [key, value] of Object.entries({ CFBundleIdentifier: 'local.kundive.panel.smoke',
    CFBundleExecutable: 'KundiveQA', CFBundleName: 'KundiveQA', ...speechUsage })) {
    exec('/usr/bin/plutil', ['-replace', key, '-string', value, path.join(contents, 'Info.plist')])
  }
  if (background) exec('/usr/bin/plutil', ['-replace', 'LSUIElement', '-bool', 'true', path.join(contents, 'Info.plist')])
  fs.mkdirSync(path.join(resources, 'native'), { recursive: true })
  fs.copyFileSync(helper, path.join(resources, 'native/kundive-helper'))
  fs.mkdirSync(path.join(app, 'out/preload'), { recursive: true })
  for (const name of ['index.cjs', 'kundive.cjs']) {
    fs.copyFileSync(path.join(out, 'preload', name), path.join(app, 'out/preload', name))
  }
  exec('/usr/bin/ditto', [path.join(out, 'renderer'), path.join(app, 'out/renderer')])
  fs.writeFileSync(path.join(app, 'out/renderer/fixture.html'), '<!doctype html><title>kun fixture</title>')
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kundive-qa', main: 'probe.cjs' }))
  buildSync({ entryPoints: [path.join(root, 'scripts/fixtures/kundive-panel.cjs')], bundle: true, platform: 'node',
    format: 'cjs', external: ['electron'], outfile: path.join(app, 'probe.cjs'),
    define: { 'import.meta.url': 'probeUrl' }, banner: { js: "const probeUrl = require('node:url').pathToFileURL(__filename).href" } })
  // Local ad-hoc signature, no identity/keychain, network signing or permission prompts.
  for (const file of [path.join(resources, 'native/kundive-helper'), bundle]) {
    exec('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', file])
    exec('/usr/bin/codesign', ['--verify', file])
  }
  const profile = path.join(run, 'profile')
  fs.mkdirSync(profile)
  // --background exercises the real focus denial without activating the app.
  const stdout = path.join(run, 'stdout'), stderr = path.join(run, 'stderr')
  try {
    execFileSync('/usr/bin/open', ['-n', '-W', ...(background ? ['-g'] : []), '--env', `HOME=${run}`, '--env', `CFFIXED_USER_HOME=${run}`,
      '--env', `TMPDIR=${run}/`, '--env', 'PATH=/usr/bin:/bin', '--stdout', stdout, '--stderr', stderr,
      bundle, '--args', `--user-data-dir=${profile}`, '--disable-background-networking',
      ...(background ? ['--kundive-background-test'] : [])], {
      cwd: run, timeout: 50_000, stdio: 'inherit'
    })
  } finally {
    if (fs.existsSync(stdout)) process.stdout.write(fs.readFileSync(stdout))
    if (fs.existsSync(stderr)) process.stderr.write(fs.readFileSync(stderr))
  }
  assert.equal(fs.readFileSync(path.join(profile, 'probe-result'), 'utf8'), 'passed')
} finally {
  fs.rmSync(run, { recursive: true, force: true })
}
