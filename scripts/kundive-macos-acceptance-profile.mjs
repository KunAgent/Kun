// Loaded only by the local macOS acceptance package, before any Kun imports.
// A development build normally shares Kun's settings and Manager with the
// production desktop. A separate bundle ID and userData alone don't prevent it.
import { app } from 'electron'
import { lstatSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const root = join(app.getPath('appData'), 'KunDive Acceptance')
mkdirSync(root, { recursive: true, mode: 0o700 })
if (!lstatSync(root).isDirectory()) throw new Error('Invalid KunDive acceptance profile')
// Changes are process-local, inherited by the Manager and Runtime. No copied
// credentials, startup tasks or inherited service discovery from another GUI.
process.env.HOME = root
if (homedir() !== root) throw new Error('Cannot separate KunDive acceptance home')
for (const key of Object.keys(process.env)) {
  if (key.startsWith('KUN_MANAGER_') || key.startsWith('KUN_RUNTIME_') ||
      key === 'KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE') delete process.env[key]
}
app.setPath('home', root)
app.setPath('appData', root)
