/**
 * The message that started a session is at its chat's top in its own words, whoever sent it.
 * 2026-12-22, the user, of a subtask his lead started, whose chat opened on "Worked for 36s ·
 * Received 1 message" and then the reply: "why the initial messgae is not here?" A long one is cut
 * to a dozen lines with "Show more"; messages received later still fold.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Locator } from '@playwright/test'
import { createEnvelopeKit } from '../../../src/core/peers/envelope-kit'
import { injectEvent, mockSession, open, streamTools, takeLine, waitForStream, waitForWs, MOCK_SESSION_ID } from './mock-session-harness'
import { beforeAnySend } from './sent-row-time'

const SHOTS = path.join(process.env.WALNUT_TASK_DIR || '/tmp', 'opening-message')
test.beforeAll(() => { fs.mkdirSync(SHOTS, { recursive: true }) })

const kit = createEnvelopeKit()
const at = (s: number) => new Date(Date.UTC(2026, 11, 22, 6, 0, s)).toISOString()
const QUOTE = 'OM_QUOTE "the export button does nothing on my laptop, can you look?"'
const LONG = [
  `His words, in the lead's chat: ${QUOTE}`, 'What I read so far:',
  ...Array.from({ length: 40 }, (_, i) => `- OM_LINE_${i + 1} the export page asks the server for the file and waits for its answer before it shows the link.`),
  'OM_LAST_LINE Reply with the cause and the fix.',
].join('\n\n')
const note = (title: string, body: string) => kit.buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Sample lead [abcd1234]', title }, body })
const trigger = kit.buildWalnutMessage({ kind: 'trigger', attrs: { from: 'Trigger: Nightly build watch' }, body: 'OM_TRIGGER The nightly build failed on the packaging step.' })
const START = note('OM_TITLE The export button does nothing', LONG)
const LATER = note('OM_LATER_TITLE One more page', 'OM_LATER_BODY The report page has the same button.')
const call = (id: string, s: number) => ({ role: 'assistant', text: '', msgId: id, timestamp: at(s), tools: [{ name: 'Bash', toolUseId: `t-${id}`, input: { command: `sample-check ${id}` }, result: 'ok' }] })
const say = (id: string, text: string, s: number) => ({ role: 'assistant', text, msgId: id, timestamp: at(s) })
const sent = (id: string, text: string, s: number) => ({ role: 'user', text, msgId: id, timestamp: beforeAnySend(at(s)) })
const DONE = [
  sent('om-u1', START, 0), call('om-a1', 10), say('om-a2', 'OM_ANSWER The button waits for a file the server never writes.', 36),
  sent('om-u2', LATER, 60), call('om-a3', 70), say('om-a4', 'OM_ANSWER_TWO The report page is fixed too.', 90),
]

const words = (h: Locator) => h.getByTestId('opening-message-words')
const inFold = (l: Locator) => l.evaluate((e) => !!e.closest('.process-fold'))
const top = (h: Locator) => h.evaluate((e) => { e.scrollTop = 0 })

/** The opening card stands first, out of every fold, with the user's quoted words on screen. */
async function expectOpening(h: Locator, text: string) {
  await expect(words(h)).toHaveCount(1)
  await expect(words(h)).toContainText(text)
  expect(await inFold(words(h))).toBe(false)
}

for (const theme of ['light', 'dark'] as const) {
  test(`a finished session opens on the message that started it, cut to a dozen lines (${theme})`, async ({ page }) => {
    await mockSession(page, DONE, 'idle')
    const h = await open(page)
    await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
    await expect(h).toContainText('OM_ANSWER_TWO', { timeout: 20_000 })
    await expectOpening(h, 'OM_QUOTE')
    await top(h)
    const card = h.locator('.provenance-card').first()
    await expect(card.locator('.op-card-title')).toHaveText('OM_TITLE The export button does nothing')
    await expect(card.locator('.op-card-dir')).toHaveText('From')
    // The quoted words are inside what shows, and the card leaves most of the pane to the answer.
    const box = (await words(h).boundingBox())!
    const quote = (await words(h).getByText('OM_QUOTE').first().boundingBox())!
    expect(quote.y + quote.height).toBeLessThanOrEqual(box.y + box.height)
    expect(box.height).toBeLessThan((await h.boundingBox())!.height * 0.45)
    await expect(h.getByText('OM_ANSWER The button waits')).toBeInViewport()
    // The turn's own steps, and the later message, still fold: no received card outside a fold but this one.
    await expect(h.getByTestId('turn-fold')).toHaveCount(2)
    await expect(h.getByTestId('turn-fold').first()).toContainText('Ran 1 tool')
    await expect(h.getByTestId('turn-fold').first()).not.toContainText('Received')
    await expect(h.getByTestId('turn-fold').last()).toContainText('Received 1 message')
    await expect(h.locator('.provenance-card')).toHaveCount(1)
    await page.screenshot({ path: `${SHOTS}/${theme}-closed.png` })

    // Show more: every word, and back.
    await h.getByTestId('opening-message-words-more').click()
    await expect(words(h).getByText('OM_LAST_LINE')).toBeVisible()
    await h.getByTestId('opening-message-words-more').click()
    await expect.poll(async () => Math.round((await words(h).boundingBox())!.height)).toBe(Math.round(box.height))
    // The card's own details (its ids, the raw message) are where they were.
    await top(h)
    await card.locator('.op-card-main').click()
    await expect(card.locator('.op-card-detail')).toContainText('Envelope details')
    await expect(words(h)).toHaveCount(0)
    await card.locator('.op-card-main').click()
    await expectOpening(h, 'OM_QUOTE')

    // Reloaded, it is there again.
    await page.reload()
    await expect(h).toContainText('OM_ANSWER_TWO', { timeout: 20_000 })
    await expectOpening(h, 'OM_QUOTE')
  })
}

test('a short message shows whole, with no Show more; a trigger\'s and a notice\'s too', async ({ page }) => {
  await mockSession(page, [sent('om-t', trigger, 0), call('om-b1', 5), say('om-b2', 'OM_ANSWER_T The disk was full.', 20)], 'idle')
  const h = await open(page)
  await expect(h).toContainText('OM_ANSWER_T', { timeout: 20_000 })
  await expectOpening(h, 'OM_TRIGGER The nightly build failed')
  await expect(h.getByTestId('opening-message-words-more')).toHaveCount(0)
  await expect(h.locator('.op-card-to')).toContainText('Nightly build watch')
  await page.screenshot({ path: `${SHOTS}/trigger.png` })
})

test('a compacted session keeps the message that started it', async ({ page }) => {
  await mockSession(page, [
    ...DONE.slice(0, 3), { role: 'system', systemVariant: 'compact', text: 'Context compacted', timestamp: at(50) }, ...DONE.slice(3),
  ], 'idle')
  const h = await open(page)
  await expect(h).toContainText('OM_ANSWER_TWO', { timeout: 20_000 })
  await expectOpening(h, 'OM_QUOTE')
})

test('running: the message stays at the top from before it is saved to the turn\'s end', async ({ page }) => {
  // The first turn, its message saved, the steps live.
  await mockSession(page, DONE.slice(0, 1), 'running')
  const h = await open(page)
  await expectOpening(h, 'OM_QUOTE')
  await waitForWs(page)
  await waitForStream(page)
  await streamTools(page, [['om-l1', 'sample-check live'], ['om-l2', 'sample-check again']])
  const fold = h.getByTestId('turn-fold')
  await expect(fold).toHaveCount(1)
  await expect(fold).toContainText('Ran 2 tools')
  await expect(fold).not.toContainText('Received')
  await expectOpening(h, 'OM_QUOTE')
  // A second message while it works joins the fold.
  await injectEvent(page, 'session:message-queued', { sessionId: MOCK_SESSION_ID, messageId: 'qm-om-2', message: LATER, source: 'walnut-notify', sentBy: 'agent', enqueuedAt: new Date().toISOString() })
  await expect(fold).toContainText('Received 1 message')
  // Taken by the turn, it is still in the fold, and the first message still stands.
  await takeLine(page, 'qm-om-2')
  await streamTools(page, [['om-l3', 'sample-check after']])
  await expect(fold).toHaveCount(1)
  await expect(fold).toContainText('Ran 3 tools')
  await expect(fold).toContainText('Received 1 message')
  await expectOpening(h, 'OM_QUOTE')
  await expect(h.locator('.provenance-card')).toHaveCount(1)
  await page.screenshot({ path: `${SHOTS}/running.png` })
})

test('just started: the message shows in its own words before the transcript has it', async ({ page }) => {
  await mockSession(page, [], 'running')
  const h = await open(page)
  await waitForWs(page)
  await waitForStream(page)
  await injectEvent(page, 'session:message-queued', { sessionId: MOCK_SESSION_ID, messageId: 'qm-om-1', message: START, source: 'walnut-notify', sentBy: 'agent', enqueuedAt: new Date().toISOString() })
  await expectOpening(h, 'OM_QUOTE')
  await expect(h.getByTestId('received-fold')).toHaveCount(0)
  await takeLine(page, 'qm-om-1')
  await streamTools(page, [['om-l1', 'sample-check live']])
  // The turn's first step is on screen as its own row, under the message.
  await expect(h.getByText('Ran a command')).toBeVisible()
  await expectOpening(h, 'OM_QUOTE')
  await expect(h).not.toContainText('Received 1 message')
})

test('a long session: the pinned first message is its card, and Load earlier turns ends on the same one', async ({ page }) => {
  const rows = [...DONE, ...Array.from({ length: 60 }, (_, i) => [sent(`om-p${i}`, `OM_ASK_${i} and this one?`, 100 + i * 10), say(`om-r${i}`, `OM_REPLY_${i} yes.`, 105 + i * 10)]).flat()]
  await mockSession(page, rows, 'idle')
  // The server's own first message, as every full read carries it.
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const since = new URL(route.request().url()).searchParams.get('since')
    await route.fulfill({ json: since !== null ? { messages: [], cursor: rows.length, delta: true } : { messages: rows, cursor: rows.length, delta: false, initialUserText: START } })
  })
  const h = await open(page)
  await expect(h).toContainText('OM_REPLY_59', { timeout: 20_000 })
  await top(h)
  const pinned = h.locator('.session-initial-prompt')
  await expect(pinned.getByTestId('opening-message-words')).toContainText('OM_QUOTE')
  await expect(pinned).not.toContainText('<walnut-message')
  // The reader wheels up to it.
  const pane = (await h.boundingBox())!
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
  for (let i = 0; i < 40 && (await pinned.boundingBox())!.y < pane.y; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(60) }
  await expect(pinned.getByText('OM_QUOTE')).toBeInViewport()
  await page.screenshot({ path: `${SHOTS}/long-session.png` })
  const earlier = h.getByRole('button', { name: 'Load earlier turns' })
  for (let i = 0; i < 12 && await earlier.count() > 0; i++) { await top(h); await earlier.click(); await page.waitForTimeout(250) }
  await expect(earlier).toHaveCount(0)
  await expect(pinned).toHaveCount(0)
  await expectOpening(h, 'OM_QUOTE')
})
