'use strict'

const { createHash } = require('node:crypto')
const { readFileSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { buildSync } = require('esbuild')
const { dirname, join } = require('node:path')

// Keep the vendor's gzip expansion limits and pass that bounded stream to
// tar 8. Reject another compression layer rather than expanding it past the limit.
const plainTarOnly = `    codecs: [{ name: 'plain-tar-only', headLength: 4,
      detect: (head) => (head[0] === 0x1f && head[1] === 0x8b) ||
        (head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd),
      decompress: () => { throw Error('Unexpected compression in tar input') }
    }],`
// Tar may finish at its end marker before gzip checks its trailer. Keep
// ownership of the iterator and drain it to enforce the limit and checksum.
function drainTar(extract, indent) {
  return [
    'const chunks = input[Symbol.asyncIterator]()',
    `await ${extract}({ [Symbol.asyncIterator]: () => ({ next: () => chunks.next() }) })`,
    'while (!(await chunks.next()).done) { /* Drain through the gzip trailer. */ }'
  ].map((line) => indent + line).join('\n')
}
const controlHostReplacements = [
  [
    '  const extraction = extract({ cwd: directory, strict: true, preservePaths: false, noChmod: true,',
    `  const extraction = (input) => extract({ input, cwd: directory, strict: true, preservePaths: false, chmod: false, preserveOwner: false,\n${plainTarOnly}`
  ],
  [
    '  await pipeline(createReadStream(archive), createGunzip(), limiter, extraction, { signal: AbortSignal.timeout(60000) })',
    `  await pipeline(createReadStream(archive), createGunzip(), limiter, async (input) => {\n${drainTar('extraction', '    ')}\n  }, { signal: AbortSignal.timeout(60000) })`
  ]
]

const assistantReplacements = [
  [
    '    const unpack = extract({ cwd: destination, strip: 1, strict: true, preservePaths: false,',
    `    const unpack = (input) => extract({ input, cwd: destination, strip: 1, strict: true, preservePaths: false, preserveOwner: false,\n${plainTarOnly}`
  ],
  [
    '    await pipeline(createReadStream(archive), createGunzip(), limit, unpack, { signal: AbortSignal.timeout(30_000) })',
    `    await pipeline(createReadStream(archive), createGunzip(), limit, async (input) => {\n${drainTar('unpack', '      ')}\n    }, { signal: AbortSignal.timeout(30_000) })`
  ]
]

function patchSource(source, replacements, name) {
  if (replacements.every(([before, after]) => !source.includes(before) && source.split(after).length === 2)) {
    return source
  }
  if (!replacements.every(([before, after]) => source.split(before).length === 2 && !source.includes(after))) {
    throw new Error(`Unexpected ${name} archive implementation; review the tar compatibility patch.`)
  }
  return replacements.reduce((result, [before, after]) => result.replace(before, after), source)
}

function readAssistantDefines(root, pkg) {
  const installer = readFileSync(join(root, 'dist/install.sh'))
  const text = installer.toString('utf8')
  const version = /^KUN_AGENT_VERSION='([^']+)'/m.exec(text)?.[1]
  const sha = /^KUN_AGENT_SHA256='([a-f0-9]{64})'/m.exec(text)?.[1]
  if (version !== pkg.version || !sha) {
    throw new Error(`Unexpected ${pkg.name} installer metadata; review the tar compatibility patch.`)
  }
  return {
    __KUN_AGENT_INSTALLER__: JSON.stringify({
      version,
      releaseId: `${version}-${sha.slice(0, 16)}`,
      installerSha256: createHash('sha256').update(installer).digest('hex')
    }),
    __KUN_UPDATE_TRUST__: 'null'
  }
}

function patchVendoredTar() {
  const packages = [
    ['@kun/control-host', '0.1.7', 'src/archive.js', controlHostReplacements],
    ['@kun/assistant-agent', '0.7.2', 'src/update/release.js', assistantReplacements]
  ]
  for (const [name, expected, archiveFile, replacements] of packages) {
    const entry = require.resolve(name)
    const root = dirname(dirname(entry))
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const tar = createRequire(entry)('tar/package.json')
    if (pkg.version !== expected || tar.version !== '8.1.3') {
      throw new Error(`Unexpected ${name}/tar versions: ${pkg.version}/${tar.version}`)
    }
    const file = join(root, archiveFile)
    const source = readFileSync(file, 'utf8')
    const patched = patchSource(source, replacements, name)
    if (source !== patched) writeFileSync(file, patched)
    if (name === '@kun/assistant-agent') {
      // The shipped host bundle embeds tar 7. Rebuild from the patched sources
      // and let the SDK resolve its dependencies from the audited lockfile.
      buildSync({
        entryPoints: [join(root, 'src/host.js')],
        outfile: entry,
        bundle: true,
        packages: 'external',
        platform: 'node',
        format: 'esm',
        target: 'node22',
        define: readAssistantDefines(root, pkg)
      })
    }
  }
}

if (require.main === module) patchVendoredTar()

module.exports = { patchVendoredTar }
