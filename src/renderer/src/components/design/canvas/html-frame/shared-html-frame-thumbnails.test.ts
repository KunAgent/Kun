import { afterEach, describe, expect, it, vi } from 'vitest'
import { HTML_FRAME_THUMBNAIL_MAX_BYTES } from './html-frame-preview-budget'
import {
  getHtmlFrameThumbnail,
  invalidateSharedHtmlFrameThumbnail,
  shareHtmlFrameThumbnail,
  subscribeToHtmlFrameThumbnails
} from './shared-html-frame-thumbnails'

const workspace = '/shared-thumbnail-cache-test'
const path = (index: number): string => `board-${index}.html`
const png = 'data:image/png;base64,iVBORw0KGgo='

afterEach(() => {
  for (let i = 0; i <= 128; i++) invalidateSharedHtmlFrameThumbnail(workspace, path(i))
})

describe('shared HTML frame thumbnail cache', () => {
  it('rejects non-PNG URLs, invalid payload characters, and oversized images', () => {
    shareHtmlFrameThumbnail(workspace, path(0), png)
    for (const invalid of [
      'https://example.test/board.png',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png;base64,<html>',
      `data:image/png;base64,${'A'.repeat(HTML_FRAME_THUMBNAIL_MAX_BYTES)}`
    ]) {
      shareHtmlFrameThumbnail(workspace, path(0), invalid)
      expect(getHtmlFrameThumbnail(workspace, path(0))).toBe(png)
    }
  })

  it('evicts the oldest capture at the entry limit and notifies subscribers', () => {
    for (let i = 0; i < 128; i++) shareHtmlFrameThumbnail(workspace, path(i), png)
    const changed = vi.fn()
    const unsubscribe = subscribeToHtmlFrameThumbnails(changed)
    try {
      shareHtmlFrameThumbnail(workspace, path(128), png)
      expect(getHtmlFrameThumbnail(workspace, path(0))).toBeUndefined()
      expect(getHtmlFrameThumbnail(workspace, path(128))).toBe(png)
      expect(changed).toHaveBeenCalledTimes(1)
    } finally { unsubscribe() }
    invalidateSharedHtmlFrameThumbnail(workspace, path(128))
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

it('separates responsive sizes and revisions for the same file, invalidating them together', () => {
  const mobile = { width: 390, height: 844, versionId: 'v1' }
  const wide = { ...mobile, width: 1280 }
  const other = 'data:image/png;base64,AAAA'
  shareHtmlFrameThumbnail(workspace, path(1), png, mobile)
  shareHtmlFrameThumbnail(workspace, path(1), other, wide)
  expect(getHtmlFrameThumbnail(workspace, path(1), mobile)).toBe(png)
  expect(getHtmlFrameThumbnail(workspace, path(1), wide)).toBe(other)
  expect(getHtmlFrameThumbnail(workspace, path(1), { ...mobile, versionId: 'v2' })).toBeUndefined()
  invalidateSharedHtmlFrameThumbnail(workspace, path(1))
  expect(getHtmlFrameThumbnail(workspace, path(1), wide)).toBeUndefined()
  expect(getHtmlFrameThumbnail(workspace, path(1), mobile)).toBeUndefined()
})
