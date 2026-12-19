import { describe, expect, it } from 'vitest'
import { injectDesignMotionRuntime, usesDesignMotionRuntime } from './design-motion-runtime.js'

describe('design-motion-runtime', () => {
  it('leaves static HTML untouched when KunMotion is not referenced', () => {
    const html = '<!doctype html><html><head><title>Static</title></head><body><h1>Hello</h1></body></html>'
    expect(usesDesignMotionRuntime(html)).toBe(false)
    expect(injectDesignMotionRuntime(html)).toBe(html)
  })

  it('injects the offline KunMotion runtime once before </head> when referenced', () => {
    const html = '<!doctype html><html><head><title>Live</title></head><body><script>KunMotion.stagger(".card", [{opacity:0},{opacity:1}])</script></body></html>'
    expect(usesDesignMotionRuntime(html)).toBe(true)
    const injected = injectDesignMotionRuntime(html)
    expect(injected).toContain('<script data-kun-motion-runtime>')
    expect(injected).toContain('g.KunMotion={spring:spring,stagger:stagger,ola:ola,drawSvg:drawSvg,countTo:countTo,prefersReducedMotion:rm}')
    expect(injected.indexOf('data-kun-motion-runtime')).toBeLessThan(injected.indexOf('</head>'))
    expect(injectDesignMotionRuntime(injected)).toBe(injected)
  })
})
