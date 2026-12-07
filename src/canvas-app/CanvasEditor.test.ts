// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { restoreElements } from '@excalidraw/excalidraw'
import type { App } from '@modelcontextprotocol/ext-apps'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CanvasEditor, type ToolResult } from './CanvasEditor'
import type { StoredBoard } from './canvas-scene'

type Element = { id: string; type: 'rectangle'; version: number }
type ToolResponse = Awaited<ReturnType<App['callServerTool']>>
type ToolRequest = Parameters<App['callServerTool']>[0]

let elements: Element[]
let onChange: (elements: Element[], state: Record<string, never>) => void
const editor = {
  updateScene: vi.fn((scene: { elements: Element[] }) => { elements = scene.elements }),
  getSceneElements: () => elements,
  getSceneElementsIncludingDeleted: () => elements,
  getAppState: () => ({}),
  getFiles: () => ({}),
  scrollToContent: vi.fn()
}

vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: (props: { excalidrawAPI: (api: typeof editor) => void; onChange: typeof onChange }) => {
    useEffect(() => {
      onChange = props.onChange
      props.excalidrawAPI(editor)
    }, [props.excalidrawAPI, props.onChange])
    return null
  },
  convertToExcalidrawElements: (input: unknown) => input,
  restoreElements: vi.fn((input: unknown) => input)
}))

const box: Element = { id: 'box', type: 'rectangle', version: 1 }

function board(overrides: Partial<StoredBoard> = {}): StoredBoard {
  return { boardId: 'first', title: 'First board', revision: 1, elements: [box], ...overrides }
}

function result(structuredContent: Record<string, unknown>): ToolResponse {
  return { content: [], structuredContent }
}

function pendingResponse(): { promise: Promise<ToolResponse>; resolve: (value: ToolResponse) => void } {
  let resolve!: (value: ToolResponse) => void
  const promise = new Promise<ToolResponse>((done) => { resolve = done })
  return { promise, resolve }
}

describe('CanvasEditor loading and saving', () => {
  let host: HTMLDivElement
  let root: Root
  let receive: (result: ToolResult) => void
  const callServerTool = vi.fn<(request: ToolRequest) => Promise<ToolResponse>>()
  const sendLog = vi.fn(async () => undefined)

  function open(boardId = 'first', revision = 1): Promise<void> {
    return act(async () => receive({ structuredContent: { boardId, revision } }))
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    callServerTool.mockReset()
    elements = []
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const app = {
      callServerTool,
      sendLog,
      getHostContext: () => ({ locale: 'en' }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    } as unknown as App
    await act(async () => root.render(createElement(CanvasEditor, {
      app,
      subscribeToolResult: (listener) => {
        receive = listener
        return vi.fn()
      }
    })))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows a load error when scene conversion fails and accepts the next open', async () => {
    callServerTool.mockResolvedValue(result({ board: board() }))
    vi.mocked(restoreElements).mockImplementationOnce(() => { throw new Error('Invalid scene') })
    await open()
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Could not load canvas')
    expect(host.querySelector('button')?.disabled).toBe(true)
    expect(sendLog).toHaveBeenCalledWith({ level: 'error', data: 'Invalid scene' })
    expect(editor.updateScene).not.toHaveBeenCalled()

    await open()
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Saved')
    expect(host.querySelector('button')?.disabled).toBe(false)
    expect(elements).toEqual([box])
  })

  it('ignores an older load response after a different board has opened', async () => {
    const first = pendingResponse()
    const second = board({ boardId: 'second', title: 'Second board', elements: [{ ...box, id: 'second-box' }] })
    callServerTool.mockReturnValueOnce(first.promise).mockResolvedValueOnce(result({ board: second }))

    await open()
    await open('second')
    await act(async () => first.resolve(result({ board: board() })))

    expect(host.querySelector('.kun-canvas-title')?.textContent).toBe(second.title)
    expect(elements).toEqual(second.elements)
    expect(editor.updateScene).toHaveBeenCalledTimes(1)
  })

  it('saves edits made during a slow normalization commit using the acknowledged revision', async () => {
    const firstSave = pendingResponse()
    callServerTool.mockResolvedValueOnce(result({ board: board({ pending: true }) }))
      .mockReturnValueOnce(firstSave.promise)
      .mockResolvedValueOnce(result({ revision: 3 }))
    await open()
    expect(callServerTool).toHaveBeenNthCalledWith(2, {
      name: 'canvas_commit', arguments: expect.objectContaining({ expectedRevision: 1, elements: [box] })
    })

    const edited = { ...box, version: 2 }
    await act(async () => {
      elements = [edited]
      onChange(elements, {})
      vi.advanceTimersByTime(1_000)
    })
    expect(callServerTool).toHaveBeenCalledTimes(2)
    await act(async () => firstSave.resolve(result({ revision: 2 })))
    await act(async () => vi.advanceTimersByTime(800))

    expect(callServerTool).toHaveBeenNthCalledWith(3, {
      name: 'canvas_commit', arguments: expect.objectContaining({ expectedRevision: 2, elements: [edited] })
    })
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Saved')
  })

  it('keeps local edits when an open arrives for the revision being saved', async () => {
    const firstSave = pendingResponse()
    callServerTool.mockResolvedValueOnce(result({ board: board({ pending: true }) }))
      .mockReturnValueOnce(firstSave.promise)
      .mockResolvedValueOnce(result({ revision: 3 }))
    await open()
    const edited = { ...box, version: 2 }
    await act(async () => {
      elements = [edited]
      onChange(elements, {})
    })
    await open('first', 2)
    await act(async () => firstSave.resolve(result({ revision: 2 })))
    await act(async () => vi.advanceTimersByTime(800))

    expect(editor.updateScene).toHaveBeenCalledTimes(1)
    expect(callServerTool).toHaveBeenNthCalledWith(3, {
      name: 'canvas_commit', arguments: expect.objectContaining({ expectedRevision: 2, elements: [edited] })
    })
  })

  it('keeps a draft on screen if saving it before a board switch fails', async () => {
    callServerTool.mockResolvedValueOnce(result({ board: board() })).mockRejectedValueOnce(new Error('Offline'))
    await open()
    const edited = { ...box, version: 2 }
    await act(async () => {
      elements = [edited]
      onChange(elements, {})
    })
    await open('second')

    expect(host.querySelector('[role="status"]')?.textContent).toBe('Could not save')
    expect(host.querySelector('.kun-canvas-title')?.textContent).toBe('First board')
    expect(elements).toEqual([edited])
    expect(callServerTool).toHaveBeenCalledTimes(2)
  })

  it('fits the first nonempty revision of a board that was opened empty', async () => {
    callServerTool.mockResolvedValueOnce(result({ board: board({ elements: [] }) }))
      .mockResolvedValueOnce(result({ board: board({ revision: 2 }) }))
      .mockResolvedValueOnce(result({ board: board({ revision: 3 }) }))

    await open()
    expect(editor.scrollToContent).not.toHaveBeenCalled()
    await open('first', 2)
    expect(editor.scrollToContent).toHaveBeenCalledWith(undefined, { fitToContent: true, animate: false })
    await open('first', 3)
    expect(editor.scrollToContent).toHaveBeenCalledTimes(1)
  })
})
