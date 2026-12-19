import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { viewerTitleBar } from './viewer-title-bar'

it('uses native controls in the viewer row and leaves older control packages framed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kun-title-'))
  try {
    const entry = join(dir, 'index.html')
    await writeFile(entry, '<title>Legacy viewer</title>')
    expect((await viewerTitleBar(entry, 'darwin')).options).toEqual({})
    await writeFile(entry, '<meta name="kun-window" content="integrated">')
    expect(await viewerTitleBar(entry, 'darwin')).toMatchObject({
      frame: 'mac', options: { titleBarStyle: 'hidden', trafficLightPosition: { x: 20, y: 14 } }
    })
    for (const platform of ['win32', 'linux'] as const)
      expect(await viewerTitleBar(entry, platform)).toMatchObject({
        frame: 'overlay', options: { titleBarStyle: 'hidden', titleBarOverlay: { height: 40 } }
      })
    expect((await viewerTitleBar(entry)).mini).toBe(false)
    await writeFile(entry, '<meta name="kun-window" content="integrated"><body data-mini="false"><button id="mini-toggle"></button></body>')
    expect((await viewerTitleBar(entry)).mini).toBe(true)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
