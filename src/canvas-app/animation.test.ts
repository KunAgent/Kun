// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { animateSvg, tagScene, timeline } from './animation'

const node = { type: 'rectangle', id: 'api', x: 0, y: 0, width: 100, height: 50, link: 'https://example.org' }
const label = { ...node, type: 'text', id: 'name', containerId: 'api' }
const edge = { ...node, type: 'arrow', id: 'request', x: 125 }
const scene = [node, label, edge]

describe('Canvas presentation', () => {
  it('uses Excalimate to group bound text and can animate only connectors', () => {
    const cues = timeline(scene, 'auto')
    expect(cues.find(c => c.id === 'name')?.start).toBe(cues.find(c => c.id === 'api')?.start)
    expect(timeline(scene, 'links')).toEqual([expect.objectContaining({ id: 'request', draw: true, start: 0 })])
  })

  it('skips deleted targets without a gap, then reveals labels and parallel targets', () => {
    const cues = timeline([...scene, { ...node, id: 'old', isDeleted: true }], 'sequence', { steps: [
      { targets: ['old'], durationMs: 500 }, { targets: ['api', 'request'], durationMs: 800 }
    ] })
    expect(cues.map(c => [c.id, c.start])).toEqual([['api', 0], ['request', 0], ['name', 0]])
  })

  it('maps out-of-order export groups without mutating the source and serializes self-contained animation', () => {
    const tagged = tagScene(scene)
    expect(node.link).toBe('https://example.org')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.innerHTML = `<a href="${tagged[2].link}"><path/><path/></a><a href="${tagged[0].link}"><rect/></a><a href="${tagged[1].link}"><text>服务</text></a>`
    const cues = timeline(scene, 'sequence', { steps: [
      { targets: ['api'], durationMs: 500 }, { targets: ['request'], durationMs: 500 }, { targets: ['api'], durationMs: 500 }
    ] })
    expect(animateSvg(svg, scene, cues)).toBe(1500)
    const output = new XMLSerializer().serializeToString(svg)
    expect(output).toContain('stroke-dashoffset')
    expect(output).toContain('keyTimes="0;0.5;1"')
    expect(output).toContain('begin="1000ms"')
    expect(output).not.toContain('kun-motion')
    expect(output).toContain('服务')
  })
})
