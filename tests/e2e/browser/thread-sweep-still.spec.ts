/**
 * Nothing on screen moves when the user presses a key of the sweep, or a card beside the one it stands on
 * (experiment threads_sweep): the page is static, and a pressed item only greys, so the next target stays put.
 *
 * Every card on screen is read each frame from just before the press until the page is at rest, at a
 * phone's width and at a wide one, from the very top of the list (where no scroll can make up for a
 * change of height above):
 *  - "Acknowledge all before <day>" and its Undo: the line under the count is as tall whatever it says,
 *    and it stays when the time for its Undo is over (only the Undo goes);
 *  - a decision answered: only the count falls, the row stays as it is;
 *  - the sweep on a decision, then the Acknowledge of another card in view: the card it leaves keeps
 *    the room of its key hint until the next jump;
 *  - the sweep on a card not looked at yet: its "Enter Acknowledge" comes once the answer has been on the
 *    screen, a moment after the landing, in the room it has from the landing on. A card that says no
 *    such thing is as tall as before the sweep came.
 * Made-up threads only. Its own leads, one per width: no other spec reads them.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { ago as at, asked, card, cardBase, cardBefore, greyed, holdSweepMoment, key, rail, swept, threadsOf } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.SWEEP_OUT ?? 'test-results/thread-sweep-still'
const ON = [...PROD, SWEEP_ID]
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, [SWEEP_ID]: true }
const OPTIONS = [
  { id: 'o-oak', label: 'Oak stakes', detail: 'Last ten years', recommended: true },
  { id: 'o-ash', label: 'Ash stakes', detail: 'Cheaper, last four' },
]
const BEDS = ['Seed tray one', 'Seed tray two', 'Seed tray three', 'Seed tray four', 'Seed tray five', 'Seed tray six']
/** Tall enough that a card and the one under it are in view, keys and all: on a phone the list has under half of it. */
const VIEWS = [{ width: 390, height: 2000 }, { width: 1440, height: 1400 }, { width: 2504, height: 1400 }] as const
const hx = (n: number) => n.toString(16).padStart(12, '0')
const leads = VIEWS.map((v, i) => {
  const id = (n: number) => `th-${hx(0xd5000 + i * 0x100 + n)}`
  return { v, project: `Still beds ${v.width} ${STAMP}`, task: '', need: id(1), beds: BEDS.map((_, k) => id(0x10 + k)), old: [id(0x20), id(0x21)] }
})
/** The landing, at both widths: a result in view from the start, a question answered in words alone (no Acknowledge, no options), then results and a decision with an answer he has not read, below the view. */
const LAND = { project: `Landing beds ${STAMP}`, task: '', first: `th-${hx(0xd5f01)}`, words: `th-${hx(0xd5f02)}`, below: BEDS.map((_, k) => `th-${hx(0xd5f10 + k)}`), both: `th-${hx(0xd5f03)}` }
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, walnutHome)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.mkdirSync(OUT, { recursive: true })
  for (const l of leads) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bed work ${l.v.width} ${STAMP}`, project: l.project, source: 'local' })).task.id)
    l.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: l.project })).task.id
    made.push(l.task)
    fs.writeFileSync(`${walnutHome}/org/threads/${l.task}.json`, storedThreads({ version: 1, taskId: l.task, threads: [
      { ...cardBase(STAMP, l.need, 'Fruit cage', 'needs', 2), reply: 'Which stakes for the fruit cage?', replyAt: at(1), options: OPTIONS, messages: [asked(`tm-${l.need.slice(3)}`, 6, 'Plan the fruit cage.')] },
      ...l.beds.map((id, k) => ({ ...cardBase(STAMP, id, BEDS[k]!, 'answered', 10 + k), messages: [asked(`tm-${id.slice(3)}`, 13 + k, 'Is the tray sown?', { text: `Yes: ${BEDS[k]!.toLowerCase()} is sown and under glass.`, minAgo: 10 + k })] })),
      ...l.old.map((id, k) => cardBefore(STAMP, id, k ? 'The old cold frame' : 'The old water trough')),
    ] }))
    await expect.poll(async () => (await threadsOf(request, l.task)).some((t) => t.id === l.need), { timeout: 30_000 }).toBe(true)
  }
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Landing work ${STAMP}`, project: LAND.project, source: 'local' })).task.id)
  LAND.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: LAND.project })).task.id
  made.push(LAND.task)
  const result = (id: string, title: string, minAgo: number) => ({ ...cardBase(STAMP, id, title, 'answered', minAgo), messages: [asked(`tm-${id.slice(3)}`, minAgo + 3, 'Is the tray sown?', { text: `Yes: ${title.toLowerCase()} is sown and under glass.`, minAgo })] })
  fs.writeFileSync(`${walnutHome}/org/threads/${LAND.task}.json`, storedThreads({ version: 1, taskId: LAND.task, threads: [
    result(LAND.first, 'The first tray', 2),
    { ...cardBase(STAMP, LAND.words, 'Pond liner', 'needs', 5), reply: 'How deep is the pond to be?', replyAt: at(4), messages: [asked(`tm-${LAND.words.slice(3)}`, 9, 'Plan the pond.')] },
    ...LAND.below.map((id, k) => result(id, BEDS[k]!, 10 + k)),
    { ...cardBase(STAMP, LAND.both, 'Bean poles', 'needs', 30), reply: 'Which poles for the beans?', replyAt: at(30), options: OPTIONS, messages: [asked(`tm-${LAND.both.slice(3)}`, 36, 'Are the beans up?', { text: 'Yes: the beans are up and need poles.', minAgo: 33 })] },
  ] }))
  await expect.poll(async () => (await threadsOf(request, LAND.task)).some((t) => t.id === LAND.first), { timeout: 30_000 }).toBe(true)
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** Reads the top of every card on screen now, then each frame until the answer is asked for. */
async function watch(p: Page): Promise<(what: string) => Promise<void>> {
  await framesDrawn(p, 10)
  await p.evaluate(() => {
    const list = document.querySelector('[data-testid="org-rail"]')!
    const tops = () => new Map([...list.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])')].map((e) => [e.dataset.threadId!, e.getBoundingClientRect()] as const).filter(([, r]) => r.height > 0 && r.top < innerHeight && r.bottom > 0).map(([id, r]) => [id, r.top] as const))
    const was = tops()
    const rec = { cards: was.size, far: {} as Record<string, number>, frames: 0, stop: false }
    ;(window as unknown as { __still: typeof rec }).__still = rec
    const look = () => {
      if (rec.stop) return
      rec.frames++
      const now = tops()
      for (const [id, top] of was) { const d = now.has(id) ? now.get(id)! - top : NaN; if (Number.isNaN(d) || Math.abs(d) > Math.abs(rec.far[id] ?? 0)) rec.far[id] = Number.isNaN(d) ? 9999 : Math.round(d * 10) / 10 }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return async (what) => {
    await framesDrawn(p, 30)
    const rec = await p.evaluate(() => { const r = (window as unknown as { __still: { cards: number; far: Record<string, number>; frames: number; stop: boolean } }).__still; r.stop = true; return { cards: r.cards, far: r.far, frames: r.frames } })
    expect(rec.cards, `${what}: cards on screen`).toBeGreaterThan(1)
    expect(rec.frames, `${what}: frames read`).toBeGreaterThan(5)
    const moved = Object.entries(rec.far).filter(([, d]) => Math.abs(d) > 1)
    console.log(`still: ${what}: ${JSON.stringify(rec)}`)
    expect.soft(moved, `${what}: no card on screen moves`).toEqual([])
  }
}

for (const l of leads) {
  test(`at ${l.v.width} px: no press of the sweep, nor of a card beside it, moves a card on screen`, async ({ page: p, request }) => {
    // The end of the Undo's time comes when the test says so: the one timer that long is held.
    await p.addInitScript(() => {
      const real = window.setTimeout.bind(window)
      const w = window as unknown as { __undoOver?: () => void; setTimeout: unknown }
      w.setTimeout = (fn: () => void, ms?: number, ...args: unknown[]) => { if (ms === 15 * 60_000) { w.__undoOver = fn; return real(() => {}, 1e9) } return real(fn as TimerHandler, ms, ...args) }
    })
    await preparePage(p, { width: 1440, height: 1400, theme: 'light' }, ON)
    await openLead(p, l.project, l.beds[0]!)
    await p.setViewportSize(l.v)
    const r = rail(p)
    const shot = (name: string) => p.screenshot({ path: `${OUT}/${l.v.width}-${name}.png` })
    await expect(r.getByTestId('thread-sweep-older-words')).toBeVisible({ timeout: 30_000 })
    await framesDrawn(p, 60)
    await shot('0-start')

    await r.getByTestId('thread-sweep-older-ack').click()
    const scope = p.getByTestId('thread-sweep-scope')
    const yes = scope.locator('button[data-scope="node"]')
    await expect(yes).toBeVisible()
    let still = await watch(p)
    await yes.click()
    await expect(r.getByTestId('thread-sweep-older-done')).toBeVisible({ timeout: 30_000 })
    await still('Acknowledge all before')
    await shot('1-older-done')

    still = await watch(p)
    await r.getByTestId('thread-sweep-undo').click()
    await expect(r.getByTestId('thread-sweep-older-words')).toBeVisible({ timeout: 30_000 })
    await still('its Undo')

    // An Undo that fails, then one that could not bring every card back: what each says lies over the list.
    const UNDO = '**/api/v1/org/threads-sweep/undo'
    const again = async () => { await r.getByTestId('thread-sweep-older-ack').click(); await yes.click(); await expect(r.getByTestId('thread-sweep-undo')).toBeVisible({ timeout: 30_000 }) }
    const refuse = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The disk is full.' }) })
    const partly = async (route: Route) => { const res = await route.fetch(); await route.fulfill({ response: res, json: { ...((await res.json()) as object), cards: 1, gone: 1 } }) }
    await again()
    for (const [what, answer, news] of [['an Undo that fails', refuse, 'thread-sweep-failure'], ['an Undo that left a card closed', partly, 'thread-sweep-undone']] as const) {
      await p.route(UNDO, answer)
      still = await watch(p)
      await r.getByTestId('thread-sweep-undo').click()
      await expect(r.getByTestId(news)).toBeVisible({ timeout: 30_000 })
      await still(what)
      expect(await r.getByTestId(news).evaluate((el) => { const b = el.getBoundingClientRect(), bar = el.closest('[data-testid="thread-list-bar"]')!.getBoundingClientRect(); return b.top - bar.bottom }), `what ${what} says stands under the row`).toBeLessThan(6)
      await shot(news)
      await p.unroute(UNDO, answer)
      still = await watch(p)
      await r.getByTestId(`${news}-close`).click()
      await expect(r.getByTestId(news)).toHaveCount(0)
      await still(`the close of what ${what} says`)
    }

    await again()
    still = await watch(p)
    await p.evaluate(() => (window as unknown as { __undoOver: () => void }).__undoOver())
    await expect(r.getByTestId('thread-sweep-undo')).toHaveAttribute('aria-disabled', 'true')
    await still('the end of the time for its Undo')

    // The sweep on the decision, then the Acknowledge of the next card in view.
    await expect(card(p, l.need).getByTestId('org-answer-option')).toHaveCount(2, { timeout: 90_000 })
    // The decision is the newest card: the first the key goes to.
    await key(p).click()
    await expect.poll(() => swept(p), { timeout: 30_000 }).toBe(l.need)
    await framesDrawn(p, 60)
    await shot('2-on-decision')
    // On a phone the card being decided fills the pane: the next one's key is reached by a scroll.
    const inView = () => p.evaluate((ids) => ids.find((id) => { const k = document.querySelector(`[data-testid="org-rail"] [data-thread-id="${id}"] [data-testid="org-thread-entry-ack"]`)?.getBoundingClientRect(); return !!k && document.elementFromPoint(k.x + k.width / 2, k.y + k.height / 2)?.closest('[data-testid="org-thread-entry-ack"]') !== null && k.top > 0 && k.bottom < innerHeight }) ?? null, l.beds)
    const pane = (await r.locator('.org-rail-body').boundingBox())!
    await p.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2)
    let beside = await inView()
    for (let i = 0; i < 12 && !beside; i++) { await p.mouse.wheel(0, 80); await framesDrawn(p, 20); beside = await inView() }
    expect(beside, 'another card with its Acknowledge in view').not.toBeNull()
    still = await watch(p)
    await p.locator(cardSel(beside!)).getByTestId('org-thread-entry-ack').first().click()
    await greyed(card(p, beside!))
    await still('the Acknowledge of a card beside the one the sweep was on')
    await shot('3-beside-acknowledged')

    // The decision, answered by a click from the very top of the list.
    const list = r.locator('.org-rail-body')
    const over = (await list.boundingBox())!
    await p.mouse.move(over.x + over.width / 2, over.y + over.height / 2)
    for (let i = 0; i < 8 && (await list.evaluate((el) => el.scrollTop)) > 0; i++) { await p.mouse.wheel(0, -3000); await framesDrawn(p, 6) }
    await framesDrawn(p, 60)
    // The press must land on a visible choice: under the field that stays at the pane's end, the press itself would first scroll the list.
    const option = card(p, l.need).getByTestId('org-answer-option').nth(1)
    expect(await list.evaluate((el) => el.scrollTop), 'the very top of the list').toBe(0)
    expect(await option.evaluate((el) => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) }), 'the choice is in his view').toBe(true)
    still = await watch(p)
    await option.click()
    await expect.poll(async () => (await threadsOf(request, l.task)).find((t) => t.id === l.need)?.messages.some((x) => x.text === OPTIONS[1]!.label), { timeout: 30_000 }).toBe(true)
    // Six results, one of them acknowledged above; the two older cards went with their batch.
    await expect(key(p)).toHaveText('5 need you', { timeout: 30_000 })
    await still('the decision answered')
    await shot('4-decided')
  })
}

/** What one landing of the sweep did to the card and the one below it, frame by frame, in the list's own measure (its scroll left out). */
interface Landed { id: string; unseen: boolean; before: number; tall: number[]; next: number[]; hint: number; frames: number }
/** Presses the count key and reads each frame from the first with the sweep on the next card until `Enter Acknowledge` stands on it, or its keys act, and 30 frames more. */
async function land(p: Page): Promise<Landed> {
  await p.evaluate(() => {
    const rail = document.querySelector('[data-testid="org-rail"]')!, box = rail.querySelector('.org-rail-body')!
    const cards = () => [...rail.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])')]
    const heights = new Map(cards().map((e) => [e.dataset.threadId!, e.getBoundingClientRect().height]))
    const was = rail.querySelector('[data-sweep-at]')
    const rec = { id: '', unseen: false, before: 0, tall: [] as number[], next: [] as number[], hint: -1, frames: 0, done: false }
    ;(window as unknown as { __land: typeof rec }).__land = rec
    let left = 30
    const look = () => {
      const on = rail.querySelector<HTMLElement>('[data-sweep-at]')
      if (on && on !== was) {
        if (!rec.frames++) { rec.id = on.dataset.threadId!; rec.unseen = !!on.querySelector('[data-not-on-screen]'); rec.before = heights.get(rec.id)! }
        const all = cards(), below = all[all.indexOf(on) + 1], line = on.querySelector<HTMLElement>('[data-testid="thread-sweep-keys"]')
        rec.tall.push(on.getBoundingClientRect().height)
        if (below) rec.next.push(below.getBoundingClientRect().top + box.scrollTop)
        const says = !!line && getComputedStyle(line).display !== 'none' && getComputedStyle(line).visibility === 'visible'
        if (says && rec.hint < 0) rec.hint = rec.frames
        if ((says || !on.querySelector('[data-testid="org-thread-entry-ack"]')) && on.dataset.sweepKeys === 'armed' && !left--) { rec.done = true; return }
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await key(p).click()
  const read = () => p.evaluate(() => (window as unknown as { __land: Landed & { done: boolean } }).__land)
  await expect.poll(async () => (await read()).done, { timeout: 30_000, message: 'the card says what Enter does, or has nothing for it' }).toBe(true)
  return read()
}
/** The least and the most of what was read: one number while nothing moved. */
const span = (at: readonly number[]) => (at.length ? Math.round((Math.max(...at) - Math.min(...at)) * 10) / 10 : 0)

/** Low enough that the card below the one he is on is not in view yet. */
for (const v of [{ width: 390, height: 844 }, { width: 1440, height: 560 }]) {
  test(`at ${v.width} px: a card the sweep lands on stands still as "Enter Acknowledge" comes, and one that never says it is no taller`, async ({ page: p }) => {
    await preparePage(p, { width: 1440, height: 900, theme: 'light' }, ON)
    await openLead(p, LAND.project, LAND.first)
    await p.setViewportSize(v)
    const all = 3 + LAND.below.length
    await expect(key(p)).toHaveText(`${all} need you`, { timeout: 30_000 })
    await framesDrawn(p, 60)
    const landed: Landed[] = []
    for (let i = 0; i < all; i++) {
      const l = await land(p)
      landed.push(l)
      console.log(`landing at ${v.width}: ${JSON.stringify({ id: l.id, unseen: l.unseen, before: l.before, landed: l.tall[0], moved: span(l.tall), below: span(l.next), hint: l.hint, frames: l.frames })}`)
    }
    expect(new Set(landed.map((l) => l.id)).size, 'every card once').toBe(all)
    for (const l of landed) expect.soft([span(l.tall), span(l.next)], `${l.id}${l.unseen ? ', not looked at yet' : ''}: its height and the top of the card below, from the landing on`).toEqual([0, 0])
    const late = landed.filter((l) => l.unseen && l.hint > 1)
    expect(late.length, 'cards whose line came after the landing').toBeGreaterThan(0)
    expect(landed.find((l) => l.id === LAND.first), 'the card in view from the start says it at once').toMatchObject({ unseen: false, hint: 1 })
    expect(landed.find((l) => l.id === LAND.both)!.hint, 'the decision with an answer to acknowledge says so').toBeGreaterThan(0)
    const words = landed.find((l) => l.id === LAND.words)!
    expect(words.hint, 'a card with nothing to acknowledge says nothing of Enter').toBe(-1)
    expect(words.tall[0], 'and is as tall as before the sweep came').toBe(words.before)
  })
}
