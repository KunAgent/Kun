'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')
const { compressMacApp } = require('./compress-mac-app.cjs')

const macOnly = { skip: process.platform !== 'darwin' }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kun-app-compression-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = join(root, 'Kun.app')
  const resources = join(app, 'Contents', 'Resources')
  mkdirSync(resources, { recursive: true })
  const payload = Buffer.from('Kun packaging compression test\n'.repeat(100_000))
  writeFileSync(join(resources, 'payload'), payload)
  return { root, app, payload }
}

function blocks(path) {
  return lstatSync(join(path, 'Contents', 'Resources', 'payload')).blocks
}

test('compresses a real signed macOS app without changing its sealed bytes', macOnly, t => {
  const { root, app, payload } = fixture(t)
  const macOS = join(app, 'Contents', 'MacOS')
  const resource = join('Contents', 'Resources', 'payload')
  mkdirSync(macOS)
  // Copy bytes only: ditto would also copy the system executable's protected metadata.
  writeFileSync(join(macOS, 'Kun'), readFileSync('/usr/bin/true'), { mode: 0o755 })
  writeFileSync(join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.kun.compression-test</string>
<key>CFBundleExecutable</key><string>Kun</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`)
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app])
  const verify = path => execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path])
  const before = blocks(app)
  compressMacApp(app, verify)
  verify(app)
  assert.ok(blocks(app) < before / 2)
  assert.deepEqual(readFileSync(join(app, resource)), payload)
  execFileSync(join(macOS, 'Kun'))
  assert.deepEqual(readdirSync(root), ['Kun.app'])
})

test('does not replace the original app if compressed copy verification fails', macOnly, t => {
  const { root, app, payload } = fixture(t)
  const before = lstatSync(app).ino
  assert.throws(() => compressMacApp(app, () => { throw new Error('signature rejected') }), /signature rejected/)
  assert.equal(lstatSync(app).ino, before)
  assert.deepEqual(readFileSync(join(app, 'Contents', 'Resources', 'payload')), payload)
  assert.deepEqual(readdirSync(root), ['Kun.app'])
})
