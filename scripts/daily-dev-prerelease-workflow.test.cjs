'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')
const { parse } = require('yaml')

const root = join(__dirname, '..')
const workflowDirectory = join(root, '.github', 'workflows')

function readWorkflow(file) {
  return parse(readFileSync(join(workflowDirectory, file), 'utf8'))
}

test('daily prerelease schedule delegates to the develop implementation with dry-run controls', () => {
  const workflow = readWorkflow('daily-dev-prerelease-schedule.yml')

  assert.deepEqual(workflow.on, {
    workflow_dispatch: {
      inputs: {
        publish: {
          description: 'Publish prerelease artifacts to GitHub Releases and R2',
          type: 'boolean',
          required: false,
          default: true
        },
        macos_only: {
          description: 'Run only macOS signed packaging verification (skips publish)',
          type: 'boolean',
          required: false,
          default: false
        }
      }
    },
    schedule: [{ cron: '0 4,16 * * *' }]
  })
  assert.deepEqual(workflow.permissions, { contents: 'write' })
  assert.deepEqual(workflow.concurrency, {
    group: 'daily-dev-prerelease',
    'cancel-in-progress': false
  })
  assert.deepEqual(Object.keys(workflow.jobs), ['release'])

  const release = workflow.jobs.release
  assert.equal(release.uses, 'KunAgent/Kun/.github/workflows/daily-dev-prerelease.yml@develop')
  assert.deepEqual(release.with, {
    publish: "${{ github.event_name == 'schedule' || (inputs.publish != false && inputs.macos_only != true) }}",
    macos_only: "${{ github.event_name == 'workflow_dispatch' && inputs.macos_only == true }}"
  })
  assert.equal(release.secrets, 'inherit')
  assert.equal(release['runs-on'], undefined)
  assert.equal(release.steps, undefined)
})

test('daily prerelease implementation is callable and keeps version preparation dependency-free', (t) => {
  const workflow = readWorkflow('daily-dev-prerelease.yml')

  assert.deepEqual(workflow.on, {
    workflow_call: {
      inputs: {
        publish: {
          description: 'Publish prerelease artifacts to GitHub Releases and R2',
          type: 'boolean',
          required: false,
          default: true
        },
        macos_only: {
          description: 'Run only macOS signed packaging verification (skips publish)',
          type: 'boolean',
          required: false,
          default: false
        }
      }
    }
  })
  assert.equal(workflow.concurrency, undefined)
  assert.deepEqual(workflow.permissions, { contents: 'write' })

  const prepare = workflow.jobs.prepare
  const checkout = prepare.steps.find((step) => step.name === 'Check out develop')
  assert.equal(checkout.uses, 'actions/checkout@v4')
  assert.equal(checkout.with.ref, 'develop')
  assert.equal(checkout.with['fetch-depth'], 0)

  const compute = prepare.steps.find((step) => step.id === 'version')
  assert.equal(compute.name, 'Compute dev version')
  assert.doesNotMatch(compute.run, /\brequire\s*\(/u)
  assert.doesNotMatch(compute.run, /\bnpm\s+(?:ci|install)\b/u)

  const fixture = mkdtempSync(join(tmpdir(), 'kun-daily-prerelease-'))
  t.after(() => rmSync(fixture, { force: true, recursive: true }))
  execFileSync('git', ['init', '--quiet'], { cwd: fixture })
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Kun CI',
      '-c',
      'user.email=kun-ci@example.invalid',
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      'fixture'
    ],
    { cwd: fixture }
  )

  const outputPath = join(fixture, 'github-output')
  execFileSync('bash', ['-c', compute.run], {
    cwd: fixture,
    env: {
      ...process.env,
      GITHUB_OUTPUT: outputPath,
      TZ: 'Asia/Shanghai'
    }
  })

  const outputs = Object.fromEntries(
    readFileSync(outputPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const separator = line.indexOf('=')
        return [line.slice(0, separator), line.slice(separator + 1)]
      })
  )
  const expectedHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: fixture,
    encoding: 'utf8'
  }).trim()

  assert.match(outputs.dev_version, /^\d{8}\.\d{4}$/u)
  assert.equal(outputs.app_version, `0.0.0-dev-${outputs.dev_version.replace('.', '-')}`)
  assert.equal(outputs.tag, `dev-${outputs.dev_version}`)
  assert.equal(outputs.release_name, `Kun Dev ${outputs.dev_version}`)
  assert.equal(outputs.head_sha, expectedHead)
})

test('daily macOS prerelease configures and verifies Apple signing before signed packaging', () => {
  const daily = readWorkflow('daily-dev-prerelease.yml')
  const release = readWorkflow('release.yml')
  const macJob = daily.jobs['build-macos']
  const stableMacJob = release.jobs['build-macos']

  for (const key of ['CSC_KEY_PASSWORD', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'CSC_FOR_PULL_REQUEST']) {
    assert.equal(macJob.env[key], stableMacJob.env[key], `daily build-macos env.${key} must match stable`)
  }
  assert.equal(macJob.env.KUN_MAC_ALLOW_ADHOC, undefined)
  assert.equal(macJob.env.CSC_IDENTITY_AUTO_DISCOVERY, undefined)

  const decodeIndex = macJob.steps.findIndex((step) => step.name === 'Decode Apple signing credentials')
  const verifyIndex = macJob.steps.findIndex((step) => step.name === 'Verify Apple signing credentials')
  const rustIndex = macJob.steps.findIndex((step) => step.name === 'Prepare Rust targets for Service Manager')
  const buildIndex = macJob.steps.findIndex((step) => step.name === 'Build signed macOS packages')
  const smokeIndex = macJob.steps.findIndex((step) => step.name === 'Smoke packaged update handoff (host-native macOS)')
  const uploadIndex = macJob.steps.findIndex((step) => step.name === 'Upload macOS artifacts')

  assert.ok(
    decodeIndex >= 0 &&
      verifyIndex > decodeIndex &&
      rustIndex > verifyIndex &&
      buildIndex > rustIndex &&
      smokeIndex > buildIndex &&
      uploadIndex > smokeIndex,
    'daily build-macos must decode, verify, prepare Rust, build signed packages, smoke, then upload'
  )

  const decodeStep = macJob.steps[decodeIndex]
  assert.deepEqual(decodeStep.env, {
    MAC_CODESIGN_P12_BASE64: '${{ secrets.MAC_CODESIGN_P12_BASE64 }}',
    APPLE_API_KEY_BASE64: '${{ secrets.APPLE_API_KEY_BASE64 }}'
  })
  assert.match(decodeStep.run, /CSC_LINK=/u)
  assert.match(decodeStep.run, /APPLE_API_KEY=/u)
  assert.match(decodeStep.run, /MAC_SIGN=1/u)

  const verifyStep = macJob.steps[verifyIndex]
  assert.match(verifyStep.run, /npm run verify:apple -- --p12 "\$\{CSC_LINK\}"/u)
  assert.match(verifyStep.run, /--check-notary/u)

  assert.equal(macJob.steps[buildIndex].run, 'npm run dist:mac:signed')
})

test('daily prerelease supports unpublished and macOS-only verification without touching releases or R2', () => {
  const daily = readWorkflow('daily-dev-prerelease.yml')

  for (const jobName of ['build-windows', 'build-linux', 'build-linux-arm64']) {
    assert.equal(daily.jobs[jobName].if, 'inputs.macos_only != true', jobName)
  }
  assert.equal(daily.jobs.publish.if, 'inputs.publish != false && inputs.macos_only != true')
  assert.equal(daily.jobs['prune-r2'].if, 'inputs.publish != false && inputs.macos_only != true')
})
