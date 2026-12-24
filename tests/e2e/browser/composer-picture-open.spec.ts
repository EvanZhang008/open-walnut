/**
 * A picture attached and not sent yet opens large on a click (2026-12-24, the user: "when I click
 * this image it does not get bigger; sometimes I want to see what I am sending"). In each kind of box
 * that takes pictures: the session composer, the quick bar, and a comment card, which closes on a
 * press outside itself. A click on the large picture or Escape closes only it: the words, the
 * picture and the box stay.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { open } from './composer-send-harness'
import { bar, box, openApp, openBar, pinFlag, stubAll, voiceOff } from './quick-bar-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { openThreadsSession, resetThreadsFixture, test } from './threads-helpers'
import { TAGGED_READY, TAGGED_SESSION, TAGGED_TASK } from './threads-fixture'

test.describe.configure({ timeout: 180_000 })
const WORDS = 'what do you see here?'
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`

/** A screenshot's paste into `input`: a PNG file in the paste's clipboard data. */
async function pastePicture(input: Locator): Promise<void> {
  await input.evaluate(async (el) => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 400
    const g = canvas.getContext('2d')!
    g.fillStyle = '#1f6feb'
    g.fillRect(0, 0, 640, 400)
    g.fillStyle = '#ffffff'
    g.font = 'bold 40px sans-serif'
    g.fillText('Screenshot', 40, 210)
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([blob], 'Screenshot.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
}

async function opensAndCloses(page: Page, area: Locator, input: Locator, name: string): Promise<void> {
  await input.fill(WORDS)
  await pastePicture(input)
  const thumb = area.locator('.chat-image-preview img')
  await expect(thumb).toHaveCount(1)
  const large = page.locator('.lightbox-image')
  const closes = [
    () => large.click(),
    () => page.keyboard.press('Escape'),
    () => page.locator('.lightbox-overlay').click({ position: { x: 8, y: 8 } }),
    () => page.getByRole('button', { name: 'Close image preview' }).click(),
  ]
  for (const [i, close] of closes.entries()) {
    await thumb.click()
    await expect(large).toHaveCount(1)
    await expect.poll(async () => (await large.boundingBox())?.width ?? 0).toBeGreaterThan(400)
    if (i === 0) await page.screenshot({ path: `${SHOTS}/${name}-open.png` })
    await close()
    await expect(large).toHaveCount(0)
    await expect(thumb).toHaveCount(1)
    await expect(input).toHaveValue(WORDS)
  }
  await page.screenshot({ path: `${SHOTS}/${name}-closed.png` })
  await area.locator('.chat-image-remove').click()
  await expect(thumb).toHaveCount(0)
  await expect(large).toHaveCount(0)
}

test('the session composer', async ({ page }) => {
  await open(page)
  const area = page.locator('.session-panel-input .chat-input-container').last()
  await opensAndCloses(page, area, area.locator('textarea'), 'composer')
})

test('the quick bar', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinFlag(page, true)
  await stubAll(page)
  await voiceOff(page)
  await openApp(page)
  await openBar(page)
  await opensAndCloses(page, bar(page), box(page), 'quick-bar')
})

test('a comment card, which a press outside it closes', async ({ page, request }) => {
  await resetThreadsFixture(request, TAGGED_SESSION)
  await page.goto('/')
  const panel = await openThreadsSession(page, TAGGED_SESSION, TAGGED_TASK, TAGGED_READY, { view: 'linear' })
  await panel.locator('.thread-map .thread-map-row[data-kind="thread"]').first().click()
  const card = panel.locator('.thread-card')
  await expect(card).toBeVisible()
  await opensAndCloses(page, card, card.locator('textarea'), 'comment-card')
})
