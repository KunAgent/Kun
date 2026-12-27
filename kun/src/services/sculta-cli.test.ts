import { expect, it } from 'vitest'
import { buildDesign3dBoardHtml, readDesign3dBoard } from '../shared/design-3d.js'
import { SCULTA_STARTER } from '../shared/design-sculta.js'
import { scultaReport, stlInMillimetres } from './sculta-cli.js'

it('isolates parametric source from HTML, model paths, objects and upstream file preloads', () => {
  const scene = { version: 1 as const, sculta: SCULTA_STARTER + '\n# </script><img src=x>&' }
  const html = buildDesign3dBoardHtml(scene, 'Plate')
  expect(html).not.toContain('<img')
  expect(readDesign3dBoard(html)).toEqual(scene)
  expect(() => buildDesign3dBoardHtml({ ...scene, objects: [] }, 'Mixed')).toThrow(/exactly one/)
  expect(() => buildDesign3dBoardHtml({ ...scene, model: 'x' }, 'Mixed')).toThrow(/exactly one/)
  for (const sculta of ['', ' ', 'x\0', 'a'.repeat(32_769), 'import("a")', '# load ("a")', 'load_scene("x")', 'include\n("x")', 'a=load_solid("x")']) {
    expect(() => buildDesign3dBoardHtml({ version: 1, sculta }, 'Bad')).toThrow(/3D board/)
  }
})

it('fails closed on partial, empty, approximate or oversized reports and keeps compiler diagnostics', () => {
  const invalid = { ok: false, error: 'line 3: invalid part' }
  expect(() => scultaReport(JSON.stringify(invalid), '')).toThrow(/line 3/)
  for (const input of ['{', '{"ok":true}', '{"ok":true,"boolean_approximate":true}',
    '{"ok":true,"text":"unit=mm","parts":{"p":{"tris":1000001,"size":[1,1,1],"nan_verts":0}}}']) {
    expect(() => scultaReport(input, '')).toThrow()
  }
  const report = scultaReport('{"ok":true,"text":"unit=mm","parts":{"p":{"tris":12,"size":[1,1,1],"nan_verts":0}}}', 'NOTE: consumed helper\nprivate debug')
  expect(report.warnings).toEqual(['NOTE: consumed helper'])
  expect(report.parts[0].watertight).toBe(false)
})

it('converts only STL vertices to mm and rejects unknown units and malformed data', () => {
  const bytes = Buffer.alloc(134)
  bytes.writeUInt32LE(1, 80)
  bytes.writeFloatLE(1, 84)
  bytes.writeFloatLE(2, 96)
  bytes.writeFloatLE(-1, 128)
  bytes.writeUInt16LE(5, 132)
  stlInMillimetres(bytes, 'in')
  expect(bytes.readFloatLE(84)).toBe(1)
  expect(bytes.readFloatLE(96)).toBeCloseTo(50.8)
  expect(bytes.readFloatLE(128)).toBeCloseTo(-25.4)
  expect(bytes.readUInt16LE(132)).toBe(5)
  expect(() => stlInMillimetres(bytes, 'yd')).toThrow()
  expect(() => stlInMillimetres(bytes.subarray(1), 'mm')).toThrow()
})
