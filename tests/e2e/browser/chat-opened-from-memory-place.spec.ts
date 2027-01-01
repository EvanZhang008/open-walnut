/**
 * Where the reader stands in a chat opened again while the page still holds its messages.
 *
 * Such a chat is drawn with the held rows at once, and the server's answer comes after
 * (web/src/hooks/useSessionHistory.ts). Where it opens is decided once per open, so it is decided on
 * the answer, never on the held rows as if they were all there is:
 *  - a reading place above the rows held: the older rows are read, and the chat comes back to it;
 *  - on a phone, a long turn that came while the chat was closed opens at its start;
 *  - on a phone, a running turn whose reply so far is long opens at its start too: that reply is there
 *    from the first draw on, as the rows are, and is none that just arrived (web/src/hooks/useSessionStream.ts);
 *  - a reader who scrolled away while the answer was on its way stays where he went.
 *
 * One chat, its record and its history answered here, so each answer can be held back. By counts, with
 * no layout: tests/web/history-first-draw.test.ts.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { waitForBoardList } from './home-navigation-helpers'
import { taskRowFromSearch } from './home-search-open'
import { holdsStill } from './holds-still-helpers'
import { PHONE } from './phone-helpers'
import { expectSettled } from './scroll-settled'
import { beforeAnySend } from './sent-row-time'
import { sessionPanel } from './threads-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { wheelOver } from './wheel-seen'

const SID = 'pw-question-recovery-session'
const TASK = 'pw-task-question-recovery'
const TITLE = 'Question recovery fixture'

interface Row { role: string; text: string; timestamp: string; msgId: string }
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString()
/** `n` paragraphs: a turn of this many is taller than the screen. */
const long = (n: number, of: string) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} of ${of}. ${'The beds get water in the morning. '.repeat(8)}`).join('\n\n')
const turn = (i: number, agoMs: number, answer = `Answer ${i}.`): Row[] => [
  { role: 'user', text: `Question ${i} about the garden`, timestamp: beforeAnySend(iso(agoMs)), msgId: `u-${i}` },
  { role: 'assistant', text: answer, timestamp: iso(agoMs - 1_000), msgId: `a-${i}` },
]

/** Answers held back until `release`. */
function gate() {
  let open = () => {}
  const shut = new Promise<void>((go) => { open = go })
  return { shut, release: open }
}

/** The chat's server: `rows` is its transcript now; `held` keeps back the answers of the open's own reads, `wholeHeld` those of the whole history. */
async function serveChat(page: Page, rows: Row[], status: 'idle' | 'running' = 'idle') {
  const chat = { rows, held: null as Promise<void> | null, wholeHeld: null as Promise<void> | null, whole: 0 }
  await page.route(`**/api/sessions/${SID}`, (r) => r.fulfill({ json: {
    // A revision above any the real server counts to: what it says of this chat, which runs nothing there, is older news.
    session: { claudeSessionId: SID, taskId: TASK, project: 'Walnut', process_status: status, work_status: status === 'running' ? 'in_progress' : 'agent_complete', mode: 'bypass', activity: null, planCompleted: false, archived: false, errorMessage: null, provider: 'cli', engine: 'claude', statusRevision: 1_000_000, statusUpdatedAt: iso(5_000), startedAt: iso(1e7), lastActiveAt: iso(5_000), messageCount: rows.length, title: TITLE },
    pendingPermissions: [],
  } }))
  await page.route(`**/api/sessions/${SID}/history**`, async (r) => {
    const asked = new URL(r.request().url()).searchParams
    const all = [...chat.rows]
    const since = asked.get('since')
    const tail = Number(asked.get('tail') ?? 0)
    if (since === null && !tail) { chat.whole++; await chat.wholeHeld } else await chat.held
    const messages = since !== null ? all.slice(Number(since)) : tail ? all.slice(-tail) : all
    await r.fulfill({ json: { messages, cursor: all.length, total: all.length, delta: since !== null } }).catch(() => { /* its chat closed meanwhile */ })
  })
  return chat
}

/** A row's top edge below its chat box's top edge, and how far the box stands from its end. */
const standsAt = (box: Locator, id: string) => box.evaluate((el, row) => {
  const r = el.querySelector(`[data-message-id="${row}"]`)
  return { top: r ? Math.round(r.getBoundingClientRect().top - el.getBoundingClientRect().top) : null, fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) }
}, id)

test.describe('at a desk', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  const panelOf = (page: Page) => sessionPanel(page, SID)
  const close = async (page: Page) => {
    await panelOf(page).getByRole('button', { name: 'Close session panel' }).click()
    await expect(panelOf(page)).toHaveCount(0)
  }
  const open = async (page: Page) => {
    await (await taskRowFromSearch(page, 'Question recovery', TASK)).locator('.todo-item-title').click()
    await expect(panelOf(page).locator('.session-history [data-message-id]').first()).toBeAttached({ timeout: 30_000 })
  }

  test('a kept place above the rows held: the older rows are read and the chat comes back to it', async ({ page }) => {
    test.setTimeout(120_000)
    await isolateUiPrefs(page)
    // 460 rows: an open holds the last 400, and the place is above them.
    const chat = await serveChat(page, Array.from({ length: 230 }, (_, i) => turn(i + 1, 5_000_000 - i * 20_000)).flat())
    await page.addInitScript((sid) => {
      localStorage.setItem(`walnut:reading-place.v1:${sid}`, JSON.stringify({ '': { rows: [{ id: 'u-3', top: 160, height: 60 }], width: 0, atBottom: false, at: Date.now() } }))
    }, SID)
    // Closed while the whole history was still on its way: the page holds the last 400 rows.
    const whole = gate()
    chat.wholeHeld = whole.shut
    await page.goto(`/?s1=${SID}`)
    await waitForBoardList(page)
    const box = panelOf(page).locator('.session-history')
    await expect(box.locator('[data-message-id]').first()).toBeAttached({ timeout: 30_000 })
    await expect.poll(() => chat.whole, { message: 'reads of the whole history, the first open', timeout: 15_000 }).toBe(1)
    await close(page)

    await open(page)
    whole.release()
    await expect(box.locator('[data-message-id="u-3"]')).toBeAttached({ timeout: 30_000 })
    await expect.poll(async () => Math.abs(((await standsAt(box, 'u-3')).top ?? 1e6) - 160), { message: 'the kept row at its kept height (160 px)' }).toBeLessThanOrEqual(30)
  })

  test('a reader who scrolled away while the answer was on its way stays where he went', async ({ page }) => {
    test.setTimeout(120_000)
    await isolateUiPrefs(page)
    const chat = await serveChat(page, [1, 2, 3, 4, 5, 6].flatMap((i) => turn(i, 900_000 - i * 10_000, long(8, `answer ${i}`))))
    await page.goto(`/?s1=${SID}`)
    await waitForBoardList(page)
    const box = panelOf(page).locator('.session-history')
    await expect(box.locator('[data-message-id="a-6"]')).toBeAttached({ timeout: 30_000 })
    await close(page)
    const answer = gate()
    chat.held = answer.shut
    chat.rows = [...chat.rows, ...turn(7, 60_000, long(8, 'answer 7'))]
    await open(page)
    await expect.poll(async () => (await standsAt(box, 'a-6')).fromEnd, { message: 'opened at its end' }).toBeLessThanOrEqual(2)
    // A host may take half a minute. From 15 s on no pin to the end runs (load-bottom-pin.ts PIN_MAX_MS), nor
    // hears that he scrolled: nothing may take the chat to its end for him then.
    await page.waitForTimeout(15_500)
    await wheelOver(page, box, -1_200)
    await expect.poll(async () => (await standsAt(box, 'a-5')).fromEnd, { message: 'he scrolled away' }).toBeGreaterThan(900)
    // The chat's box changes its height while the answer is out (a composer that grows, a smaller window).
    const tall = await box.evaluate((el) => el.clientHeight)
    await page.setViewportSize({ width: 1440, height: 840 })
    await expect.poll(() => box.evaluate((el) => el.clientHeight), { message: 'the height of the chat\'s box in the smaller window' }).toBeLessThan(tall)
    // Every frame, past the follow that waits for a quiet 250 ms.
    await holdsStill(page, async () => expect((await standsAt(box, 'a-5')).fromEnd, 'still away from the end, in px').toBeGreaterThan(800), 800)
    await expectSettled(box, 'top', false, 'where he scrolled to')
    const before = await standsAt(box, 'a-5')

    answer.release()
    await expect(box.locator('[data-message-id="a-7"]')).toBeAttached({ timeout: 30_000 })
    // Every frame, past the follow that waits for a quiet 250 ms.
    await holdsStill(page, async () => {
      const after = await standsAt(box, 'a-5')
      expect(after.top, 'the row he reads is still drawn').not.toBeNull()
      expect(Math.abs(after.top! - before.top!), `moved by the answer, in px (${JSON.stringify({ before, after })})`).toBeLessThanOrEqual(4)
    }, 800)
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: PHONE.viewport, screen: PHONE.screen, deviceScaleFactor: PHONE.deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: PHONE.userAgent })

  const panelOf = (page: Page) => page.locator(`.main-page-session-column.is-mobile-active .session-panel[data-session-id="${SID}"]`)
  /** The question comes to the top of the screen, and is there at every frame until past the landing's own window (phone-turn-start.ts). */
  const opensAt = async (page: Page, box: Locator, id: string, what: string) => {
    const off = async () => Math.abs(((await standsAt(box, id)).top ?? 1e6) - 8)
    await expect.poll(off, { message: `${what} at the top of the screen, px off` }).toBeLessThanOrEqual(12)
    await holdsStill(page, async () => expect(await off(), `${what} stays at the top of the screen, px off (${JSON.stringify(await standsAt(box, id))})`).toBeLessThanOrEqual(12), 3_000)
  }
  const openFromSearch = async (page: Page) => {
    await page.locator('.todo-search-input').tap()
    await page.keyboard.type('Question recovery')
    const found = page.locator('.phone-search-row', { hasText: TITLE }).first()
    await expect(found).toBeVisible({ timeout: 30_000 })
    await found.tap()
  }

  test('a long turn that came while the chat was closed opens at its start', async ({ page }) => {
    test.setTimeout(120_000)
    await isolateUiPrefs(page)
    await page.addInitScript(() => { try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ } })
    const chat = await serveChat(page, [1, 2, 3, 4, 5].flatMap((i) => turn(i, 900_000 - i * 10_000, i < 5 ? undefined : long(24, 'answer 5'))))
    await page.goto(`/?s1=${SID}`)
    const panel = panelOf(page)
    const box = panel.locator('.session-history')
    await expect(box.locator('[data-message-id="a-5"]')).toBeAttached({ timeout: 30_000 })
    await expect.poll(async () => Math.abs(((await standsAt(box, 'u-5')).top ?? 1e6) - 8), { message: 'the first open stands at the start of its last turn' }).toBeLessThanOrEqual(12)
    await page.goBack()
    await expect(panel).toHaveCount(0)

    const answer = gate()
    chat.held = answer.shut
    chat.rows = [...chat.rows, ...turn(6, 60_000, long(24, 'answer 6'))]
    await openFromSearch(page)
    await expect(box.locator('[data-message-id="a-5"]')).toBeAttached({ timeout: 30_000 })
    answer.release()
    await expect(box.locator('[data-message-id="a-6"]')).toBeAttached({ timeout: 30_000 })
    await opensAt(page, box, 'u-6', 'the newest question')
  })

  test('a running turn with a long reply so far, quiet when the chat is opened again, opens at its start', async ({ page }) => {
    test.setTimeout(120_000)
    await isolateUiPrefs(page)
    await page.addInitScript(() => {
      try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ }
      const Real = window.WebSocket
      const w = window as unknown as { __chatSocket?: WebSocket }
      window.WebSocket = class extends Real {
        constructor(url: string | URL, protocols?: string | string[]) { super(url, protocols); if (new URL(String(url), location.href).pathname === '/ws') w.__chatSocket ??= this }
      } as typeof WebSocket
    })
    const asked = turn(5, 60_000).slice(0, 1)
    const chat = await serveChat(page, [...[1, 2, 3, 4].flatMap((i) => turn(i, 900_000 - i * 10_000)), ...asked], 'running')
    await page.goto(`/?s1=${SID}`)
    const panel = panelOf(page)
    const box = panel.locator('.session-history')
    await expect(box.locator('[data-message-id="u-5"]')).toBeAttached({ timeout: 30_000 })
    // The reply so far, heard while the chat is open. Nothing more comes: a long command runs.
    await expect(async () => {
      await page.evaluate(([sid, text]) => {
        const socket = (window as unknown as { __chatSocket: WebSocket }).__chatSocket
        socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'session:text-delta', data: { sessionId: sid, delta: text, msgId: 'live-5' }, seq: Date.now() }) }))
      }, [SID, long(20, 'the reply so far')] as const)
      await expect(box).toContainText('Paragraph 20 of the reply so far', { timeout: 3_000 })
    }).toPass({ timeout: 20_000 })
    await page.goBack()
    await expect(panel).toHaveCount(0)

    const answer = gate()
    chat.held = answer.shut
    await openFromSearch(page)
    await expect(box).toContainText('Paragraph 20 of the reply so far', { timeout: 30_000 })
    answer.release()
    await opensAt(page, box, 'u-5', 'his question')
    await expect(box).toContainText('Paragraph 20 of the reply so far')
  })
})
