'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { selectLinuxCompiler } = require('./build-process-guard-helper.cjs')

test('selects native gcc/cc/clang in order for matching Linux architectures', () => {
  assert.deepEqual(
    selectLinuxCompiler({ hostArch: 'x64', targetArch: 'x64', cc: '', hasCommand: (cmd) => cmd === 'gcc' }),
    { command: 'gcc', extraArgs: [], targetArch: 'x64' }
  )
  assert.deepEqual(
    selectLinuxCompiler({ hostArch: 'arm64', targetArch: '', cc: '', hasCommand: (cmd) => cmd === 'clang' }),
    { command: 'clang', extraArgs: [], targetArch: 'arm64' }
  )
})

test('honors explicit CC override', () => {
  assert.deepEqual(
    selectLinuxCompiler({ hostArch: 'x64', targetArch: 'arm64', cc: 'custom-cc', hasCommand: () => false }),
    { command: 'custom-cc', extraArgs: [], targetArch: 'arm64' }
  )
})

test('selects cross compiler when KUN_LINUX_BUILD_ARCH differs from host arch', () => {
  assert.deepEqual(
    selectLinuxCompiler({
      hostArch: 'x64',
      targetArch: 'arm64',
      cc: '',
      hasCommand: (cmd) => cmd === 'aarch64-linux-gnu-gcc'
    }),
    { command: 'aarch64-linux-gnu-gcc', extraArgs: [], targetArch: 'arm64' }
  )
  assert.deepEqual(
    selectLinuxCompiler({
      hostArch: 'x64',
      targetArch: 'arm64',
      cc: '',
      hasCommand: (cmd) => cmd === 'clang'
    }),
    { command: 'clang', extraArgs: ['--target=aarch64-linux-gnu'], targetArch: 'arm64' }
  )
  assert.deepEqual(
    selectLinuxCompiler({
      hostArch: 'arm64',
      targetArch: 'x64',
      cc: '',
      hasCommand: (cmd) => cmd === 'x86_64-linux-gnu-gcc'
    }),
    { command: 'x86_64-linux-gnu-gcc', extraArgs: [], targetArch: 'x64' }
  )
})

test('returns null when no compiler is available and rejects unknown arch', () => {
  assert.equal(selectLinuxCompiler({ hostArch: 'x64', targetArch: 'x64', cc: '', hasCommand: () => false }), null)
  assert.throws(
    () => selectLinuxCompiler({ hostArch: 'x64', targetArch: 'ia32', cc: '', hasCommand: () => true }),
    /Unsupported Linux target architecture/
  )
})
