/**
 * A long answer on the lighter thread card (threads_light_card; long-answer.ts, thread-light-opening.tsx), at 1510 and 390 px,
 * made-up threads about a garden bench:
 *  1. Not read yet, it shows its opening (whole blocks, its conclusion among them) and one key that says how many lines go on. The key shows the rest where it stands; nothing over it moves; no change of the window's width counts it anew; it
 *     is open yet after a reload.
 *  2. "Acknowledge 2" counts and sends only what stands whole; Enter on the long one, where the bar goes, reads nothing. Its own Acknowledge
 *     reads it, shut as it is.
 *  3. His words in its Request, and his answer to a decision, leave it unread.
 *  4. The bar counts it as one and goes to its opening; By conversation shows it the same way; a search for words past its opening opens it.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { looksThrough, answer, asksHim, footKey, key, moved, ownField, wheelToMiddle } from './thread-light-helpers'
import { cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { cardBase, holdSweepMoment, settle, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'
import { stubThreadLane } from './threads-view-search-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_fold_by_state', 'threads_search', 'threads_light_card'])]
const WIDTHS = [1510, 390] as const, WALKS = ['open', 'press', 'enter', 'reply', 'pick', 'find', 'twice'] as const
type Width = (typeof WIDTHS)[number]
type Walk = (typeof WALKS)[number]
const SAYS = 'Take the cedar boards.', END = 'The saw is booked for Friday', FIRST = 'The bench goes by the pond.', LAST = 'The old bench is gone.'
const LONG = [`**${SAYS}** They last in the rain and need no paint.`, 'I looked at three kinds:', '| Wood | Price | Lasts |\n|---|---|---|\n| Cedar | 90 | 20 years |\n| Pine | 40 | 6 years |\n| Oak | 160 | 30 years |', '- Cedar is light to carry.\n- Pine wants paint every spring.\n- Oak splits at the screws.', `${END}, so the boards can be cut the same day.`].join('\n\n')
const OIL_SAYS = 'Use linseed oil.', OIL = [`**${OIL_SAYS}** Two thin coats, a day apart, are enough for the first year.`, 'How much of it one coat takes:', '```\nseat   2.4 m2   0.12 l\nback   1.1 m2   0.06 l\nlegs   0.8 m2   0.04 l\ntotal  4.3 m2   0.22 l\n```', 'A small tin holds half a litre.'].join('\n\n')
const PICK = 'Two boards or three for the seat?', OPTIONS = [{ id: 'o1', label: 'Three boards', recommended: true }, { id: 'o2', label: 'Two boards' }]
const ID = (walk: Walk, w: Width) => `th-0f9${WALKS.indexOf(walk)}${w === 390 ? 2 : 1}0000000`
const lead = {} as Record<Width, string>, project = (w: Width) => `Garden bench ${w} ${STAMP}`
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
test.setTimeout(180_000)

test.beforeAll(async ({ request }) => {
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port), ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  undo.push(await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_card_boxes: true, threads_choice_reads_box: true, threads_sweep: true }), await holdSweepMoment(request, home))
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  for (const w of WIDTHS) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Build ${w} ${STAMP}`, project: project(w), source: 'local' })).task.id)
    lead[w] = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project(w) })).task.id
    made.push(lead[w])
    fs.writeFileSync(`${home}/org/threads/${lead[w]}.json`, JSON.stringify({ version: 1, taskId: lead[w], threads: WALKS.map((walk, i) => {
      const id = ID(walk, w), min = 60 - i * 5
      let n = 0
      const reply = (text: string, name: string, more: object = {}) => { n++; return { id: `rp-${id.slice(3, -1)}${n}`, name, at: ago(min - n), filedAt: ago(min - n), kind: 'answer', from: 'answer', placed: true, text, ...more } }
      const asked = (req: number, asks: string, replies: object[]) => ({ id: `tm-${id.slice(3, -1)}${req}`, at: ago(min), text: `Please ${asks.toLowerCase()}.`, asks, via: 'chat', readsNothing: true, req, round: 'A', replies })
      const answers = [asked(1, 'Find a place', [reply(FIRST, 'A1')]), asked(2, 'Choose the wood', [reply(LONG, 'A1')])]
      // Two long ones, and one Request he is through with: the foot holds all it can.
      if (walk === 'twice') return { ...cardBase(STAMP, id, `Bench ${walk}`, 'answered', min - 3), messages: [{ ...asked(1, 'Sweep the path', [reply('The path is swept.', 'A1', { acted: { how: 'ack', at: ago(min - 3) } })]), readAt: ago(min - 3) }, asked(2, 'Find a place', [reply(FIRST, 'A1')]), asked(3, 'Choose the wood', [reply(LONG, 'A1')]), asked(4, 'Clear the old one', [reply(LAST, 'A1')]), asked(5, 'Choose the oil', [reply(OIL, 'A1')])] }
      if (walk !== 'pick') return { ...cardBase(STAMP, id, `Bench ${walk}`, 'answered', min - 3), messages: [...answers, asked(3, 'Clear the old one', [reply(LAST, 'A1')])] }
      return { ...cardBase(STAMP, id, `Bench ${walk}`, 'needs', min - 3), ask: PICK, askId: `ask-${id}`, needsAt: ago(min - 3), reply: 'The seat can be wide or narrow.', replyAt: ago(min - 3), options: OPTIONS, user_kind: 'user_own', user_kind_why: 'It is his seat',
        messages: [...answers, asked(3, 'Size the seat', [reply('The seat can be wide or narrow.', 'A1', { kind: 'ask', from: 'ask', ask: PICK, askId: `ask-${id}`, options: OPTIONS.map((o) => o.label) })])] }
    }) }))
    await expect.poll(async () => (await threadsOf(request, lead[w])).length, { timeout: 30_000 }).toBe(WALKS.length)
  }
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); for (const f of undo) await f(request) })

const shot = async (what: Locator | Page, name: string) => { if (process.env.LIGHT_LONG_OUT) await what.screenshot({ path: `${process.env.LIGHT_LONG_OUT}/${name}.png` }) }
async function open(page: Page, w: Width, walk: Walk): Promise<Locator> {
  const narrow = w < 500
  await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1000, theme: 'light' }, FLAGS)
  if (!narrow) await page.addInitScript(() => { try { localStorage.setItem('open-walnut-org-rail-w-vp', '75') } catch { /* storage blocked */ } })
  // The width first, then the page: an answer is cut at the width its card is first drawn at.
  if (narrow) { await openLead(page, project(w), ID(walk, w)); await page.setViewportSize({ width: w, height: 844 }); await page.reload(); await expect(page.locator(cardSel(ID(walk, w)))).toBeVisible({ timeout: 30_000 }) } else await openLead(page, project(w), ID(walk, w))
  const card = page.locator(cardSel(ID(walk, w)))
  await looksThrough(card)
  await card.getByTestId('org-thread-light-foot').scrollIntoViewIfNeeded()
  await framesDrawn(page, 10)
  return card
}
const more = (card: Locator) => card.getByTestId('org-answer-more')
const foot = (card: Locator) => card.getByTestId('org-thread-light-foot')
/** Brings `el` a little under the middle of the list by the wheel, as he does. */
async function wheelTo(page: Page, el: Locator): Promise<void> {
  const list = await el.evaluate((e) => { let s = e.parentElement!; while (!(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement!; const r = s.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top, h: r.height } })
  await page.mouse.move(list.x, list.y + list.h / 2)
  for (let i = 0; i < 60; i++) {
    const off = (await el.boundingBox())!.y - (list.y + list.h * 0.6), was = off
    if (Math.abs(off) < 4) return
    await page.mouse.wheel(0, Math.max(-200, Math.min(200, off)))
    await framesDrawn(page, 3)
    if ((await el.boundingBox())!.y - (list.y + list.h * 0.6) === was) return // the list's end
  }
}
/** What the server keeps as read of a thread's answers, by their words. */
const read = async (page: Page, w: Width, walk: Walk) => ((await threadsOf(page.request, lead[w])).find((x) => x.id === ID(walk, w)) as unknown as { messages: Array<{ replies?: Array<{ text: string; kind: string; acted?: unknown }> }> }).messages.flatMap((m) => m.replies ?? []).filter((r) => r.acted && r.kind === 'answer').map((r) => r.text)
/** The answers each write names, by their words, from now on. */
function named(page: Page): string[][] {
  const out: string[][] = []
  page.on('request', (r) => { const b = r.method() === 'PATCH' ? r.postDataJSON() as Record<'ack_replies' | 'ack_answers', Array<{ id?: string; words?: string }> | undefined> | null : null, names = [...(b?.ack_replies ?? []), ...(b?.ack_answers ?? [])]; if (names.length) out.push(names.map((a) => a.words ?? String(a.id))) })
  return out
}

for (const w of WIDTHS) {
  test(`${w}: its opening and one key; the key shows the rest in place, and it stays as he left it`, async ({ page }) => {
    const card = await open(page, w, 'open'), long = answer(card, SAYS), turn = more(card)
    await expect(turn, 'the short ones are whole').toHaveCount(1)
    await expect(turn).toHaveText(/^\d+ more lines$/)
    await expect(turn).toHaveAttribute('aria-expanded', 'false')
    await expect(long.getByText(SAYS)).toBeVisible()
    for (const hidden of ['I looked at three kinds:', 'Oak splits at the screws.', END]) await expect(long.getByText(hidden)).toBeHidden()
    await expect(foot(card).getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 2')
    await expect(foot(card).getByTestId('org-thread-ack-all')).toHaveAttribute('title', '1 long answer you have not opened stays unread')
    await shot(card, `${w}-shut`)

    // The window's width changes: what he sees stays what he sees.
    const said = await turn.textContent(), size = page.viewportSize()!
    await page.setViewportSize({ width: size.width - (w < 500 ? 40 : 300), height: size.height })
    await framesDrawn(page, 10)
    expect(await turn.textContent()).toBe(said)
    await expect(long.getByText(END)).toBeHidden()
    await page.setViewportSize(size)
    await framesDrawn(page, 10)

    // Under the bar at the list's top the press itself would scroll the list.
    await wheelToMiddle(turn)
    const over = [card.getByTestId('org-thread-head'), answer(card, FIRST), long.getByText(SAYS)]
    expect(await moved(page, over, async () => { await turn.click(); await expect(long.getByText(END)).toBeVisible() })).toEqual([0, 0, 0])
    await expect(turn).toHaveText('Show less')
    await expect(turn).toHaveAttribute('aria-expanded', 'true')
    await expect(turn).toBeFocused()
    await expect(foot(card).getByTestId('org-thread-ack-all'), 'opened, it is one of them').toHaveText('Acknowledge all 3')
    await shot(card, `${w}-open`)

    await page.reload()
    await expect(turn, 'open yet').toHaveText('Show less', { timeout: 30_000 })
    await expect(long.getByText(END)).toBeVisible()
    // Shut again from its end, its opening is in sight; and he has seen it, so "all" reads it.
    await turn.scrollIntoViewIfNeeded()
    await turn.click()
    await expect(turn).toHaveText(said!)
    await expect(long.getByText(SAYS)).toBeInViewport()
    await looksThrough(card)
    await expect(foot(card).getByTestId('org-thread-ack-all')).toHaveText('Acknowledge all 3')
    expect(await read(page, w, 'open')).toEqual([])
  })

  test(`${w}: Acknowledge 2 names the two that stand whole; its own key reads it as it stands`, async ({ page }) => {
    const card = await open(page, w, 'press'), sent = named(page), long = answer(card, SAYS), all = foot(card).getByTestId('org-thread-ack-all')
    await expect(all).toHaveText('Acknowledge 2')
    const still = [card.getByTestId('org-thread-head'), answer(card, FIRST), long, more(card), answer(card, LAST), foot(card)], none = still.map(() => 0)
    expect(await moved(page, still, async () => { await all.click(); await expect(key(foot(card), 'Undo 2')).toBeVisible() })).toEqual(none)
    await asksHim(card, SAYS)
    for (const words of [FIRST, LAST]) await expect(answer(card, words)).toContainText('Acknowledged')
    await expect.poll(() => read(page, w, 'press')).toEqual([FIRST, LAST])
    expect(sent).toEqual([[FIRST, LAST]])
    await shot(card, `${w}-acknowledged`)
    await key(long, 'Acknowledge').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 6)
    expect(await moved(page, still, async () => { await key(long, 'Acknowledge').click(); await expect(long).toContainText('Acknowledged') })).toEqual(none)
    await expect(more(card), 'read, it stands as it stood').toHaveText(/more lines/)
    await expect.poll(async () => (await read(page, w, 'press')).length).toBe(3)
    expect(sent.at(-1)).toEqual([LONG])
  })

  test(`${w}: opened after a press, they have an Acknowledge of their own beside that press's Undo`, async ({ page }) => {
    const card = await open(page, w, 'twice'), sent = named(page), row = foot(card), all = row.getByTestId('org-thread-ack-all'), undos = row.getByTestId('thread-ack-stay-undo')
    const mid = async (l: Locator) => { const b = (await l.boundingBox())!; return Math.round(b.y + b.height / 2) }
    await expect(all).toHaveText('Acknowledge 2')
    await all.click()
    await expect(undos).toHaveText(['Undo 2'])
    await expect.poll(() => read(page, w, 'twice')).toEqual(['The path is swept.', FIRST, LAST])
    await more(answer(card, SAYS)).click()
    await expect(undos, 'a press on it takes back the two it read').toHaveText(['Undo 2'])
    await expect(more(answer(card, OIL_SAYS))).toHaveText(/^\d+ more lines$/)
    await more(answer(card, OIL_SAYS)).click()
    await expect(all).toHaveText('Acknowledge all 2')
    await expect(undos).toHaveText(['Undo 2'])
    await row.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    await shot(page, `${w}-both-keys`)
    expect(await mid(all), 'the two keys in one row').toBe(await mid(undos))
    const still = [card.getByTestId('org-thread-head'), row, footKey(card), undos.first()], none = still.map(() => 0), seat = await all.boundingBox()
    expect(await moved(page, still, async () => { await all.click(); await expect(undos).toHaveText(['Undo 2', 'Undo 2']) })).toEqual(none)
    // An Undo has less room at its sides than the key (buttons.css .btn-message): its end is the key's, and what that leaves is a margin before it.
    const ends = (b: { x: number; y: number; width: number; height: number } | null) => b && [b.x + b.width, b.y, b.height].map(Math.round)
    expect(ends(await undos.last().boundingBox()), 'its Undo is where he pressed').toEqual(ends(seat))
    await expect.poll(async () => (await read(page, w, 'twice')).length).toBe(5)
    expect(sent.at(-1)).toEqual([LONG, OIL])
    await shot(page, `${w}-both-undos`)
    // The first press taken back while the second stands: its two answers alone.
    await undos.first().click()
    await expect(all).toHaveText('Acknowledge all 2')
    await expect(undos).toHaveText(['Undo 2'])
    await expect.poll(() => read(page, w, 'twice')).toEqual(['The path is swept.', LONG, OIL])
    for (const words of [FIRST, LAST]) await asksHim(card, words)
    await undos.first().click()
    await expect(all).toHaveText('Acknowledge all 4')
    await expect(undos).toHaveCount(0)
    await expect.poll(() => read(page, w, 'twice')).toEqual(['The path is swept.'])
  })

  test(`${w}: the bar goes to its opening; Enter there reads neither it nor another answer, and says why`, async ({ page }) => {
    const card = await open(page, w, 'enter'), sent = named(page), bar = at(page, 'thread-sweep-ack')
    const count = async () => Number(/(\d+) to /.exec((await bar.getAttribute('aria-label'))!)![1]), before = await count()
    // Round to the long answer of this card.
    const here = answer(card, SAYS)
    for (let i = 0; i < before && !(await here.getAttribute('data-light-here')) && (await here.getAttribute('data-light-here')) === null; i++) {
      const was = await page.evaluate(() => document.querySelector('[data-testid="org-rail"] [data-light-here]')?.textContent ?? '')
      await bar.click()
      await expect.poll(() => page.evaluate(() => document.querySelector('[data-testid="org-rail"] [data-light-here]')?.textContent ?? ''), { message: 'it is at the next one' }).not.toBe(was)
      await framesDrawn(page, 6)
    }
    await expect(here).toHaveAttribute('data-light-here', '')
    await expect(here.getByText(SAYS)).toBeInViewport()
    await expect(more(card), 'it lands on the opening').toHaveText(/more lines/)
    const frame = page.locator(`${cardSel(ID('enter', w))}[data-sweep-keys="armed"], ${cardSel(ID('enter', w))} [data-sweep-keys="armed"]`).first()
    await expect(frame).toBeAttached({ timeout: 10_000 })
    await settle(page)
    // The key goes to what it marks and reads nothing else of the card meanwhile (thread-sweep-frame.tsx markedIn).
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-testid="org-rail"] .thread-sweep-note')).toHaveText('Open the long answer first')
    await settle(page)
    expect(sent).toEqual([])
    expect(await read(page, w, 'enter')).toEqual([])
    expect(await count(), 'all of them wait yet').toBe(before)
  })

  test(`${w}: words in its Request, and his choice, leave it unread`, async ({ page }) => {
    const card = await open(page, w, 'reply')
    await ownField(card, FIRST).click()
    await page.keyboard.type('By the pond is good')
    // sweep-keys: his field's own Enter
    await page.keyboard.press('Enter')
    await expect.poll(() => read(page, w, 'reply'), { message: 'the answer over his words, in their Request' }).toEqual([FIRST])
    await expect(more(card)).toHaveText(/more lines/)

    const other = page.locator(cardSel(ID('pick', w)))
    await other.getByRole('button', { name: /Three boards/ }).scrollIntoViewIfNeeded()
    await expect(more(other)).toHaveText(/more lines/)
    await other.getByRole('button', { name: /Three boards/ }).click()
    await expect.poll(async () => ((await threadsOf(page.request, lead[w])).find((x) => x.id === ID('pick', w)) as { state: string }).state).not.toBe('needs')
    expect(await read(page, w, 'pick'), 'none of its answers').toEqual([])
    await expect(more(other)).toHaveText(/more lines/)
  })

  test(`${w}: By conversation the same, and a search for its hidden words opens it`, async ({ page }) => {
    await stubThreadLane(page, [{ node: lead[w], threadId: ID('find', w), title: 'Bench find', reply: LONG }])
    const card = await open(page, w, 'find')
    if (w < 500) await at(page, 'threads-search-key').first().click() // a wide pane has its field in sight
    await page.getByRole('searchbox', { name: 'Search threads' }).fill('splits at the screws')
    const found = page.getByTestId('threads-search-layer').locator(`[data-thread-id="${ID('find', w)}"]`).first()
    await expect(found.getByText('Oak splits at the screws.')).toBeVisible({ timeout: 20_000 })
    await expect(more(found)).toHaveText('Show less')
    await expect(foot(found).getByTestId('org-thread-ack-all'), 'the search opened it, he did not').toHaveText('Acknowledge 2')
    await shot(page, `${w}-found`)
    await more(found).click()
    await expect(more(found)).toHaveText(/more lines/)
    await framesDrawn(page, 20)
    await expect(more(found), 'his Show less stands').toHaveText(/more lines/)
    await page.getByRole('searchbox', { name: 'Search threads' }).click()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('threads-search-layer')).toHaveCount(0)
    await expect(more(card), 'in the list it is as he left it').toHaveText(/more lines/)
    await expect(foot(card).getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 2')

    await at(page, 'org-threads-view-time').first().click()
    if (await at(page, 'thread-time-way').first().isVisible()) { await at(page, 'thread-time-way').first().click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').first().click()
    const item = at(page, 'thread-time-item').filter({ hasText: 'Choose the wood' }).filter({ hasText: SAYS }).first()
    await item.scrollIntoViewIfNeeded()
    await expect(more(item)).toHaveText(/more lines/)
    await shot(item, `${w}-conversation`)
  })
}
