import { afterAll, vi } from 'vitest'

// Clean shared jsdom state between test files without disturbing within-file fixtures.
afterAll(() => {
  vi.unstubAllGlobals()
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
  if (typeof document !== 'undefined') {
    document.body.innerHTML = ''
    document.head.innerHTML = ''
    document.title = ''
    document.documentElement.className = ''
    document.documentElement.removeAttribute('style')
    document.documentElement.removeAttribute('data-theme')
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.clear()
    } catch {
      // Ignore opaque origins.
    }
    try {
      window.sessionStorage?.clear()
    } catch {
      // Ignore opaque origins.
    }
  }
})
