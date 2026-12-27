import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import type { Plugin } from 'vite'

// Bundle the browser-only viewer at build time. The packaged main process only
// reads a string; neither esbuild nor a CDN is needed on the recipient's machine.
export function designModelViewerPlugin(root: string): Plugin {
  const id = 'virtual:kun-design-model-viewer'
  return {
    name: 'kun-design-model-viewer',
    enforce: 'pre',
    resolveId(source) {
      if (source === id) return `\0${id}`
    },
    async load(source) {
      if (source !== `\0${id}`) return
      const licensePath = resolve(root, 'node_modules/three/LICENSE')
      this.addWatchFile(licensePath)
      const license = readFileSync(licensePath, 'utf8')
      const result = await build({
        absWorkingDir: root,
        entryPoints: ['src/renderer/src/components/design/model-3d/standalone-viewer.ts'],
        platform: 'browser', format: 'iife', target: 'es2022', bundle: true, minify: true,
        legalComments: 'inline', banner: { js: `/*! ${license} */` },
        write: false, metafile: true
      })
      for (const path of Object.keys(result.metafile.inputs)) this.addWatchFile(resolve(root, path))
      const script = result.outputFiles[0].text.replaceAll('\r\n', '\n')
      if (/<\/script/i.test(script)) this.error('Unsafe inline 3D viewer bundle')
      return `export default ${JSON.stringify(script)}`
    }
  }
}
