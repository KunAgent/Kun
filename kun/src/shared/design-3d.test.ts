import { describe, expect, it } from 'vitest'
import { buildDesign3dBoardHtml, readDesign3dBoard, type Design3dPart, type Design3dScene } from './design-3d.js'

const top: Design3dPart = {
  shape: 'box', name: '桌面', size: [1.2, 0.04, 0.6], position: [0, 0.73, 0], color: '#ac704B'
}
const table: Design3dPart[] = [top]
for (const x of [-0.54, 0.54]) {
  for (const z of [-0.24, 0.24]) {
    table.push({ shape: 'cylinder', size: [0.05, 0.71, 0.05], position: [x, 0.355, z], color: '#453228' })
  }
}
const studio: Design3dScene = {
  version: 1,
  background: '#E8E8EB',
  objects: [
    { name: '地板', shape: 'box', size: [4, 0.1, 3], position: [0, -0.05, 0], color: '#DDCCBB' },
    { name: '墙', shape: 'box', size: [3, 2.7, 0.1], position: [-2, 1.35, 0], rotation: [0, 90, 0], color: '#FFFFFF' },
    ...table,
    { name: '吊灯', shape: 'sphere', size: [0.3, 0.2, 0.3], position: [0, 2, 0], color: '#FFEEDB' }
  ]
}
const root = '<html data-kun-design-3d="1">'
const script = '<script id="kun-design-3d" type="application/json">'
const envelope = (json: string) => `${root}${script}${json}</script></html>`
const modelBase = `.kun/design-models/${'abc01234'.repeat(4)}`

describe('Kun 3D data boards', () => {
  it('round trips metre-based furniture and a furnished room with a static SVG fallback', () => {
    const scenes: Design3dScene[] = [{ version: 1, objects: table }, studio]
    for (const scene of scenes) {
      const html = buildDesign3dBoardHtml(scene, '工作室')
      expect(html).toContain(root)
      expect(html).toContain(script)
      expect(html).toContain('<svg ')
      expect(readDesign3dBoard(html)).toEqual(scene)
      expect(readDesign3dBoard(envelope(JSON.stringify(scene)))).toEqual(scene)
    }
  })

  it('escapes hostile title and part names without losing JSON data', () => {
    const name = '</script><script>alert("&")</script>\n茶几'
    const scene: Design3dScene = { version: 1, objects: [{ ...top, name }] }
    const html = buildDesign3dBoardHtml(scene, '</title><img src=x onerror=alert(1)>&')
    expect(html).not.toContain('<img')
    expect(html.match(/<script/gi)).toHaveLength(1)
    expect(html.match(/<\/script>/gi)).toHaveLength(1)
    expect(html).toContain('\\u003c/script\\u003e')
    expect(readDesign3dBoard(html)).toEqual(scene)
  })

  it('does not opt in normal pages, examples, fragments or unrelated root markers', () => {
    const example = envelope(JSON.stringify(studio))
    for (const html of [
      '', '<html>2D</html>', `<html>${script}{}</script></html>`, `<pre>${example}</pre>`,
      `<!--${example}--><html></html>`, `<script>const sample = '${example}'</script>`,
      '```html\n' + example + '\n```', '<html data-kun-design-3d-example="1"></html>',
      `<html><body data-kun-design-3d="1">${example}</body></html>`
    ]) expect(readDesign3dBoard(html)).toBeNull()
  })

  it('does not downgrade malformed, executable, duplicate or oversized boards to 2D', () => {
    const board = envelope(JSON.stringify(studio))
    for (const html of [
      root, envelope('{'), envelope('null'), envelope(' '.repeat(400_000)),
      board.replace('application/json', 'text/javascript'), board.replace('="1"', '="2"'),
      board.replace(script, `<script>alert(1)</script>${script}`),
      board.replace('</html>', `${script}{}</script></html>`),
      board.replace(script, `<!--${script}`).replace('</html>', '--></html>'),
      board.replace('桌面', '</script><script>alert(1)</script>'), board.replace('</html>', ''),
      board.replace('桌面', '<img>'), board.replace('0.73', '1e999')
    ]) expect(() => readDesign3dBoard(html)).toThrow(/Invalid Kun 3D/)
  })

  it('checks all scene and part fields at both boundaries', () => {
    const badParts = [
      { shape: 'mesh' }, { color: '#fff' }, { color: 'url(file:///x)' }, { material: 'oak' },
      { size: [0, 1, 1] }, { size: [-1, 1, 1] }, { size: [1, 2, 1e100] }, { position: [1, 2] },
      { position: [0, 1, '2'] }, { position: [0, Infinity, 0] }, { rotation: [NaN, 0, 0] },
      { rotation: [1, 2, 3, 4] }, { rotation: null }, { name: 1 }, { name: 'x'.repeat(65) }
    ]
    for (const value of [
      {}, { version: 1 }, { version: 2, objects: table }, { ...studio, background: 'white' },
      { ...studio, model: `${modelBase}.obj` }, { ...studio, extra: {} }, { ...studio, objects: [] },
      { ...studio, objects: Array(501).fill(top) }, { ...studio, objects: Array(2) },
      ...badParts.map(patch => ({ version: 1, objects: [{ ...top, ...patch }] }))
    ]) {
      expect(() => buildDesign3dBoardHtml(value as Design3dScene, 'Bad')).toThrow(/Invalid Kun 3D/)
      expect(() => readDesign3dBoard(envelope(JSON.stringify(value)))).toThrow(/Invalid Kun 3D/)
    }
    const full: Design3dScene = { version: 1, objects: Array(500).fill(top) }
    expect(readDesign3dBoard(buildDesign3dBoardHtml(full, 'Full'))).toEqual(full)
  })

  it('only permits canonical local import references and does not emit resource links', () => {
    for (const ext of ['glb', 'gltf', 'obj', 'stl']) {
      const scene: Design3dScene = { version: 1, model: `${modelBase}.${ext}` }
      const html = buildDesign3dBoardHtml(scene, 'Imported')
      expect(readDesign3dBoard(html)).toEqual(scene)
      expect(html).not.toMatch(/\b(?:src|href)=/)
    }
    for (const model of [
      '', 'file:///x.obj', 'https://example.com/x.obj', `${modelBase}.GLB`, `${modelBase}.js`,
      '../' + modelBase + '.obj', `${modelBase}.obj?x`, `${modelBase}.obj\n`, `${modelBase}f.glb`,
      `${modelBase.slice(0, -1)}.obj`, `${modelBase.toUpperCase()}.stl`, `${modelBase}/../x.obj`
    ]) {
      const scene: Design3dScene = { version: 1, model }
      expect(() => buildDesign3dBoardHtml(scene, 'Bad')).toThrow(/model/)
      expect(() => readDesign3dBoard(envelope(JSON.stringify(scene)))).toThrow(/model/)
    }
  })
})
