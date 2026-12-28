import { relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
// Grandfather individual adapters, never an entire directory. These exemptions
// cover importing a driver, not accessing the candidate or changing authority.
const adapters = new Set([
  'kun/src/adapters/file/account-notes/account-store.ts',
  'kun/src/adapters/hybrid/hybrid-memory-store.ts',
  'kun/src/adapters/hybrid/hybrid-thread-store.ts',
  'kun/src/manager/usage-query-runner.ts',
  'kun/src/rooms/room-store-sqlite.ts',
  'src/main/daily-notes/dida365/sync-store.ts',
  'src/main/runtime-data-dir-migration-copy.ts',
  'src/main/storage-relocation/engine-support.ts',
  // In-memory diagnostics and external data sources, not Kun writers.
  'kun/src/process/host-node.ts',
  'kun/src/services/thread-store-doctor-sqlite.ts',
  'kun/src/harness/additional-native-agent-credentials.ts',
  'kun/src/harness/opencode2-credentials.ts',
  'kun/src/history/codex-discovery.ts',
  'kun/src/history/opencode-source.ts',
  'kun/src/runtime/acp/devin-session-usage.ts',
  'kun/src/runtime/acp/devin-tool-output.ts',
  'kun/src/runtime/antigravity/antigravity-tool-output.ts',
  'kun/src/services/chromium-browser-cookies.ts',
  'kun/src/services/opencode-go-local-quota.ts',
  'src/main/provider-external-import-cc-switch.ts'
])
const driver = /^(?:node:sqlite|sqlite|sqlite3|better-sqlite3)(?:\/|$)/u
const reserved = /(?:^|[/\\])(?:\.kun-native-store|(?:core\.sqlite3|import\.partial)(?:-wal|-shm|-journal)?)(?:[?#]|$)/iu

function isRuntimeLoad(node) {
  const parent = node.parent
  switch (parent.type) {
    case 'ImportDeclaration':
    case 'ExportNamedDeclaration':
    case 'ExportAllDeclaration':
      return parent.source === node && parent.importKind !== 'type' && parent.exportKind !== 'type' &&
        (!parent.specifiers?.length || parent.specifiers.some(s => s.importKind !== 'type' && s.exportKind !== 'type'))
    case 'ImportExpression': return parent.source === node
    case 'TSExternalModuleReference': return parent.parent.importKind !== 'type'
    case 'CallExpression': {
      const callee = parent.callee
      const name = callee.type === 'MemberExpression' ? callee.property.name : callee.name
      return parent.arguments[0] === node && /^(?:require\w*|load|getBuiltinModule)$/u.test(name)
    }
    default: return false
  }
}

export default {
  meta: {
    type: 'problem', schema: [],
    messages: {
      driver: 'Do not introduce a SQLite driver outside a reviewed adapter. Use the Manager contract.',
      nativeFile: 'Native storage files belong to the Manager. Use the shared storage boundary for admission checks.'
    }
  },
  create(context) {
    const file = relative(root, context.physicalFilename).split(sep).join('/')
    function check(node, value) {
      if (typeof value !== 'string') return
      if (reserved.test(value) && file !== 'kun/src/shared/native-store-boundary.ts') {
        context.report({ node, messageId: 'nativeFile' })
      } else if (driver.test(value) && !adapters.has(file) && isRuntimeLoad(node)) {
        context.report({ node, messageId: 'driver' })
      }
    }
    return {
      Literal(node) { check(node, node.value) },
      TemplateLiteral(node) { check(node, node.quasis.at(-1).value.cooked) }
    }
  }
}
