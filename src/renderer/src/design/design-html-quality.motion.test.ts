import { describe, expect, it } from 'vitest'
import { auditDesignHtmlQuality } from './html-quality/static-audit'

describe('design HTML quality motion rules', () => {
  it('flags animated keyframes missing prefers-reduced-motion and layout-thrashing keyframes', () => {
    const html = `<!doctype html>
<html>
<head>
  <title>Pulse Console</title>
  <style>
    @keyframes slideIn {
      from { left: -24px; opacity: 0; }
      to { left: 0; opacity: 1; }
    }
    .panel { animation: slideIn 280ms ease-out; }
  </style>
</head>
<body>
  <main class="panel"><h1>Pulse Console</h1></main>
</body>
</html>`
    const codes = auditDesignHtmlQuality({ html }).map((finding) => finding.code)
    expect(codes).toContain('motion-missing-reduced-motion')
    expect(codes).toContain('motion-layout-thrashing-keyframes')
  })

  it('passes when animations use GPU-composited properties and include prefers-reduced-motion', () => {
    const html = `<!doctype html>
<html>
<head>
  <title>Pulse Console</title>
  <style>
    @keyframes reveal {
      from { transform: translateY(8px); opacity: 0; }
      to { transform: translateY(0); opacity: 1; }
    }
    .panel { animation: reveal 260ms ease-out; }
    @media (prefers-reduced-motion: reduce) {
      .panel { animation: none; }
    }
  </style>
</head>
<body>
  <main class="panel"><h1>Pulse Console</h1></main>
</body>
</html>`
    const codes = auditDesignHtmlQuality({ html }).map((finding) => finding.code)
    expect(codes).not.toContain('motion-missing-reduced-motion')
    expect(codes).not.toContain('motion-layout-thrashing-keyframes')
  })
})
