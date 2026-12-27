import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import type { Design3dScene } from '../../shared/design-3d'
import { readDesignModel } from './design-model-file'
import viewer from 'virtual:kun-design-model-viewer'

const viewerHash = createHash('sha256').update(viewer).digest('base64')

// Rebuild from the validated scene only. Neither the original board markup nor
// any workspace path becomes part of the executable viewer. Only the bundled
// script is allowed to run; embedded textures are decoded via local blob URLs.
export async function standaloneDesignHtml(
  scene: Design3dScene, title: string, workspaceRoot: string | undefined, remainingModelBytes: number
): Promise<{ html: string; modelBytes: number }> {
  let modelBytes = 0
  let encoded = ''
  if (scene.model || scene.sculta) {
    if (!workspaceRoot) throw new Error('Export this 3D model from its local workspace.')
    const result = scene.sculta
      ? await (await import('./design-sculta')).buildSculta(scene.sculta)
      : await readDesignModel({ workspaceRoot, path: scene.model! })
    if (!result.ok) throw new Error(result.message)
    modelBytes = result.bytes.byteLength
    if (modelBytes > remainingModelBytes) throw new Error('Selected 3D models exceed 64 MiB. Export fewer boards.')
    encoded = Buffer.from(result.bytes).toString('base64')
  }
  // Share the mesh, not source comments, paths or the optional CLI.
  const source = scene.model || scene.sculta
    ? { version: 1, background: scene.background, model: `model${scene.model ? extname(scene.model) : '.glb'}` }
    : scene
  const data = JSON.stringify(source).replaceAll('<', '\\u003c')
  const text = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${viewerHash}'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${text}</title><style>
body{margin:0;color:#202838;background:#f2f4f8;font:14px system-ui,sans-serif}
#viewer{position:fixed;inset:0}canvas{display:block;width:100%;height:100%}
nav,p{position:fixed;left:50%;transform:translateX(-50%);margin:0;background:#fffffff5;border-radius:12px;box-shadow:0 2px 16px #1f304021}
nav{top:16px;padding:4px;white-space:nowrap;max-width:92vw;overflow:auto}
button{border:0;background:none;color:inherit;padding:9px 12px;min-width:38px;cursor:pointer;border-radius:8px;font:inherit}
button:hover,button:focus-visible{background:#e7ecf4}
p{padding:10px 16px;text-align:center;width:max-content;max-width:85vw;pointer-events:none}
#hint{bottom:18px}#status{top:45%}
#hint.timeline:not([hidden]){display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:4px;pointer-events:auto;max-width:min(92vw,610px);box-sizing:border-box;padding:6px 10px;font-size:13px;font-variant-numeric:tabular-nums}
.timeline select{min-width:56px;max-width:150px;color:inherit;background:transparent;border:0;font:inherit}
.timeline input{flex:1 0 120px;min-width:0}.timeline button{padding:6px;min-width:32px}
.timeline button[aria-pressed=true]{color:#2652ae;background:#e7ecf4}.timeline button:disabled{opacity:.45;cursor:default}
</style></head><body><div id="viewer"></div><nav hidden></nav>
<p id="hint" hidden></p><p id="status" role="status">Enable JavaScript and WebGL 2 to view this model.</p>
<script type="application/json" id="scene">${data}</script>
<script type="application/octet-stream" id="model">${encoded}</script>
<script>${viewer}</script></body></html>`
  return { html, modelBytes }
}
