import { describe, expect, it } from 'vitest'
import { isVerificationCommand, isVerificationInvocation } from './verification-command.js'

describe('verification scheduling hints', () => {
  it.each([
    'cd frontend && CI=true npm --prefix kun test -- src/foo.test.ts',
    'export PATH=/bin; npx --yes vitest@4 run | tail -10',
    'PATH="/tmp/a b:$PATH" npm run typecheck',
    'pnpm -C foo exec vitest run', 'pnpm --filter @app/ui test:unit', 'yarn workspace client test',
    'bun test', 'npm run build:prod', 'npm run test:kun', 'npm run lint',
    'node --test tests/a.test.js', 'node ./scripts/run-smart-tests.mjs --direct',
    'node --max-old-space-size=2048 ./scripts/typecheck-focused.mjs src/sample.ts', 'pnpm -w test',
    'if [ -f package.json ]; then npm run test; fi',
    'node node_modules/vitest/vitest.mjs run', './node_modules/.bin/tsc --noEmit',
    'time python3 -m pytest -q', 'uv run pytest', 'cargo test -p foo', 'go test ./...',
    './gradlew testDebugUnitTest', 'npx playwright test', 'bash -lc "cd /tmp && npm test"',
    'git status\n/opt/bin/vitest run', 'C:\\repo\\node_modules\\.bin\\vitest.cmd run'
  ])('queues %s', command => expect(isVerificationCommand(command)).toBe(true))

  it.each([
    'git diff -- foo.test.ts', 'git status && rg "npm test && vitest run"', 'ls test',
    'echo "npm test"', 'cat vitest.config.ts', 'test -f a || echo missing',
    'npm run dev', 'npm install vitest', 'pnpm list', 'npm --version', 'node -e "console.log(\'vitest\')"',
    'printf "a;b"', 'python3 -c "print(1)"', 'echo build; git log'
  ])('bypasses %s', command => expect(isVerificationCommand(command)).toBe(false))

  it('preserves ACP argument boundaries', () => {
    expect(isVerificationInvocation('/bin/bash', ['-lc', 'npm test'])).toBe(true)
    expect(isVerificationInvocation('echo', ['ok; npm test'])).toBe(false)
  })
})
