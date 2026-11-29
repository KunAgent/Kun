'use strict'

const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')
const { assertPackagedAppVersion, readInstalledAppVersion } = require('./packaged-app-version.cjs')

const builderRequire = createRequire(require.resolve('electron-builder/package.json'))
const appBuilderRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'))
const { createPackage } = appBuilderRequire('@electron/asar')

async function fixture(t, desktopVersion, runtimeVersion, artifactVersion = runtimeVersion) {
  const root = mkdtempSync(join(tmpdir(), 'kun packaged version '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source'), resources = join(root, 'resources')
  mkdirSync(source); mkdirSync(resources)
  const archive = join(resources, 'app.asar')
  const writeDesktop = async version => {
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'kun-version-fixture', version }))
    await createPackage(source, archive)
  }
  await writeDesktop(desktopVersion)
  const runtime = join(resources, 'app.asar.unpacked', 'kun', 'dist')
  mkdirSync(runtime, { recursive: true })
  writeFileSync(join(runtime, 'runtime-build.json'), JSON.stringify({ serviceVersion: runtimeVersion, artifactVersion }))
  return { resources, archive, writeDesktop }
}

test('accepts matching real desktop archive and runtime release versions', async t => {
  const { resources } = await fixture(t, '0.4.7', '0.4.7')
  assert.deepEqual(assertPackagedAppVersion(resources, '0.4.7'), {
    desktopVersion: '0.4.7', runtimeVersion: '0.4.7'
  })
})

test('rejects a stale desktop self-version even when the bundled runtime is the release target', async t => {
  const { resources } = await fixture(t, '0.4.6', '0.4.7')
  assert.throws(() => assertPackagedAppVersion(resources, '0.4.7'),
    /desktop app\.asar version 0\.4\.6 does not match release target 0\.4\.7/)
})

test('rejects a stale runtime even when the desktop self-version matches', async t => {
  const { resources } = await fixture(t, '0.4.7', '0.4.6')
  assert.throws(() => assertPackagedAppVersion(resources, '0.4.7'),
    /bundled runtime version 0\.4\.6 does not match release target 0\.4\.7/)
})

test('preserves the separate artifact naming version used by daily builds', async t => {
  const version = '0.0.0-dev-20261129-1200'
  const { resources } = await fixture(t, version, version, '20261129.1200')
  assert.equal(assertPackagedAppVersion(resources, version).desktopVersion, version)
})

test('reads rebuilt archive bytes rather than a cached ASAR header', async t => {
  const { archive, writeDesktop } = await fixture(t, '0.4.6', '0.4.7')
  assert.equal(readInstalledAppVersion(archive), '0.4.6')
  await writeDesktop('0.4.7-hotfix.1')
  assert.equal(readInstalledAppVersion(archive), '0.4.7-hotfix.1')
})

test('requires a valid explicit release target', async t => {
  const { resources } = await fixture(t, '0.4.7', '0.4.7')
  for (const version of [undefined, '', '0.4', 'not-a-version']) {
    assert.throws(() => assertPackagedAppVersion(resources, version), /expected desktop release version/)
  }
})

test('normalizes the release environment version in the same way as the builder', async t => {
  const { resources } = await fixture(t, '0.4.7', '0.4.7')
  assert.equal(assertPackagedAppVersion(resources, ' 0.4.7 ').desktopVersion, '0.4.7')
})
