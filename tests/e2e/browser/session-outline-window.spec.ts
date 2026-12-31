/**
 * The outline over a transcript LONGER than the panel's lazy tail.
 *
 * The panel loads the newest HISTORY_TAIL_LIMIT (400) rows; the fixture here has 460.
 * A pin on one of the first rows is therefore a pin whose message is NOT loaded, and
 * two things must hold for it:
 *
 *  · it keeps transcript order. It is placed by its message's timestamp (before the
 *    whole loaded window, in this case), not last, and its time label carries the DATE,
 *    because a bare time on another day's row makes the order look impossible;
 *  · its row works. The message is not in the loaded array, so clicking the row loads
 *    the full history and lands on it instead of silently returning.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { atRest } from './chat-jump-helpers'
import { openOutline } from './outline-helpers'
import { taskRowFromSearch } from './home-search-open'
import { openAllTurnFolds } from './turn-fold-helpers'
import { captureWs, injectEvent } from './ws-capture-helpers'

const SESSION_ID = 'pw-outline-window-session'
const TASK_ID = 'pw-task-outline-window'
/** Transcript uuids (test-server.ts longTranscript, prefix 0199bd): pair n is
 *  1-based, written under `…-<n-1>`. */
const replyUuid = (n: number) => `0199bd03-0000-4aaa-8bbb-${String(n - 1).padStart(12, '0')}`
/** Row 3 of 460: two days old, well outside the 400-row tail. */
const EARLY = 3
/** Row 228: inside the tail, today. */
const LATE = 228
const LAST_REPLY = 'outline filler reply 230'
/** A comment of his, waiting for his next message. */
const COMMENT = { id: 'pc-window-120', msgId: replyUuid(120), role: 'assistant', quote: { exact: 'outline filler reply 120' }, text: 'outline filler reply 120', comment: 'Look at this again.', createdAt: '2026-11-16T08:00:00.000Z' }

async function shot(page: Page, name: string): Promise<void> {
  const dir = `/tmp/threads/e2e/${test.info().project.name}`
  await fs.mkdir(dir, { recursive: true })
  await page.screenshot({ path: `${dir}/${name}.png` })
}

async function openSession(page: Page, shows = LAST_REPLY): Promise<Locator> {
  const panel = page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
  if (await panel.count() === 0) {
    const task = await taskRowFromSearch(page, SESSION_ID, TASK_ID)
    await task.locator('.todo-item-title').click()
  }
  await expect(panel).toBeVisible()
  await expect(panel.locator('.session-history')).toContainText(shows, { timeout: 30_000 })
  return panel
}

test.describe('Outline over a lazy tail', () => {
  test.setTimeout(120_000)

  test('a pin older than the loaded window sorts first, shows its date, and its jump loads the history', async ({ page, request }) => {
    // Two pins, pinned in the WRONG order on purpose (the late one first): a sort
    // by pin time would keep them this way, a sort by transcript order flips them.
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000)
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: {
        pinned_messages: [
          {
            msgId: replyUuid(LATE), role: 'assistant', label: `outline filler reply ${LATE}`,
            timestamp: new Date(Date.now() - 20_000).toISOString(),
            pinnedAt: new Date(Date.now() - 10_000).toISOString(),
          },
          {
            msgId: replyUuid(EARLY), role: 'assistant', label: `outline filler reply ${EARLY}`,
            timestamp: twoDaysAgo.toISOString(),
            pinnedAt: new Date(Date.now() - 5_000).toISOString(),
          },
        ],
      },
    })
    expect(res.ok(), await res.text()).toBe(true)

    await page.goto('/')
    await page.waitForLoadState('networkidle')
    const panel = await openSession(page)
    const history = panel.locator('.session-history')

    // The early row is genuinely NOT loaded: it is outside the 400-row tail.
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toHaveCount(0)
    await expect(history).toContainText(`outline filler reply ${LATE}`)

    // 1. The rail reads in TRANSCRIPT order: the early (unloaded) pin first.
    const toc = panel.locator('.session-toc')
    await expect(toc.locator('.session-toc-tick')).toHaveCount(2)
    await openOutline(toc)
    const rows = toc.locator('.session-toc-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText(`reply ${EARLY}`)
    await expect(rows.nth(1)).toContainText(`reply ${LATE}`)

    // 2. The other-day row says which day; today's row is a bare clock.
    const earlyTime = (await rows.nth(0).locator('.session-toc-time').textContent()) ?? ''
    const lateTime = (await rows.nth(1).locator('.session-toc-time').textContent()) ?? ''
    expect(earlyTime, 'a row from another day carries its date').toMatch(/[A-Z][a-z]{2} \d/)
    expect(lateTime, "today's row is just the clock").not.toMatch(/[A-Z][a-z]{2} \d/)
    expect(lateTime).toMatch(/\d:\d\d/)
    await shot(page, '16-outline-unloaded-pin-first')

    // 3. Clicking the early pin is a real jump: the full history loads and the row
    //    is centred. Generous wait: the fetch is the whole 460-row transcript plus
    //    the two frames the jump chases after the rows mount.
    await rows.nth(0).click()
    const earlyRow = panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)
    await expect(earlyRow).toBeAttached({ timeout: 30_000 })
    await expect.poll(async () => history.evaluate((el, id) => {
      const box = el.getBoundingClientRect()
      const node = el.querySelector(`[data-message-id="${id}"]`)
      if (!node) return null
      const r = node.getBoundingClientRect()
      return Math.abs((r.top + r.height / 2) - (box.top + box.height / 2)) / box.height
    }, replyUuid(EARLY)), { timeout: 15_000 }).toBeLessThan(0.5)
    await shot(page, '17-outline-unloaded-pin-jump-landed')
  })

  // The place was kept once the older rows had come. By then the second click of a double click was in, and with a Back from
  // an earlier jump still there it was taken for one that had kept its place: Back went to the earlier one, 3,034 px off.
  for (const clicks of [1, 2]) test(`Back after a jump that loaded older rows, asked for by ${clicks} click(s) with an earlier Back still there: the rows he was on, at their height`, async ({ page, request }) => {
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: { pinned_messages: [{
        msgId: replyUuid(EARLY), role: 'assistant', label: `outline filler reply ${EARLY}`,
        timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000).toISOString(), pinnedAt: new Date().toISOString(),
      }, { msgId: replyUuid(200), role: 'assistant', label: 'outline filler reply 200', pinnedAt: new Date().toISOString() }] },
    })
    expect(res.ok(), await res.text()).toBe(true)
    await page.goto('/')
    const panel = await openSession(page)
    const history = panel.locator('.session-history')
    const toc = panel.locator('.session-toc')
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toHaveCount(0)

    // He reads some way up from the end: a wheel, so the chat stops following it.
    await history.hover()
    await page.mouse.wheel(0, -1_500)
    await atRest(history)
    await openOutline(toc)
    await toc.locator('.session-toc-row', { hasText: 'outline filler reply 200' }).locator('.session-toc-item').click()
    await atRest(history)
    await openOutline(toc)
    await expect(toc.locator('.session-toc-back')).toBeVisible()
    await history.hover()
    await page.mouse.wheel(0, -2_000)
    await atRest(history)
    /** The first message on screen and its height in the box, once two reads a frame apart agree. */
    const place = () => history.evaluate(async (el) => {
      const read = () => {
        const top = el.getBoundingClientRect().top
        const row = [...el.querySelectorAll('[data-message-id]')].find((r) => r.getBoundingClientRect().bottom > top)
        return row ? { id: row.getAttribute('data-message-id'), top: Math.round(row.getBoundingClientRect().top - top) } : null
      }
      const a = JSON.stringify(read())
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const b = read()
      return JSON.stringify(b) === a ? b : null
    })
    await openOutline(toc)
    let clicked!: () => void
    const twoClicks = new Promise<void>((on) => { clicked = on })
    let was: Awaited<ReturnType<typeof place>> = null
    await expect.poll(async () => { was = await place(); return was !== null }).toBe(true)

    // The older rows are a while coming: both clicks are in before them.
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toHaveCount(0)
    await page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => { await twoClicks; await route.continue() })
    const row = (await toc.locator('.session-toc-row').first().locator('.session-toc-item').boundingBox())!
    await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2)
    for (let k = 1; k <= clicks; k++) { await page.mouse.down({ clickCount: k }); await page.mouse.up({ clickCount: k }) }
    clicked()
    await expect(panel.locator(`[data-message-id="${replyUuid(EARLY)}"]`)).toBeInViewport({ timeout: 30_000 })
    await openOutline(toc)
    await toc.locator('.session-toc-back').click()
    // Measured by that row, not by the first one on screen: rows above it are drawn by now.
    await expect.poll(() => history.evaluate((el, { id, top }) => {
      const row = el.querySelector(`[data-message-id="${id}"]`)
      return row ? Math.abs(row.getBoundingClientRect().top - el.getBoundingClientRect().top - top) : null
    }, was!), { timeout: 20_000 }).toBeLessThanOrEqual(2)
  })

  // The outline shuts on the first click of a double click, so the second lands on the chat, on its way by then. It was taken
  // for the reader's own act, which ends a jump: the chat stood wherever it had come to, with no Back to press again.
  test('a double click on Back, and on a row, goes where one click goes; a click of its own stops the chat', async ({ page, request }) => {
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: { pinned_messages: [120, 200].map((n) => ({ msgId: replyUuid(n), role: 'assistant', label: `outline filler reply ${n}`, pinnedAt: new Date().toISOString() })), passage_comments: [COMMENT] },
    })
    expect(res.ok(), await res.text()).toBe(true)
    await page.goto('/')
    const panel = await openSession(page)
    const history = panel.locator('.session-history')
    const toc = panel.locator('.session-toc')
    await history.hover()
    await page.mouse.wheel(0, -1_500)
    await openOutline(toc)
    await atRest(history)
    const back = toc.locator('.session-toc-back')
    const row = (n: number) => toc.locator('.session-toc-row', { hasText: `outline filler reply ${n}` }).locator('.session-toc-item')
    const top = (id: string) => history.evaluate((el, id) => el.querySelector(`[data-message-id="${id}"]`)!.getBoundingClientRect().top - el.getBoundingClientRect().top, id)
    const first = await history.evaluate((el) => [...el.querySelectorAll<HTMLElement>('[data-message-id]')].find((r) => r.getBoundingClientRect().top > el.getBoundingClientRect().top)!.dataset.messageId!)
    const was = await top(first)
    /** Presses `on`, and the same spot again as click `count` of one double click: at once, or with the chat on its way or there. */
    const twice = async (on: Locator, count: number, { stays = false, at: when = 'on its way' as 'once' | 'on its way' | 'there' } = {}) => {
      if (!stays) await openOutline(toc)
      const at = (await on.boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
      const from = await history.evaluate((el) => {
        const box = el as HTMLElement
        delete box.dataset.under
        document.addEventListener('mousedown', () => document.addEventListener('mousedown', (e) => { box.dataset.under = String(box.contains(e.target as Node) && !(e.target as Element).closest('.session-toc')); setTimeout(() => { box.dataset.taken = String(!e.defaultPrevented) }) }, { capture: true, once: true }), { capture: true, once: true })
        return el.scrollTop
      })
      await page.mouse.down()
      await page.mouse.up()
      if (when !== 'once') await history.evaluate((el, from) => new Promise<void>((on) => { const look = () => { if (Math.abs(el.scrollTop - from) > 200) on(); else requestAnimationFrame(look) }; look() }), from)
      if (when === 'there') await atRest(history)
      await page.mouse.down({ clickCount: count })
      await page.mouse.up({ clickCount: count })
      await expect(history, 'the second click is on the chat itself, or on the list again').toHaveAttribute('data-under', String(!stays))
      await atRest(history)
    }

    await openOutline(toc)
    await row(120).click()
    await atRest(history)
    await twice(back, 2)
    expect(Math.abs(await top(first) - was), 'Back').toBeLessThanOrEqual(2)
    expect(await page.evaluate(() => getSelection()!.toString()), 'no word of the chat is selected').toBe('')
    // There already at the second click: what stands under the pointer now is not what he pressed.
    await openOutline(toc)
    await row(120).click()
    await atRest(history)
    await twice(back, 2, { at: 'there' })
    await expect(history).toHaveAttribute('data-taken', 'false')
    expect(Math.abs(await top(first) - was), 'Back, there before the second click').toBeLessThanOrEqual(2)

    await twice(row(120), 2)
    await expect(history.locator(`[data-message-id="${replyUuid(120)}"]`)).toBeInViewport()
    await openOutline(toc)
    await back.click()
    await atRest(history)
    expect(Math.abs(await top(first) - was), 'Back from a row he clicked twice').toBeLessThanOrEqual(2)

    // A list that stays open asks again on the second click, half way there or there already.
    const comment = panel.locator('.pending-comments-jump')
    for (const at of ['on its way', 'there'] as const) {
      await twice(comment, 2, { stays: true, at })
      await expect(history.locator(`[data-message-id="${replyUuid(120)}"]`)).toBeInViewport()
      await openOutline(toc)
      await back.click()
      await atRest(history)
      expect(Math.abs(await top(first) - was), `Back from a comment he clicked twice, ${at} at the second`).toBeLessThanOrEqual(2)
    }

    // Two clicks the system does not take for one double click: the second is his own act.
    // Pressed at once: a slow machine, or WebKit, is there before a click that waits to see the chat move.
    await openOutline(toc)
    await row(120).click()
    await atRest(history)
    await twice(back, 1, { at: 'once' })
    expect(Math.abs(await top(first) - was), 'stopped on its way').toBeGreaterThan(200)
  })

  // Tool calls have no message id, so a screen full of them gave Back nothing to go to: the button
  // showed, and its press moved nothing. Then, with words before the calls, it went to the words, and
  // from a turn still running to the person's last question.
  type Message = Record<string, unknown>
  const at = (i: number) => new Date(Date.UTC(2026, 10, 16, 8, 0, i)).toISOString()
  const LONG = 'A line of the answer. '.repeat(40)
  const SHORT = 'Let me run these.'
  const bash = (c: number) => ({ name: 'Bash', toolUseId: `run-tool-${c}`, input: { command: `echo step ${c}` }, result: `step ${c}` })
  /** `turns` questions with a long answer each; `callsIn`: that turn has 60 calls before its answer, the first after `words`. */
  const chat = (turns: number, callsIn = -1, words = ''): Message[] => {
    const messages: Message[] = []
    const add = (m: Message) => messages.push({ ...m, timestamp: at(messages.length) })
    for (let n = 0; n < turns; n++) {
      add({ role: 'user', text: `run question ${n}`, msgId: `run-u-${n}` })
      if (n === callsIn) for (let c = 0; c < 60; c++) add({ role: 'assistant', text: c ? '' : words, msgId: `run-c-${c}`, tools: [bash(c)] })
      add({ role: 'assistant', text: `run answer ${n}\n\n${LONG}`, msgId: `run-a-${n}` })
    }
    return messages
  }
  /** The chat's history is what `rows` says at each read. */
  const serve = (page: Page, rows: () => Message[]) => page.route(`**/api/sessions/${SESSION_ID}/history**`, async (route) => {
    const q = new URL(route.request().url()).searchParams
    const all = rows()
    const since = q.get('since')
    await route.fulfill({ json: since !== null
      ? { messages: all.slice(Number(since)), cursor: all.length, delta: true }
      : { messages: all, total: all.length, ...(q.get('source') === 'streams' ? { firstPaintSource: 'snapshot' } : { cursor: all.length }) } })
  })
  const pin = async (request: APIRequestContext, msgId: string) => {
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: { pinned_messages: [{ msgId, role: 'assistant', label: 'the pin', timestamp: at(0), pinnedAt: new Date().toISOString() }] },
    })
    expect(res.ok(), await res.text()).toBe(true)
  }

  // Which folds hold a row was read off the folds drawn so far, before the row's own was: a jump to a step never drawn
  // opened nothing, waited, and said "Couldn't show this message in the chat."; the second press went there.
  test('a pin on a step in a fold never drawn yet: one press opens the fold and goes there, and he may shut it', async ({ page, request }) => {
    const rows: Message[] = Array.from({ length: 40 }, (_, n) => [
      { role: 'user', text: `fold question ${n}`, msgId: `fold-u-${n}` },
      ...[0, 1].map((k) => ({ role: 'assistant', text: `fold step ${n}.${k}`, msgId: `fold-s-${n}-${k}`, tools: [bash(n * 2 + k)] })),
      { role: 'assistant', text: `fold answer ${n}\n\n${LONG}`, msgId: `fold-a-${n}` },
    ]).flat().map((m, i) => ({ ...m, timestamp: at(i) }))
    await serve(page, () => rows)
    await pin(request, 'fold-s-5-1')
    await page.goto('/')
    const panel = await openSession(page, 'fold answer 39')
    const history = panel.locator('.session-history')
    await atRest(history)
    const step = history.locator('[data-message-id="fold-s-5-1"]')
    await expect(history.locator('[data-message-id="fold-a-5"]'), 'its turn is not drawn').toHaveCount(0)

    await openOutline(panel.locator('.session-toc'))
    await panel.locator('.session-toc-item').first().click()
    await expect(step).toBeInViewport({ timeout: 20_000 })
    await atRest(history)
    await expect(step).toBeInViewport()
    await expect(page.locator('.thread-toast')).toHaveCount(0)

    // Asked for by that jump alone: shut by him, no later draw of the chat opens it again.
    const fold = history.locator('[data-testid="turn-fold"]', { has: page.locator('[data-message-id="fold-s-5-1"]') })
    await fold.locator(':scope > .tool-run-toggle').click()
    await expect(step).toHaveCount(0)
    await openOutline(panel.locator('.session-toc'))
    await panel.locator('.session-toc-back').click()
    await expect(history.locator('[data-message-id="fold-a-39"]')).toBeInViewport({ timeout: 20_000 })
    await atRest(history)
    await expect(step).toHaveCount(0)
  })

  /** The chat draws its first rows and no older one until told, or until he presses a row of the outline: it takes none up
   *  while his wheel is on it, here a wheel that asks for no scroll, in every frame. */
  const holdOlderRows = async (page: Page) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __holdOlder: boolean }
      w.__holdOlder = true
      document.addEventListener('pointerdown', (e) => { if ((e.target as Element).closest('.session-toc-item')) w.__holdOlder = false }, true)
      const next = () => {
        if (!w.__holdOlder) return
        for (const box of document.querySelectorAll('.session-history')) box.dispatchEvent(new WheelEvent('wheel', { deltaY: 0 }))
        requestAnimationFrame(next)
      }
      next()
    })
    return () => page.evaluate(() => { (window as unknown as { __holdOlder: boolean }).__holdOlder = false })
  }

  // A turn of words alone, just opened: with his message not drawn yet its words were in a fold, and they stood in the open
  // once it was, all of them above the one he had jumped to: that one went out of view, and nothing said so.
  test('a jump to words of a turn with no step, on a chat just opened: they are on screen once it is still', async ({ page, request }) => {
    const code = (n: number) => `\n\n\`\`\`ts\n${Array.from({ length: 5 + n % 14 }, (_, i) => `const page${i} = queue[${i}] // ${n}`).join('\n')}\n\`\`\``
    const rows: Message[] = Array.from({ length: 480 }, (_, n) => (n % 40 === 0
      ? { role: 'user', text: `words question ${n}`, msgId: `words-${n}` }
      : { role: 'assistant', text: `words line ${n} keeps the oldest first. ${'the queue writes page after index and '.repeat(1 + (n * 5) % 20)}${n % 9 === 4 ? code(n) : ''}`, msgId: `words-${n}` }
    )).map((m, i) => ({ ...m, timestamp: at(i) }))
    await serve(page, () => rows)
    await pin(request, 'words-330')
    await holdOlderRows(page)
    await page.goto('/')
    const panel = await openSession(page, 'words line 479')
    const history = panel.locator('.session-history')
    const words = history.locator('[data-message-id="words-330"]')
    await expect(words, 'not drawn yet').toHaveCount(0)
    await openOutline(panel.locator('.session-toc'))
    await panel.locator('.session-toc-item').first().click()
    await expect(words).toBeInViewport({ timeout: 20_000 })
    // Till the rows the chat draws above it by itself are there, his message among them.
    await expect(history.locator('[data-message-id="words-320"]')).toBeAttached({ timeout: 40_000 })
    await atRest(history)
    await expect(words).toBeInViewport({ ratio: 0.5 })
    await expect(page.locator('.thread-toast')).toHaveCount(0)
  })

  // Which of the session's words answer what he said by voice was read off the drawn rows too: the short words of a long
  // turn stood in a fold until his message was drawn above them, and in the open from then on.
  test('short words that answer what he said by voice stand in the open before his message is drawn', async ({ page }) => {
    const rows: Message[] = Array.from({ length: 240 }, (_, n) => (n === 0 ? { role: 'user', text: 'said by voice', hints: [{ kind: 'voice-reply' }] }
      : n === 239 ? { role: 'assistant', text: `said answer\n\n${LONG}` }
        : n % 2 ? { role: 'assistant', text: `said line ${n}` } : { role: 'assistant', text: '', tools: [bash(n)] }
    )).map((m, n) => ({ ...m, msgId: `said-${n}`, timestamp: at(n) }))
    await serve(page, () => rows)
    const letGo = await holdOlderRows(page)
    await page.goto('/')
    const panel = await openSession(page, 'said answer')
    const history = panel.locator('.session-history')
    const his = history.locator('[data-message-id="said-0"]')
    const line = history.locator('[data-message-id="said-233"]')
    await expect(line).toBeVisible()
    await expect(his, 'his message is not drawn').toHaveCount(0)

    await letGo()
    // The rows above come as he scrolls up to them.
    await history.hover()
    for (let i = 0; i < 400 && await his.count() === 0; i++) { await page.mouse.wheel(0, -200); await page.waitForTimeout(16) }
    await expect(his).toBeAttached()
    await expect(line).toBeVisible()
  })

  // A step of the window drawn between a jump's write and the scroll event of it puts the box back where the step was
  // taken. Here the jump is kept on its way (the box is never still) and no scroll event says so: no step begins.
  test('no older row is drawn while a jump is on its way, and they are drawn once it is there', async ({ page, request }) => {
    const rows: Message[] = Array.from({ length: 480 }, (_, n) => (
      { role: n % 40 === 0 ? 'user' : 'assistant', text: `way line ${n}. ${'the queue writes page after index and '.repeat(1 + (n * 5) % 20)}`, msgId: `way-${n}`, timestamp: at(n) }))
    await serve(page, () => rows)
    // Near the top of the rows a chat opens with, so there are more to draw above it.
    await pin(request, 'way-445')
    await holdOlderRows(page)
    await page.goto('/')
    const panel = await openSession(page, 'way line 479')
    const history = panel.locator('.session-history')
    await openOutline(panel.locator('.session-toc'))
    const drawn = () => history.locator('[data-message-id]').count()
    const sway = await history.evaluateHandle((box) => {
      const quiet = (e: Event) => { if (e.target === box) e.stopImmediatePropagation() }
      const told = { on: true, by: 1 }
      const next = () => { if (!told.on) return; box.scrollTop += told.by = -told.by; requestAnimationFrame(next) }
      // From his press on: the same press lets the older rows go.
      document.addEventListener('pointerdown', () => { window.addEventListener('scroll', quiet, true); next() }, { capture: true, once: true })
      return { stop: () => { told.on = false; window.removeEventListener('scroll', quiet, true) } }
    })
    await panel.locator('.session-toc-item').first().click()
    /** Rows drawn once none came for 40 frames, or null when they went on coming. */
    const during = await history.evaluate((box) => new Promise<number | null>((done) => {
      let was = -1, still = 0, left = 400
      const look = () => {
        const now = box.querySelectorAll('[data-message-id]').length
        still = now === was ? still + 1 : 0
        was = now
        if (still === 40) done(now)
        else if (--left === 0) done(null)
        else requestAnimationFrame(look)
      }
      look()
    }))
    expect(during, 'none begins on the way').not.toBeNull()

    await sway.evaluate((s) => s.stop())
    await expect.poll(drawn, { message: 'there were more to draw, and they come once it is over', timeout: 40_000 }).toBeGreaterThan(during!)
    await atRest(history)
    await expect(history.locator('[data-message-id="way-445"]')).toBeInViewport({ ratio: 0.9 })
  })

  /** Where the call's line is in the box, px from its top. */
  const topOf = (call: Locator) => call.evaluate((el) => el.getBoundingClientRect().top - el.closest('.session-history')!.getBoundingClientRect().top)
  /** Up into the middle of the calls: only calls on screen, no row with a message id. Then the outline opens. */
  const readCalls = async (page: Page, panel: Locator, call: Locator): Promise<number> => {
    const history = panel.locator('.session-history')
    await history.hover()
    await expect(async () => {
      const [row, box] = [await call.boundingBox(), (await history.boundingBox())!]
      const off = row ? row.y - (box.y + box.height / 2) : -400
      if (Math.abs(off) > 60) await page.mouse.wheel(0, Math.max(-400, Math.min(400, off)))
      expect(Math.abs(off)).toBeLessThanOrEqual(60)
    }).toPass({ timeout: 30_000 })
    await openOutline(panel.locator('.session-toc'))
    let was = await topOf(call)
    await expect.poll(async () => { const before = was; was = await topOf(call); return was - before }).toBe(0)
    expect(await history.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return [...el.querySelectorAll('[data-message-id]')].filter((r) => {
        const b = r.getBoundingClientRect()
        return b.height > 0 && b.bottom > box.top && b.top < box.bottom
      }).length
    }), 'no row with a message id is on screen').toBe(0)
    return was
  }
  const jumpAway = async (panel: Locator, target: string, call: Locator) => {
    await panel.locator('.session-toc-row').first().click()
    await expect(panel.locator(`[data-message-id="${target}"]`)).toBeInViewport({ timeout: 30_000 })
    await expect(call).not.toBeInViewport()
  }
  const pressBack = async (panel: Locator) => {
    await openOutline(panel.locator('.session-toc'))
    await panel.locator('.session-toc-back').click()
  }
  /** A reader for expect.poll: what `read` says once two polls in a row say the same. A smooth scroll passes the right place on its way to a wrong one. */
  const still = <T>(read: () => Promise<T>) => {
    let last: string | undefined
    return async () => {
      const now = await read()
      const same = JSON.stringify(now) === last
      last = JSON.stringify(now)
      return same ? now : null
    }
  }
  const expectAt = async (call: Locator, was: number) => {
    await expect(call).toBeInViewport({ timeout: 20_000 })
    await expect.poll(still(async () => Math.abs(await topOf(call) - was))).toBeLessThanOrEqual(2)
  }

  for (const [name, target, words] of [
    ['calls alone, from a reply already drawn', 'run-a-41', ''],
    ['calls alone, from a reply not drawn yet', 'run-a-1', ''],
    ['a line of words before the calls', 'run-a-41', SHORT],
    ['a list before the calls', 'run-a-41', `${SHORT}\n\n- ${LONG}\n- ${LONG}`],
  ] as const) {
    test(`Back to a screen that is all tool calls: ${name}`, async ({ page, request }) => {
      const messages = chat(44, 40, words)
      await serve(page, () => messages)
      await pin(request, target)
      await page.goto('/')
      const panel = await openSession(page, 'run answer 43')
      await openAllTurnFolds(panel)
      await panel.getByRole('button', { name: 'Ran 60 commands', exact: true }).click()
      // Plain words are a note in the fold, one more line to open; a list stands above it as it is.
      if (words === SHORT) await panel.locator('[data-testid="folded-words"] > .tool-run-toggle').click()
      await expect(panel.locator('[data-message-id="run-c-0"]')).toHaveCount(words ? 1 : 0)
      const call = panel.getByText('echo step 30', { exact: false }).first()
      const was = await readCalls(page, panel, call)
      await jumpAway(panel, target, call)
      await pressBack(panel)
      await expectAt(call, was)
    })
  }

  /** The chat `saved`, then question 12 with its turn running: `calls` makes calls in it, `end` ends it. */
  const runTurn = async (page: Page, request: APIRequestContext, saved: Message[]) => {
    await captureWs(page)
    let rows = saved
    await serve(page, () => rows)
    await page.route(`**/api/sessions/${SESSION_ID}`, async (route) => {
      const res = await route.fetch()
      const json = await res.json() as { session: Message }
      await route.fulfill({ response: res, json: { ...json, session: { ...json.session, process_status: 'running' } } })
    })
    // The answer right above the question, so the turn's fold is on screen there too.
    await pin(request, 'run-a-11')
    await page.goto('/')
    const panel = await openSession(page, 'run answer 11')
    const history = panel.locator('.session-history')
    const event = (name: string, data: Message) => injectEvent(page, name, { sessionId: SESSION_ID, taskId: TASK_ID, ...data })
    rows = [...saved, { role: 'user', text: 'run question 12', msgId: 'run-u-12', timestamp: at(100) }]
    await event('session:batch-completed', { count: 1 })
    await expect(history).toContainText('run question 12')
    const calls = async (from: number, to: number) => {
      for (let c = from; c < to; c++) {
        const { name, toolUseId, input, result } = bash(c)
        await event('session:tool-use', { toolName: name, toolUseId, input, msgId: `run-c-${c}` })
        await event('session:tool-result', { toolUseId, result })
      }
    }
    /** The turn ends: its steps are saved, with a long answer. */
    const end = async (steps: Message[]) => {
      rows = [...rows, ...[...steps, { role: 'assistant', msgId: 'run-a-12', text: `run answer 12\n\n${`${LONG}\n\n`.repeat(8)}` }].map((m, i) => ({ ...m, timestamp: at(101 + i) }))]
      await event('session:result', { result: 'done', isError: false })
      await event('session:batch-completed', { count: 1 })
      await expect(history).toContainText('run answer 12')
      await expect(history.locator('.session-live-row')).toHaveCount(0)
    }
    return { panel, history, event, calls, end }
  }

  test('Back to the calls of a running turn: while it runs, once it ended, and once its steps are shut', async ({ page, request }) => {
    const { panel, history, calls, end } = await runTurn(page, request, chat(12))
    await calls(0, 60)
    await openAllTurnFolds(panel)
    await panel.getByRole('button', { name: 'Ran 60 commands', exact: true }).click()
    const call = panel.getByText('echo step 30', { exact: false }).first()

    const was = await readCalls(page, panel, call)
    await jumpAway(panel, 'run-a-11', call)
    await pressBack(panel)
    await expectAt(call, was)

    // The turn ends while he is away.
    await openOutline(panel.locator('.session-toc'))
    await jumpAway(panel, 'run-a-11', call)
    await end(chat(1, 0).slice(1, -1))
    await pressBack(panel)
    await expectAt(call, was)

    // And once more, with the turn's steps shut before he comes back.
    await openOutline(panel.locator('.session-toc'))
    await jumpAway(panel, 'run-a-11', call)
    const fold = history.locator('[data-testid="turn-fold"]').last()
    await fold.locator(':scope > .tool-run-toggle').click()
    await expect(call).toHaveCount(0)
    await pressBack(panel)
    // The header lies over the top of the chat here, so its top is not where he sees it.
    expect(await history.evaluate((el) => parseFloat(getComputedStyle(el).scrollPaddingTop))).toBeGreaterThan(40)
    // Its line stands right under the header, which lies over the top of the box, and nothing covers it.
    await page.mouse.move(0, 0)
    const line = fold.locator(':scope > .tool-run-toggle')
    await expect.poll(still(() => line.evaluate((el) => {
      const box = el.closest('.session-history')!
      const r = el.getBoundingClientRect()
      const room = box.getBoundingClientRect().top + parseFloat(getComputedStyle(box).scrollPaddingTop)
      return { off: Math.round(r.top - room), seen: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
    }))).toEqual({ off: expect.closeTo(0, -1), seen: true })
  })

  // Long words end the running turn's fold, so its first calls are a fold above them that wears the
  // question's index until the turn ends. Back then looked for that index and found an earlier turn's fold.
  test('Back to the calls under a running turn\'s long words, once it ended, with an earlier turn that has steps', async ({ page, request }) => {
    const earlier = chat(12, 6).filter((m) => !/^run-c-(?:[5-9]|\d\d)$/.test(String(m.msgId)))
      .map((m) => (String(m.msgId).startsWith('run-c-') ? { ...m, msgId: `old-${m.msgId}`, tools: [{ ...bash(900 + Number(String(m.msgId).slice(6))) }] } : m))
    const { panel, history, event, calls, end } = await runTurn(page, request, earlier)
    const words = `Now the long part.\n\n${LONG}\n\n${LONG}`
    await calls(0, 4)
    await event('session:text-delta', { delta: words, msgId: 'run-words' })
    await expect(history).toContainText('Now the long part.')
    await calls(4, 64)
    await openAllTurnFolds(panel)
    await panel.getByRole('button', { name: 'Ran 60 commands', exact: true }).click()
    const call = panel.getByText('echo step 34', { exact: false }).first()
    const was = await readCalls(page, panel, call)
    await jumpAway(panel, 'run-a-11', call)
    const steps = Array.from({ length: 64 }, (_, c) => ({ role: 'assistant', text: '', msgId: `run-c-${c}`, tools: [bash(c)] }))
    await end([...steps.slice(0, 4), { role: 'assistant', text: words, msgId: 'run-words' }, ...steps.slice(4)])
    await pressBack(panel)
    // The same calls. They are in a fold of their own by now, so its one line more is above them.
    await expect(call).toBeInViewport({ timeout: 20_000 })
    const line = await history.locator('[data-testid="turn-fold"] > .tool-run-toggle').last().evaluate((el) => el.getBoundingClientRect().height)
    await expect.poll(still(async () => Math.abs(await topOf(call) - was))).toBeLessThanOrEqual(line + 12)
  })
})

test.describe('On a screen of two pixels to one', () => {
  test.setTimeout(120_000)
  test.use({ deviceScaleFactor: 2 })

  // A slow frame holds the page up while the browser scrolls on without it: the page hears of no scroll, the jump took that
  // for the end of its way, and what it then wrote came on top of the scroll still under way. The chat stood past its place.
  // It needs a screen of two pixels to one: at one to one the same steps do not show it.
  test('slow frames on the way: a jump and its Back stand where they go, not past it', async ({ page, request }) => {
    const res = await request.patch(`/api/sessions/${SESSION_ID}`, {
      data: { pinned_messages: [120, 200].map((n) => ({ msgId: replyUuid(n), role: 'assistant', label: `outline filler reply ${n}`, pinnedAt: new Date().toISOString() })) },
    })
    expect(res.ok(), await res.text()).toBe(true)
    await page.goto('/')
    const panel = await openSession(page)
    const history = panel.locator('.session-history')
    const toc = panel.locator('.session-toc')
    await history.hover()
    await page.mouse.wheel(0, -1_500)
    await openOutline(toc)
    await atRest(history)
    /** How far row `id`, or the first one on screen, is under the top of the part he reads in, and its middle from that part's. */
    const stands = (id?: string) => history.evaluate((el, id) => {
      const style = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      const top = box.top + (parseFloat(style.scrollPaddingTop) || 0)
      const bottom = box.bottom - (parseFloat(style.scrollPaddingBottom) || 0)
      const rows = [...el.querySelectorAll<HTMLElement>('[data-message-id]')]
      const row = (id ? rows.find((r) => r.dataset.messageId === id) : rows.find((r) => r.getBoundingClientRect().bottom > top))!
      const at = row.getBoundingClientRect()
      return { id: row.dataset.messageId!, top: at.top - top, middle: (at.top + at.bottom - top - bottom) / 2 }
    }, id)
    /** On the chat's next way, part of it done: the page is slow for some frames and hears of no scroll, for longer than the
     *  jump takes for quiet. (Which of its timer and the next frame's scroll comes first is else the browser's to say.) */
    const slowFrames = () => history.evaluate((el) => {
      const from = el.scrollTop
      delete el.dataset.held
      el.addEventListener('scroll', function on() {
        if (Math.abs(el.scrollTop - from) < 300) return
        el.removeEventListener('scroll', on)
        const until = performance.now() + 400
        const deaf = (e: Event) => { if (e.target === el) e.stopImmediatePropagation() }
        window.addEventListener('scroll', deaf, true)
        requestAnimationFrame(function slow(now) {
          if (now > until) { window.removeEventListener('scroll', deaf, true); el.dataset.held = 'yes'; return }
          const t = performance.now(); while (performance.now() - t < 80);
          requestAnimationFrame(slow)
        })
      })
    })

    const go = async (to: Locator, slow: boolean) => {
      await openOutline(toc)
      if (slow) await slowFrames()
      await to.click()
      if (slow) await expect(history).toHaveAttribute('data-held', 'yes')
      await atRest(history)
    }
    const row = (n: number) => toc.locator('.session-toc-row', { hasText: `outline filler reply ${n}` }).first()

    const was = await stands()
    await go(row(120), false)
    await go(toc.locator('.session-toc-back'), true)
    expect(Math.abs((await stands(was.id)).top - was.top), 'Back').toBeLessThanOrEqual(2)
    await go(row(120), false)
    await go(row(200), true)
    expect(Math.abs((await stands(replyUuid(200))).middle), 'the jump').toBeLessThanOrEqual(2)
  })
})
