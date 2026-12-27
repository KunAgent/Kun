import { SCULTA_STARTER, type ScultaReport } from './design-sculta'

/** Only literal assignments get fields. Leave equations, geometry, comments and
 * line endings byte-for-byte intact; the CLI remains the only evaluator. */
export function scultaParameters(source: string) {
  const assignment = /^([ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*)(-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)[ \t]*(?:#[^\r\n]*)?$/gm
  const parameters = []
  for (const match of source.matchAll(assignment)) {
    const [, prefix, name, literal] = match
    if (Number.isFinite(Number(literal))) {
      parameters.push({ name, literal, offset: match.index + prefix.length })
    }
    if (parameters.length === 32) break
  }
  return parameters
}

// Only attach diameter semantics while the known construction is intact.
export function mountingPlateParameters(source: string) {
  const fields = scultaParameters(source)
  if (fields.length !== 5) return null
  const values = Object.fromEntries(fields.map(({ name, literal }) => [name, literal]))
  const expected = SCULTA_STARTER.replace(/^(width|depth|thickness|bore|bolt) = .+$/gm,
    (_, name: string) => `${name} = ${values[name]}`)
  return expected === source.replace(/\r\n/g, '\n').trim() ? values : null
}

// The template has four symmetric through holes, each 10/9 mm from its
// nominal edges. Use absolute offsets even when a small plate flips the axes.
export function plateCheck(source: string, report: ScultaReport) {
  const plate = mountingPlateParameters(source)
  if (!plate) return null
  const w = Number(plate.width) / 2
  const h = Number(plate.depth) / 2
  const x = Math.abs(w - 10)
  const y = Math.abs(h - 9)
  const r = Number(plate.bolt) / 2
  const center = Number(plate.bore) / 2
  const edge = Math.min(w - x - r, h - y - r, w - center, h - center)
  const gap = Math.min(2 * (Math.min(x, y) - r), Math.hypot(x, y) - center - r)
  const issue = Math.min(r, center, Number(plate.thickness), edge) <= 0 ? 'scultaEdgeInvalid'
    : gap <= 0 ? 'scultaHoleOverlap'
    : report.parts.length !== 1 || report.parts[0].genus !== 5 ? 'scultaTopologyInvalid' : null
  return { plate, issue, edge, gap }
}
