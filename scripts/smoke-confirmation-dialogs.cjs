// Run with node scripts/smoke-confirmation-dialogs.cjs. Synthetic data only;
// use a disposable Electron profile and the production modal + sandbox preload.
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')

if (!process.versions.electron) {
  const root = mkdtempSync(join(tmpdir(), 'kun-confirm-test-'))
  try {
    const build = (source, name) => require('esbuild').buildSync({
      entryPoints: [source], outfile: join(root, name), platform: 'node', bundle: true,
      external: ['electron', 'esbuild'], format: 'cjs'
    })
    require('node:fs').writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'kun-dialog-test', main: 'index.js' }))
    build(__filename, 'index.js')
    build('src/preload/protected-room-dialog.ts', 'out/preload/protected-room-dialog.cjs')
    const run = spawnSync(require('electron'), [root, '--user-data-dir=' + join(root, 'profile')], { stdio: 'inherit', timeout: 30000 })
    if (run.error) throw run.error
    process.exitCode = run.status ?? 1
  } finally { rmSync(root, { recursive: true, force: true }) }
} else {
  const { app, BrowserWindow } = require('electron')
  const { showProtectedRoomDialog, chooseUnsavedDialog } = require('../src/main/protected-room-dialog')
  const { orcaApproval } = require('../src/main/orca/approval')
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  app.whenReady().then(async () => {
    console.log('Electron ready')
    const parent = new BrowserWindow({ width: 800, height: 700, show: false })
    await parent.loadURL('data:text/html,Kun%20dialog%20test')
    parent.show()
    const theme = orcaApproval({ theme: { kind: 'light' }, locale: { language: 'zh' } }, 'install', {
      name: '黑客帝国主题', id: 'demo.matrix-theme', tier: 'community', kinds: ['themes'], version: '1.3.2',
      execution: 'data', capabilities: [], issues: ['仅应用第一个预设。']
    }, 'f'.repeat(64))
    const draft = { title: '关闭前要保存修改吗？', subtitle: '', body: '', workspaceLabel: '', footnote: '放弃后无法恢复。',
      confirmLabel: '保存并关闭', cancelLabel: '继续编辑', discardLabel: '放弃修改', files: ['/test/草稿.md'], kind: 'file', width: 520 }
    const cases = [
      [theme, 'Escape', false], [{ ...theme, dark: true, width: 384 }, 'Enter', false],
      [{ ...theme, artwork: 'worker', warning: '高风险', description: '访问本机', width: 560,
        grants: { label: '权限', items: [{ name: '读取工作区信息', id: 'workspace:read', added: true }] } }, 'Escape', false],
      [{ ...draft, discardLabel: undefined, files: undefined, width: 360, kind: 'mcp', body: 'x'.repeat(2000), workspace: '/test/' + 'x'.repeat(200) }, 'Escape', false],
      [{ ...draft, discardLabel: undefined, files: undefined, width: 460, danger: true, prose: true, title: '永久删除会话？', body: '删除后无法恢复。' }, 'Escape', false],
      [{ ...draft, discardLabel: undefined, width: 460, title: '工作目录暂时不可用', subtitle: '请重新连接存储设备，或选择其他工作目录后再创建会话。', variant: 'notice', confirmLabel: '知道了' }, 'Enter', true],
      [draft, 'Enter', 'cancel'], [{ ...draft, dark: true, width: 350 }, 'discard', 'discard'], [draft, 'confirm', 'save']
    ]
    for (const [content, action, expected] of cases) {
      const show = content.discardLabel ? chooseUnsavedDialog : showProtectedRoomDialog
      const decision = show(parent, content, async () => true)
      const view = parent.getChildWindows()[0]
      for (let n = 0; n < 100 && !view.isVisible(); n++) await pause(20)
      assert(view.isVisible(), 'dialog failed to show')
      await pause(100)
      const wc = view.webContents
      const layout = await wc.executeJavaScript(`(() => {
        const $ = s => document.querySelector(s)
        const scroll = $('.content-scroll'), header = $('header')
        return { focus:document.activeElement.id, width:innerWidth, height:innerHeight,
          footer:Math.round($('footer').getBoundingClientRect().bottom), visible:scroll.clientHeight,
          overflow:Math.max(scroll.scrollWidth-scroll.clientWidth,header.scrollWidth-header.clientWidth),
          headerClip:header.scrollHeight-header.clientHeight, bodyClip:scroll.scrollHeight-scroll.clientHeight,
          radius:getComputedStyle($('main')).borderRadius, bridge:typeof window.kunProtectedRoom?.confirm }
      })()`)
      console.log(content.kind, action, JSON.stringify(layout))
      assert.equal(layout.focus, content.variant === 'notice' ? 'confirm' : 'cancel')
      assert.equal(layout.bridge, 'function')
      assert.equal(layout.radius, '22px')
      assert.equal(layout.overflow, 0)
      assert.equal(layout.headerClip, 0)
      if (layout.height < 640) assert.equal(layout.bodyClip, 0)
      assert(layout.visible > 20 && layout.footer <= layout.height)
      if (content.details) {
        await wc.executeJavaScript("document.querySelector('summary').click()")
        assert(await wc.executeJavaScript(`document.querySelector('details').open && document.querySelector('footer').getBoundingClientRect().bottom <= innerHeight`))
      }
      if (action === 'confirm' || action === 'discard') await wc.executeJavaScript(`document.getElementById('${action}').focus()`)
      view.focus()
      wc.focus()
      wc.sendInputEvent({ type: 'keyDown', keyCode: action === 'Escape' ? 'Escape' : 'Enter' })
      if (action !== 'Escape') wc.sendInputEvent({ type: 'char', keyCode: '\r' })
      assert.equal(await Promise.race([decision, pause(2000).then(() => 'no decision')]), expected)
    }
    setImmediate(() => app.exit(0))
  }).catch(error => { console.error(error); setImmediate(() => app.exit(1)) })
}
