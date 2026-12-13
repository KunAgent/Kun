'use strict'
const assert = require('node:assert/strict')

const DROP_CARDS = '[data-wardrobe-drop], [data-wardrobe-guest-drop]'

// Seed an otherwise eligible guest hint in the disposable renderer, not on the user's account.
async function seedGuestHint(page, scope, detail) {
  await page.evaluate(async ({ scope, detail }) => {
    const { acceptWardrobe, wardrobeSnapshot } = await import('/src/components/rooms/room-wardrobe.ts')
    acceptWardrobe({ ...detail, mode: 'guest', guestHints: [{ ...scope, id: 'smoke-drop', createdAt: new Date().toISOString() }] })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (!wardrobeSnapshot().guestHints?.some((hint) => hint.id === 'smoke-drop')) {
      throw new Error('Wardrobe fixture was replaced before the visibility check')
    }
  }, { scope, detail })
}

async function exerciseDesktopWithoutWardrobe({ page, request, capture, recordDiagnostic, poll, workspaceRoot, switchCode, openPrivate }) {
  await switchCode()
  await page.locator('[data-rail-entry="builtin:right-panel-changes"]').waitFor()
  assert.equal(await page.locator('[data-rail-entry="builtin:right-panel-wardrobe"]').count(), 0)
  assert.equal(await page.locator('[data-sidebar-bottles]').count(), 0)

  const route = await page.evaluate(async () => {
    const { useChatStore } = await import('/src/store/chat-store.ts')
    useChatStore.getState().setRoute('wardrobe')
    return useChatStore.getState().route
  })
  assert.equal(route, 'chat')
  assert.equal(await page.locator('[data-wardrobe-page]').count(), 0)
  const detail = await request(page, '/v1/rooms/wardrobe')
  assert(Array.isArray(detail.wardrobe.pending))
  const threadId = await page.evaluate(async (workspaceRoot) => {
    const { useChatStore } = await import('/src/store/chat-store.ts')
    return useChatStore.getState().createThread({ workspaceRoot, forceNew: true })
  }, workspaceRoot)
  assert(threadId, 'Code thread created')
  await poll(() => page.evaluate(async (id) => {
    const { useChatStore } = await import('/src/store/chat-store.ts')
    const { activeThreadId, threadLoadingId } = useChatStore.getState()
    return activeThreadId === id && threadLoadingId !== id
  }, threadId), 15_000, 'Code thread loaded')
  await seedGuestHint(page, { threadId }, detail)
  assert.equal(await page.locator(DROP_CARDS).count(), 0)
  await capture('desktop-code-without-wardrobe')

  await openPrivate('Kun')
  await page.locator('[data-room-tool="session"]').waitFor()
  const roomId = await page.locator('[data-room-surface="agent-chat"][data-room-id]').getAttribute('data-room-id')
  assert(roomId, 'Agent conversation opened')
  // A private conversation without messages renders a welcome screen instead of the timeline.
  const editor = page.locator('.rooms-composer .rooms-rich-input')
  await editor.fill('Reply briefly to this offline smoke-test message.')
  await editor.press('Enter')
  await page.locator('[data-room-message-id]').first().waitFor()
  await seedGuestHint(page, { roomId }, detail)
  assert.equal(await page.locator(`[data-room-tool="wardrobe"], ${DROP_CARDS}`).count(), 0)
  await capture('desktop-room-without-wardrobe')
  const result = { desktopWardrobeHidden: true, legacyRoute: route, wardrobeEndpointRetained: true }
  await recordDiagnostic('desktop-without-wardrobe', result)
  return result
}

module.exports = { exerciseDesktopWithoutWardrobe }
