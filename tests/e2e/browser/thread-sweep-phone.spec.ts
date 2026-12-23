/**
 * The Threads sweep on a phone (experiment threads_sweep; web/src/components/org/useThreadSweep.ts):
 * a task's Threads opened from the card at the top of its chat at 390 x 844, where a walk of the deployed build saw
 * the focused card's keys stay "arming" for good (Enter and the numbers did nothing, the hint stayed
 * faint), and, at any size, a card he scrolled out of the view still took Enter. Invented garden data.
 *
 *  1. at 390 x 844 dark, from the start: the count key lands on a card, the card says its keys act
 *     within a moment, and Enter acknowledges it (the list is newest first, so it is the long card
 *     on top: read to its end first, as the sweep asks of a card taller than the view);
 *  2. the card the sweep is on, scrolled out of the view: its keys are off and say so, and come on
 *     again once it is back; Enter pressed the moment it left brings it back and acknowledges nothing;
 *  3. a long card read to its end and scrolled past, its end under the bar (a page of Space can carry
 *     it there where the view below the bar is short): Enter brings back its end, where he left it,
 *     never its top pages back up, and acknowledges nothing; the next Enter acknowledges it.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { PROD, cardSel, preparePage, type View } from './thread-leave-stay-helpers'
import { asked, cardBase, greyed, holdSweepMoment, keysSay, readToEnd, settle, swept, sweepTo, threadsOf } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.SWEEP_OUT ?? 'test-results/thread-sweep-phone'
const PHONE: View = { width: 390, height: 844, theme: 'dark' }
const ON = [...PROD, SWEEP_ID]
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true }
const hx = (n: number) => n.toString(16).padStart(12, '0')
const IDS = [1, 2, 3, 4].map((n) => `th-${hx(0xd7a0 + n)}`)
const ROWS = ['Radish row', 'Chard row', 'Pea row', 'Bean row']
/** A card too long for the top of the chat: its words are cut there, so it offers Show all (so does the newer one below). */
const LONG_ID = `th-${hx(0xd7e1)}`
const LONG = ['**The bed plan for the season.**', '', ...Array.from({ length: 30 }, (_, i) => `Row ${i + 1}: sown in the second week, thinned once, watered every other evening.\n`)].join('\n')
/** One more long card, newer: the list is newest first, so it leads the list and is the card the count key lands on first. */
const LATER_ID = `th-${hx(0xd7e2)}`
const LATER = ['**The seed order for the spring.**', '', ...Array.from({ length: 30 }, (_, i) => `Packet ${i + 1}: ordered from the catalogue, due in the first week of the month.\n`)].join('\n')
const CARDS = IDS.length + 2

const made: string[] = []
const host = { task: '', sid: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: import('@playwright/test').APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: PHONE.width, height: PHONE.height } })

const plain = (id: string, title: string, minAgo: number) => ({ ...cardBase(STAMP, id, title, 'answered', minAgo), messages: [
  asked(`tm-${id.slice(3)}`, minAgo + 3, 'Is the row sown?', { text: `Yes: the ${title.toLowerCase()} is sown and netted.`, minAgo }),
] })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  home = walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  host.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { source: 'local', title: `Sow the beds ${STAMP}`, project: `Garden plots ${STAMP}` })).task.id
  made.push(host.task)
  await send(request, 'patch', `/api/tasks/${host.task}`, { threads_on: true })
  fs.writeFileSync(`${home}/org/threads/${host.task}.json`, JSON.stringify({ version: 1, taskId: host.task, threads: [
    ...IDS.map((id, i) => plain(id, ROWS[i]!, 20 - i)),
    { ...cardBase(STAMP, LONG_ID, 'Bed plan', 'answered', 2), messages: [asked(`tm-${LONG_ID.slice(3)}`, 4, 'Write me the bed plan for the season.', { text: LONG, minAgo: 2 })] },
    { ...cardBase(STAMP, LATER_ID, 'Seed order', 'answered', 1), messages: [asked(`tm-${LATER_ID.slice(3)}`, 3, 'Write me the seed order for the spring.', { text: LATER, minAgo: 1 })] },
  ] }))
  await expect.poll(async () => (await threadsOf(request, host.task)).length, { timeout: 30_000 }).toBe(CARDS)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: host.task })
  await expect.poll(async () => (host.sid = ((await (await request.get(`/api/tasks/${host.task}`)).json()) as { task?: { session_id?: string } }).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panel = () => `.session-panel[data-session-id="${host.sid}"]`
const pane = () => `${panel()} [data-testid="session-threads-pane"]`

/** The chat on a phone, and its Threads opened from the card at its top, as he opens them. */
async function openPhoneThreads(p: Page): Promise<void> {
  await preparePage(p, PHONE, ON)
  await seedColumns(p, [host.sid])
  await loadHome(p)
  await expect(p.locator(panel()).first()).toBeVisible({ timeout: 30_000 })
  if (!(await p.locator(pane()).count())) {
    // On a phone the top of the chat shows its newest card, cut to fit: its Show all opens the task's Threads.
    await p.locator(`${panel()} [data-testid="top-thread-whole"]`).filter({ visible: true }).first().click()
  }
  await expect(p.locator(`${pane()} [data-testid="thread-sweep-key"]`)).toBeVisible({ timeout: 30_000 })
}

/** Why the focused card is not "on screen" to the sweep: every box above it that cuts what it holds, with its edges. */
const clipChain = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  const out: string[] = []
  const r = a?.getBoundingClientRect()
  if (r) out.push(`card ${Math.round(r.top)}..${Math.round(r.bottom)}`)
  for (let box = a?.parentElement ?? null; box; box = box.parentElement) {
    const cs = getComputedStyle(box)
    if (!/auto|scroll|hidden|clip/.test(cs.overflowY)) continue
    const b = box.getBoundingClientRect()
    out.push(`${box.tagName.toLowerCase()}.${String(box.className).split(' ').slice(0, 2).join('.')} ${cs.overflowY} pos=${cs.position} ${Math.round(b.top)}..${Math.round(b.bottom)}`)
  }
  return out.join(' | ')
})

/** After `settle`: the card's keys act, or the reason they never did (what clips it, to the sweep). */
async function armedSaid(p: Page): Promise<void> {
  const say = await keysSay(p)
  if (say !== 'armed') throw new Error(`the card's keys never came on (${say}): ${await clipChain(p)}`)
}

test('at 390 x 844 from the start: the card the count key lands on says its keys act, and Enter acknowledges it', async ({ page: p }) => {
  await openPhoneThreads(p)
  const countKey = p.locator(`${pane()} [data-testid="thread-sweep-key"]`)
  await expect(countKey).toHaveText(`${CARDS} to acknowledge`, { timeout: 30_000 })
  await countKey.click()
  await expect.poll(() => swept(p), { timeout: 30_000 }).not.toBeNull()
  const on = (await swept(p))!
  await settle(p).catch(async (err) => { throw new Error(`the card's keys never came on: ${await clipChain(p)}`, { cause: err }) })
  await armedSaid(p)
  await p.screenshot({ path: `${OUT}/dark-390-phone-armed.png` })
  // Newest first: the card on top is the long one, taller than the view, and Enter waits for its end.
  expect(on).toBe(LATER_ID)
  await readToEnd(p, on, pane())
  await settle(p)
  await armedSaid(p)
  await p.keyboard.press('Enter')
  await greyed(p.locator(cardSel(on, pane())))
  await expect(countKey).toHaveText(`${CARDS - 1} to acknowledge`, { timeout: 30_000 })
})

test('a card scrolled out of the view takes no key: it says so, a press brings it back and acts on nothing, and back in view it takes Enter', async ({ page: p, request }) => {
  await openPhoneThreads(p)
  const countKey = p.locator(`${pane()} [data-testid="thread-sweep-key"]`)
  await expect(countKey).toHaveText(/^\d+ to acknowledge$/, { timeout: 30_000 })
  // A short card, wholly in the view: the long one above the rows is the next test's.
  const on = await sweepTo(p, IDS, countKey)
  const c = p.locator(cardSel(on, pane()))
  await settle(p).catch(async (err) => { throw new Error(`the card's keys never came on: ${await clipChain(p)}`, { cause: err }) })
  await armedSaid(p)
  // Out of the view as the sweep reads it (thread-sweep-frame.tsx inViewNow): past an edge of a box that scrolls, or under the bar drawn over the list.
  const gone = () => c.evaluate((el) => { const r = el.getBoundingClientRect(); const floor = el.closest('.session-threads-body')?.parentElement?.querySelector('[data-testid="thread-list-bar"]')?.getBoundingClientRect().bottom ?? 0; return r.bottom <= floor || r.top >= innerHeight || (() => { for (let b = el.parentElement; b; b = b.parentElement) { if (!/auto|scroll/.test(getComputedStyle(b).overflowY)) continue; const x = b.getBoundingClientRect(); if (r.bottom <= x.top || r.top >= x.bottom) return true } return false })() })
  // 1. His wheel, over the list's margin, until the card is wholly out of the view: the card says its keys are off.
  const body = (await p.locator(`${pane()} .session-threads-body`).first().boundingBox())!
  await p.mouse.move(body.x + 4, Math.min(body.y + body.height, PHONE.height) - 20)
  for (let n = 0; n < 60 && !(await gone()); n++) { await p.mouse.wheel(0, 120); await framesDrawn(p, 2) }
  expect(await gone(), 'the wheel took the card out of the view').toBe(true)
  expect(await swept(p), 'the focus stays on the card while he scrolls').toBe(on)
  await expect.poll(() => keysSay(p), { timeout: 10_000 }).toBe('arming')
  // His wheel back, no key: they come on again by themselves, a settle time after the card is back.
  for (let n = 0; n < 60 && (await gone()); n++) { await p.mouse.wheel(0, -120); await framesDrawn(p, 2) }
  await settle(p)
  await armedSaid(p)
  // 2. The list scrolled away and Enter pressed in the same task, before any frame could tell the card:
  // the press reads where the card is, brings it back and acknowledges nothing.
  const before = (await threadsOf(request, host.task)).find((t) => t.id === on)
  const left = await c.evaluate((el) => {
    let box: HTMLElement | null = el.parentElement
    while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement
    if (!box) return false
    box.scrollTop += el.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 40
    const r = el.getBoundingClientRect()
    const out = r.bottom <= box.getBoundingClientRect().top
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    return out
  })
  expect(left, 'the card was out of the view when Enter was pressed').toBe(true)
  await expect.poll(gone, { timeout: 10_000 }).toBe(false)
  await framesDrawn(p, 10)
  await expect(c).not.toHaveAttribute('data-ack-stay', '')
  expect((await threadsOf(request, host.task)).find((t) => t.id === on), 'nothing was acknowledged on the card out of view').toEqual(before)
  // Brought back: its keys come on a settle time later, and Enter acknowledges it.
  await settle(p)
  await armedSaid(p)
  await p.keyboard.press('Enter')
  await greyed(c)
})

test('a long card he scrolled past, its end under the bar: Enter brings back its end, not its top, and the next Enter acknowledges it', async ({ page: p }) => {
  await openPhoneThreads(p)
  const countKey = p.locator(`${pane()} [data-testid="thread-sweep-key"]`)
  const on = await sweepTo(p, [LONG_ID], countKey)
  const c = p.locator(cardSel(on, pane()))
  await settle(p)
  await armedSaid(p)
  // Taller than the view: Enter waits for its end, Space reads down to it.
  expect((await c.boundingBox())!.height).toBeGreaterThan(PHONE.height)
  await p.keyboard.press('Enter')
  await expect(p.locator(`${pane()} [data-testid="thread-sweep-note"]`)).toHaveText(/^Read to the end first/)
  await readToEnd(p, on, pane())
  // Past its end: the list moved on until the card's bottom is under the bar, as one page of Space too many does.
  const where = () => c.evaluate((el) => {
    const box = el.closest('.session-threads-body')!
    const floor = box.parentElement!.querySelector('[data-testid="thread-list-bar"]')?.getBoundingClientRect().bottom ?? box.getBoundingClientRect().top
    const r = el.getBoundingClientRect()
    return { top: r.top, bottom: r.bottom, floor, viewBottom: Math.min(box.getBoundingClientRect().bottom, innerHeight) }
  })
  await c.evaluate((el) => {
    const box = el.closest('.session-threads-body')!
    const floor = box.parentElement!.querySelector('[data-testid="thread-list-bar"]')?.getBoundingClientRect().bottom ?? box.getBoundingClientRect().top
    box.scrollTop += el.getBoundingClientRect().bottom - floor + 30
  })
  await framesDrawn(p, 6)
  const past = await where()
  expect(past.bottom, 'the card is wholly under the bar').toBeLessThanOrEqual(past.floor)
  await expect.poll(() => keysSay(p), { timeout: 10_000 }).toBe('arming')
  // Enter: its end comes back into the view, where he left it; its top stays pages up; nothing is acknowledged.
  await p.keyboard.press('Enter')
  await framesDrawn(p, 10)
  const back = await where()
  expect(back.bottom, 'its end is in the view').toBeGreaterThan(back.floor)
  expect(back.bottom, 'its end is in the view').toBeLessThanOrEqual(back.viewBottom + 1)
  expect(back.top, 'not brought back to its top').toBeLessThan(back.floor)
  await expect(c).not.toHaveAttribute('data-ack-stay', '')
  expect(await swept(p), 'the focus stays on the card').toBe(on)
  // Enter again at once, before its keys came back on: nothing, and it stays where it came back.
  await p.keyboard.press('Enter')
  await framesDrawn(p, 10)
  const still = await where()
  expect(still.top, 'a second press does not take it to its top').toBeLessThan(still.floor)
  expect(still.bottom, 'its end is still in the view').toBeGreaterThan(still.floor)
  await expect(c).not.toHaveAttribute('data-ack-stay', '')
  // Back: its keys come on a settle time later, and Enter acknowledges it.
  await settle(p)
  await armedSaid(p)
  await p.keyboard.press('Enter')
  await greyed(c)
})
