// Data shared by the desktop, the runtime tool and the inert 3D board reader.
// No engine code or Node dependencies belong in the renderer.
export const SCULTA_VERSION = '0.5.0'
export const SCULTA_MAX_CHARS = 32_768
export const SCULTA_FORMATS = ['glb', 'stl', '3mf', 'step', 'sculta'] as const
export type ScultaFormat = typeof SCULTA_FORMATS[number]
export type ScultaPart = {
  name: string
  size: [number, number, number]
  triangles: number
  watertight: boolean
  genus: number
}
export type ScultaReport = { unit: string; parts: ScultaPart[]; warnings: string[] }
export type ScultaPreview =
  | { ok: true; bytes: ArrayBuffer; report: ScultaReport }
  | { ok: false; code: 'missing' | 'invalid' | 'failed'; message: string }

export function checkScultaSource(source: unknown): asserts source is string {
  if (typeof source !== 'string' || source.length > SCULTA_MAX_CHARS || !source.trim() ||
      /[\p{Cc}\p{Cs}]/u.test(source.replace(/[\t\n\r]/g, ''))) {
    throw new Error(`Expected 1–${SCULTA_MAX_CHARS} characters of Sculta source.`)
  }
  // The CLI preloads assets before evaluation. Conservatively reject file
  // calls even in comments: no board or agent gets to select a path.
  if (/\b(?:load|import|load_scene|load_solid|include)\s*\(/i.test(source)) {
    throw new Error('Sculta boards must be self-contained. File imports and includes are disabled.')
  }
}

export const SCULTA_STARTER = `units("mm")
width = 80
depth = 48
thickness = 8
bore = 16
bolt = 5
x = width/2 - 10
y = depth/2 - 9
plate = box(width,depth,thickness)
  | bevel(vertical,4,segs=5)
  | cut(cyl(bore/2,thickness+2,segs=48))
  | cut(cyl(bolt/2,thickness+2), at=[(-x,-y,0),(-x,y,0),(x,-y,0),(x,y,0)])
  | mat("slate",color=(0.32,0.52,0.68),metallic=0.65,roughness=0.32)`
