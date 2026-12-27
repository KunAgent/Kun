import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDocument, createHtmlFrameShape } from '../../../../design/canvas/canvas-types'
import type { DesignArtifact } from '../../../../design/design-types'
import { canvasPortalFramesInCanvasPaintOrder } from '../HtmlFrameOverlay'
import { canvasExportBoards, exportDesignBoards } from './canvas-viewport-export'

const createdAt = '2026-08-13T00:00:00.000Z'
function artifact(id: string): DesignArtifact {
  return {
    id, title: id, kind: 'html', createdAt, updatedAt: createdAt,
    relativePath: `.kun-design/doc/${id}/v2.html`, versions: []
  }
}
const options = { workspaceRoot: '/workspace', unavailableMessage: 'No boards', failedMessage: 'Export failed' }

afterEach(() => vi.unstubAllGlobals())

describe('canvas batch export', () => {
  it.each(['pdf', 'html'] as const)('sends one %s request in canvas order including offscreen and pinned boards', async (format) => {
    const exportDesignPrototype = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('window', { kunGui: { exportDesignPrototype } })
    const doc = createEmptyDocument()
    const pinned = '.kun-design/doc/login/v1.html'
    const login = artifact('login')
    login.versions.push({ id: 'old', relativePath: pinned, createdAt, summary: '' })
    const checkout = artifact('checkout')
    const frames = [
      { ...createHtmlFrameShape('Login', 50000, 0, login.id, 'mobile', 'old'), height: 913.8 },
      createHtmlFrameShape('Foreign', 0, 0, 'foreign'),
      { ...createHtmlFrameShape('Hidden', 0, 0, login.id), visible: false },
      createHtmlFrameShape('Checkout', 0, 0, checkout.id, 'desktop')
    ]
    for (const frame of frames) doc.objects[frame.id] = { ...frame, parentId: doc.rootId }
    doc.objects[doc.rootId].children = frames.map((frame) => frame.id)
    const boards = canvasExportBoards(canvasPortalFramesInCanvasPaintOrder(doc), [checkout, artifact('unplaced'), login])
    await exportDesignBoards({ ...options, boards, format })
    expect(exportDesignPrototype).toHaveBeenCalledTimes(1)
    expect(exportDesignPrototype).toHaveBeenCalledWith({
      workspaceRoot: '/workspace', path: pinned, filename: 'login', format,
      boards: [
        { path: pinned, title: 'login', width: 390, height: 914 },
        { path: checkout.relativePath, title: 'checkout', width: 1280, height: 800 }
      ]
    })
  })

  it('does not dispatch an empty export for missing, invalid, unfinished or non-HTML boards', async () => {
    const artifacts: DesignArtifact[] = [
      { ...artifact('svg'), kind: 'svg' },
      { ...artifact('bad'), relativePath: '../bad.html' },
      { ...artifact('empty'), relativePath: '' },
      { ...artifact('pending'), previewStatus: 'pending' },
      { ...artifact('failed'), previewStatus: 'error' }
    ]
    const frames = artifacts.map(({ id }) => createHtmlFrameShape(id, 0, 0, id))
    const boards = canvasExportBoards(frames, artifacts)
    expect(boards).toEqual([])
    await expect(exportDesignBoards({ ...options, boards, format: 'pdf' })).rejects.toThrow('No boards')
  })

  it('explains in the current locale that 3D pages need an HTML export', async () => {
    const exportDesignPrototype = vi.fn().mockResolvedValue({ ok: false, code: '3d_pdf_unsupported', message: 'PDF' })
    vi.stubGlobal('window', { kunGui: { exportDesignPrototype } })
    const boards = [{ path: artifact('chair').relativePath, title: 'Chair' }]
    await expect(exportDesignBoards({ ...options, boards, format: 'pdf', modelPdfMessage: '请导出为 HTML' }))
      .rejects.toThrow('请导出为 HTML')
  })

  it('treats save cancellation as success but reports a failed batch', async () => {
    const exportDesignPrototype = vi.fn()
      .mockResolvedValueOnce({ ok: false, canceled: true })
      .mockResolvedValueOnce({ ok: false, message: 'Disk full' })
    vi.stubGlobal('window', { kunGui: { exportDesignPrototype } })
    const boards = ['a', 'b'].map((title) => ({ title, path: artifact(title).relativePath }))
    const request = { ...options, boards, format: 'html' as const }
    await expect(exportDesignBoards(request)).resolves.toBeUndefined()
    await expect(exportDesignBoards(request)).rejects.toThrow('Disk full')
  })
})
