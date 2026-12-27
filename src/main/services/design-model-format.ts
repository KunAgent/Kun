// A file boundary check, not a mesh parser. Geometry/resource budgets are checked before rendering.
export const DESIGN_MODEL_EXTENSIONS = ['glb', 'gltf', 'obj', 'stl']

function validGltf(json: Buffer, hasBinaryChunk: boolean): boolean {
  // Large embedded data URIs are expected. Bound structural density separately so
  // a small-token JSON flood cannot expand into millions of objects in the main process.
  let tokens = 0
  for (let index = 0; index < json.length; index++) {
    const byte = json[index]
    if ((byte === 0x5b || byte === 0x7b || byte === 0x2c) && ++tokens > 1_000_000) return false
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(json)
  const model = JSON.parse(text, (key, value: unknown) => {
    // Check decoded keys/values (including extension objects), not raw JSON substrings.
    if (key === 'uri' && (typeof value !== 'string' || !/^data:[^,]*,/i.test(value))) {
      throw new Error('External resources are not supported.')
    }
    return value
  })
  if (model?.asset?.version !== '2.0') return false
  const { buffers = [], images = [] } = model
  return Array.isArray(buffers) && Array.isArray(images) &&
    buffers.every((buffer, index) => buffer && (typeof buffer.uri === 'string' ||
      (index === 0 && hasBinaryChunk))) &&
    images.every((image) => image && (typeof image.uri === 'string' ||
      (Number.isInteger(image.bufferView) && image.bufferView >= 0)))
}

function validGlb(bytes: Buffer): boolean {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 ||
      bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length ||
      bytes.readUInt32LE(16) !== 0x4e4f534a) return false
  const jsonEnd = 20 + bytes.readUInt32LE(12)
  if (jsonEnd > bytes.length || jsonEnd % 4 !== 0) return false
  const hasBinaryChunk = jsonEnd < bytes.length
  if (hasBinaryChunk && (jsonEnd + 8 > bytes.length || bytes.length % 4 !== 0 ||
      bytes.readUInt32LE(jsonEnd + 4) !== 0x004e4942 ||
      bytes.readUInt32LE(jsonEnd) !== bytes.length - jsonEnd - 8)) return false
  return validGltf(bytes.subarray(20, jsonEnd), hasBinaryChunk)
}

const coordinates = /^(?:[ \t]+[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?){3}(?:\s|#|$)/

export function validDesignModel(bytes: Buffer, extension: string): boolean {
  if (extension === 'glb') return validGlb(bytes)
  if (extension === 'gltf') return validGltf(bytes, false)
  if (extension === 'stl' && bytes.length >= 84) {
    // Binary STL headers are arbitrary, including ones starting with "solid".
    const count = bytes.readUInt32LE(80)
    if (count > 0 && bytes.length === 84 + 50 * count) return true
  }
  if (bytes.includes(0)) return false
  const head = bytes.subarray(0, 64 * 1024).toString('utf8').trimStart()
  if (extension === 'stl') {
    const header = /^solid\b[^\r\n]*[\r\n]\s*facet\s+normal/i.exec(head)
    return !!header && coordinates.test(head.slice(header[0].length))
  }
  if (extension !== 'obj') return false
  // Comments, materials and object/group names can precede the first vertex.
  for (const line of head.split(/[\r\n]/)) {
    const record = line.trimStart()
    if (!record || /^(?:#|(?:mtllib|usemtl|o|g|s|vn|vt|vp)\s)/.test(record)) continue
    return record.startsWith('v') && coordinates.test(record.slice(1))
  }
  return false
}
