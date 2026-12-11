import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { harden } from 'rehype-harden'
import { localImageSource, rehypeLocalImages } from './rehype-local-images'

function imgSrc(markdown: string): string | undefined {
  const processor = unified()
    .use(remarkParse)
    .use(remarkRehype)
    .use(rehypeLocalImages)
    .use(harden, { allowedLinkPrefixes: ['*'], allowedProtocols: ['kun-image:'], allowedImagePrefixes: ['*'] })
  const tree = processor.runSync(processor.parse(markdown)) as { children: Array<{ children?: Array<{ tagName?: string; properties?: { src?: string } }> }> }
  return tree.children.flatMap((node) => node.children ?? []).find((child) => child.tagName === 'img')?.properties?.src
}

describe('rehypeLocalImages', () => {
  it('lets workspace-relative, POSIX absolute, and Windows drive image paths through the sanitizer', () => {
    expect(localImageSource(imgSrc('![封面](images/a.png)'))).toBe('images/a.png')
    expect(localImageSource(imgSrc('![x](/Users/me/ws/cover.png)'))).toBe('/Users/me/ws/cover.png')
    expect(localImageSource(imgSrc('![win](C:/Users/me/ws/cover.png)'))).toBe('C:/Users/me/ws/cover.png')
  })

  it('leaves safe remote image URLs to the sanitizer unchanged', () => {
    expect(imgSrc('![x](https://example.com/a.png)')).toBe('https://example.com/a.png')
    expect(imgSrc('![x](http://example.com/a.png)')).toBe('http://example.com/a.png')
    expect(localImageSource('https://example.com/a.png')).toBeNull()
  })

  it('rejects disallowed explicit URL schemes and UNC / protocol-relative paths', () => {
    const unsafeMarkdownDestinations = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'smb://evil.example/share/a.png',
      'ftp://evil.example/a.png',
      'custom+proto:payload',
      'kun-image:file%3A%2F%2F%2Fetc%2Fpasswd',
      '//evil.example/share/a.png',
      // CommonMark unescapes `\\` inside `(...)`, so 4 backslashes represent a UNC `\\` prefix.
      '\\\\\\\\evil.example\\\\share\\\\a.png',
      '%5C%5Cevil.example%5Cshare%5Ca.png',
      '%2F%2Fevil.example%2Fshare%2Fa.png',
      '/%2Fevil.example/share/%ZZ.png',
      // CommonMark unescapes `\%` -> `%` inside `(...)`, so `\\` yields a literal leading `\`.
      '\\\\%5Cevil.example\\\\share\\\\%ZZ.png'
    ]
    for (const candidate of unsafeMarkdownDestinations) {
      const rendered = imgSrc(`![x](${candidate})`)
      expect(rendered, candidate).toBeUndefined()
    }
    for (const decoded of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'smb://evil.example/share/a.png',
      'ftp://evil.example/a.png',
      'custom+proto:payload',
      '//evil.example/share/a.png',
      '\\\\evil.example\\share\\a.png',
      '/\\evil.example/share/a.png',
      '/%2Fevil.example/share/%ZZ.png',
      '\\%5Cevil.example\\share\\%ZZ.png',
      'images/a\u0000.png',
      'images/a\u001f.png',
      'images/a\u007f.png'
    ]) {
      expect(localImageSource(`kun-image:${encodeURIComponent(decoded)}`), decoded).toBeNull()
    }
  })
})
