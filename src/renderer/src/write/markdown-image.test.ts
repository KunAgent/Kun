import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadWriteMarkdownImage } from './markdown-image'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('loadWriteMarkdownImage (H44)', () => {
  it('requires a non-empty workspaceRoot when loading local images via IPC', async () => {
    const readWorkspaceImage = vi.fn()
    vi.stubGlobal('window', { kunGui: { readWorkspaceImage } })

    const missing = await loadWriteMarkdownImage('../assets/pic.png', '/ws/docs/note.md')
    expect(missing).toEqual({
      ok: false,
      localPath: '/ws/assets/pic.png',
      message: 'Workspace root is required to load local images.'
    })

    const blank = await loadWriteMarkdownImage('../assets/pic.png', '/ws/docs/note.md', '   ')
    expect(blank.ok).toBe(false)
    expect(readWorkspaceImage).not.toHaveBeenCalled()
  })

  it('passes path and trimmed workspaceRoot to readWorkspaceImage', async () => {
    const readWorkspaceImage = vi.fn(async () => ({
      ok: true as const,
      path: '/ws/assets/pic.png',
      dataUrl: 'data:image/png;base64,iVBORw==',
      mimeType: 'image/png',
      size: 4
    }))
    vi.stubGlobal('window', { kunGui: { readWorkspaceImage } })

    const result = await loadWriteMarkdownImage('../assets/pic.png', '/ws/docs/note.md', ' /ws ')
    expect(result).toEqual({
      ok: true,
      src: 'data:image/png;base64,iVBORw==',
      localPath: '/ws/assets/pic.png'
    })
    expect(readWorkspaceImage).toHaveBeenCalledWith({
      path: '/ws/assets/pic.png',
      workspaceRoot: '/ws'
    })
  })

  it('rejects UNC paths and disallowed explicit schemes without invoking IPC', async () => {
    const readWorkspaceImage = vi.fn()
    vi.stubGlobal('window', { kunGui: { readWorkspaceImage } })

    for (const src of [
      '//server/share/secret.png',
      '\\\\server\\share\\secret.png',
      'file:///etc/passwd',
      'smb://server/share/secret.png',
      'javascript:alert(1)',
      'data:text/html,<script>1</script>'
    ]) {
      const result = await loadWriteMarkdownImage(src, '/ws/docs/note.md', '/ws')
      expect(result.ok, src).toBe(false)
    }
    expect(readWorkspaceImage).not.toHaveBeenCalled()
  })

  it('allows safe explicit image URLs without invoking IPC', async () => {
    const readWorkspaceImage = vi.fn()
    vi.stubGlobal('window', { kunGui: { readWorkspaceImage } })

    await expect(loadWriteMarkdownImage('https://example.com/a.png', '/ws/docs/note.md', '/ws')).resolves.toEqual({
      ok: true,
      src: 'https://example.com/a.png'
    })
    expect(readWorkspaceImage).not.toHaveBeenCalled()
  })
})
