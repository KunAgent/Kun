'use strict'

const assert = require('node:assert/strict')
const { dirname, join } = require('node:path')
const test = require('node:test')

const entry = require.resolve('@tufjs/models')
const { DelegatedRole } = require(join(dirname(entry), 'role.js'))
const minimatch = require(require.resolve('minimatch/package.json', { paths: [dirname(entry)] }))

test('TUF uses the patched minimatch version for delegation', () => {
  assert.equal(minimatch.version, '11.0.10')
  const role = new DelegatedRole({
    keyIDs: ['key-id'],
    threshold: 1,
    name: 'stable',
    terminating: true,
    paths: ['releases/*.json', 'targets/{linux,mac}/*.zip']
  })
  for (const path of ['releases/stable.json', 'targets/linux/app.zip', 'targets/mac/app.zip']) {
    assert.equal(role.isDelegatedPath(path), true, path)
  }
  for (const path of ['releases/.hidden.json', 'releases/nested/stable.json', 'targets/win/app.zip', 'targets/linux/app.exe']) {
    assert.equal(role.isDelegatedPath(path), false, path)
  }
})

function resolveNestedPackage(parentSpecifier, childSpecifier, fromDirs) {
  const parentPkg = require.resolve(`${parentSpecifier}/package.json`, fromDirs ? { paths: fromDirs } : undefined)
  return require(require.resolve(`${childSpecifier}/package.json`, { paths: [dirname(parentPkg)] }))
}

test('production dependencies resolve patched semver versions for CVE-2026-137201', () => {
  const updaterDir = dirname(require.resolve('electron-updater/package.json'))
  const updaterSemverPkg = require(require.resolve('semver/package.json', { paths: [updaterDir] }))
  const updaterSemver = require(require.resolve('semver', { paths: [updaterDir] }))
  assert.equal(updaterSemverPkg.version, '7.8.6')
  assert.equal(updaterSemver.gt('0.4.10', '0.4.9'), true)
  assert.equal(updaterSemver.satisfies('0.4.10', '>=0.4.6'), true)
  assert.notEqual(updaterSemver.validRange('~7.7.3'), null)

  const rootExecaCrossSpawnDir = dirname(
    require.resolve('cross-spawn/package.json', { paths: [dirname(require.resolve('execa/package.json'))] })
  )
  const rootExecaSemver = require(require.resolve('semver/package.json', { paths: [rootExecaCrossSpawnDir] }))
  assert.equal(rootExecaSemver.version, '5.7.3')

  const kunRoot = join(__dirname, '..', 'kun')
  const kunSemver = require(require.resolve('semver/package.json', { paths: [kunRoot] }))
  assert.equal(kunSemver.version, '7.8.6')

  const kunBabelSemver = resolveNestedPackage('@babel/core', 'semver', [kunRoot])
  assert.equal(kunBabelSemver.version, '6.3.2')

  const kunExecaCrossSpawnDir = dirname(
    require.resolve('cross-spawn/package.json', {
      paths: [dirname(require.resolve('execa/package.json', { paths: [kunRoot] }))]
    })
  )
  const kunExecaSemver = require(require.resolve('semver/package.json', { paths: [kunExecaCrossSpawnDir] }))
  assert.equal(kunExecaSemver.version, '5.7.3')
})
