/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { cmMarkdownExt } from './outliner-test-helpers'
import { createNoteAttachmentEditor, insertAttachmentsAtCursor } from './attachment-editor'
import { clipboardFilesToImport, NoteAttachmentLightbox, type NoteAttachmentSession } from './attachments'
import { ownDescription } from './focus-view'
import { parseTasks } from './tasks'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeView(doc: string, cursorOffset = doc.length): EditorView {
  const host = document.createElement('div')
  return new EditorView({
    parent: host,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursorOffset),
      extensions: cmMarkdownExt()
    })
  })
}

describe('daily notes inline attachment insertion, clipboard filtering and task description', () => {
  const att1 = '11111111-1111-4111-8111-111111111111'
  const att2 = '22222222-2222-4222-8222-222222222222'

  it('inserts pasted attachment at cursor with task.indent + 2 alignment inside a task block', () => {
    const md = [
      '- [ ] hub ui优化',
      '  1. 双击标签可以立正',
      '  2. 会话首页提示做工单，师师提供图',
      '  3. '
    ].join('\n')
    const anchor = md.indexOf('师师提供图') + '师师提供图'.length
    const view = makeView(md, anchor)
    try {
      expect(insertAttachmentsAtCursor(view, [att1])).toBe(true)
      const next = view.state.doc.toString()
      expect(next).toBe(
        [
          '- [ ] hub ui优化',
          '  1. 双击标签可以立正',
          '  2. 会话首页提示做工单，师师提供图',
          `  <!--kun:attachment=${att1}-->`,
          '  3. '
        ].join('\n')
      )
      const tasks = parseTasks(next)
      expect(tasks[0]?.attachmentIds).toEqual([att1])
    } finally {
      view.destroy()
    }
  })

  it('replaces an empty line directly below a task block without leaving a blank gap', () => {
    const md = '- [ ] hub ui优化\n  1. 备注\n  '
    const view = makeView(md, md.length)
    try {
      expect(insertAttachmentsAtCursor(view, [att1, att2])).toBe(true)
      const next = view.state.doc.toString()
      expect(next).toBe(
        `- [ ] hub ui优化\n  1. 备注\n  <!--kun:attachment=${att1}-->\n  <!--kun:attachment=${att2}-->`
      )
      expect(parseTasks(next)[0]?.attachmentIds).toEqual([att1, att2])
    } finally {
      view.destroy()
    }
  })

  it('inserts at indent 0 in free prose outside tasks', () => {
    const md = '随手记一段'
    const view = makeView(md, md.length)
    try {
      expect(insertAttachmentsAtCursor(view, [att1])).toBe(true)
      expect(view.state.doc.toString()).toBe(`随手记一段\n<!--kun:attachment=${att1}-->`)
    } finally {
      view.destroy()
    }
  })

  it('filters clipboard pastes: accepts screenshots and Finder files, but skips rich text with incidental bitmap', () => {
    const png = new File(['png'], 'image.png', { type: 'image/png' })
    const finderPng = new File(['png'], 'mockup.png', { type: 'image/png' })

    // Pure screenshot (empty text/plain) -> import.
    expect(
      clipboardFilesToImport({
        files: [png] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
        getData: () => ''
      })
    ).toEqual([png])

    // Finder Cmd+C puts filename in text/plain -> import.
    expect(
      clipboardFilesToImport({
        files: [finderPng] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
        getData: type => (type === 'text/plain' ? 'mockup.png' : '')
      })
    ).toEqual([finderPng])

    // Excel / rich text copy puts real text in text/plain + incidental bitmap -> do NOT intercept.
    expect(
      clipboardFilesToImport({
        files: [png] as unknown as FileList,
        items: [] as unknown as DataTransferItemList,
        getData: type => (type === 'text/plain' ? '列1\t列2\n数值1\t数值2' : '')
      })
    ).toEqual([])
  })

  it('strips attachment comment lines from FocusTaskView ownDescription', () => {
    const md = [
      '- [ ] hub ui优化',
      '  1. 双击标签可以立正',
      `  <!--kun:attachment=${att1}-->`,
      '  2. 会话首页提示做工单',
      '  - [ ] 子任务'
    ].join('\n')
    const tasks = parseTasks(md)
    const parent = tasks[0]!
    const children = tasks.filter(t => t.parentLine === parent.line)
    expect(ownDescription(md, parent, children)).toBe('1. 双击标签可以立正\n2. 会话首页提示做工单')
  })

  it('renders inline image cards in CodeMirror, opens Lightbox preview, and removes attachment lines cleanly', async () => {
    const previewUrl = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    const fullUrl = 'data:image/png;base64,iVBORw0KGgo='
    const openPreview = vi.fn()
    const saveAs = vi.fn(async () => true)
    const session: NoteAttachmentSession = {
      scope: 'user:1:account',
      cloudSynced: true,
      copy: {
        heading: '附件', add: '添加图片/附件', local: '仅本机保存', cloud: '已启用云端同步',
        working: '正在导入附件…', failed: '失败', fileLimit: '超限', taskLimit: '最多20个',
        loading: '正在加载附件…', missing: '附件暂不可用', retry: '重试',
        preview: '查看大图', close: '关闭', save: '另存为', saveFailed: '另存失败', remove: '移除附件'
      },
      peek: id => (id === att1 ? { name: '工单图.png', preview: previewUrl } : undefined),
      read: async () => ({ name: '工单图.png', preview: previewUrl }),
      readFull: async () => ({ name: '工单图.png', mimeType: 'image/png', dataUrl: fullUrl }),
      saveAs,
      openPreview,
      add: async () => {}
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const doc = `- [ ] hub ui优化\n  <!--kun:attachment=${att1}-->\n  2. 后续备注`
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [...cmMarkdownExt(), createNoteAttachmentEditor({ current: session })]
      })
    })
    try {
      const img = host.querySelector<HTMLImageElement>('.note-inline-attachment-thumb img')
      expect(img?.getAttribute('src')).toBe(previewUrl)
      host.querySelector<HTMLButtonElement>('.note-inline-attachment-thumb')?.click()
      expect(openPreview).toHaveBeenCalledWith(att1)

      const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="移除附件"]')
      expect(removeBtn).not.toBeNull()
      removeBtn?.click()
      expect(view.state.doc.toString()).toBe('- [ ] hub ui优化\n  2. 后续备注')
    } finally {
      view.destroy()
      host.remove()
    }

    // Lightbox renders full-resolution image and closes on Escape.
    const modalHost = document.createElement('div')
    document.body.appendChild(modalHost)
    const onClose = vi.fn()
    const root = createRoot(modalHost)
    try {
      await act(async () => {
        root.render(createElement(NoteAttachmentLightbox, { id: att1, session, onClose }))
        await Promise.resolve()
      })
      const fullImg = modalHost.querySelector<HTMLImageElement>('.note-attachment-lightbox-stage img')
      expect(fullImg?.getAttribute('src')).toBe(fullUrl)
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      act(() => { root.unmount() })
      modalHost.remove()
    }
  })
})
