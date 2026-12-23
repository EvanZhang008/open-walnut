/**
 * What the specs of the Threads sweep share (thread-sweep.spec.ts, thread-sweep-decisions.spec.ts): the
 * moment the switch came on, held on the fixture server for as long as any of them runs, the made-up
 * cards they seed, how they read the bar and the card that has the sweep's focus on a lead's
 * Threads on the Org page, and a task's panel on Home with its Threads beside its chat.
 */
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { holderId, holdWhenFree, releaseHolds, withServerHolds } from './server-holds'
import { framesDrawn } from './thread-close-motion-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { RAIL, cardSel, preparePage, type View } from './thread-leave-stay-helpers'
import { SWEEP_SETTLE_MS } from '../../../web/src/components/org/thread-sweep-page-model'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

/**
 * The moment the switch came on, for a run: long before every card of every spec on the shared
 * fixture server except the ones a sweep spec dates before it (BEFORE_Q, BEFORE_A).
 */
export const MOMENT = '2021-01-01T12:00:00.000Z'
export const BEFORE_Q = '2020-06-01T09:00:00.000Z'
export const BEFORE_A = '2020-06-01T09:05:00.000Z'

const momentOf = async (request: APIRequestContext): Promise<Record<string, string>> =>
  ({ ...((await (await request.get('/api/config')).json()) as { config?: { experimental_on?: Record<string, string> } }).config?.experimental_on })

/**
 * Holds MOMENT as the moment the switch came on, and returns the call that lets it go: the first
 * spec file to hold it sets it, the last to let go puts back what the server had (server-holds.ts).
 * A file that put its own copy back while another sweep spec still ran would hand that one a server
 * with no moment: the next page records a new one, now, and every seeded card reads as older.
 */
export async function holdSweepMoment(request: APIRequestContext, walnutHome: string): Promise<(later: APIRequestContext) => Promise<void>> {
  const me = holderId(Math.random().toString(36).slice(2, 10))
  await holdWhenFree<string>('sweep-moment', walnutHome, me, { [SWEEP_ID]: MOMENT }, {
    read: () => momentOf(request),
    write: async () => {
      const res = await request.put('/api/config', { data: { experimental_on: { [SWEEP_ID]: MOMENT } } })
      expect(res.ok(), await res.text()).toBe(true)
    },
    // Every sweep spec holds the same moment: none ever waits for another.
    bound: () => ({ ms: 0, why: 'every sweep spec holds the same moment' }),
  })
  await expect.poll(async () => (await momentOf(request))[SWEEP_ID], { timeout: 15_000 }).toBe(MOMENT)
  return (later) => withServerHolds<string, void>('sweep-moment', walnutHome, async (holds) => {
    const back = releaseHolds(holds, [SWEEP_ID], me)
    if (SWEEP_ID in back) await later.put('/api/config', { data: { experimental_on: back } })
  })
}

/** A time `minAgo` minutes before now, as the store writes one. */
export const ago = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
export type Answer = { text: string; minAgo: number }
/** One question of his on a card, with the node's answer he has not read when `a` is given. */
export const asked = (id: string, minAgo: number, text: string, a?: Answer, extra: Record<string, unknown> = {}) => ({
  id, at: ago(minAgo), text, via: 'chat', readsNothing: true, ...(a ? { answer: { text: a.text, at: ago(a.minAgo), part: true } } : {}), ...extra,
})
/** A card's own fields; `stamp` keeps its title apart from every other run's. */
export const cardBase = (stamp: string, id: string, title: string, state: string, minAgo: number) => ({ id, title: `${title} ${stamp}`, titled: true, state, createdAt: ago(minAgo + 30), updatedAt: ago(minAgo) })
/** A card whose one answer was written long before the switch came on, never read. */
export const cardBefore = (stamp: string, id: string, title: string) => ({
  id, title: `${title} ${stamp}`, titled: true, state: 'pending', createdAt: BEFORE_Q, updatedAt: BEFORE_A,
  messages: [{ id: `tm-${id.slice(3)}`, at: BEFORE_Q, text: 'Did the old water butt get mended?', via: 'chat', readsNothing: true, answer: { text: 'Yes, with a new tap and a patch on the seam.', at: BEFORE_A, part: true } }],
})
/** A node's threads as the server answers them. */
export const threadsOf = async (request: APIRequestContext, task: string) =>
  ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string; state: string; closed?: unknown; messages: Array<{ id: string; text: string; readAt?: string }> }> }).threads ?? []

/** The dot between two things the bar says, as it is drawn. */
export const DOT = ' \u00b7 '
export const rail = (p: Page) => p.getByTestId('org-rail')
/** The bar: the list's bar row, which the sweep's count is drawn in and which stays at the top of the scroller (ThreadListBar.tsx). */
export const bar = (p: Page) => rail(p).getByTestId('thread-list-bar')
export const key = (p: Page) => rail(p).getByTestId('thread-sweep-key')
export const said = (p: Page) => rail(p).getByTestId('thread-sweep-said')
/** The bar's count line as he reads it: the decisions key first, then the count key or the words in its place. */
export const countLine = (p: Page) => rail(p).getByTestId('thread-sweep').locator('.thread-sweep-top')
/** The key of the decisions that are open ("1 decision open"), wherever the bar draws it. */
export const decisionsKey = (p: Page) => rail(p).getByTestId('thread-sweep-decisions')
export const card = (p: Page, id: string) => p.locator(cardSel(id))
/** The card whose frame has the sweep's focus: the DOM focus is on the frame itself, marked by the sweep. */
export const swept = (p: Page) => p.evaluate(() => { const a = document.activeElement; return a instanceof HTMLElement && a.hasAttribute('data-sweep-at') && a.matches('[data-testid="org-thread"]') ? a.dataset.threadId ?? null : null })
/** Every thread card of the WHOLE page that draws a ring now (the sweep's, or a jump's mark), in any view of any node: a list, the card above a chat. */
export const ringed = (p: Page) => p.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-thread"], .org-thread')).filter((el) => getComputedStyle(el).boxShadow !== 'none' || el.classList.contains('is-focused') || el.dataset.focused === 'true').map((el) => el.dataset.threadId))
/** Which options of a card show the number that presses them (its room in the option, shown by the sweep's style sheet on the focused card only). */
export const numbered = (c: Locator) => c.locator('[data-testid="org-answer-option"]').evaluateAll((els) => els.map((el) => { const n = el.querySelector('.org-answer-option-n'); return !!n && getComputedStyle(n).display !== 'none' && n.getBoundingClientRect().width > 0 }))
/**
 * A key pressed twice with no time between the two, in the page itself, each on the element that has
 * the focus then: on a busy host two presses of Playwright's own can be further apart than the settle
 * time under test.
 */
export const twice = (p: Page, key: string, code: string) => p.evaluate(({ key, code }) => {
  for (let i = 0; i < 2; i++) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }))
}, { key, code })
/** What the card that has the focus says about the sweep's keys (thread-sweep-frame.tsx SWEEP_KEYS): "arming", "armed", or null on anything else. */
export const keysSay = (p: Page) => p.evaluate(() => document.activeElement?.getAttribute('data-sweep-keys') ?? null)
/**
 * The sweep's keys do nothing for a moment after it lands on a card (SWEEP_SETTLE_MS, from when the
 * card was drawn with the sweep on it): the settle time by the clock, the one wait by the clock in
 * these specs, then on for as long as the card still says its keys are arming. The clock alone is a
 * guess: where frames come slowly the card is drawn late, and a press made by the clock is the very
 * one the settle time is there to ignore.
 */
export async function settle(p: Page): Promise<void> {
  await p.waitForTimeout(SWEEP_SETTLE_MS + 150)
  await expect.poll(() => keysSay(p), { timeout: 30_000 }).not.toBe('arming')
}
export const greyed = (c: Locator) => expect(c).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
/** The card's top is in view and below the bar. */
export async function belowBar(p: Page, id: string): Promise<void> {
  await expect.poll(async () => {
    const b = (await bar(p).boundingBox())!
    const c = (await card(p, id).boundingBox())!
    const r = (await rail(p).boundingBox())!
    return c.y >= b.y + b.height - 1 && c.y < r.y + r.height
  }, { timeout: 15_000 }).toBe(true)
}
/** A picture of the list (the rail, inside the window), at most 1280 px wide, into `out`. */
export async function railShot(p: Page, out: string, name: string): Promise<void> {
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  const r = (await rail(p).boundingBox())!
  const vp = p.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await p.screenshot({ path: `${out}/${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}

/**
 * Space, the browser's own scroll, until the end of the card that has the sweep's focus is in view.
 * The jump that brought the sweep to the card puts its top below the bar a frame or more after the
 * focus lands: a Space pressed before that scrolls from where the list stood, and past the end of a
 * short card for good (Space only goes down). So the first Space waits until the card is there.
 */
export async function readToEnd(p: Page, id: string, root = RAIL): Promise<void> {
  const end = p.locator(cardSel(id, root)).getByTestId('thread-sweep-end')
  // In view below the bar: a card whose end went under the bar is a card he no longer sees (its keys go off).
  const endAt = () => end.evaluate((el, root) => {
    const r = el.getBoundingClientRect()
    const box = el.closest('.org-rail-body, .session-threads-body, .threads-only-view')!.getBoundingClientRect()
    const top = Math.max(box.top, document.querySelector(`${root} [data-testid="thread-list-bar"]`)?.getBoundingClientRect().bottom ?? 0)
    return r.top >= Math.min(box.bottom, window.innerHeight) ? 'below' : r.bottom <= top ? 'above' : 'in'
  }, root)
  const endInView = async () => (await endAt()) === 'in'
  // A key's scroll is animated (Chromium's smooth keyboard scroll): read where the end is once it stopped,
  // never part way, or one Space more carries a card the next frame would have shown past the view's top.
  const scrollTop = () => end.evaluate((el) => el.closest('.org-rail-body, .session-threads-body, .threads-only-view')!.scrollTop)
  const scrollStopped = async () => {
    for (let n = 0, was = NaN; n < 60; n++) { await framesDrawn(p, 3); const now = await scrollTop(); if (now === was) return; was = now }
  }
  const landed = () => p.locator(cardSel(id, root)).evaluate((el, root) => {
    const under = document.querySelector(`${root} [data-testid="thread-list-bar"]`)?.getBoundingClientRect().bottom ?? 0
    const r = el.getBoundingClientRect()
    // Its top just below the bar, or the bar's edge inside it (he is part way down a long card).
    return r.top - under < 40 && (r.top >= under - 1 || r.bottom > under)
  }, root)
  await expect.poll(async () => (await endInView()) || (await landed()), { timeout: 30_000 }).toBe(true)
  // A page of Space can carry the end past the view's top, under the bar: he goes back a line at a time
  // (a page back up could put it below the view again, for good).
  let past = false
  for (let n = 0, at = await endAt(); n < 80 && at !== 'in'; n++, at = await endAt()) {
    if (at === 'above') past = true
    await p.keyboard.press(at === 'above' ? 'ArrowUp' : past ? 'ArrowDown' : 'Space')
    await scrollStopped()
  }
  expect(await endInView(), 'Space scrolled the card to its end').toBe(true)
  // Wholly under the bar on the way, its keys went off: they come on again a settle time after it is back.
  if (past) await settle(p)
}

/**
 * A thread the node opens on `task`, as its own session does (`x-walnut-caller-sid`): its first post
 * is the node's, so the card is news for him. The same call with no session is his own request: its
 * first post is his words, read from the start (thread-view.ts hisOpener), and the card is never new.
 */
export async function nodeOpens(request: APIRequestContext, task: string, data: { title: string; text: string; reply?: string; state?: string }): Promise<{ thread: { id: string } }> {
  let sid = ''
  await expect.poll(async () => (sid = ((await (await request.get(`/api/tasks/${task}`)).json()) as { task?: { session_id?: string } }).task?.session_id ?? ''), { message: `the node ${task} has a session to write as`, timeout: 90_000 }).not.toBe('')
  const res = await request.post(`/api/v1/tasks/${task}/threads/open`, { data: { from: 'node', state: 'answered', ...data }, headers: { 'x-walnut-caller-sid': sid } })
  expect(res.ok(), `the node opens "${data.title}": ${await res.text()}`).toBe(true)
  const made = (await res.json()) as { thread: { id: string; opener?: { by?: string } } }
  expect(made.thread.opener?.by, 'the first post is the node\'s, not his').toBe(`task:${task}`)
  return made
}

/** The count the key shows. */
export const countOf = async (p: Page, k = key(p)) => Number(/\d+/.exec((await k.textContent()) ?? '')?.[0] ?? NaN)
/** Presses of the count key until the sweep is on one of `ids`; which one. Each press goes to the next counted card in drawn order. */
export async function sweepTo(p: Page, ids: readonly string[], k = key(p)): Promise<string> {
  for (let n = 0; n < 24; n++) {
    await k.click()
    await expect.poll(() => swept(p), { timeout: 30_000 }).not.toBeNull()
    const on = (await swept(p))!
    if (ids.includes(on)) return on
  }
  throw new Error(`the count key never reached one of ${ids.join(', ')}`)
}

/** A session's panel in the columns of Home. */
export const panelSel = (sid: string) => `.main-page-session-column .session-panel[data-session-id="${sid}"]`
/** Its Threads beside its chat. */
export const paneSel = (sid: string) => `${panelSel(sid)} [data-testid="session-threads-pane"]`

/** The panel of the session `sid` on Home, at `v` with `flags` pinned. */
export async function openSessionPanel(p: Page, sid: string, v: View, flags: readonly string[]): Promise<void> {
  await preparePage(p, v, flags)
  await seedColumns(p, [sid])
  await loadHome(p)
  await expect(p.locator(panelSel(sid))).toBeVisible({ timeout: 30_000 })
}

/** Its Threads shown beside its chat (the chip in its header); answers the pane's selector. */
export async function showThreadsPane(p: Page, sid: string): Promise<string> {
  const chip = p.locator(panelSel(sid)).getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  await expect(p.locator(paneSel(sid))).toBeVisible({ timeout: 30_000 })
  return paneSel(sid)
}
