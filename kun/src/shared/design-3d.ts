/** XYZ in metres, Y up. Positions are centres; rotations are XYZ Euler degrees. */
type Triple = [number, number, number]

export type Design3dPart = {
  shape: 'box' | 'cylinder' | 'sphere'
  size: Triple
  position: Triple
  color: string
  rotation?: Triple
  name?: string
}

export type Design3dScene = {
  version: 1
  background?: string
  objects?: Design3dPart[]
  model?: string
}

const ROOT = '<html data-kun-design-3d="1">'
const SCRIPT = '<script id="kun-design-3d" type="application/json">'
const MAX_CHARS = 400_000
const MODEL = /^\.kun\/design-models\/[0-9a-f]{32}\.(glb|gltf|obj|stl)$/

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid Kun 3D board: ${message}`)
}

function record(value: unknown, keys: string[], label: string): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`)
  check(Object.keys(value).every(key => keys.includes(key)), `unknown field in ${label}`)
  return value as Record<string, unknown>
}

function color(value: unknown, label: string): string {
  check(typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value), `${label} must be #RRGGBB`)
  return value
}

function triple(value: unknown, field: 'size' | 'position' | 'rotation', label: string): Triple {
  const limit = field === 'rotation' ? 36_000 : 10_000
  const message = `${label}.${field} requires three finite numbers in ${field === 'size' ? '[0.0001, 10000]' : `[-${limit}, ${limit}]`}`
  check(Array.isArray(value) && value.length === 3, message)
  const result: Triple = [value[0], value[1], value[2]]
  check(result.every(n => Number.isFinite(n) && n <= limit && n >= (field === 'size' ? 0.0001 : -limit)), message)
  return result
}

function part(value: unknown, index: number): Design3dPart {
  const label = `objects[${index}]`
  const { shape, size, position, color: fill, rotation, name } = record(value, ['shape', 'size', 'position', 'color', 'rotation', 'name'], label)
  check(shape === 'box' || shape === 'cylinder' || shape === 'sphere', `${label}.shape must be box, cylinder or sphere`)
  const result: Design3dPart = {
    shape,
    size: triple(size, 'size', label),
    position: triple(position, 'position', label),
    color: color(fill, `${label}.color`)
  }
  if (rotation !== undefined) result.rotation = triple(rotation, 'rotation', label)
  if (name !== undefined) {
    check(typeof name === 'string' && name.length <= 64, `${label}.name must be a string of at most 64 characters`)
    result.name = name
  }
  return result
}

/** Copy only validated data, never serialize caller-owned objects or their toJSON hooks. */
function sceneData(value: unknown): Design3dScene {
  const { version, background, model, objects } = record(value, ['version', 'background', 'objects', 'model'], 'scene')
  check(version === 1, 'version must be 1')
  const scene: Design3dScene = { version }
  if (background !== undefined) scene.background = color(background, 'background')
  check((objects === undefined) !== (model === undefined), 'provide exactly one of objects or model')
  if (model !== undefined) {
    check(typeof model === 'string' && MODEL.test(model), 'model must be a local Kun import')
    scene.model = model
  } else {
    check(Array.isArray(objects) && objects.length >= 1 && objects.length <= 500, 'expected 1–500 objects')
    scene.objects = Array.from({ length: objects.length }, (_, i) => part(objects[i], i))
  }
  return scene
}

/** A schematic footprint for standalone files, not a second 3D renderer. */
function topView(objects: Design3dPart[], background: string): string {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  const footprints = [...objects].sort((a, b) => a.position[1] - b.position[1]).map(item => {
    const [x, , z] = item.position
    const [w, , d] = item.size
    const r = Math.hypot(w, d) / 2
    left = Math.min(left, x - r)
    right = Math.max(right, x + r)
    top = Math.min(top, z - r)
    bottom = Math.max(bottom, z + r)
    const round = item.shape === 'box' ? '' : ` rx="${w / 2}" ry="${d / 2}"`
    return `<rect x="${x - w / 2}" y="${z - d / 2}" width="${w}" height="${d}"${round} transform="rotate(${-(item.rotation?.[1] ?? 0)} ${x} ${z})" fill="${item.color}"/>`
  })
  const width = right - left, height = bottom - top
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="80vh" viewBox="${left} ${top} ${width} ${height}" stroke="#454545" stroke-width="${Math.max(width, height) / 700}"><rect x="${left}" y="${top}" width="${width}" height="${height}" fill="${background}"/>${footprints.join('')}</svg>`
}

export function buildDesign3dBoardHtml(scene: Design3dScene, title: string): string {
  const data = sceneData(scene)
  check(typeof title === 'string' && title.length <= 512, 'title must be at most 512 characters')
  const text = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const json = JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  const head = `<!doctype html>\n${ROOT}\n<head><meta charset="utf-8"><title>${text}</title></head>\n<body>\n${SCRIPT}${json}</script>\n`
  const tail = '<p>Open in Kun Design for the interactive 3D view.</p>\n</body>\n</html>\n'
  check(head.length + tail.length <= MAX_CHARS, 'document too large')
  const preview = data.objects ? topView(data.objects, data.background ?? '#f6f6f6') : ''
  return head + (head.length + preview.length + tail.length <= MAX_CHARS ? preview : '') + tail
}

/**
 * Recognize a narrow data envelope, not an HTML substring. Only the root opts in;
 * a code sample, comment or script in a normal page must not change its renderer.
 * Never construct a DOM, load resources, or return any of the surrounding markup.
 */
export function readDesign3dBoard(html: string): Design3dScene | null {
  const start = /^\s*(?:<!doctype\s+html>\s*)?<html\s+data-kun-design-3d(?=[\s=>]|$)/i.exec(html)
  if (!start) return null
  check(html.length <= MAX_CHARS, 'document too large')
  const root = start[0].lastIndexOf('<')
  check(html.startsWith(ROOT, root), `expected ${ROOT}`)
  const open = html.indexOf(SCRIPT, root + ROOT.length)
  const close = html.indexOf('</script>', open + SCRIPT.length)
  check(open !== -1 && close !== -1, `expected ${SCRIPT}…</script>`)
  const before = html.slice(root + ROOT.length, open)
  const after = html.slice(close + '</script>'.length)
  // Limit surrounding markup to the document shell and static fallback. In
  // particular, never accept an apparent data block in a comment or example.
  check(/^(?:[^<]|<\/?(?:head|body|p)>|<meta charset="utf-8">|<title>[^<]*<\/title>)*$/.test(before), 'invalid document header')
  const footer = after
    .replace(/<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="100%" height="80vh" viewBox="[-+.\de ]+" stroke="#454545" stroke-width="[-+.\de]+">/g, '')
    .replace(/<rect(?: (?:x|y|width|height|rx|ry|transform|fill)="[-+.\da-fA-F#rotate() ]+")+\/>/g, '')
  check(/^(?:[^<]|<\/?(?:head|body|p)>|<\/svg>)*<\/html>\s*$/.test(footer), 'invalid document footer')
  const json = html.slice(open + SCRIPT.length, close)
  check(!json.includes('<'), 'escape < as \\u003c in JSON')
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    throw new Error('Invalid Kun 3D board: malformed JSON')
  }
  return sceneData(value)
}
