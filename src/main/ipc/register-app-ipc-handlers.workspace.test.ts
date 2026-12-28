import {
  cleanupAppIpcHandlerTestState,
  getAppIpcElectronMock,
  handlers,
  registerOptions,
  resetAppIpcHandlerTestState,
  settings,
  trustedWorkbenchFixture
} from './register-app-ipc-handlers.test-support'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import {
  EventEmitter
} from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import {
  tmpdir
} from 'node:os'
import {
  join
} from 'node:path'
import {
  mergeScheduleSettings,
  type AppSettingsPatch
} from '../../shared/app-settings'
import { NativeDialogCoordinator } from '../native-dialog-coordinator'
import { RemoteClientSender, remoteInvokeEvent } from '../remote/remote-sender'
import {
  registerAppIpcHandlers
} from './register-app-ipc-handlers'

vi.mock('../main-window', () => ({
  trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html'
}))

const officeDocumentServiceMocks = vi.hoisted(() => ({
  readWorkspaceOfficePreview: vi.fn(),
  readWorkspaceOfficeSemantic: vi.fn()
}))
const officeCliResourceMocks = vi.hoisted(() => ({
  resolveOfficeCliBinary: vi.fn()
}))
const spreadsheetServiceMocks = vi.hoisted(() => ({
  saveWorkspaceSpreadsheet: vi.fn(),
  convertWorkspaceSpreadsheet: vi.fn()
}))

vi.mock('../services/office-document-service', () => ({
  readLocalOfficeDocument: vi.fn()
}))

vi.mock('../services/office-workspace-preview-service', () => ({
  readWorkspaceOfficePreview: officeDocumentServiceMocks.readWorkspaceOfficePreview
}))

vi.mock('../services/office-workspace-semantic-service', () => ({
  readWorkspaceOfficeSemantic: officeDocumentServiceMocks.readWorkspaceOfficeSemantic
}))

vi.mock('../services/workspace-spreadsheet-service', () => spreadsheetServiceMocks)

vi.mock('../officecli-resources', () => ({
  resolveOfficeCliBinary: officeCliResourceMocks.resolveOfficeCliBinary
}))

const electronMock = getAppIpcElectronMock()

describe('registerAppIpcHandlers workspace and MCP', () => {
  beforeEach(() => {
    resetAppIpcHandlerTestState()
    officeDocumentServiceMocks.readWorkspaceOfficePreview.mockReset()
    officeDocumentServiceMocks.readWorkspaceOfficeSemantic.mockReset()
    officeCliResourceMocks.resolveOfficeCliBinary.mockReset()
    spreadsheetServiceMocks.saveWorkspaceSpreadsheet.mockReset()
    spreadsheetServiceMocks.convertWorkspaceSpreadsheet.mockReset()
  })
  afterEach(cleanupAppIpcHandlerTestState)

  it('keeps Blender desktop-only and rejects caller programs, scripts, file paths and export bytes', async () => {
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))
    const remote = new RemoteClientSender('remote', vi.fn())
    const status = handlers.get('design:blender-status')!
    const preview = handlers.get('design:preview-blender')!
    const save = handlers.get('design:export-blender')!
    const scene = { version: 1, blender: {}, objects: [{ shape: 'box', size: [1, 2, 3], position: [0, 0, 0], color: '#fedcba' }] }
    try {
      for (const operation of [status, preview, save]) {
        await expect(operation(wb.untrustedEvent, {})).rejects.toThrow(/trusted workbench frame/)
        await expect(operation(remoteInvokeEvent(remote), {})).rejects.toThrow(/local window/)
      }
      await expect(status(wb.trustedEvent, { binary: './blender' })).rejects.toThrow(/Invalid payload/)
      for (const extra of [{ python: 'code' }, { blender: { script: 'code' } }, { blender: undefined }, { model: 'file.blend' }]) {
        await expect(preview(wb.trustedEvent, { scene: { ...scene, ...extra } })).rejects.toThrow(/Invalid payload/)
      }
      for (const extra of [{ format: 'py' }, { filename: '../test' }, { path: '/write' }, { bytes: new ArrayBuffer(8) }]) {
        await expect(save(wb.trustedEvent, { scene, format: 'blend', filename: 'lamp', ...extra })).rejects.toThrow(/Invalid payload/)
      }
    } finally { remote.destroy() }
  })

  it('restricts Sculta operations to the local workbench, fixed formats and bounded source, never caller paths', async () => {
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))
    const remote = new RemoteClientSender('remote', vi.fn())
    const preview = handlers.get('design:preview-sculta')!
    const save = handlers.get('design:export-sculta')!
    const handoff = handlers.get('design:handoff-sculta')!
    const request = { source: 'base=box(1,2,3)', format: 'sculta', filename: 'base' }
    try {
      for (const operation of [handlers.get('design:enable-sculta')!, preview, save, handoff]) {
        await expect(operation(wb.untrustedEvent, request)).rejects.toThrow(/trusted workbench frame/)
        await expect(operation(remoteInvokeEvent(remote), request)).rejects.toThrow(/local window/)
      }
      for (const extra of [{ printToken: 'fake' }, { path: '/tmp/plate.stl' }, { action: 'print' }, { binary: '/tmp/app' }]) {
        await expect(handoff(wb.trustedEvent, { printToken: 'c'.repeat(32), action: 'open', ...extra })).rejects.toThrow(/Invalid payload/)
      }
      for (const extra of [{ source: '' }, { source: 'x'.repeat(32_769) }, { cli: 'tool' }, { path: 'a' }]) {
        await expect(preview(wb.trustedEvent, { source: request.source, ...extra })).rejects.toThrow(/Invalid payload/)
        await expect(save(wb.trustedEvent, { ...request, ...extra })).rejects.toThrow(/Invalid payload/)
      }
      for (const extra of [{ format: 'blend' }, { filename: '../outside' }, { bytes: new ArrayBuffer(8) }]) {
        await expect(save(wb.trustedEvent, { ...request, ...extra })).rejects.toThrow(/Invalid payload/)
      }
      await expect(preview(wb.trustedEvent, { source: 'part = load("file.obj")' }))
        .resolves.toMatchObject({ ok: false, code: 'invalid' })
    } finally {
      remote.destroy()
    }
  })

  it('only queues bounded GLB exports from a current local workbench, without caller paths', async () => {
    const wb = trustedWorkbenchFixture()
    const nativeDialogs = new NativeDialogCoordinator()
    registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow, nativeDialogs }))
    const save = handlers.get('file:export-design-model')!
    const remote = new RemoteClientSender('remote', vi.fn())
    const { dialog } = await import('electron')
    const showSaveDialog = vi.fn()
    const previous = Object.getOwnPropertyDescriptor(dialog, 'showSaveDialog')
    Object.defineProperty(dialog, 'showSaveDialog', { configurable: true, value: showSaveDialog })
    const temp = mkdtempSync(join(tmpdir(), 'kun-export-ipc-'))
    const filePath = join(temp, 'chosen.glb')
    const json = '{"asset":{"version":"2.0"}}'.padEnd(28)
    const bytes = new ArrayBuffer(20 + json.length)
    const glb = Buffer.from(bytes)
    glb.write('glTF')
    glb.writeUInt32LE(2, 4)
    glb.writeUInt32LE(glb.length, 8)
    glb.writeUInt32LE(json.length, 12)
    glb.write(`JSON${json}`, 16)
    const request = { filename: 'model.glb', bytes }
    try {
      await expect(save(wb.untrustedEvent, request)).rejects.toThrow(/trusted workbench frame/)
      await expect(save(remoteInvokeEvent(remote), request)).rejects.toThrow(/local window/)
      for (const extra of [{ path: filePath }, { filePath }, { workspaceRoot: temp }, { filename: '../x.glb' },
        { filename: 'C:\\a.glb' }, { filename: '' }, { bytes: new Uint8Array(bytes) }, { bytes: new ArrayBuffer(0) },
        { bytes: new ArrayBuffer(64 * 1024 * 1024 + 1) }]) {
        await expect(save(wb.trustedEvent, { ...request, ...extra })).rejects.toThrow(/Invalid payload/)
      }
      await expect(save(wb.trustedEvent, { ...request, bytes: new ArrayBuffer(40) })).resolves.toMatchObject({ ok: false })
      expect(showSaveDialog).not.toHaveBeenCalled()
      showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
      await expect(save(wb.trustedEvent, request)).resolves.toEqual({ ok: true, path: filePath })
      expect(showSaveDialog).toHaveBeenCalledWith(wb.mainWindow, expect.objectContaining({ defaultPath: request.filename }))
      expect(readFileSync(filePath)).toEqual(glb)

      const stalePath = join(temp, 'stale.glb')
      showSaveDialog.mockImplementationOnce(() => {
        wb.mainWindow.isDestroyed = () => true
        return { canceled: false, filePath: stalePath }
      })
      const first = save(wb.trustedEvent, request)
      const queued = save(wb.trustedEvent, request)
      expect(nativeDialogs.deferUntilIdle(wb.contents)).toBeDefined()
      await expect(first).resolves.toEqual({ ok: false, canceled: true })
      await expect(queued).rejects.toThrow(/window closed/)
      expect(showSaveDialog).toHaveBeenCalledTimes(2)
      expect(existsSync(stalePath)).toBe(false)
    } finally {
      remote.destroy()
      if (previous) Object.defineProperty(dialog, 'showSaveDialog', previous)
      else Reflect.deleteProperty(dialog, 'showSaveDialog')
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('restricts design models to trusted frames, native selection and exact stored paths', async () => {
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))
    const pick = handlers.get('file:pick-design-model')!
    const read = handlers.get('file:read-design-model')!
    const finish = handlers.get('file:finish-design-model-import')!
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'kun-design-model-ipc-'))
    const path = `.kun/design-models/${'a'.repeat(32)}.obj`
    const { dialog } = await import('electron')
    const showOpenDialog = vi.fn(async () => ({ canceled: true, filePaths: [] }))
    const previous = Object.getOwnPropertyDescriptor(dialog, 'showOpenDialog')
    Object.defineProperty(dialog, 'showOpenDialog', { configurable: true, value: showOpenDialog })
    try {
      await expect(pick(wb.untrustedEvent, { workspaceRoot })).rejects.toThrow(/trusted workbench frame/)
      await expect(read(wb.untrustedEvent, { workspaceRoot, path })).rejects.toThrow(/trusted workbench frame/)
      const stage = handlers.get('file:stage-design-model-version')!
      const request = { workspaceRoot, relativePath: '.kun-design/doc/board/v1.html', bytes: new ArrayBuffer(40), title: '', nextVersion: 2 }
      await expect(stage(wb.untrustedEvent, request)).rejects.toThrow(/trusted workbench frame/)
      await expect(stage(remoteInvokeEvent(new RemoteClientSender('remote', vi.fn())), request)).rejects.toThrow(/local window/)
      for (const extra of [{ path }, { sculta: 'part=box(2,3,4)' }, { relativePath: '.kun-design/../board/v1.html' }, { workspaceRoot: 'relative' },
        { bytes: new Uint8Array(40) }, { bytes: new ArrayBuffer(0) }, { nextVersion: 1.2 }, { title: 'a'.repeat(513) }]) {
        await expect(stage(wb.trustedEvent, { ...request, ...extra })).rejects.toThrow(/Invalid payload/)
      }
      await expect(stage(wb.trustedEvent, request)).resolves.toMatchObject({ ok: false })
      const rollback = { importToken: 'a'.repeat(32), committed: false }
      await expect(finish(wb.untrustedEvent, rollback)).rejects.toThrow(/trusted workbench frame/)
      await expect(finish(wb.trustedEvent, { ...rollback, path })).rejects.toThrow(/Invalid payload/)
      await expect(finish(wb.trustedEvent, rollback)).resolves.toBe(false)
      for (const payload of [{}, { workspaceRoot: 'relative' }, { workspaceRoot, path },
        { workspaceRoot, sourcePath: '/tmp/other.obj' }]) {
        await expect(pick(wb.trustedEvent, payload)).rejects.toThrow(/Invalid payload/)
      }
      for (const payload of [{ workspaceRoot }, { workspaceRoot, path: `../${path}` },
        { workspaceRoot, path: `${path} ` }, { workspaceRoot, path, sourcePath: '/tmp/other.obj' }]) {
        await expect(read(wb.trustedEvent, payload)).rejects.toThrow(/Invalid payload/)
      }
      expect(showOpenDialog).not.toHaveBeenCalled()
      await expect(pick(wb.trustedEvent, { workspaceRoot })).resolves.toMatchObject({ ok: false, cancelled: true })
      expect(showOpenDialog).toHaveBeenCalledWith(wb.mainWindow, expect.objectContaining({
        properties: expect.arrayContaining(['openFile'])
      }))
      mkdirSync(join(workspaceRoot, '.kun', 'design-models'), { recursive: true })
      writeFileSync(join(workspaceRoot, path), 'v 1 2 3\n')
      await expect(read(wb.trustedEvent, { workspaceRoot, path })).resolves.toEqual({
        ok: true, bytes: expect.any(ArrayBuffer)
      })
    } finally {
      if (previous) Object.defineProperty(dialog, 'showOpenDialog', previous)
      else Reflect.deleteProperty(dialog, 'showOpenDialog')
      rmSync(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('saves generated files to a user-selected path', async () => {
    const { dialog } = await import('electron')
    const temp = mkdtempSync(join(tmpdir(), 'kun-save-as-'))
    const source = join(temp, 'source.png')
    const target = join(temp, 'downloaded.png')
    writeFileSync(source, 'generated-image')
    ;(dialog as unknown as { showSaveDialog: ReturnType<typeof vi.fn> }).showSaveDialog = vi.fn(async () => ({
      canceled: false,
      filePath: target
    }))

    try {
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))

      const handler = handlers.get('file:save-as')
      await expect(handler?.(wb.trustedEvent, {
        sourcePath: source,
        suggestedName: 'source.png',
        mimeType: 'image/png'
      })).resolves.toEqual({ ok: true, path: target })
      expect(readFileSync(target, 'utf8')).toBe('generated-image')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('keeps external image previews behind a one-file native confirmation', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-external-preview-'))
    const workspaceRoot = join(temp, 'repo')
    const image = join(temp, 'fast-context-light.png')
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jr1sAAAAASUVORK5CYII='
    try {
      mkdirSync(workspaceRoot)
      writeFileSync(image, Buffer.from(png, 'base64'))
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))
      const read = handlers.get('file:read-workspace-image')!
      const confirm = handlers.get('file:confirm-local-image-preview')!
      await expect(read(wb.trustedEvent, { path: image, workspaceRoot })).resolves.toMatchObject({
        ok: false, code: 'outside_workspace'
      })
      await expect(confirm(wb.untrustedEvent, { path: image })).rejects.toThrow(/trusted workbench frame/)
      for (const path of ['../fast-context-light.png', '~/../image.png', '//server/share/image.png', join(temp, 'unsafe.svg')]) {
        await expect(confirm(wb.trustedEvent, { path })).resolves.toMatchObject({ ok: false })
      }
      expect(electronMock.showMessageBox).not.toHaveBeenCalled()

      electronMock.showMessageBox.mockResolvedValueOnce({ response: 0 })
      await expect(confirm(wb.trustedEvent, { path: image })).resolves.toEqual({ ok: false, canceled: true })
      expect(electronMock.showMessageBox).toHaveBeenLastCalledWith(wb.mainWindow, expect.objectContaining({
        detail: realpathSync(image), defaultId: 0, cancelId: 0
      }))
      electronMock.showMessageBox.mockResolvedValueOnce({ response: 1 })
      await expect(confirm(wb.trustedEvent, { path: image })).resolves.toMatchObject({
        ok: true, path: realpathSync(image), dataUrl: `data:image/png;base64,${png}`
      })
      await expect(read(wb.trustedEvent, { path: image, workspaceRoot })).resolves.toMatchObject({
        ok: false, code: 'outside_workspace'
      })

      if (process.platform !== 'win32') {
        const link = join(workspaceRoot, 'alias.png')
        symlinkSync(image, link)
        await expect(read(wb.trustedEvent, { path: 'alias.png', workspaceRoot })).resolves.toMatchObject({
          ok: false, code: 'outside_workspace'
        })
      }
      electronMock.showMessageBox.mockImplementationOnce(async () => {
        renameSync(image, join(temp, 'original.png'))
        writeFileSync(image, 'replacement')
        return { response: 1 }
      })
      await expect(confirm(wb.trustedEvent, { path: image })).resolves.toMatchObject({
        ok: false, message: expect.stringContaining('image changed')
      })
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('returns workspace folder creation times for sidebar ordering', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-creation-times-'))
    const existing = join(temp, 'existing-project')
    mkdirSync(existing)
    const missing = join(temp, 'missing-project')
    try {
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))

      const handler = handlers.get('workspace:creation-times')
      const result = await handler?.(wb.trustedEvent, { workspaceRoots: [existing, missing] }) as Array<{
        path: string
        createdAtMs: number | null
      }>
      expect(result).toHaveLength(2)
      expect(result[0]?.path).toBe(existing)
      expect(result[0]?.createdAtMs).toBeGreaterThan(0)
      expect(result[1]).toEqual({ path: missing, createdAtMs: null })

      await expect(handler?.(wb.trustedEvent, { workspaceRoots: [42] })).rejects.toThrow()
      await expect(handler?.(wb.trustedEvent, { workspaceRoots: [existing], extra: true })).rejects.toThrow()
      await expect(handler?.(wb.untrustedEvent, { workspaceRoots: [existing] })).rejects.toThrow(/trusted workbench frame/)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('opens and reveals only runtime-validated generated artifacts', async () => {
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const mainContents = { id: 1, mainFrame }
    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        artifactId: 'artifact_1234567890',
        absolutePath: '/tmp/workspace/exports/final.mp4',
        displayName: 'final.mp4',
        mimeType: 'video/mp4'
      })
    }))
    registerAppIpcHandlers(registerOptions({
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: mainContents
      }) as never,
      runtimeRequest
    }))
    const handler = handlers.get('extension:artifact:open')!
    const payload = {
      artifactId: 'artifact_1234567890',
      ownerExtensionId: 'kun.video-editor',
      ownerExtensionVersion: '1.1.0',
      workspaceId: 'a'.repeat(64),
      workspaceRoot: '/tmp/workspace',
      action: 'open'
    }
    await expect(handler({ sender: mainContents, senderFrame: mainFrame }, payload))
      .resolves.toEqual({ ok: true })
    expect(runtimeRequest).toHaveBeenCalledWith(
      '/v1/extensions/media/artifacts/resolve',
      'POST',
      JSON.stringify({
        artifactId: payload.artifactId,
        ownerExtensionId: payload.ownerExtensionId,
        ownerExtensionVersion: payload.ownerExtensionVersion,
        workspaceId: payload.workspaceId,
        workspaceRoot: payload.workspaceRoot
      })
    )
    expect(electronMock.openPath).toHaveBeenCalledWith('/tmp/workspace/exports/final.mp4')

    await expect(handler(
      { sender: mainContents, senderFrame: mainFrame },
      { ...payload, action: 'reveal' }
    )).resolves.toEqual({ ok: true })
    expect(electronMock.showItemInFolder).toHaveBeenCalledWith('/tmp/workspace/exports/final.mp4')
    await expect(handler(
      { sender: { id: 99 }, senderFrame: { processId: 99, routingId: 99, url: 'http://127.0.0.1:5173/index.html' } },
      payload
    )).rejects.toThrow(/trusted workbench frame/)
  })

  it('keeps the encoding hint across checked writes through the workspace IPC handlers', async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'kun-encoded-write-'))
    const path = join(workspaceRoot, 'chapter.md')
    const file = { workspaceRoot, path }
    try {
      writeFileSync(path, Buffer.from('d6d0cec4', 'hex'))
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({ getMainWindow: wb.getMainWindow }))
      const read = handlers.get('file:read-workspace')!
      const write = handlers.get('file:write-workspace')!
      await expect(read(wb.trustedEvent, file)).resolves.toMatchObject({ ok: true, content: '中文', encoding: 'gb18030' })
      const check = { ...file, expectedEncoding: 'gb18030' }
      await expect(write(wb.trustedEvent, { ...check, expectedContent: '中文', content: 'abc' })).resolves.toMatchObject({ ok: true })
      await expect(write(wb.trustedEvent, { ...check, expectedContent: 'abc', content: '中文' })).resolves.toMatchObject({ ok: true })
      expect(readFileSync(path).toString('hex')).toBe('d6d0cec4')
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('watches short BOM-less saves with the same decoder as reopen and respects conversion', async () => {
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'kun-encoding-watch-'))
    const path = join(workspaceRoot, 'short.md')
    const file = { workspaceRoot, path }
    const wb = trustedWorkbenchFixture()
    const sender = Object.assign(new EventEmitter(), wb.contents)
    const event = { sender, senderFrame: wb.mainFrame }
    try {
      writeFileSync(path, Buffer.from('Hi', 'utf16le'))
      registerAppIpcHandlers(registerOptions({ getMainWindow: () => ({ ...wb.mainWindow, webContents: sender }) as never }))
      const watch = await handlers.get('file:watch-workspace')!(event, { ...file, preferredEncoding: 'utf-16le' })
      expect(watch).toMatchObject({ ok: true, content: 'Hi', encoding: 'utf-16le' })
      for (const [expectedContent, content, convertToUtf8] of [['Hi', '中文', false], ['中文', 'Hi', true]] as const) {
        const write = { ...file, expectedContent, expectedEncoding: 'utf-16le', content, convertToUtf8 }
        await expect(handlers.get('file:write-workspace')!(event, write)).resolves.toMatchObject({ ok: true })
        const expected = { ok: true, content, encoding: convertToUtf8 ? 'utf-8' : 'utf-16le' }
        await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
          'file:workspace-changed', expect.objectContaining(expected)
        ), { timeout: 5_000 })
        await expect(handlers.get('file:read-workspace')!(event, file)).resolves.toMatchObject(expected)
      }
    } finally {
      sender.emit('destroyed')
      rmSync(workspaceRoot, { recursive: true, force: true })
    }
  }, 12_000)

  it('keeps workspace watches alive across atomic replacements and releases the sender listener', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-watch-atomic-'))
    const target = join(temp, 'motion.svg')
    writeFileSync(target, '<svg id="one"/>')
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const sender = Object.assign(new EventEmitter(), {
      id: 73,
      mainFrame,
      send: vi.fn(),
      isDestroyed: () => false
    })
    const trustedEvent = { sender, senderFrame: mainFrame }
    const mainWindow = { isDestroyed: () => false, webContents: sender }

    try {
      registerAppIpcHandlers(registerOptions({ getMainWindow: () => mainWindow as never }))
      const watchHandler = handlers.get('file:watch-workspace')
      const unwatchHandler = handlers.get('file:unwatch-workspace')
      const result = await watchHandler?.(trustedEvent, { path: 'motion.svg', workspaceRoot: temp }) as {
        ok: boolean
        watchId?: string
      }
      expect(result).toMatchObject({ ok: true, encoding: 'utf-8' })
      expect(result.watchId).toBeTruthy()
      expect(sender.listenerCount('destroyed')).toBe(1)
      writeFileSync(join(temp, 'other.svg'), '<svg/>')
      const secondResult = await watchHandler?.(trustedEvent, { path: 'other.svg', workspaceRoot: temp }) as {
        ok: boolean
        watchId?: string
      }
      expect(secondResult.ok).toBe(true)
      expect(sender.listenerCount('destroyed')).toBe(1)

      const replace = (source: string, content: string): void => {
        const staged = join(temp, source)
        writeFileSync(staged, content)
        renameSync(staged, target)
      }
      replace('.motion-first.tmp', '<svg id="two"/>')
      await vi.waitFor(() => {
        expect(sender.send).toHaveBeenCalledWith(
          'file:workspace-changed',
          expect.objectContaining({ ok: true, content: '<svg id="two"/>', encoding: 'utf-8' })
        )
      }, { timeout: 5_000 })

      replace('.motion-second.tmp', '<svg id="three"/>')
      await vi.waitFor(() => {
        expect(sender.send).toHaveBeenCalledWith(
          'file:workspace-changed',
          expect.objectContaining({ ok: true, content: '<svg id="three"/>' })
        )
      }, { timeout: 5_000 })

      await expect(unwatchHandler?.(trustedEvent, result.watchId)).resolves.toBe(true)
      expect(sender.listenerCount('destroyed')).toBe(1)
      await expect(unwatchHandler?.(trustedEvent, secondResult.watchId)).resolves.toBe(true)
      expect(sender.listenerCount('destroyed')).toBe(0)
    } finally {
      sender.emit('destroyed')
      rmSync(temp, { recursive: true, force: true })
    }
  }, 12_000)

  it('watches binary files in signal mode without sending their contents', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-watch-signal-'))
    const target = join(temp, 'report.docx')
    writeFileSync(target, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]))
    const resolvedTarget = realpathSync.native(target)
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const sender = Object.assign(new EventEmitter(), {
      id: 74,
      mainFrame,
      send: vi.fn(),
      isDestroyed: () => false
    })
    const trustedEvent = { sender, senderFrame: mainFrame }
    const mainWindow = { isDestroyed: () => false, webContents: sender }

    try {
      registerAppIpcHandlers(registerOptions({ getMainWindow: () => mainWindow as never }))
      const watchHandler = handlers.get('file:watch-workspace')
      const unwatchHandler = handlers.get('file:unwatch-workspace')
      const result = await watchHandler?.(trustedEvent, {
        path: 'report.docx',
        workspaceRoot: temp,
        mode: 'signal'
      }) as {
        ok: boolean
        watchId?: string
        mode?: string
        path?: string
        size?: number
        mtimeMs?: number
        content?: string
      }

      expect(result).toMatchObject({
        ok: true,
        mode: 'signal',
        path: resolvedTarget,
        size: 6,
        content: ''
      })
      expect(result.mtimeMs).toEqual(expect.any(Number))
      expect(result.watchId).toBeTruthy()

      const staged = join(temp, '.report.tmp')
      writeFileSync(staged, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0xff, 0x7f]))
      renameSync(staged, target)
      await vi.waitFor(() => {
        expect(sender.send).toHaveBeenCalledWith(
          'file:workspace-changed',
          expect.objectContaining({
            ok: true,
            mode: 'signal',
            path: resolvedTarget,
            size: 7,
            content: '',
            truncated: false
          })
        )
      }, { timeout: 5_000 })
      const event = (sender.send as ReturnType<typeof vi.fn>).mock.calls.find((call) =>
        call[0] === 'file:workspace-changed' && (call[1] as { mode?: string }).mode === 'signal'
      )?.[1] as { mtimeMs?: number } | undefined
      expect(event?.mtimeMs).toEqual(expect.any(Number))

      await expect(unwatchHandler?.(trustedEvent, result.watchId)).resolves.toBe(true)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('reads Office previews through the trusted, workspace-bounded IPC route', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-office-preview-'))
    const target = join(temp, 'report.docx')
    writeFileSync(target, 'office-preview-source')
    const resolvedTarget = realpathSync.native(target)
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const sender = Object.assign(new EventEmitter(), {
      id: 76,
      mainFrame,
      isDestroyed: () => false
    })
    const preview = {
      ok: true as const,
      path: resolvedTarget,
      name: 'report.docx',
      sourceFormat: 'docx' as const,
      renderFormat: 'docx' as const,
      viewer: 'word' as const,
      size: 21,
      mtimeMs: 1,
      sourceSha256: 'b'.repeat(64),
      data: new Uint8Array([1, 2, 3])
    }

    try {
      officeDocumentServiceMocks.readWorkspaceOfficePreview.mockResolvedValue(preview)
      registerAppIpcHandlers(registerOptions({
        getMainWindow: () => ({
          isDestroyed: () => false,
          webContents: sender
        }) as never
      }))
      const handler = handlers.get('file:read-workspace-office-preview')!
      const payload = {
        path: 'report.docx',
        workspaceRoot: temp,
        expectedSha256: 'a'.repeat(64)
      }

      await expect(handler({ sender, senderFrame: mainFrame }, payload)).resolves.toEqual(preview)
      expect(officeDocumentServiceMocks.readWorkspaceOfficePreview).toHaveBeenCalledWith(
        {
          path: resolvedTarget,
          expectedSha256: payload.expectedSha256
        },
        expect.not.objectContaining({ binaryPath: expect.anything() })
      )
      expect(officeCliResourceMocks.resolveOfficeCliBinary).not.toHaveBeenCalled()
      const dependencies = officeDocumentServiceMocks.readWorkspaceOfficePreview.mock.calls[0]?.[1] as {
        signal?: AbortSignal
      }
      expect(typeof dependencies.signal?.addEventListener).toBe('function')

      await expect(handler({ sender, senderFrame: mainFrame }, {
        ...payload,
        path: '../outside.docx'
      })).resolves.toMatchObject({ ok: false })
      await expect(handler({ sender, senderFrame: mainFrame }, {
        ...payload,
        expectedSha256: 'not-a-sha'
      })).rejects.toThrow(/expectedSha256/)
      expect(officeDocumentServiceMocks.readWorkspaceOfficePreview).toHaveBeenCalledTimes(1)

      await expect(handler({
        sender: { id: 99 },
        senderFrame: { processId: 99, routingId: 99, url: 'http://127.0.0.1:5173/index.html' }
      }, payload)).rejects.toThrow(/trusted workbench frame/)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('reads bounded Office semantics through the same workspace and SHA gate', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-office-semantic-'))
    const target = join(temp, 'report.docx')
    writeFileSync(target, 'office-semantic-source')
    const resolvedTarget = realpathSync.native(target)
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const sender = Object.assign(new EventEmitter(), {
      id: 77,
      mainFrame,
      isDestroyed: () => false
    })
    const semantic = {
      ok: true as const,
      path: resolvedTarget,
      name: 'report.docx',
      sourceFormat: 'docx' as const,
      sourceSha256: 'c'.repeat(64),
      text: 'semantic text',
      truncated: false
    }

    try {
      officeCliResourceMocks.resolveOfficeCliBinary.mockReturnValue('/tmp/officecli')
      officeDocumentServiceMocks.readWorkspaceOfficeSemantic.mockResolvedValue(semantic)
      registerAppIpcHandlers(registerOptions({
        getMainWindow: () => ({
          isDestroyed: () => false,
          webContents: sender
        }) as never
      }))
      const handler = handlers.get('file:read-workspace-office-semantic')!
      const payload = {
        path: 'report.docx',
        workspaceRoot: temp,
        expectedSha256: 'a'.repeat(64)
      }

      await expect(handler({ sender, senderFrame: mainFrame }, payload)).resolves.toEqual(semantic)
      expect(officeDocumentServiceMocks.readWorkspaceOfficeSemantic).toHaveBeenCalledWith(
        { path: resolvedTarget, expectedSha256: payload.expectedSha256 },
        expect.objectContaining({ binaryPath: '/tmp/officecli', signal: expect.any(AbortSignal) })
      )
      await expect(handler({ sender, senderFrame: mainFrame }, {
        ...payload,
        path: '../outside.docx'
      })).resolves.toMatchObject({ ok: false })
      expect(officeDocumentServiceMocks.readWorkspaceOfficeSemantic).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('saves and converts spreadsheets through trusted workspace-scoped IPC', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'kun-spreadsheet-ipc-'))
    const xlsxPath = join(temp, 'book.xlsx')
    const xlsPath = join(temp, 'legacy.xls')
    writeFileSync(xlsxPath, 'xlsx-source')
    writeFileSync(xlsPath, 'xls-source')
    const mainFrame = { processId: 10, routingId: 20, url: 'http://127.0.0.1:5173/index.html' }
    const sender = Object.assign(new EventEmitter(), {
      id: 78,
      mainFrame,
      isDestroyed: () => false
    })
    const expectedSha256 = 'a'.repeat(64)

    try {
      officeCliResourceMocks.resolveOfficeCliBinary.mockReturnValue('/tmp/officecli')
      spreadsheetServiceMocks.saveWorkspaceSpreadsheet.mockResolvedValue({
        ok: true,
        path: realpathSync.native(xlsxPath),
        sourceSha256: 'b'.repeat(64),
        size: 12,
        mtimeMs: 2,
        appliedMutations: 1
      })
      spreadsheetServiceMocks.convertWorkspaceSpreadsheet.mockResolvedValue({
        ok: true,
        path: join(temp, 'legacy.xlsx'),
        name: 'legacy.xlsx',
        sourceSha256: 'c'.repeat(64),
        size: 14,
        mtimeMs: 3
      })
      registerAppIpcHandlers(registerOptions({
        getMainWindow: () => ({
          isDestroyed: () => false,
          webContents: sender
        }) as never
      }))

      const saveHandler = handlers.get('file:save-workspace-spreadsheet')!
      const savePayload = {
        path: 'book.xlsx',
        workspaceRoot: temp,
        expectedSha256,
        mutations: [{ kind: 'cell', sheetName: 'Data', address: 'A1', value: 42 }]
      }
      await expect(saveHandler({ sender, senderFrame: mainFrame }, savePayload)).resolves.toMatchObject({ ok: true })
      expect(spreadsheetServiceMocks.saveWorkspaceSpreadsheet).toHaveBeenCalledWith({
        path: realpathSync.native(xlsxPath),
        expectedSha256,
        mutations: savePayload.mutations
      }, expect.objectContaining({ binaryPath: '/tmp/officecli', signal: expect.any(AbortSignal) }))

      const convertHandler = handlers.get('file:convert-workspace-spreadsheet')!
      await expect(convertHandler({ sender, senderFrame: mainFrame }, {
        path: 'legacy.xls', workspaceRoot: temp, expectedSha256
      })).resolves.toMatchObject({ ok: true, name: 'legacy.xlsx' })
      expect(spreadsheetServiceMocks.convertWorkspaceSpreadsheet).toHaveBeenCalledWith({
        path: realpathSync.native(xlsPath), expectedSha256
      }, expect.objectContaining({ signal: expect.any(AbortSignal) }))

      await expect(saveHandler({ sender, senderFrame: mainFrame }, {
        ...savePayload, path: '../outside.xlsx'
      })).resolves.toMatchObject({ ok: false, code: 'invalid_request' })
      await expect(saveHandler({
        sender: { id: 99 },
        senderFrame: { processId: 99, routingId: 99, url: 'http://127.0.0.1:5173/index.html' }
      }, savePayload)).rejects.toThrow(/trusted workbench frame/)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('accepts the full settings snapshot emitted by SettingsView auto-apply', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()

    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    const payload = { ...settings(), locale: 'zh' as const }
    const handler = handlers.get('settings:set')
    await expect(handler?.(wb.trustedEvent, payload)).resolves.toEqual(settings())
    const { projectConfig: _projectConfig, ...safeKun } = payload.agents.kun
    void _projectConfig
    expect(applySettingsPatch).toHaveBeenCalledWith({
      ...payload,
      agents: { kun: safeKun }
    })
  })

  it('accepts ordinary full settings saves with existing project defaults', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))
    const projectDefaults = {
      '/repo/source': {
        route: { harnessId: 'codex', model: 'gpt-5', credentialMode: 'native-login' as const },
        collaborationEnabled: false, isolation: 'worktree' as const,
        limits: { softWorkers: 2, hardWorkers: 4 }
      }
    }
    const current = settings()
    const payload = { ...current, locale: 'zh' as const,
      agents: { ...current.agents, kun: { ...current.agents.kun,
        ade: { ...current.agents.kun.ade, projectDefaults }
      } }
    }
    await expect(handlers.get('settings:set')?.(wb.trustedEvent, payload)).resolves.toEqual(settings())
    expect(applySettingsPatch).toHaveBeenCalledWith(expect.objectContaining({
      locale: 'zh', agents: { kun: expect.objectContaining({
        ade: expect.objectContaining({ projectDefaults })
      }) }
    }))
  })

  it('rejects secrets, program paths, and unknown project-default fields before settings persistence', async () => {
    const applySettingsPatch = vi.fn(async () => settings())
    const wb = trustedWorkbenchFixture()
    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))
    const handler = handlers.get('settings:set')!
    for (const entry of [
      { apiKey: 'secret' }, { binaryPath: '/private/agent' }, { unexpected: true },
      { route: { harnessId: 'kun', model: 'model', providerId: 'provider', apiKey: 'secret' } }
    ]) {
      await expect(handler(wb.trustedEvent, { agents: { kun: { ade: { projectDefaults: { '/repo': entry } } } } }))
        .rejects.toThrow(/Invalid payload for settings:set/)
    }
    expect(applySettingsPatch).not.toHaveBeenCalled()
  })

  it('passes schedule settings patches through to applySettingsPatch', async () => {
    const applySettingsPatch = vi.fn(async (partial: AppSettingsPatch) => ({
      ...settings(),
      schedule: mergeScheduleSettings(settings().schedule, partial.schedule)
    }))
    const wb = trustedWorkbenchFixture()

    registerAppIpcHandlers(registerOptions({ applySettingsPatch, getMainWindow: wb.getMainWindow }))

    const payload = {
      schedule: {
        enabled: true,
        keepAwake: true,
        tasks: [{
          id: 'task-1',
          title: 'Daily',
          enabled: true,
          prompt: 'Run',
          schedule: { kind: 'manual' as const }
        }]
      }
    }
    const handler = handlers.get('settings:set')
    await expect(handler?.(wb.trustedEvent, payload)).resolves.toMatchObject({
      schedule: {
        enabled: true,
        keepAwake: true,
        tasks: [{ id: 'task-1', prompt: 'Run' }]
      }
    })
    expect(applySettingsPatch).toHaveBeenCalledWith(payload)
  })

  it('writes MCP config JSON and notifies the runtime apply hook', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-gui-ipc-'))
    const configPath = join(tempRoot, 'mcp.json')
    const onKunMcpConfigWritten = vi.fn(async () => undefined)
    const content = `${JSON.stringify({
      servers: {
        filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/project']
        }
      }
    }, null, 2)}\n`

    try {
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({
        getMainWindow: wb.getMainWindow,
        resolveKunConfigPath: () => configPath,
        onKunMcpConfigWritten
      }))

      await expect(handlers.get('kun:config:write')?.(wb.trustedEvent, content, '')).resolves.toEqual({
        ok: true,
        path: configPath
      })
      expect(readFileSync(configPath, 'utf8')).toBe(content)
      expect(onKunMcpConfigWritten).toHaveBeenCalledWith(configPath, content)
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  it('rejects invalid MCP config JSON before writing or applying it', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-gui-ipc-'))
    const configPath = join(tempRoot, 'mcp.json')
    const onKunMcpConfigWritten = vi.fn(async () => undefined)

    try {
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({
        getMainWindow: wb.getMainWindow,
        resolveKunConfigPath: () => configPath,
        onKunMcpConfigWritten
      }))

      await expect(handlers.get('kun:config:write')?.(wb.trustedEvent, '{')).rejects.toThrow(
        /MCP config must be JSON/
      )
      await expect(handlers.get('kun:config:write')?.(wb.trustedEvent, '[]')).rejects.toThrow(
        /MCP config must be a JSON object/
      )
      expect(existsSync(configPath)).toBe(false)
      expect(onKunMcpConfigWritten).not.toHaveBeenCalled()
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  it('requires the loaded base and refuses to overwrite a changed MCP file', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-gui-ipc-'))
    const configPath = join(tempRoot, 'mcp.json')
    const onKunMcpConfigWritten = vi.fn(async () => undefined)
    const loaded = '{"servers":{}}\n'
    const disabled = '{"servers":{"app":{"enabled":false}}}\n'
    const stale = '{"servers":{"app":{"enabled":true}}}\n'

    try {
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({
        getMainWindow: wb.getMainWindow,
        resolveKunConfigPath: () => configPath,
        onKunMcpConfigWritten
      }))

      // No base is a programming error, not an implicit full overwrite.
      await expect(handlers.get('kun:config:write')?.(wb.trustedEvent, stale)).rejects.toThrow(/base content/)
      expect(existsSync(configPath)).toBe(false)

      // The Runtime disabled the server after the panel loaded `loaded`.
      writeFileSync(configPath, disabled, 'utf8')
      await expect(handlers.get('kun:config:write')?.(wb.trustedEvent, stale, loaded))
        .rejects.toThrow(/changed on disk/)
      expect(readFileSync(configPath, 'utf8')).toBe(disabled)
      expect(onKunMcpConfigWritten).not.toHaveBeenCalled()

      await expect(handlers.get('kun:config:write')?.(wb.trustedEvent, stale, disabled)).resolves.toEqual({
        ok: true,
        path: configPath
      })
      expect(readFileSync(configPath, 'utf8')).toBe(stale)
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  it('installs the curated ego-browser skill package and refreshes the live runtime', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'deepseek-gui-curated-'))
    const existingSkillsRoot = join(tempRoot, 'existing-skills')
    const newSkillsRoot = join(tempRoot, 'new-skills')
    mkdirSync(existingSkillsRoot, { recursive: true })
    const runtimeRequest = vi.fn(async () => ({ ok: true, status: 200, body: '{}' }))
    const applySettingsPatch = vi.fn(async () => settings())

    try {
      const wb = trustedWorkbenchFixture()
      registerAppIpcHandlers(registerOptions({
        getMainWindow: wb.getMainWindow,
        runtimeRequest,
        applySettingsPatch
      }))

      await expect(handlers.get('skill:install-curated')?.(wb.trustedEvent, {
        rootPath: existingSkillsRoot,
        skillId: 'ego-browser'
      })).resolves.toEqual({
        ok: true,
        path: join(existingSkillsRoot, 'ego-browser', 'SKILL.md')
      })
      expect(existsSync(join(existingSkillsRoot, 'ego-browser', 'skill.json'))).toBe(true)
      expect(existsSync(join(existingSkillsRoot, 'ego-browser', 'references', 'install.md'))).toBe(true)
      expect(existsSync(join(existingSkillsRoot, 'ego-browser', 'scripts', 'install.sh'))).toBe(true)
      expect(runtimeRequest).toHaveBeenCalledWith('/v1/skills/refresh', 'POST')
      expect(applySettingsPatch).not.toHaveBeenCalled()

      await expect(handlers.get('skill:install-curated')?.(wb.trustedEvent, {
        rootPath: newSkillsRoot,
        skillId: 'ego-browser'
      })).resolves.toEqual({
        ok: true,
        path: join(newSkillsRoot, 'ego-browser', 'SKILL.md')
      })
      expect(applySettingsPatch).toHaveBeenCalledWith({})
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

})
