import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const lint = new ESLint()
async function check(filePath: string, code: string) {
  const [result] = await lint.lintText(code, { filePath })
  expect(result.fatalErrorCount).toBe(0)
  return result.messages.filter(({ ruleId }) => ruleId === 'kun/native-storage-access')
}

describe('native storage boundary', () => {
  it.each([
    "import { DatabaseSync } from 'node:sqlite'",
    "export * from 'better-sqlite3'",
    "await import(`node:sqlite`)",
    "const db = require('sqlite3')",
    "const db = requireFromHere('better-sqlite3')",
    "import sqlite = require('node:sqlite')",
    "const sqlite = process.getBuiltinModule('sqlite')",
    "open(join(dir, 'core.sqlite3'), 'w')",
    'unlink(`${dir}/import.partial-wal`)'
  ])('rejects new direct access: %s', async code => {
    expect(await check('kun/src/manager/new-feature.ts', code)).toHaveLength(1)
  })

  it('does not let existing SQLite adapters open the native database by name', async () => {
    expect(await check('src/main/daily-notes/dida365/sync-store.ts',
      "import { DatabaseSync } from 'node:sqlite'; new DatabaseSync('CORE.SQLITE3')")).toHaveLength(1)
  })

  it.each([
    ['src/main/data.ts', "import { type DatabaseSync } from 'node:sqlite'"],
    ['src/main/data.ts', "export type { Database } from 'better-sqlite3'"],
    ['src/main/data.test.ts', "import { DatabaseSync } from 'node:sqlite'"],
    ['kun/src/rooms/room-store-sqlite.ts', "import { DatabaseSync } from 'node:sqlite'"],
    ['kun/src/shared/native-store-boundary.ts', "lstatSync('core.sqlite3')"],
    ['src/main/data.ts', "const text = 'a-file-core.sqlite3.backup'"]
  ])('permits existing boundaries and types: %s', async (file, code) => {
    expect(await check(file, code)).toEqual([])
  })
})
