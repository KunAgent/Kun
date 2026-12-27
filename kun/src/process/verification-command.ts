/** Best-effort scheduling hint, not a shell interpreter or permission check.
 * Match executable positions, not substrings of searches, paths or output. */
const runner = /^(?:vitest|jest|mocha|ava|jasmine|karma|pytest(?:-\d[.\d]*)?|py\.test|tox|nosetests|phpunit|rspec|ctest|tsc|vue-tsc|eslint|pyright|mypy|ruff|golangci-lint)$/
const script = /^(?:test[s]?|check|type-?check|lint|build|verify|coverage|e2e|unit|integration|smoke)(?:$|[:.-])/
const packageManager = /^(?:npm|npx|pnpm|yarn|bun|bunx|deno|corepack|turbo|nx)$/
const wrapper = /^(?:time|command|exec|env|cross-env|nice|nohup|timeout|caffeinate|uv|poetry|pipenv|bundle|xvfb-run)$/
const shell = /^(?:sh|bash|zsh|dash|fish|cmd|pwsh|powershell)$/
const scripts = /^(?:run-(?:[\w-]+-)?tests?|test|typecheck(?:-focused)?|build|verify|lint)(?:\.[cm]?[jt]s|\.sh|\.py)$/

function executable(word: string): string {
  return word.split(/[\\/]/).pop()!.replace(/\.(?:cmd|exe|bat|ps1)$/, '')
}

function matches(words: string[], depth: number): boolean {
  let i = 0
  while (i < words.length) {
    const name = executable(words[i++]!)
    if (wrapper.test(name) || /^[\w:]+=/i.test(words[i - 1]!) || name.startsWith('-') || /^\d+[smh]?$/.test(name)) continue
    if (name === 'run' && /^(?:uv|poetry|pipenv)$/.test(words[i - 2] ?? '')) continue
    const args = words.slice(i)
    if (runner.test(name) || scripts.test(name)) return true
    if (['if', 'then', 'elif', 'else', 'do', '!', '{'].includes(name)) continue
    if (shell.test(name) && depth < 2) {
      const flag = args.findIndex(arg => /^(-[il]*c|\/c|-command)$/.test(arg))
      return flag >= 0 && isVerificationCommand(args[flag + 1] ?? '', depth + 1)
    }
    if (packageManager.test(name)) {
      for (let j = 0; j < args.length; j++) {
        const arg = args[j]!
        if ((arg === '-w' && name === 'npm') || /^(?:--prefix|--workspace|--dir|-c|--filter|-f|--cwd|workspace|--package|-p)$/.test(arg)) {
          j++
          continue
        }
        if (arg.startsWith('-') || /^(?:run|run-script|exec|dlx|x|workspaces|foreach|recursive)$/.test(arg)) continue
        if (packageManager.test(arg)) continue
        const bin = executable(arg).split('@')[0]!
        if (script.test(arg) || runner.test(bin) || /^(?:t|tst)$/.test(arg)) return true
        return /^(?:playwright|cypress|vite|next|ng)$/.test(bin) &&
          args.slice(j + 1).some(a => script.test(a) || a === 'run')
      }
      return false
    }
    if (/^(?:node(?:js)?|tsx|ts-node)$/.test(name)) {
      if (args.some(arg => /^--test(?:=|$)/.test(arg))) return true
      const file = args.find(arg => !arg.startsWith('-'))
      if (!file || args.includes('-e') || args.includes('--eval')) return false
      const base = executable(file)
      return scripts.test(base) || runner.test(base.replace(/\.[cm]?js$/, '')) || /\/(?:typescript\/bin\/tsc|jest\/bin\/jest\.js)$/.test(file)
    }
    if (/^(?:python[.\d]*|py)$/.test(name)) return args.some((a, j) =>
      (args[j - 1] === '-m' && /^(?:pytest|unittest|tox)$/.test(a)) || scripts.test(executable(a)))
    if (/^(?:cargo|go|make|gmake|mvnw?|gradlew?|dotnet|swift|xcodebuild|flutter|dart|mix|rake|composer|vite|next|ng|playwright|cypress|bazel)$/.test(name)) {
      return args.some(a => script.test(a) || /^(?:clippy|nextest|assemble|testdebugunittest|testreleaseunittest|testclasses)$/.test(a) || (name === 'cypress' && a === 'run'))
    }
    return false
  }
  return false
}

export function isVerificationInvocation(command: string, args: readonly string[]): boolean {
  return args.length ? matches([command, ...args].map(arg => arg.toLowerCase()), 0) : isVerificationCommand(command)
}

export function isVerificationCommand(command: string, depth = 0): boolean {
  const words: string[] = []
  // Keep quoted arguments together, including separators inside grep/echo.
  const tokens = /[;&|()\n]|(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s;&|()"'])+/g
  for (const token of command.replace(/\\\r?\n/g, ' ').matchAll(tokens)) {
    const word = token[0]
    if (/^[;&|()\n]$/.test(word)) {
      if (matches(words, depth)) return true
      words.length = 0
    } else {
      words.push((/^['"]/.test(word) ? word.slice(1, -1) : word).toLowerCase())
    }
  }
  return matches(words, depth)
}
