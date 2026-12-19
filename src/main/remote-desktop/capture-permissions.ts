type CapturePermissionDetails = {
  isMainFrame?: boolean
  mediaTypes?: readonly string[]
  mediaType?: string
}

/** Only used in the isolated, approved-display capture renderer's session. */
export function permitsDesktopCapture(permission: string, details: CapturePermissionDetails, phase: 'request' | 'check', systemLoopback = false, virtualOutput = false): boolean {
  if (details.isMainFrame === false) return false
  if (permission === 'speaker-selection') return virtualOutput && details.isMainFrame === true
  if (permission === 'display-capture') return systemLoopback || !details.mediaTypes?.includes('audio')
  if (permission !== 'media') return false
  // Electron 45+ reports display capture as display-capture. Keep the narrow
  // media + [] / "unknown" fallback for older Electron semantics; camera and
  // microphone requests always carry nonempty mediaTypes.
  return phase === 'request'
    ? Array.isArray(details.mediaTypes) && details.mediaTypes.length === 0
    : details.mediaType === 'unknown'
}

const CAPTURE_FAILURE_NAMES = new Set([
  'NotAllowedError', 'NotFoundError', 'NotReadableError', 'InvalidStateError',
  'AbortError', 'OverconstrainedError', 'SecurityError', 'TypeError'
])

/** Native/browser messages can contain device details. Retain only fixed error names. */
export function captureFailureName(value: unknown): string {
  return typeof value === 'string' && CAPTURE_FAILURE_NAMES.has(value) ? value : 'UnknownError'
}
