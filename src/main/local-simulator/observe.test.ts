import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { LocalSimulatorFrame } from '../../shared/local-simulator'
import type { MobileTarget } from './backend'
import { observe } from './observe'
import { ocrNodes } from './observe-ocr'
import { androidTree, iosTree, maxNodes } from './observe-tree'

const axe = vi.hoisted(() => ({ find: vi.fn(), run: vi.fn() }))
vi.mock('./ios-simctl', () => ({ localAxe: axe.find }))
vi.mock('./ios-tools', async importOriginal => ({ ...await importOriginal<typeof import('./ios-tools')>(), startIosCommand: axe.run }))

const frame = { image: 'data:image/jpeg;base64,/9j/AA==', width: 200, height: 400, capturedAt: 1 } satisfies LocalSimulatorFrame
const simulator = { platform: 'ios', physical: false, id: '12345678-1234-1234-1234-123456789abc' } satisfies MobileTarget
const live = () => true
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
const button = { AXLabel: 'Open', AXUniqueId: 'open', type: 'Button', frame: box(40, 100, 80, 50) }
const axeTree = (children: unknown[]) => ({ data: { result: [{ type: 'Application', frame: box(0, 400, 1, 1), children }] } })
const job = (value: unknown) => ({ done: Promise.resolve({ ok: true, stdout: Buffer.from(JSON.stringify(value)) }) })
const android = (nodes: string, rotation = 0) => `Physical size: 1080x2160\nOverride size: 1000x2000\n<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="${rotation}">${nodes}</hierarchy>\nUI hierarchy dumped to: /proc/self/fd/1\n`

describe('mobile observations', () => {
  it('runs only fixed AXe verbs for the bound UDID and uses display points', async () => {
    axe.find.mockResolvedValue('/fixture/axe')
    axe.run.mockReset().mockReturnValueOnce(job(axeTree([button]))).mockReturnValueOnce(job({ data: { result: { activeScreen: { width: 400, height: 800 } } } }))
    expect(await observe(simulator, frame, 'tree', live)).toEqual([
      { label: 'Open', identifier: 'open', role: 'Button', enabled: true, x: 0.1, y: 0.125, width: expect.closeTo(0.2), height: 0.0625 }
    ])
    expect(axe.run.mock.calls.map(([path, args]) => [path, args])).toEqual([
      ['/fixture/axe', ['--output', 'json', 'describe-ui', '--udid', simulator.id]],
      ['/fixture/axe', ['--output', 'json', 'displays', '--udid', simulator.id]]
    ])
    await expect(observe({ ...simulator, id: '--all' }, frame, 'tree', live)).rejects.toThrow('SIMULATOR_OBSERVATION_UNAVAILABLE')
    expect(axe.run).toHaveBeenCalledTimes(2)
  })

  it('drops a successful AXe response if the view was revoked during the read', async () => {
    let current = true
    axe.run.mockReset().mockImplementation(() => ({ done: Promise.resolve().then(() => {
      current = false
      return { ok: true, stdout: Buffer.from(JSON.stringify(axeTree([button]))) }
    }) }))
    await expect(observe(simulator, frame, 'tree', () => current)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(axe.run).toHaveBeenCalledTimes(1)
  })

  it('normalizes WDA XML, numbers visible rows, and excludes hidden and secure subtrees', () => {
    const source = `<?xml version="1.0"?><AppiumAUT>
      <XCUIElementTypeApplication name="Shop" x="0" y="0" width="400" height="800" enabled="true" visible="true">
        <XCUIElementTypeTable x="0" y="100" width="400" height="400">
          <XCUIElementTypeCell x="0" y="100" width="400" height="100"><XCUIElementTypeButton label="Open &amp; save" name="open" x="100" y="125" width="100" height="50"/></XCUIElementTypeCell>
          <XCUIElementTypeCell x="0" y="200" width="400" height="100" enabled="false"><XCUIElementTypeButton label="Open &amp; save" name="open" x="100" y="225" width="100" height="50"/></XCUIElementTypeCell>
          <XCUIElementTypeSecureTextField name="hiddenKey" label="example-secret" value="example-secret" x="0" y="300" width="400" height="80"><XCUIElementTypeStaticText label="secure child" x="0" y="300" width="400" height="10"/></XCUIElementTypeSecureTextField>
          <XCUIElementTypeOther visible="false"><XCUIElementTypeButton label="hidden child" x="0" y="0" width="20" height="20"/></XCUIElementTypeOther>
          <XCUIElementTypeTextField name="search" label="typed content" value="typed content" x="0" y="400" width="100" height="30"/>
        </XCUIElementTypeTable>
      </XCUIElementTypeApplication>
    </AppiumAUT>`
    const nodes = iosTree(source, 'wda', frame)!
    expect(nodes.filter(n => n.identifier === 'open')).toEqual([
      expect.objectContaining({ label: 'Open & save', row: 1, enabled: true, x: 0.25, y: 0.15625, width: 0.25, height: 0.0625 }),
      expect.objectContaining({ label: 'Open & save', row: 2, enabled: false, x: 0.25, y: 0.28125, width: 0.25, height: 0.0625 })
    ])
    expect(nodes.find(n => n.identifier === 'search')?.label).toBe('')
    expect(JSON.stringify(nodes)).not.toMatch(/example-secret|hiddenKey|secure child|hidden child|typed content/)
    expect(iosTree(source, 'wda', { width: 400, height: 200 })).toBeUndefined()
    expect(iosTree(source.replace('<AppiumAUT>', '<!DOCTYPE AppiumAUT SYSTEM "fixture"><AppiumAUT>'), 'wda', frame)).toBeUndefined()
  })

  it('maps rotated Android UIAutomator bounds using the override size and clips to the frame', () => {
    const fixture = android(`<node class="android.widget.ListView" bounds="[0,0][2000,1000]">
      <node class="android.widget.TextView" text="Open &#38; edit" resource-id="sample:id/open" bounds="[-20,200][1000,400]" enabled="true" />
      <node class="android.widget.TextView" text="Open &#38; edit" resource-id="sample:id/open" bounds="[1000,400][2400,1000]" enabled="false" />
      <node class="android.widget.EditText" text="example-secret" content-desc="field" password="true" bounds="[0,800][1000,900]" />
      <node class="android.widget.TextView" text="Do not leak" resource-id="sample:id/verificationCode" bounds="[0,900][1000,980]" />
      <node class="android.widget.Button" text="offscreen" bounds="[2001,0][2100,50]" />
    </node>`, 1)
    const nodes = androidTree(fixture, { width: 400, height: 200 })!
    expect(nodes.filter(n => n.identifier === 'sample:id/open')).toEqual([
      expect.objectContaining({ label: 'Open & edit', row: 1, x: 0, y: 0.2, width: 0.5, height: 0.2, enabled: true }),
      expect.objectContaining({ label: 'Open & edit', row: 2, x: 0.5, y: 0.4, width: 0.5, height: 0.6, enabled: false })
    ])
    expect(JSON.stringify(nodes)).not.toMatch(/example-secret|Do not leak|offscreen/)
    expect(androidTree(fixture, frame)).toBeUndefined()
    expect(androidTree(fixture.replace('</node></hierarchy>', '</wrong></hierarchy>'), { width: 400, height: 200 })).toBeUndefined()
  })

  it('limits breadth, depth, and text size before returning results', () => {
    const display = { width: 400, height: 800 }
    const many = iosTree(axeTree(Array.from({ length: maxNodes + 50 }, (_, i) => ({ ...button, AXLabel: `Open ${i}` }))), 'axe', frame, display)
    expect(many).toHaveLength(maxNodes)
    let deep: unknown = { ...button, AXLabel: 'Too deep' }
    for (let i = 0; i < 50; i++) deep = { type: 'Group', children: [deep] }
    const limited = iosTree(axeTree([deep, { ...button, AXLabel: 'a'.repeat(600) },
      { ...button, AXLabel: 'a'.repeat(600) + ' password: very-secret' }]), 'axe', frame, display)
    expect(limited).toEqual([expect.objectContaining({ label: 'a'.repeat(160) })])
  })

  it('filters sensitive OCR lines and preserves top-left line bounds', () => {
    const fixture = `4\t1\t1\t1\t1\t0\t20\t100\t100\t40\t-1\n5\t1\t1\t1\t1\t1\t20\t100\t50\t40\t96\tOpen\n5\t1\t1\t1\t1\t2\t80\t100\t40\t40\t96\tMenu\n4\t1\t1\t1\t2\t0\t20\t200\t100\t40\t-1\n5\t1\t1\t1\t2\t1\t20\t200\t50\t40\t96\t123\n5\t1\t1\t1\t2\t2\t80\t200\t40\t40\t96\t456\n`
    expect(ocrNodes(fixture, frame)).toEqual([{ x: 0.1, y: 0.25, width: 0.5, height: expect.closeTo(0.1), label: 'Open Menu', identifier: '', role: 'text', enabled: true }])
    expect(ocrNodes(fixture.replace('\t123\n', '\tPassword\n'), frame)).toEqual([])
  })

  it('recognizes a synthetic JPEG using the bundled offline OCR worker', async () => {
    const fontPath = fileURLToPath(new URL('../../renderer/public/fonts/open-sans/open-sans-latin-wght-normal.woff2', import.meta.url))
    GlobalFonts.registerFromPath(fontPath, 'Kun Observe Test Sans')
    const canvas = createCanvas(600, 200)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 600, 200)
    ctx.fillStyle = '#000'; ctx.font = '48px "Kun Observe Test Sans", sans-serif'; ctx.fillText('OPEN MENU', 80, 120)
    const image = `data:image/jpeg;base64,${canvas.toBuffer('image/jpeg').toString('base64')}`
    const nodes = await observe(simulator, { ...frame, width: 600, height: 200, image }, 'ocr', live)
    const label = nodes.find(n => n.label === 'OPEN MENU')
    expect(label).toBeDefined()
    expect(label!.x).toBeGreaterThan(0.1)
    expect(label!.x).toBeLessThan(0.18)
    expect(label!.y).toBeGreaterThan(0.3)
    expect(label!.y).toBeLessThan(0.56)
  }, 25_000)
})
