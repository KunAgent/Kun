import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DailyNotesApi, DailyNoteSnapshot } from '../../shared/daily-notes'
import { DAILY_NOTES_CHANNELS as channels } from '../../shared/daily-notes'
import { registerDailyNotesOrganizationIpc } from './organization-ipc'
import {
  registerDailyNotesWindowModeIpc,
  seedDailyNotesWindowMode,
  type DailyNotesModeWindow
} from './window-mode'

/**
 * Preload and handler-shape agreement, not the Electron app entry.
 *
 * The real sandboxed preload modules are imported here, so `ipcRenderer.invoke`
 * goes through the same channel names and argument shapes production uses, and
 * the handlers are registered exactly as `window.ts` will register them. This
 * test does not boot `window.ts` (that file carries uncommitted notebook and
 * cloud code that only exists in the user's working tree), so it proves the
 * contract and the channel wiring, not the app's own registration call site.
 */

const NOTE = { surface: 'note' }
const WORKBENCH = { surface: 'workbench' }
const EXTENSION = { surface: 'extension' }

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: [] as string[],
  exposed: undefined as Record<string, unknown> | undefined,
  sender: { current: { surface: 'note' } }
}))

vi.mock('electron', () => ({
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }) },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => {
      const handler = harness.handlers.get(channel)
      if (!handler) return Promise.reject(new Error(`No handler registered for ${channel}`))
      return Promise.resolve(handler(harness.sender.current, ...args))
    },
    send: () => undefined,
    on: (channel: string) => {
      harness.listeners.push(channel)
    },
    removeListener: () => undefined
  },
  contextBridge: {
    exposeInMainWorld: (_key: string, api: unknown) => {
      harness.exposed = api as Record<string, unknown>
    }
  }
}))

import '../../preload/daily-notes'
import { dailyNotesWorkbenchApi } from '../../preload/daily-notes-workbench-api'

const SCOPE = 'guest:0:local'
const NEXT_SCOPE = 'guest:1:local'
const DAY = '2026-11-30'
const LIST_ID = 'list-00001'

type FakeNotes = {
  markdown: string
  revision: string
  read(day: string): Promise<DailyNoteSnapshot>
  save(day: string, markdown: string, expectedRevision: string): Promise<{ status: 'saved'; revision: string }>
}

function createNotes(): FakeNotes {
  return {
    markdown: '',
    revision: 'rev-0',
    async read() {
      return { markdown: this.markdown, revision: this.revision }
    },
    async save(_day, markdown) {
      this.markdown = markdown
      this.revision = 'rev-1'
      return { status: 'saved', revision: this.revision, markdown } as { status: 'saved'; revision: string }
    }
  }
}

let directory: string
let activeScope: string
let notes: FakeNotes
let modeWindow: DailyNotesModeWindow
let bounds = { x: 1144, y: 32, width: 416, height: 600 }
let untrustedError: Error

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'kun-daily-org-chain-'))
  activeScope = SCOPE
  notes = createNotes()
  bounds = { x: 1144, y: 32, width: 416, height: 600 }
  untrustedError = new Error('Untrusted daily notes window')
  harness.handlers.clear()
  harness.listeners.length = 0
  harness.sender.current = NOTE

  modeWindow = {
    isDestroyed: () => false,
    isMinimized: () => false,
    getNormalBounds: () => ({ ...bounds }),
    setBounds: (next) => {
      bounds = { ...next }
    },
    setMinimumSize: () => undefined
  }
  seedDailyNotesWindowMode(modeWindow)

  // Mirrors the current window.ts trust helpers and notebook scope check.
  const requireNote = (event: unknown): void => {
    if (event !== NOTE) throw untrustedError
  }
  const requireSurface = (event: unknown): void => {
    if (event !== NOTE && event !== WORKBENCH) throw untrustedError
  }
  const verifyNotebookScope = (scope: string): void => {
    if (scope !== activeScope) throw new Error('ACCOUNT_CHANGED')
  }

  registerDailyNotesOrganizationIpc(
    { handle: (channel, listener) => harness.handlers.set(channel, listener) },
    {
      surface: {
        requireSurface,
        verifyScope: verifyNotebookScope,
        notebook: () => ({ directory: join(directory, activeScope), notes }),
        notifyChanged: () => undefined
      },
      createTaskId: () => '11111111-1111-4111-8111-111111111111'
    }
  )
  registerDailyNotesWindowModeIpc(
    { handle: (channel, listener) => harness.handlers.set(channel, listener) },
    {
      requireNote,
      window: () => modeWindow,
      workArea: () => ({ x: 0, y: 0, width: 1600, height: 1000 }),
      saveState: () => undefined
    }
  )
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const noteApi = () => harness.exposed as unknown as DailyNotesApi

describe('Daily Notes preload and handler contract agree', () => {
  it('routes the note-window classification calls into the registered handlers', async () => {
    const api = noteApi()
    expect(api.organization).toBeDefined()
    const empty = await api.organization!.readOrganization({ scope: SCOPE })
    expect(empty).toMatchObject({ status: 'ok', snapshot: { revision: 0 } })

    const saved = await api.organization!.mutateOrganization({
      scope: SCOPE,
      expectedRevision: 0,
      mutation: { kind: 'create-list', id: LIST_ID, name: 'Week', groupId: null }
    })
    expect(saved).toMatchObject({ status: 'saved', changed: true, snapshot: { revision: 1 } })

    const reread = await api.organization!.readOrganization({ scope: SCOPE })
    expect(reread).toMatchObject({ status: 'ok', snapshot: { revision: 1 } })
  })

  it('accepts the workbench surface for classification but not for window resizing', async () => {
    harness.sender.current = WORKBENCH
    const workbench = dailyNotesWorkbenchApi as unknown as DailyNotesApi
    expect(workbench.organization).toBeDefined()
    expect(workbench.windowMode).toBeUndefined()
    const read = await workbench.organization!.readOrganization({ scope: SCOPE })
    expect(read).toMatchObject({ status: 'ok' })

    harness.sender.current = NOTE
    const expanded = await noteApi().windowMode!.setWindowMode({ mode: 'expanded' })
    expect(expanded).toEqual({
      status: 'ok',
      mode: 'expanded',
      bounds: { x: 440, y: 32, width: 1120, height: 600 }
    })
    expect(bounds).toEqual({ x: 440, y: 32, width: 1120, height: 600 })
  })

  it('rejects an extension frame on both new channels', async () => {
    harness.sender.current = EXTENSION
    await expect(
      noteApi().organization!.readOrganization({ scope: SCOPE })
    ).rejects.toThrow('Untrusted daily notes window')
    await expect(noteApi().windowMode!.setWindowMode({ mode: 'expanded' })).rejects.toThrow(
      'Untrusted daily notes window'
    )
    expect(bounds).toEqual({ x: 1144, y: 32, width: 416, height: 600 })
  })

  it('surfaces a stale scope to the renderer instead of stale content', async () => {
    const api = noteApi()
    await api.organization!.mutateOrganization({
      scope: SCOPE,
      expectedRevision: 0,
      mutation: { kind: 'create-list', id: LIST_ID, name: 'Week', groupId: null }
    })
    activeScope = NEXT_SCOPE
    await expect(api.organization!.readOrganization({ scope: SCOPE })).rejects.toThrow('ACCOUNT_CHANGED')
    const fresh = await api.organization!.readOrganization({ scope: NEXT_SCOPE })
    expect(fresh).toMatchObject({ status: 'ok', snapshot: { revision: 0, lists: [] } })
  })

  it('subscribes the change listener on the channel the main process sends', () => {
    const api = noteApi()
    const off = api.organization!.onOrganizationChanged(() => undefined)
    expect(harness.listeners).toContain(channels.organizationChanged)
    expect(typeof off).toBe('function')
  })

  it('adopts a legacy task through the same chain', async () => {
    notes.markdown = '- [ ] Ship\n'
    notes.revision = 'rev-0'
    const api = noteApi()
    const adopted = await api.organization!.adoptTaskOrganization({
      scope: SCOPE,
      day: DAY,
      expectedRevision: 'rev-0',
      task: { line: 0, text: 'Ship' }
    })
    expect(adopted).toMatchObject({
      status: 'adopted',
      taskId: '11111111-1111-4111-8111-111111111111',
      changed: true
    })
    expect(notes.markdown).toBe(
      '- [ ] <!--kun:todo=11111111-1111-4111-8111-111111111111--> Ship\n'
    )
  })
})
