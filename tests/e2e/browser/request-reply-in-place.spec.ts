/**
 * What he types in a Request is a message of that Request (experiment threads_request_response; 2026-12-25, a check at
 * 2504 and 390 wide: his Reply stood as bare words under the Reply key with no time, and after a reload it was an
 * untitled "Request 6" at the thread's end). A node's Threads-only view, real server, his real keys, invented garden
 * threads, the switches as production has them:
 *
 *  1. His words stand as a bubble with their time over the Request's last row, at once; what is under the Request stays.
 *  2. The page opened anew: the same bubble, in the same Request, and no Request more.
 *  3. The same with a picture he pastes, in the first Request of a card longer than the screen: his words and the picture
 *     stand in it from the first frame, nothing on the page moves in any, and a reload finds them there (2026-12-25: they
 *     stood at the card's end, about 2,000 px lower, as a Request of its own).
 *  4. A sentence from the card's own field, at its foot: in the Request of the newest message from the first frame, and a
 *     reload finds it there. With the field pinned over the card nothing moves in any frame; at the card's end the field
 *     stays where it is and the sentence comes in over it.
 *  5. A decision waits for him: he presses Reply and sends three sentences, typing on after each. Every one stands once, in
 *     order, at its Enter, as he types on, answered and after a reload, in List and in Time (2026-12-26: the first
 *     went as he typed the second, and only the last was left). The field he types on in stays where it is,
 *     with nothing drawn over it, and after the reload they are in the Request the decision stood in, none of its own.
 *
 * Stills: test-results/request-reply/<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { LIGHT_RUN, bringNew, timeBy } from './card-look-run'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { pastePicture } from './paste-picture'
import { holdsStill } from './holds-still-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Reply in place ${STAMP}`
const STILLS = process.env.REQUEST_REPLY_STILLS ?? 'test-results/request-reply'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }
const SIZES = [{ w: 2504, h: 1363, tag: 'a' }, { w: 390, h: 844, tag: 'b' }] as const
type Size = (typeof SIZES)[number]
const threadId = (s: { tag: string }) => `th-0000001e${s.tag}010`
/** The picture walk: a thread of its own for each width. */
const PICTURED = [{ w: 2504, h: 1363, tag: 'c' }, { w: 1440, h: 900, tag: 'd' }, { w: 390, h: 844, tag: 'e' }] as const
/** The walks of the card's foot: threads of their own too, or a Reply of the picture walk is the newest message there. */
const FOOTED = PICTURED.map((s, i) => ({ ...s, tag: String(i + 1) }))
/** Its newest message is in the first Request and has no answer yet, far over the field. */
const FAR = [{ w: 1440, h: 900, tag: '4' }, { w: 390, h: 844, tag: '5' }] as const
/** Three sentences in a row from the Reply of a decision that waits for him, in List, and in Time by thread (by conversation a decision has its own field, no Reply). */
const IN_A_ROW = [{ w: 1568, h: 980, view: 'list', tag: '6' }, { w: 1568, h: 980, view: 'time', tag: '7' }, { w: 390, h: 844, view: 'list', tag: '8' }, { w: 390, h: 844, view: 'time', tag: '9' }] as const
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

type Said = readonly [minAgo: number, text: string, read: boolean]
/** One message of his with the replies to it, as the store writes them. */
function asked(s: { tag: string }, n: number, req: number, minAgo: number, text: string, asks: string, replies: readonly Said[]) {
  return {
    id: `tm-0000001e${s.tag}0${n}`, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true, asks,
    replies: replies.map(([m, words, read], k) => ({ name: `A${k + 1}`, id: `rp-0000001e${s.tag}${n}${k}`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', placed: true, text: words, ...(read ? { acted: { how: 'ack', at: at(m - 1) } } : {}) })),
  }
}
const garden = (s: Size) => ({
  id: threadId(s), title: `The pond pump ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), latest: 'The new belt is on',
  messages: [
    asked(s, 1, 1, 190, 'why does the pump stop at night', 'Why does the pump stop at night?', [[185, 'The heater and the pump start together and the switch cuts out.', false]]),
    asked(s, 2, 2, 120, 'did the fish mind', 'Did the fish mind?', [[115, 'No. All nine are fine.', false], [100, 'One had a torn fin; it heals.', false]]),
    asked(s, 3, 3, 60, 'what does a new belt cost', 'What does a new belt cost?', [[55, 'Eleven euros.', false]]),
  ],
})

/** A card longer than the screen. */
const orchard = (s: { w: number; tag: string }) => ({
  id: threadId(s), title: `The pear orchard ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), latest: 'The nets are up',
  messages: Array.from({ length: 7 }, (_, i) => asked(s, i + 1, i + 1, 190 - i * 20, `what about row ${i + 1}`, `What about row ${i + 1}?`, [[185 - i * 20, `Row ${i + 1} is pruned. ${'The cuttings lie by the gate and go on the heap once they are dry. '.repeat(6)}`, false]])),
})

const farOrchard = (s: (typeof FAR)[number]) => {
  const t = orchard(s), [first, ...rest] = t.messages
  return { ...t, messages: [{ ...first!, replies: first!.replies.map((r) => ({ ...r, acted: { how: 'ack', at: at(24) } })) }, ...rest, { ...asked(s, 8, 1, 30, 'and the stump there', 'What about row 1?', []), re: first!.id, sameAs: first!.id }] }
}

const hedge = (s: (typeof IN_A_ROW)[number]) => ({
  id: threadId(s), title: `The hedge ${s.view} ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(50), latest: 'The hedge is a metre too high',
  messages: [asked(s, 1, 1, 60, 'how high is the hedge', 'How high is the hedge?', [[50, 'Two metres, one more than the path needs.', false]])],
})

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pond ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  writeLeadThreads(walnutHome, lead.task, [...SIZES.map(garden), ...PICTURED.map(orchard), ...FOOTED.map(orchard), ...FAR.map(farOrchard), ...IN_A_ROW.map(hedge)])
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openCard(page: Page, s: { w: number; h: number; tag: string }): Promise<Locator> {
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${threadId(s)}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
    await card.first().waitFor({ timeout: 2_000 }).catch(() => undefined)
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
/** The last row of a Request, with its Reply: on the lighter card the field alone. */
const lastRow = (box: Locator) => box.locator(LIGHT_RUN ? '[data-testid="org-request-own-row"]' : '.org-thread-entry-meta')
const cardN = (card: Locator, n: number) => card.locator(`[data-request][data-n="${n}"]`)
const still = async (page: Page, name: string, s: { w: number }) => { fs.mkdirSync(STILLS, { recursive: true }); await page.screenshot({ path: `${STILLS}/${name}-${s.w}.png`, animations: 'disabled' }) }
const top = (el: Locator) => el.evaluate((x) => x.getBoundingClientRect().top)
/** Whether it begins over the end of its list, where he sees it. */
const begins = (el: Locator) => el.evaluate((x) => { let n = x.parentElement!; while (!/auto|scroll/.test(getComputedStyle(n).overflowY)) n = n.parentElement!; return x.getBoundingClientRect().top < n.getBoundingClientRect().bottom })

for (const s of SIZES) {
  test(`his Reply is a message of the Request he typed it in, then and after a reload (${s.w})`, async ({ page }) => {
    let card = await openCard(page, s)
    await expect(card.locator('[data-request]')).toHaveCount(3)
    const box = cardN(card, 2), row = lastRow(box)
    await row.getByTestId('org-thread-box-reply').click()
    const field = box.getByTestId('org-thread-box-reply-field')
    await expect(field).toBeVisible()
    const words = `Which one has the torn fin ${s.w}`
    await page.keyboard.type(words)
    await expect(field.locator('textarea')).toHaveValue(words)
    await still(page, '1-typed', s)
    const before = { next: await top(cardN(card, 3)), seen: await begins(cardN(card, 3)) }
    await page.keyboard.press('Enter')

    const mine = box.locator('.org-request-said').filter({ hasText: words })
    await expect(mine).toHaveCount(1)
    await expect(mine.getByTestId('org-thread-bubble').locator('.org-thread-words')).toHaveText(words)
    await expect(mine.locator('.org-request-when'), 'its time, as in his other messages').toHaveText(/\d+:\d\d/)
    const place = async () => ({ mine: (await mine.boundingBox())!, row: (await row.boundingBox())!, last: (await box.getByText('One had a torn fin').boundingBox())! })
    // Read once all three are drawn: his words are the server's own a moment after his press.
    let now = await place()
    await expect.poll(async () => { now = await place(); return !!now.mine && !!now.row && !!now.last }).toBe(true)
    expect(now.mine.y, 'after the answers before it').toBeGreaterThan(now.last.y)
    expect(now.mine.y + now.mine.height, 'over the row with Reply').toBeLessThanOrEqual(now.row.y + 1)
    // Where the Request under it was in sight it stands; where this one's own end was under the view, his words come up to the row held there.
    const still0 = async () => { if (before.seen) expect(Math.abs((await top(cardN(card, 3))) - before.next), 'the Request under it').toBeLessThan(1) }
    await still0()
    // Filed: the server's own record says it is part of that Request, and the page as he left it stands.
    const stored = async () => (((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string; sameAs?: string }> }> }).threads.find((t) => t.id === threadId(s))?.messages.find((m) => m.text === words)?.sameAs)
    await expect.poll(stored, { timeout: 30_000 }).toBe(`tm-0000001e${s.tag}02`)
    await expect(mine).toHaveCount(1)
    await still(page, '1-sent', s)

    // The page opened anew.
    card = await openCard(page, s)
    await expect(card.locator('[data-request]'), 'no Request more').toHaveCount(3)
    // The last he said stays in sight till it is answered (drawn-open.ts): his words stand in it once, with no press.
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
    await expect(card.getByText(words)).toHaveCount(1)
    await still(page, '2-reload', s)

    // A short word on it is words like any (no list says what a thanks is): his message in that Request, no act on it.
    const thanks = 'ok, thanks'
    const filed = async () => (((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string; reactsTo?: unknown }> }> }).threads.find((t) => t.id === threadId(s))?.messages.filter((m) => m.text === thanks).map((m) => !!m.reactsTo))
    await lastRow(cardN(card, 2)).getByTestId('org-thread-box-reply').click()
    await page.keyboard.type(thanks)
    await page.keyboard.press('Enter')
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: thanks })).toHaveCount(1)
    await expect.poll(filed, { timeout: 30_000 }).toEqual([false])
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: thanks })).toHaveCount(1)
    card = await openCard(page, s)
    await expect(card.locator('[data-request]'), 'no Request more').toHaveCount(3)
    // The question he sent before it has no answer yet, so it stands and the Request says WIP; his thanks is words as any: it is in the Request once, in its line or out of it.
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
    const lines = cardN(card, 2).locator('[data-testid="org-request-read"][aria-expanded="false"]')
    for (let i = 0; i < 6 && await lines.count(); i++) await lines.first().click()
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: thanks })).toHaveCount(1)
    await expect(card.getByText(thanks)).toHaveCount(1)
    await still(page, '3-thanks', s)
  })
}

for (const s of PICTURED) {
  test(`his Reply with a picture stands in the Request he typed it in, at once and after a reload, and nothing moves (${s.w})`, async ({ page }) => {
    let card = await openCard(page, s)
    const requests = await card.locator('[data-request]').count()
    const box = cardN(card, 1)
    await lastRow(box).getByTestId('org-thread-box-reply').last().click()
    const field = box.getByTestId('org-thread-box-reply-field')
    const words = `Like the one at this gate ${s.w}`
    await pastePicture(field.locator('textarea'))
    await expect(field.locator('.chat-image-preview img')).toHaveCount(1)
    await page.keyboard.type(words)
    await expect(field.locator('textarea')).toHaveValue(words)
    await expect(field.locator('.chat-image-preview.is-uploading')).toHaveCount(0)
    await still(page, '3-typed', s)
    // Every frame from his press on: where each Request's name stands, and where his words are.
    await card.evaluate((el, said) => {
      const w = window as unknown as { __frames: Array<{ tops: number[]; mine: number; elsewhere: number; pictures: number }> }
      w.__frames = []
      const first = el.querySelector('[data-request][data-n="1"]')!
      const read = () => {
        const shown = Array.from(el.querySelectorAll('.org-request-said')).filter((x) => x.textContent!.includes(said))
        w.__frames.push({
          tops: Array.from(el.querySelectorAll('[data-request]')).map((x) => x.getBoundingClientRect().top),
          mine: shown.filter((x) => first.contains(x)).length, elsewhere: shown.filter((x) => !first.contains(x)).length,
          pictures: shown.filter((x) => first.contains(x) && x.querySelector('img')).length,
        })
        requestAnimationFrame(read)
      }
      requestAnimationFrame(read)
    }, words)
    await page.keyboard.press('Enter')
    const mine = box.locator('.org-request-said').filter({ hasText: words })
    await expect(mine).toHaveCount(1)
    await still(page, '3-sent', s)
    type Kept = { text: string; sameAs?: string; images?: string[]; answer?: { text: string } }
    const stored = async (): Promise<Kept | undefined> => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Kept[] }> }).threads.find((t) => t.id === threadId(s))?.messages.find((m) => m.text === words)
    await expect.poll(async () => { const m = await stored(); return m && [m.sameAs, m.images?.length] }, { timeout: 30_000 }).toEqual([`tm-0000001e${s.tag}01`, 1])
    await holdsStill(page, async () => { await expect(mine, 'his words stand once all the while').toHaveCount(1) }, 2_500)
    const frames = await page.evaluate(() => (window as unknown as { __frames: Array<{ tops: number[]; mine: number; elsewhere: number; pictures: number }> }).__frames)
    const from = frames.findIndex((f) => f.mine || f.elsewhere)
    expect(from, 'his words came').toBeGreaterThanOrEqual(0)
    expect(frames.slice(from).filter((f) => f.mine !== 1 || f.elsewhere || f.pictures !== 1).length, 'frames where his words or the picture are not in his Request, once').toBe(0)
    const start = frames[0]!.tops
    expect(Math.max(...frames.map((f) => Math.max(...start.map((y, i) => (i ? Math.abs((f.tops[i] ?? 1e6) - y) : 0))))), 'the farthest a Request under it moved, px').toBeLessThan(1)
    expect(frames.at(-1)!.tops.length, 'no Request of its own').toBe(start.length)
    await still(page, '3-filed', s)

    card = await openCard(page, s)
    await expect(card.locator('[data-request]')).toHaveCount(requests)
    // The last he said stays in sight till it is answered (drawn-open.ts), so nothing has to be opened.
    await expect(cardN(card, 1).locator('.org-request-said').filter({ hasText: words }).locator('img')).toHaveCount(1)
    await expect(card.getByText(words)).toHaveCount(1)
    await still(page, '4-reload', s)
  })
}

/** Each frame from his press: the field, the card's end, each Request, his words, where the list itself stands, and what he has not read on the screen (its top under the list's). */
type Frames = Array<{ list: string; field: number; end: number; tops: number[]; mine: number; all: number; unread: Array<number | null> }>
for (const s of FOOTED) {
  test(`a sentence from the foot stands in its Request at once and after a reload, the field stays, and one begun before a question is no answer to it (${s.w})`, async ({ page }) => {
    let card = await openCard(page, s)
    // The card's end has one field, the last Request's.
    const newest = cardN(card, 7), reply = newest.getByTestId('org-thread-box-reply'), field = reply.locator('textarea')
    await expect(card.getByTestId('org-thread-follow-input')).toHaveCount(0)
    const send = async (words: string) => {
      await reply.click()
      await page.keyboard.type(words)
      await expect(field).toHaveValue(words)
      await card.evaluate((el, said) => {
        const w = window as unknown as { __foot: Frames; __run: number }
        w.__foot = []
        const list = (() => { let x: Element | null = el.parentElement; while (x && !/auto|scroll/.test(getComputedStyle(x).overflowY)) x = x.parentElement; return x! })()
        // Where words begin for him: under the card's pinned name, and the Request's under that, each pinned below the list's bar.
        const pinned = (x: Element | null | undefined) => (x && getComputedStyle(x).position === 'sticky' ? (parseFloat(getComputedStyle(x).top) || 0) + (x as HTMLElement).offsetHeight : 0)
        // And under the list's own bar, which alone is pinned over the lighter card.
        const bar = el.closest('.org-threads')?.querySelector(':scope > [data-thread-list-bar]')
        const edge = (x: Element) => list.getBoundingClientRect().top + Math.max(bar ? bar.getBoundingClientRect().bottom - list.getBoundingClientRect().top : 0, parseFloat(getComputedStyle(list).scrollPaddingTop) || 0, pinned(el.querySelector(':scope > .org-thread-head')), pinned(x.closest('[data-request]')?.querySelector('.org-request-title')))
        // In sight by the page itself, not by that sum: a tap on its first line meets the message, nothing drawn over it.
        const bare = (x: Element) => { const r = x.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + 6); return !!at && x.contains(at) }
        const waits = Array.from(el.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')).map((x) => x.closest('.org-request-response') ?? x.closest('[data-request]')!)
          // What he has not read in the Request he replies in may go up with the rest of it (foot-sent.ts replyStays).
          .filter((x) => !x.closest('[data-n="7"]'))
        const run = (w.__run = (w.__run ?? 0) + 1)
        const read = () => {
          if (w.__run !== run) return
          const said2 = Array.from(el.querySelectorAll('.org-request-said')).filter((x) => x.textContent!.includes(said))
          w.__foot.push({ list: `${list.getBoundingClientRect().top} to ${list.getBoundingClientRect().bottom}`, field: el.querySelector('[data-testid="org-thread-box-reply"] textarea')!.getBoundingClientRect().top, end: el.getBoundingClientRect().bottom, unread: waits.map((x) => (bare(x) ? x.getBoundingClientRect().top - edge(x) : null)), tops: Array.from(el.querySelectorAll('[data-request]')).map((x) => x.getBoundingClientRect().top), mine: said2.filter((x) => x.closest('[data-n="7"]')).length, all: said2.length })
          requestAnimationFrame(read)
        }
        requestAnimationFrame(read)
      }, words)
      // On a busy machine the first frame came after his press, and nothing had moved since it.
      await page.waitForFunction(() => (window as unknown as { __foot: Frames }).__foot.length > 1)
      await page.keyboard.press('Enter')
      await expect(newest.locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
      await expect.poll(async () => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === threadId(s))?.messages.some((m) => m.text === words), { timeout: 30_000 }).toBe(true)
      await holdsStill(page, async () => { await expect(newest.locator('.org-request-said').filter({ hasText: words }), 'his words stand once all the while').toHaveCount(1) }, 1_500)
      const frames = await page.evaluate(() => (window as unknown as { __foot: Frames }).__foot)
      expect(frames[0]!.all, 'the first frame is from before his press').toBe(0)
      expect(frames[0]!.unread.length, 'the card holds messages he has not read').toBeGreaterThan(0)
      const from = frames.findIndex((f) => f.all > 0)
      expect(frames.slice(from).filter((f) => f.mine !== 1 || f.all !== 1).length, 'frames where it is not in its Request, once').toBe(0)
      expect(frames.at(-1)!.tops.length, 'no Request more').toBe(frames[0]!.tops.length)
      const start = frames[0]!.unread
      expect(frames.filter((f) => start.some((y, i) => y !== null && f.unread[i] === null)).length, 'frames where a message he has not read left the screen').toBe(0)
      // A notice over the list or under it (its session ended) moves the list for a moment: those frames say nothing of his sentence. The last one counts all the same.
      const seen = frames.filter((f, i) => f.list === frames[0]!.list || i === frames.length - 1)
      const moved = (of: (f: (typeof frames)[number]) => number) => Math.max(...seen.map((f) => Math.abs(of(f) - of(frames[0]!))))
      // How near the list's top the first one of those came: 0, the field has come down by the rest.
      const top = Math.min(...frames.at(-1)!.unread.map((y) => y ?? Infinity))
      const farthest = seen.reduce((a, f, i) => (Math.abs(f.field - frames[0]!.field) > Math.abs(a.f.field - frames[0]!.field) ? { f, i } : a), { f: frames[0]!, i: 0 })
      return { at: `frame ${farthest.i} of ${seen.length}, field ${frames[0]!.field} to ${farthest.f.field}, card's end ${frames[0]!.end} to ${farthest.f.end}, list ${frames[0]!.list} then ${farthest.f.list}`, field: moved((f) => f.field), end: moved((f) => f.end), top, requests: Math.max(...frames[0]!.tops.map((_, i) => moved((f) => f.tops[i]!))) }
    }
    // Wide, the field is pinned over the card: nothing moves. On a phone it stands at the card's end: it stays too, unless a message
    // he has not read is at the list's top, which is not pushed off for it.
    const first = await send(`Mind the ladder ${s.w}`)
    if (s.w > 640) {
      expect(first.field, 'the field, pinned').toBeLessThan(1)
    } else expect(first.field < 1 || Math.abs(first.top) <= 1, `the field moved ${first.field} px with ${first.top} px of room over the first unread message`).toBe(true)
    await card.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await still(page, '5-before', s)
    const end = await send(`Then the rope ${s.w}`)
    await still(page, '5-foot', s)
    expect(end.field < 1 || Math.abs(end.top) <= 1, `at the card's end the field moved ${end.field} px with ${end.top} px of room: ${end.at}`).toBe(true)
    expect(end.end < 1 || Math.abs(end.top) <= 1, `the card's end moved ${end.end} px with ${end.top} px of room`).toBe(true)
    const both = [`Mind the ladder ${s.w}`, `Then the rope ${s.w}`]
    card = await openCard(page, s)
    // Nobody answered either yet, so both stand in sight.
    for (const words of both) { await expect(cardN(card, 7).locator('.org-request-said').filter({ hasText: words })).toHaveCount(1); await expect(card.getByText(words)).toHaveCount(1) }
    await expect(card.locator('[data-request]')).toHaveCount(7)
    await still(page, '6-foot-reload', s)

    // A question comes half way through a sentence: the sentence stays a reply, and the question his to answer.
    const field2 = field, half = `Bring the glo${s.w}`
    await reply.click()
    await page.keyboard.type(half)
    await nodeSays(page.request, lead.task, threadId(s), { state: 'needs', reply: 'The last row has no net yet, and frost is due.', ask: 'Net the last row tonight?', user_kind: 'user_own', user_kind_why: 'It is his own orchard.', options: [{ label: 'Net it' }, { label: 'Leave it' }] })
    const choices = card.getByTestId('org-answer-option')
    // On the lighter card the question waits behind "New" while he writes.
    if (!LIGHT_RUN) await expect(choices).toHaveCount(2, { timeout: 30_000 })
    else await expect(page.getByTestId('thread-light-new').filter({ visible: true })).toBeVisible({ timeout: 30_000 })
    await expect(field2).toHaveValue(half)
    await page.keyboard.type(' too')
    await page.keyboard.press('Enter')
    type Now = { id: string; state: string; messages: Array<{ text: string; re?: string }> }
    const nowOf = async () => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Now[] }).threads.find((t) => t.id === threadId(s))!
    await expect.poll(async () => !!(await nowOf()).messages.find((m) => m.text === `${half} too`)?.re, { timeout: 30_000 }).toBe(true)
    expect((await nowOf()).state, 'the question still waits on him').toBe('needs')
    await bringNew(page)
    await expect(choices).toHaveCount(2)
    await expect(choices.first()).toBeEnabled()
    await expect(card.locator('.org-request-said').filter({ hasText: `${half} too` })).toHaveCount(1)
    await still(page, '7-question-came', s)
    // His answer in words, then more words begun: the answer stays in sight all the while.
    const answer = `Net it at dusk ${s.w}`
    await card.locator('[data-decision-box] textarea').first().click()
    await page.keyboard.type(answer)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await nowOf()).messages.some((m) => m.text === answer), { timeout: 30_000 }).toBe(true)
    expect((await nowOf()).state).not.toBe('needs')
    await page.keyboard.type('And')
    await expect(card.locator('[data-decision-box]').getByTestId('org-thread-box-reply-field').locator('textarea'), 'in the Reply of the decision he answered').toHaveValue('And')
    await expect(card.getByText(answer).filter({ visible: true })).toHaveCount(1)
    await expect(card.locator('.org-request-said').filter({ hasText: `${half} too` })).toHaveCount(1)
    await still(page, '8-answered-types-on', s)
  })
}

for (const s of FAR) {
  // 2026-12-25: the newest message was in the first Request, one line far up: he sent from the foot and nothing in sight said so.
  test(`a sentence from the foot that goes into a Request out of sight stands in it, and the line under the field says it till he is there (${s.w})`, async ({ page }) => {
    test.skip(LIGHT_RUN, 'with several Requests open the foot of the lighter card writes a new one, never into one out of sight')
    let card = await openCard(page, s)
    // Nobody answered its newest message, so that one stands; the rest of it is one line.
    await expect(cardN(card, 1)).toContainText('and the stump there')
    await expect(cardN(card, 1).getByTestId('org-request-read')).toHaveCount(1)
    await card.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    const field = card.getByTestId('org-thread-follow-input'), words = `Burn the stump ${s.w}`, line = card.getByTestId('org-thread-sending')
    await field.click()
    await page.keyboard.type(words)
    const was = { field: await top(field), last: await top(cardN(card, 7)) }
    await page.keyboard.press('Enter')
    await expect(line).toContainText(words)
    await expect(line).toBeInViewport()
    await expect(card.getByTestId('org-thread-sending-mark')).toHaveText('Sent', { timeout: 30_000 })
    const said = cardN(card, 1).locator('.org-request-said').filter({ hasText: words })
    await expect(said, 'and in its Request').toHaveCount(1)
    expect(Math.abs(await top(field) - was.field), 'the field stays').toBeLessThan(1)
    expect(Math.abs(await top(cardN(card, 7)) - was.last), 'and so does what he reads over it').toBeLessThan(1)
    await still(page, '9-far', s)
    await said.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await expect(line, 'he is there: the message says itself').toHaveCount(0)
    await still(page, '9-far-there', s)
    card = await openCard(page, s)
    await expect(cardN(card, 1).locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
  })
}

for (const s of IN_A_ROW) {
  test(`three sentences in a row from the Reply of a decision each stand once, in order, as he types on, answered and after a reload (${s.w}, ${s.view})`, async ({ page }) => {
    const SAID = [`Cut it on Friday ${s.view} ${s.w}`, `Leave the nest alone ${s.view} ${s.w}`, `And burn nothing ${s.view} ${s.w}`]
    const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
    const drawn = view.locator(`[data-thread-id="${threadId(s)}"]`)
    const open = async () => {
      await openCard(page, s)
      if (s.view === 'list') return
      await view.getByTestId('org-threads-view-time').click()
      await timeBy(view, 'thread')
      await expect(drawn.first()).toBeVisible()
    }
    // His words anywhere in the view, top to bottom, each as often as it is drawn.
    const inSight = () => view.evaluate((el, said) => {
      const at: Array<[y: number, words: string]> = []
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) for (const words of said) if (n.textContent!.includes(words)) {
        const on = n.parentElement!, box = on.getBoundingClientRect()
        if (box.height && on.checkVisibility({ opacityProperty: true, visibilityProperty: true })) at.push([box.y, words])
      }
      return at.sort((a, b) => a[0] - b[0]).map(([, words]) => words)
    }, SAID)
    await nodeSays(page.request, lead.task, threadId(s), { state: 'needs', reply: 'It takes one morning, and the bin has room.', ask: 'Cut the hedge this week?', user_kind: 'user_own', user_kind_why: 'It is his own hedge.', options: [{ label: 'Cut it' }, { label: 'Leave it' }] })
    await open()
    // The decision's own box, never the Request beside it.
    const box = drawn.locator('[data-decision-box]').first()
    await expect(box).toContainText('Cut the hedge this week?')
    await box.scrollIntoViewIfNeeded()
    // His answer in its own field, then what he types on with, each in the Reply it has once answered.
    await box.locator('textarea').click()
    // The field with his caret: its top, and whether a tap on it meets it.
    const typing = () => page.locator('textarea:focus').evaluate((el) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + 12, r.top + 12); return { top: r.top, bare: !!at && (el === at || !!el.parentElement?.contains(at)) } })
    for (const [i, words] of SAID.entries()) {
      await page.keyboard.type(words)
      const was = await typing()
      await page.keyboard.press('Enter')
      expect(await inSight(), `${i + 1} sent`).toEqual(SAID.slice(0, i + 1))
      await still(page, `10-${s.view}-sent-${i + 1}`, s)
      if (i < SAID.length - 1) {
        // His next letter comes before the server has the answer (List), and after it (Time): the field stands the same (2026-12-29: 80 px lower after it).
        if (!i && s.view === 'time') await expect(box.getByText('Sent', { exact: true })).toBeVisible({ timeout: 30_000 })
        await page.keyboard.type('.')
        const field = await typing()
        expect(Math.abs(field.top - was.top), `the field he types on in, after ${i + 1}`).toBeLessThan(1)
        expect(field.bare, `nothing over it, after ${i + 1}`).toBe(true)
        expect(await inSight(), `he types on after ${i + 1}`).toEqual(SAID.slice(0, i + 1)); await page.waitForTimeout(i ? 1_500 : 200); expect(await inSight(), `and a moment later (${i + 1})`).toEqual(SAID.slice(0, i + 1)); await page.keyboard.press('Backspace')
      }
    }
    const stored = async () => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; state: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === threadId(s))!
    await expect.poll(async () => (await stored()).messages.filter((m) => SAID.some((x) => m.text.includes(x))).map((m) => m.text), { timeout: 30_000 }).toEqual(SAID)
    expect((await stored()).state, 'the first of them answered the decision').not.toBe('needs')
    await expect.poll(inSight, 'filed').toEqual(SAID)
    await nodeSays(page.request, lead.task, threadId(s), { state: 'answered', reply: 'Friday it is, and the nest stays.' })
    await bringNew(page)
    await expect(view.getByText('Friday it is, and the nest stays.').filter({ visible: true }).first()).toBeAttached({ timeout: 30_000 })
    expect(await inSight(), 'answered').toEqual(SAID)
    await still(page, `11-${s.view}-answered`, s)
    await open()
    // The one answer is to all three, and he has not read it: each stands over it, and what came before them is in the line, which he opens.
    await expect.poll(inSight, 'after a reload').toEqual(SAID)
    const lines = drawn.locator('[data-request][data-n="1"] [data-testid="org-request-read"][aria-expanded="false"]')
    for (let i = 0; i < 6 && await lines.count(); i++) await lines.first().click()
    await expect.poll(inSight, 'with its lines opened').toEqual(SAID)
    for (const words of SAID) await expect(drawn.locator('[data-request][data-n="1"]').getByText(words), 'in the Request the decision stood in').toHaveCount(1)
    await expect(drawn.locator('[data-request]:not([data-n])'), 'none is a message of no Request').toHaveCount(0)
    await still(page, `12-${s.view}-reload`, s)
  })
}
