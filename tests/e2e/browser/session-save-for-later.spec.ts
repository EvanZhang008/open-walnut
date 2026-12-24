/**
 * Save for later (2026-11-22, the user: "queue the message, like it won't send until we click send,
 * people can queue multiple messages ... put it in the drop down"; 12-02 he picked the one-line
 * stack design). On a real session column, with real clicks and keys:
 *  · off by default: no Save for later in the Send menu;
 *  · the Send menu's Save for later puts the words aside: the box empties, nothing is sent, the line
 *    above the box counts them and shows the first; they are on the server and survive a reload;
 *  · opened: full text, edit in place, delete and Undo back in order, send one, Send all asks first
 *    with the exact list and sends it in order; the line goes away when none is left;
 *  · a save made on another device shows up without a reload;
 *  · Enter still sends the box, never a saved one;
 *  · a send that fails leaves it saved and leaves no bubble that could go out by itself; a send
 *    that goes removes it on the server in the same request (even when the client's own removal
 *    is lost), so it is never both sent and saved.
 * The rule: src/core/sessions/saved-messages.ts, web/src/components/chat/SavedStrip.tsx.
 */
import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test'
import fs from 'node:fs/promises'
import { sessionPanel } from './threads-helpers'

const SESSION_ID = 'pw-outline-window-session'
const TASK_ID = 'pw-task-outline-window'
const LAST_REPLY = 'outline filler reply 230'
const SAVED_API = `/api/v1/sessions/${SESSION_ID}/saved`

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/shots` : `/tmp/save-for-later/${test.info().project.name}`
  await fs.mkdir(dir, { recursive: true })
  await page.screenshot({ path: `${dir}/save-later-${name}-${test.info().project.name}.png` })
}

async function openSession(page: Page): Promise<Locator> {
  const panel = sessionPanel(page, SESSION_ID)
  if (await panel.count() === 0) {
    const search = page.locator('.todo-search-input')
    const task = page.locator(`.todo-panel-item[data-task-id="${TASK_ID}"]`)
    await expect(async () => {
      if (await search.inputValue() !== SESSION_ID) await search.fill(SESSION_ID)
      await expect(task).toBeVisible({ timeout: 5_000 })
    }).toPass({ timeout: 30_000 })
    await task.locator('.todo-item-title').click()
  }
  await expect(panel).toBeVisible({ timeout: 20_000 })
  await expect(panel.locator('.session-panel-body .session-history')).toContainText(LAST_REPLY, { timeout: 30_000 })
  return panel
}

const box = (panel: Locator) => panel.locator('.session-panel-input textarea').first()
const history = (panel: Locator) => panel.locator('.session-panel-body .session-history')

async function saveForLater(page: Page, panel: Locator, text: string): Promise<void> {
  await box(panel).click()
  await box(panel).fill(text)
  await panel.getByRole('button', { name: 'More send options' }).click()
  await page.getByTestId('save-for-later').click()
  await expect(box(panel)).toHaveValue('')
  // What he types on goes in the box, as after Enter.
  await expect(box(panel)).toBeFocused()
}

async function serverTexts(page: Page): Promise<string[]> {
  const r = await page.request.get(SAVED_API)
  expect(r.ok()).toBe(true)
  return ((await r.json()).items as Array<{ text: string }>).map((i) => i.text)
}

test.describe('Save for later', () => {
  // Both tests set the same server-wide flag: they must not overlap.
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(180_000)
  const flag = (on: boolean) => ({ data: { experimental: { chat_save_for_later: on } } })
  test.afterEach(async ({ request }) => {
    await request.put('/api/config', flag(false))
    const r = await request.get(SAVED_API)
    for (const i of ((await r.json()).items ?? []) as Array<{ id: string }>) await request.delete(`${SAVED_API}/${i.id}`)
  })

  test('off by default: the Send menu has no Save for later', async ({ page, request }) => {
    await request.put('/api/config', flag(false))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const panel = await openSession(page)
    await box(panel).fill('just typing')
    const caret = panel.getByRole('button', { name: 'More send options' })
    if (await caret.count()) { await caret.click(); await expect(page.getByTestId('save-for-later')).toHaveCount(0); await page.keyboard.press('Escape') }
    await expect(panel.getByTestId('saved-strip')).toHaveCount(0)
    await box(panel).fill('')
  })

  test('save several, see them in one line, open, edit, delete and undo, send one, send all', async ({ page, request }) => {
    await request.put('/api/config', flag(true))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await page.addStyleTag({ content: '.notification-toaster { display: none !important; }' })
    const panel = await openSession(page)
    const before = await history(panel).locator('[data-message-id]').count()

    // 1. Save three: the box empties each time, nothing is sent, one line counts them.
    const first = "let's recap for the interview,"
    const long = 'then quiz me on idempotency keys and what happens when the retry hits a timeout after the charge went through but before we wrote the record'
    await saveForLater(page, panel, first)
    await saveForLater(page, panel, long)
    await saveForLater(page, panel, 'and the payments part too')
    const strip = panel.getByTestId('saved-strip')
    await expect(strip.getByTestId('saved-count')).toHaveText('3')
    await expect(strip.getByTestId('saved-first')).toHaveText(first)
    await expect(strip.locator('.saved-strip-edges')).toHaveAttribute('data-n', '2')
    expect(await serverTexts(page)).toEqual([first, long, 'and the payments part too'])
    await page.waitForTimeout(800)
    expect(await history(panel).locator('[data-message-id]').count(), 'saving sends nothing').toBe(before)
    await expect(history(panel)).not.toContainText('and the payments part too')
    const rowBox = await strip.getByTestId('saved-strip-row').boundingBox()
    expect(rowBox!.height, 'collapsed it is one line').toBeLessThanOrEqual(40)
    // It is its own line ABOVE the box, as wide as the box (never squeezed in beside it).
    const boxCard = await panel.locator('.session-panel-input .chat-input-box').first().boundingBox()
    expect(rowBox!.y + rowBox!.height, 'the line sits above the box').toBeLessThanOrEqual(boxCard!.y + 1)
    expect(Math.abs(rowBox!.width - boxCard!.width), 'the line spans the box').toBeLessThanOrEqual(24)
    await shot(page, '1-collapsed')

    // 2. A reload keeps them, collapsed.
    await page.reload()
    const again = await openSession(page)
    await expect(again.getByTestId('saved-count')).toHaveText('3')

    // 3. Open: every one in full; edit the second in place.
    await again.getByTestId('saved-strip-row').click()
    const rows = again.getByTestId('saved-row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(1)).toContainText(long)
    await shot(page, '2-open')
    await rows.nth(1).getByRole('button', { name: 'Edit' }).click()
    const edit = again.getByRole('textbox', { name: 'Edit saved message' })
    await expect(edit).toBeFocused()
    await edit.fill('then quiz me on idempotency keys')
    await expect(again.getByTestId('saved-send-all')).toBeDisabled()
    await again.getByRole('button', { name: 'Save changes' }).click()
    await expect(rows.nth(1)).toContainText('then quiz me on idempotency keys')
    expect((await serverTexts(page))[1]).toBe('then quiz me on idempotency keys')

    // 4. Delete the first, Undo: back in its place.
    await rows.nth(0).getByRole('button', { name: 'Delete' }).click()
    await expect(rows).toHaveCount(2)
    await again.getByRole('button', { name: 'Undo' }).click()
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText(first)

    // 5. Enter sends the box only.
    await box(again).click()
    await box(again).fill('a plain message typed now')
    await page.keyboard.press('Enter')
    await expect(history(again)).toContainText('a plain message typed now', { timeout: 15_000 })
    await expect(again.getByTestId('saved-count')).toHaveText('3')

    // 6. Send this one: it goes as a message, two are left.
    await rows.nth(0).getByRole('button', { name: 'Send this one' }).click()
    await expect(history(again)).toContainText(first, { timeout: 15_000 })
    await expect(again.getByTestId('saved-count')).toHaveText('2')
    await expect.poll(() => serverTexts(page)).toEqual(['then quiz me on idempotency keys', 'and the payments part too'])

    // 7. A save on another device shows up here without a reload.
    await request.post(SAVED_API, { data: { text: 'saved on the phone' } })
    await expect(again.getByTestId('saved-count')).toHaveText('3', { timeout: 10_000 })

    // 8. Send all asks first with the exact list, then sends it in order.
    await again.getByTestId('saved-send-all').click()
    const dialog = page.getByRole('dialog', { name: 'Send these 3?' })
    await expect(dialog.getByTestId('saved-confirm-list').locator('li')).toHaveText(['then quiz me on idempotency keys', 'and the payments part too', 'saved on the phone'])
    await shot(page, '3-confirm')
    await dialog.getByRole('button', { name: 'Send all 3' }).click()
    await expect(history(again)).toContainText('saved on the phone', { timeout: 20_000 })
    await expect(again.getByTestId('saved-strip')).toHaveCount(0)
    await expect.poll(() => serverTexts(page)).toEqual([])
    const text = await history(again).innerText()
    expect(text.indexOf('then quiz me on idempotency keys')).toBeLessThan(text.indexOf('and the payments part too'))
    expect(text.indexOf('and the payments part too')).toBeLessThan(text.indexOf('saved on the phone'))
    await shot(page, '4-sent')
  })

  test('a failed send stays saved with no bubble; a send that went is removed by the server itself', async ({ page, request }) => {
    await request.put('/api/config', flag(true))
    await page.setViewportSize({ width: 1440, height: 900 })
    // The socket in the middle: a saved message's send is answered as failed while `failNext` holds.
    let failNext = true
    await page.routeWebSocket(/\/ws(?:\?|$)/, (ws: WebSocketRoute) => {
      const server = ws.connectToServer()
      ws.onMessage((msg) => {
        const frame = (() => { try { return JSON.parse(String(msg)) } catch { return null } })()
        if (failNext && frame?.method === 'session:send' && frame.payload?.savedClaim) {
          ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'connection lost' }))
          return
        }
        server.send(msg)
      })
    })
    await page.goto('/')
    await page.addStyleTag({ content: '.notification-toaster { display: none !important; }' })
    const panel = await openSession(page)
    await request.post(SAVED_API, { data: { text: 'ask about the refund window' } })
    const strip = panel.getByTestId('saved-strip')
    await expect(strip.getByTestId('saved-count')).toHaveText('1', { timeout: 10_000 })
    // Open or closed is remembered per session (the last test may have left it open).
    if (await strip.getByTestId('saved-strip-row').isVisible()) await strip.getByTestId('saved-strip-row').click()

    // 1. The send fails: it is still saved, and no failed bubble waits to resend it.
    await strip.getByTestId('saved-row').first().getByRole('button', { name: 'Send this one' }).click()
    await expect(strip.getByRole('status')).toContainText('still saved')
    await expect(strip.getByTestId('saved-count')).toHaveText('1')
    await page.waitForTimeout(1500)
    await expect(history(panel)).not.toContainText('ask about the refund window')
    expect(await serverTexts(page)).toEqual(['ask about the refund window'])
    expect(((await (await page.request.get(SAVED_API)).json()).items[0] as { sending?: boolean }).sending, 'the claim was released').toBeUndefined()

    // 2. The send goes, and the client's own removal is lost: the server removed it with the send.
    failNext = false
    await page.route(/\/saved\/[^/?]+\?token=/, (r) => r.abort())
    await strip.getByTestId('saved-row').first().getByRole('button', { name: 'Send this one' }).click()
    await expect(history(panel)).toContainText('ask about the refund window', { timeout: 15_000 })
    await expect.poll(() => serverTexts(page)).toEqual([])
    await expect(panel.getByTestId('saved-strip')).toHaveCount(0)
  })
})
