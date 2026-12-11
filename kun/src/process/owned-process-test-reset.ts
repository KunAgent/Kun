import { afterEach } from 'vitest'
import { ownedProcessAdmissionClosed, resumeOwnedProcessAdmission } from './owned-process.js'

// Shared Vitest workers keep this module alive across files. A test that
// closes admission must not leak that into the next file.
afterEach(() => {
  if (!ownedProcessAdmissionClosed()) return
  try {
    resumeOwnedProcessAdmission()
  } catch {
    // A live owned stack still owns the closed admission.
  }
})
