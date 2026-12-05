import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const runtimeLayer = 'Kun runtime'
const contractLayer = 'Kun contracts'
const runtimeDirectories = new Set(['cli', 'loop', 'manager', 'process', 'runtime', 'server'])
const forbiddenLayers = {
  renderer: new Set(['main', 'preload', runtimeLayer]),
  preload: new Set(['main', 'renderer', runtimeLayer]),
  shared: new Set(['main', 'preload', 'renderer', runtimeLayer]),
  [contractLayer]: new Set(['main', 'preload', 'renderer', runtimeLayer])
}

function sourceLayer(filename) {
  const [directory, layer, module] = relative(root, filename).split(sep)
  if (directory === 'kun' && layer === 'src') {
    if (runtimeDirectories.has(module)) return runtimeLayer
    if (module === 'contracts') return contractLayer
  }
  return directory === 'src' ? layer : undefined
}

function staticSpecifier(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked
  }
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      processImport: '{{layer}} cannot import {{target}} implementation. Use the shared contract or the kunGui IPC bridge.',
      filesystemContract: 'Read files in an adapter and pass their data into the contract for validation.'
    }
  },
  create(context) {
    const filename = context.physicalFilename
    const layer = sourceLayer(filename)
    const forbidden = Object.hasOwn(forbiddenLayers, layer) ? forbiddenLayers[layer] : undefined
    if (!forbidden) return {}

    function check(node, typeOnly = false) {
      const specifier = staticSpecifier(node)
      if (!specifier) return
      if (layer === contractLayer && !typeOnly && /^(?:node:)?fs(?:\/|$)/u.test(specifier)) {
        context.report({ node, messageId: 'filesystemContract' })
        return
      }
      if (specifier === 'electron' || specifier.startsWith('electron/')) {
        if (layer !== 'preload' && !typeOnly) {
          context.report({ node, messageId: 'processImport', data: { layer, target: 'Electron' } })
        }
        return
      }
      if (!specifier.startsWith('.') && !isAbsolute(specifier)) return
      const target = sourceLayer(resolve(dirname(filename), specifier))
      if (forbidden.has(target)) {
        context.report({ node, messageId: 'processImport', data: { layer, target } })
      }
    }

    return {
      ImportDeclaration(node) {
        const typeOnly = node.importKind === 'type' || (
          node.specifiers.length > 0 &&
          node.specifiers.every((item) => item.type === 'ImportSpecifier' && item.importKind === 'type')
        )
        check(node.source, typeOnly)
      },
      ExportNamedDeclaration(node) {
        const typeOnly = node.exportKind === 'type' || (
          node.specifiers.length > 0 && node.specifiers.every((item) => item.exportKind === 'type')
        )
        check(node.source, typeOnly)
      },
      ExportAllDeclaration(node) {
        check(node.source, node.exportKind === 'type')
      },
      ImportExpression(node) {
        check(node.source)
      },
      TSExternalModuleReference(node) {
        check(node.expression, node.parent.importKind === 'type')
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
          check(node.arguments[0])
        }
      }
    }
  }
}
