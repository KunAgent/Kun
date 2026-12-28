// Used by both package roots via `npm run typecheck:focused -- <paths>`.
// Use the invoking package's compiler, options, ambient declarations and
// transitive imports, but request diagnostics only for the selected files.
// This does not replace `npm run typecheck` for consumers of changed APIs.
import { createRequire } from 'node:module'
import { relative, resolve } from 'node:path'

const root = process.cwd()
const ts = createRequire(resolve(root, 'package.json'))('typescript')
const requested = new Set(process.argv.slice(2).map(file => resolve(root, file)))
if (!requested.size) throw new Error('typecheck:focused requires explicit file paths')

const format = {
  getCurrentDirectory: () => root,
  getCanonicalFileName: file => file,
  getNewLine: () => '\n'
}
function report(diagnostics) {
  if (!diagnostics.length) return
  process.stderr.write(ts.formatDiagnostics(diagnostics, format))
  process.exitCode = 1
}

const checked = new Set()
const visited = new Set()
function checkProject(path) {
  if (visited.has(path)) return
  visited.add(path)
  const config = ts.getParsedCommandLineOfConfigFile(path, {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => report([error])
  })
  if (!config) return
  report(config.errors)
  for (const ref of config.projectReferences ?? []) checkProject(ts.resolveProjectReferencePath(ref))
  const files = config.fileNames.filter(file => requested.has(file))
  if (!files.length) return
  const roots = [...new Set([...files, ...config.fileNames.filter(file => /\.d\.[cm]?ts$/i.test(file))])]
  const program = ts.createProgram(roots, config.options)
  report(program.getOptionsDiagnostics())
  report(program.getGlobalDiagnostics())
  for (const path of files) {
    const source = program.getSourceFile(path)
    if (!source) throw new Error(`Unable to load ${path}`)
    report(program.getSyntacticDiagnostics(source))
    report(program.getSemanticDiagnostics(source))
    checked.add(path)
  }
  console.log(`[typecheck:focused] ${relative(root, path)}: checked ${files.length} file(s)`)
}

checkProject(resolve(root, 'tsconfig.json'))
const outside = [...requested].filter(file => !checked.has(file)).map(file => relative(root, file))
if (outside.length) console.warn(`[typecheck:focused] Outside configured projects: ${outside.join(', ')}`)
// A zero exit is used as evidence for every explicitly requested file.
if (outside.length || !checked.size) process.exitCode = 1
