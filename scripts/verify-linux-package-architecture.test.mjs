import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertArchitectureDescription,
  assertUpdateMetadata,
  linuxPackageNames,
  selectTargetNativeModules
} from './verify-linux-package-architecture.mjs'

function targetModules(arch) {
  return [
    '/app/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    '/app/node_modules/node-pty/build/Release/pty.node',
    `/app/node_modules/@napi-rs/canvas-linux-${arch}-gnu/skia.linux-${arch}-gnu.node`,
    `/app/node_modules/@img/sharp-linux-${arch}/lib/sharp-linux-${arch}.node`,
    ...(arch === 'x64'
      ? ['/app/node_modules/@computer-use/libnut-linux/build/Release/libnut.node']
      : [])
  ]
}

test('maps canonical x64 and ARM64 Linux release artifacts', () => {
  assert.deepEqual(linuxPackageNames('1.2.3', 'x64'), {
    appImage: 'Kun-1.2.3-linux-x86_64.AppImage',
    deb: 'Kun-1.2.3-linux-amd64.deb',
    update: 'latest-linux.yml',
    unpacked: 'linux-unpacked'
  })
  assert.deepEqual(linuxPackageNames('1.2.3', 'arm64'), {
    appImage: 'Kun-1.2.3-linux-arm64.AppImage',
    deb: 'Kun-1.2.3-linux-arm64.deb',
    update: 'latest-linux-arm64.yml',
    unpacked: 'linux-arm64-unpacked'
  })
})

test('accepts only matching native architecture descriptions', () => {
  assert.doesNotThrow(() => assertArchitectureDescription('ELF 64-bit, ARM aarch64', 'arm64', 'fixture'))
  assert.doesNotThrow(() => assertArchitectureDescription('ELF 64-bit, x86-64', 'x64', 'fixture'))
  assert.throws(
    () => assertArchitectureDescription('ELF 64-bit, x86-64', 'arm64', 'fixture'),
    /is not Linux arm64/
  )
})

test('rejects cross-architecture Linux update metadata', () => {
  const version = '1.2.3'
  for (const arch of ['arm64', 'x64']) {
    const { appImage, deb } = linuxPackageNames(version, arch)
    const other = linuxPackageNames(version, arch === 'arm64' ? 'x64' : 'arm64')
    const check = (urls, path = appImage) => assertUpdateMetadata(JSON.stringify({
      version, path, files: urls.map(url => ({ url }))
    }), version, arch)
    check([appImage, deb])
    for (const urls of [[appImage], [other.appImage, deb], [appImage, other.deb], [appImage, deb, other.deb]]) {
      assert.throws(() => check(urls), /must reference exactly/)
    }
    assert.throws(() => check([appImage, deb], other.appImage), /must reference exactly/)
  }
})

test('selects native modules used by the target Linux runtime', () => {
  const armModules = targetModules('arm64')
  const foreignOptionalPrebuild = '/app/node_modules/node-pty/prebuilds/win32-x64/pty.node'

  assert.deepEqual(
    selectTargetNativeModules([...armModules, foreignOptionalPrebuild], 'arm64'),
    armModules
  )
  assert.deepEqual(selectTargetNativeModules(targetModules('x64'), 'x64'), targetModules('x64'))
  const prebuiltArmModules = [
    '/app/node_modules/better-sqlite3/prebuilds/linux-arm64.node',
    ...armModules.slice(1)
  ]
  assert.deepEqual(
    selectTargetNativeModules([
      ...prebuiltArmModules,
      '/app/node_modules/better-sqlite3/prebuilds/win32-x64.node'
    ], 'arm64'),
    prebuiltArmModules
  )
})

test('rejects the upstream x64-only libnut binding in an ARM64 package', () => {
  assert.throws(() => selectTargetNativeModules([
    ...targetModules('arm64'),
    '/app/node_modules/@computer-use/libnut-linux/build/Release/libnut.node'
  ], 'arm64'), /contains the upstream x64-only libnut binding/)
})

test('fails when a target-selected native module is missing', () => {
  assert.throws(
    () => selectTargetNativeModules(
      targetModules('arm64').filter((path) => !path.includes('better-sqlite3')),
      'arm64'
    ),
    /missing required better-sqlite3 native module/
  )
})
