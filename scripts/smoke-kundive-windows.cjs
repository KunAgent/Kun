#!/usr/bin/env node
'use strict'
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { buildSync } = require('esbuild')
const { buildKundiveHelper } = require('./build-kundive-helper.cjs')

async function confirmExit(pid) {
  assert(Number.isSafeInteger(pid) && pid > 0)
  for (let attempt = 0; attempt < 50; attempt++) {
    try { process.kill(pid, 0) } // Existence check only. Never signal another process.
    catch (error) {
      if (error.code === 'ESRCH') return
      throw error
    }
    await delay(100)
  }
  throw new Error('KunDive helper survived its owning Electron process')
}

async function smoke() {
  assert.equal(process.platform, 'win32', 'Run on a real Windows desktop or Windows CI worker')
  assert(process.argv.slice(2).every(flag => ['--require-interactive', '--accepted-fixture'].includes(flag)))
  const accepted = process.argv.includes('--accepted-fixture')
  const root = resolve(__dirname, '..')
  const cache = join(root, '.cache', 'kundive-qa')
  fs.mkdirSync(cache, { recursive: true })
  const run = fs.mkdtempSync(join(cache, 'Windows smoke-'))
  try {
    const helper = buildKundiveHelper({ root, platform: 'win32', arch: process.arch, accepted, dir: join(run, 'build') })
    const distribution = join(run, 'KunDiveQA')
    const executable = join(distribution, 'KunDiveQA.exe')
    const resources = join(distribution, 'resources')
    const app = join(resources, 'app')
    const profile = join(run, 'profile')
    const electron = require('electron')
    assert.equal(typeof electron, 'string')
    fs.cpSync(dirname(electron), distribution, { recursive: true })
    fs.renameSync(join(distribution, 'electron.exe'), executable)
    fs.mkdirSync(join(resources, 'native'), { recursive: true })
    fs.copyFileSync(helper, join(resources, 'native', 'kundive-helper.exe'))
    fs.mkdirSync(app)
    fs.writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'kundive-qa', main: 'main.cjs' }))
    fs.writeFileSync(join(app, 'fixture.html'), '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>KunDive QA</title>')
    for (const [entry, name] of [['scripts/fixtures/kundive-windows.cjs', 'main'], ['src/preload/kundive.ts', 'kundive']]) {
      buildSync({ entryPoints: [join(root, entry)], bundle: true, platform: 'node', external: ['electron'],
        format: 'cjs', outfile: join(app, name + '.cjs') })
    }

    const env = {}
    for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    env.PATH = join(env.SystemRoot, 'System32')
    // This tells the QA harness what to assert, never the helper what to allow.
    env.KUNDIVE_QA_EXPECT_WRITE = accepted ? '1' : '0'
    for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP']) {
      env[key] = join(run, key)
      fs.mkdirSync(env[key])
    }
    fs.mkdirSync(profile)
    execFileSync(executable, [`--user-data-dir=${profile}`, '--disable-background-networking', '--disable-gpu'], {
      env, cwd: run, stdio: 'inherit', timeout: 110000, windowsHide: true
    })
    const report = JSON.parse(fs.readFileSync(join(profile, 'report.json'), 'utf8'))
    assert.equal(resolve(report.executable).toLowerCase(), executable.toLowerCase())
    await confirmExit(report.helperPid)
    console.log('PASS: Windows packaged-layout Electron, sandboxed panel, native permissions, self-test and parent-exit cleanup')
    console.log('Windows speech languages:', report.languages.join(', ') || 'none')
    console.log('In-memory speech fixture:', report.speech)
    console.log('Owned-window UI Automation fixture:', report.windowTest)
    if (accepted || process.argv.includes('--require-interactive')) {
      assert.equal(report.windowTest, 'passed', 'An unlocked interactive Windows desktop is required')
    }
    if (accepted) console.log('PASS: verified Chinese UIA write to the second owned window only')
  } finally {
    fs.rmSync(run, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 })
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1 })
