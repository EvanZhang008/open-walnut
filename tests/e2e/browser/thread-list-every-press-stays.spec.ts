/**
 * The Threads list with production's flags: his
 * Follow up and his Snooze grey the card in place for the whole stay, its height and the card below it
 * unmoved every frame for 4 s, while the server files the press (the node's turn; put aside till later);
 * only the stay's end lets the card go, as his Acknowledge does, with no line where it stood and nothing
 * below moving a second time (main b46159a8a1) (the user, 2026-12-10: every card he
 * acted on stays where it is, greyed, the list not jumping; web/src/components/org/OrgThreads.tsx passes
 * useAckStay `every`). Snooze's Undo brings the card back live in its place, its keys taking a press; on
 * a card snoozed already, the Undo of a new time puts the old time back. His Approve greys only that
 * approval while another one on the card waits, the card's Follow up still his; when it was the last
 * thing waiting on him the card greys whole and the stay's end lets it go (one rule with the new
 * screen, the lead 2026-12-10 15:00Z). A Follow up that does not go leaves the
 * card live, its words back, no height held; sent again, it greys. Walked with real
 * clicks at 800 and 390 px on invented garden threads of a lead, every write to the real test server
 * (the approval alone answered in the page). The guard over the option is
 * tests/web/thread-list-stay-every-guard.test.ts. Never production.
 */
import { expect, test, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { numberThreads, removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, copyOf, endTimer, openCard, preparePage, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { holdApprovalsLock } from './approvals-lock'
import { armStayLookGuard, expectNoStayLookFaults } from './stay-look-guard'
import { stretchTimersOver } from '../../helpers/wall-clock-cures'
import { sightScroll, type Span } from './thread-window-sight'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.OLDLIST_STILLS ?? 'test-results/thread-list-every-press'
const made: string[] = []
type How = 'follow-up' | 'follow-up-keys' | 'ack' | 'snooze' | 'snooze-undo' | 'resnooze' | 'approval' | 'follow-fail' | 'news' | 'box-follow' | 'box-follow-long' | 'box-follow-keys' | 'box-follow-join' | 'his-message' | 'resort' | 'rename'
const WIDTHS = [1440, 800, 390] as const
const HOWS: readonly How[] = ['follow-up', 'follow-up-keys', 'ack', 'snooze', 'snooze-undo', 'resnooze', 'approval', 'follow-fail', 'news', 'box-follow', 'box-follow-long', 'box-follow-keys', 'box-follow-join', 'his-message', 'resort', 'rename']
/** The stay's two rules for news (the lead, 2026-12-10), walked at 800 px only. */
const AT_800: ReadonlySet<How> = new Set(['his-message', 'resort', 'rename'])
/** Threads he acknowledged, their answers read: the card's own Follow up field, no box of its own. */
const FOLLOWS: ReadonlySet<How> = new Set(['follow-up', 'follow-up-keys', 'ack', 'approval', 'follow-fail', 'news', 'box-follow', 'box-follow-long', 'box-follow-keys', 'box-follow-join', 'resort', 'his-message', 'rename'])
/** Leads whose session his words go to (a Follow up, a choice). */
const SESSIONS: ReadonlySet<How> = new Set(['follow-up', 'follow-up-keys', 'ack', 'snooze-undo', 'approval', 'follow-fail', 'news', 'box-follow', 'box-follow-long', 'box-follow-keys', 'box-follow-join', 'his-message', 'resort', 'rename'])
const leads = new Map<string, { project: string; lead: string; below: string; ids: [string, string, string]; until?: string }>()
const keyOf = (width: number, how: How) => `${width}-${how}`
/**
 * The walks that end a stay are walked twice. With his Clear all key (threads_ack_clear, on with every
 * experiment) a greyed or held card leaves only at his Clear all: no clock, no input elsewhere. Without
 * the key every old way out stands (the stay's timer, his input elsewhere): walked at 1440 px on threads
 * of their own (`NO_KEY`), so a card that no longer leaves without the key fails here.
 */
const NO_KEY = '/no-key'
const NO_KEY_HOWS: readonly How[] = ['follow-up', 'snooze', 'approval', 'news']
const KEY_OFF = ['threads_ack_clear'] as const
/** The key on at every width, and off at 1440 px. */
const keysAt = (width: number): readonly boolean[] => (width === 1440 ? [true, false] : [true])
const seedOf = (how: How, key: boolean) => (key ? how : `${how}${NO_KEY}`)
/** His Clear all, pressed on the greyed card `card` (the key every greyed card of a list offers). */
const clearAll = (card: Locator) => card.getByTestId('thread-ack-stay-clear').first().click()
/** How often `words` can be read on `card`. */
const timesIn = (card: Locator, words: string) => card.evaluate((el, x) => (el as HTMLElement).innerText.split(x).length - 1, words)
/** Every frame for `ms`: the frames that drew nothing at `sel` (0: what it names stood there the whole time). */
const framesWithout = (page: Page, sel: string, ms = 1_500): Promise<number> => page.evaluate(([sel, ms]) => new Promise<number>((done) => {
  let without = 0
  const end = performance.now() + ms
  const tick = () => { if (!document.querySelector(sel)) without++; if (performance.now() < end) requestAnimationFrame(tick); else done(without) }
  requestAnimationFrame(tick)
}), [sel, ms] as const)
/** Resolves once what `sel` names has kept the same box for 30 frames running (a glide is 260 ms); false when it never did in 5 s. */
const boxAtRest = (page: Page, sel: string): Promise<boolean> => page.evaluate((sel) => new Promise<boolean>((done) => {
  let was = ''
  let same = 0
  const end = performance.now() + 5_000
  const tick = () => {
    const r = document.querySelector(sel)?.getBoundingClientRect()
    const now = r ? [r.x, r.y, r.width, r.height].join() : ''
    same = now && now === was ? same + 1 : 0
    was = now
    if (same >= 30) done(true); else if (performance.now() < end) requestAnimationFrame(tick); else done(false)
  }
  requestAnimationFrame(tick)
}), sel)
/**
 * How long a "Moved to" line stands (web/src/components/org/thread-moves.ts MOVE_NOTE_MS; that module is
 * not loaded here). Read in the test that waits on it, so a rename fails that test, never the spec's load.
 */
function moveNoteMs(): number {
  const m = /export const MOVE_NOTE_MS = ([\d_]+);/.exec(fs.readFileSync('web/src/components/org/thread-moves.ts', 'utf8'))
  expect(m, 'thread-moves.ts still exports MOVE_NOTE_MS').toBeTruthy()
  return Number(m![1]!.replace(/_/g, ''))
}

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
// Its approval case serves the approvals routes in the page: the corner is each test's alone meanwhile.
holdApprovalsLock('test')
// The 2026-12-11 03:10Z amendment's guard over every press walked here: no greyed card shows a key that
// looks pressable or an empty gap, any frame of any test (stay-look-guard.ts).
test.beforeEach(async ({ page }) => { await armStayLookGuard(page) })
test.afterEach(async ({ page }) => { await expectNoStayLookFaults(page) })

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  let i = 0
  for (const width of WIDTHS) {
    for (const seed of [...HOWS, ...NO_KEY_HOWS.map((h) => `${h}${NO_KEY}`)]) {
      const how = seed.replace(NO_KEY, '') as How
      i++
      if ((AT_800.has(how) && width !== 800) || (how === 'box-follow-keys' && width !== 1440) || (seed !== how && width !== 1440)) continue
      const project = `Orchard ${seed.replace('/', ' ')} ${width} ${STAMP}`
      const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${i} ${STAMP}`, project, source: 'local' })).task.id
      made.push(below)
      // An open task on every card he follows up on: one with nothing left for him and no task at work closes by itself (2026-12-25, 9c999d019d).
      const ladder = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard ladder ${i} ${STAMP}`, project, source: 'local' })).task.id
      made.push(ladder)
      const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
      made.push(lead)
      const id = (n: number) => `th-${`0f${i}a${n}`.padStart(12, '0')}`
      const tm = (n: number) => `tm-${`0f${i}b${n}`.padStart(8, '0')}`
      const trees = ['apple tree', 'pear tree', 'plum tree']
      // Follow up: three threads he acknowledged, their answers read (the card's own Follow up field, no box of its own),
      // the middle one's work the task an approval comes from (kind 'approval');
      // Snooze: three threads waiting on his choice, the last two snoozed already (kind 'resnooze').
      const until = (h: number) => new Date(now + h * 3600_000).toISOString()
      const threads = trees.map((tree, n) => FOLLOWS.has(how)
        ? { id: id(n), title: `The ${tree} ${STAMP}`, titled: true, state: 'answered', createdAt: at(90 - n), updatedAt: at(30 + n), ackedAt: at(20),
            tasks: [how === 'approval' && n === 1 ? below : ladder],
            messages: how === 'resort'
              // Each card two answers he has not read, the newest change on the apple's, then the pear's, then the plum's.
              ? [{ id: tm(n), at: at(60), text: `Is the ${tree} pruned?`, via: 'chat', readAt: at(20), answer: { text: `The ${tree} is pruned; the cuts are sealed.`, at: at(15 + n) } },
                  { id: tm(n + 5), at: at(25), text: `Is the ${tree} fed?`, via: 'follow-up', readAt: at(20), answer: { text: `The ${tree} is fed with compost.`, at: at(10 + n) } }]
              : how === 'box-follow-join' && n === 1
              // Three answers he has not read, each a box with its own Follow up field: his first words from one are a new
              // box waiting for an answer, his next words from another join that question.
              // Each answer after his Acknowledge (ackedAt), so each is a box of its own.
              ? [{ id: tm(n), at: at(60), text: `Is the ${tree} pruned?`, via: 'chat', readAt: at(20), answer: { text: `The ${tree} is pruned; the cuts are sealed.`, at: at(17) } },
                  { id: tm(n + 5), at: at(25), text: `Is the ${tree} fed?`, via: 'follow-up', readAt: at(20), answer: { text: `The ${tree} is fed with compost.`, at: at(15) } },
                  { id: tm(n + 7), at: at(22), text: `Is the ${tree} watered?`, via: 'follow-up', readAt: at(20), answer: { text: `The ${tree} is watered at dawn.`, at: at(12) } }]
              : (how === 'box-follow' || how === 'box-follow-long' || how === 'box-follow-keys') && n === 1
              // Two answers he has not read: each a box with its own Follow up field (threads_box_input).
              ? [{ id: tm(n), at: at(60), text: `Is the ${tree} pruned?`, via: 'chat', readAt: at(20), answer: { text: `The ${tree} is pruned; the cuts are sealed.`, at: at(30 + n) } },
                  { id: tm(n + 5), at: at(25), text: `Is the ${tree} fed?`, via: 'follow-up', readAt: at(20), answer: { text: `The ${tree} is fed with compost.`, at: at(15) } }]
              : [{ id: tm(n), at: at(60), text: `Is the ${tree} pruned?`, via: 'chat', readAt: at(20), answer: { text: `The ${tree} is pruned; the cuts are sealed.`, at: at(30 + n), readAt: at(20) } }] }
        : { id: id(n), title: `The ${tree} ${STAMP}`, titled: true, state: 'needs', createdAt: at(90 - n), updatedAt: at(10 + n), needsAt: at(10 + n),
            reply: `Prune the ${tree} this week or after the frost?`, ask: `Prune the ${tree} this week or after the frost?`,
            options: [{ id: 'o-now', label: 'This week', recommended: true }, { id: 'o-later', label: 'After the frost' }],
            ...(how === 'resnooze' && n > 0 ? { snoozed: { until: until(4 + n), at: at(1), by: 'human' } } : {}),
            messages: [{ id: tm(n), at: at(60), text: `When should the ${tree} be pruned?`, via: 'chat' }] })
      fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
      await numberThreads(request, lead, id(0))
      // The lead's session, which his Follow up and his choice are sent to.
      if (SESSIONS.has(how)) await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
      leads.set(`${width}-${seed}`, { project, lead, below, ids: [id(0), id(1), id(2)], ...(how === 'resnooze' ? { until: until(5) } : {}) })
    }
  }
  for (const [k, l] of leads) {
    if (!SESSIONS.has(k.slice(k.indexOf('-') + 1).replace(NO_KEY, '') as How)) continue
    await expect.poll(async () => (await (await request.get(`/api/tasks/${l.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  }
  fs.mkdirSync(STILLS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function open(page: Page, width: number, how: How, off: readonly string[] = [], seed: string = how): Promise<{ rail: Locator; ids: [string, string, string]; lead: string; below: string; until?: string }> {
  const l = leads.get(`${width}-${seed}`)!
  // A phone has no sidebar: the Org page is opened wide, then the window narrowed.
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, how === 'box-follow-keys' || how === 'follow-up-keys' ? [...PROD, 'threads_keys_below'] : PROD, [...off])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${l.project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await expect(rail.getByTestId('org-requests'), 'the Threads list, not the new screen').toHaveCount(0)
  // Threads he acknowledged are drawn in a group that starts folded: he opens it, as he would.
  await expect(rail.locator('[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_000)
  await reveal(page, rail, l.ids[1])
  await resting(page, rail)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  return { rail, ids: l.ids, lead: l.lead, below: l.below, ...(l.until ? { until: l.until } : {}) }
}

/** The card `id` brought into sight, as he would: the snoozed list opened, else each folded group in turn. */
async function reveal(page: Page, rail: Locator, id: string): Promise<void> {
  const card = page.locator(cardSel(id))
  const snoozed = rail.getByTestId('org-threads-snoozed')
  if (!(await card.count()) && (await snoozed.count()) && !(await rail.getByTestId('org-thread-list-snoozed').count())) await snoozed.click()
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const folded = rail.locator('[data-testid="org-thread-group"][data-open="false"]')
    if (!(await folded.count())) break
    await folded.nth(Math.min(i, (await folded.count()) - 1)).getByRole('button').first().click()
    await page.waitForTimeout(300)
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
}

/** A still of the side panel as he sees it. */
async function still(page: Page, name: string): Promise<void> {
  await page.getByTestId('org-rail').screenshot({ path: `${STILLS}/${name}.png` })
}

/**
 * Every frame from now for `ms`: how far the card's top and height and the next card's top strayed from
 * where they stood (px, in the list's content, so a scroll moves nothing), read in the page. `key`, the
 * key he is about to press, is brought into sight first, as he scrolls to a key before he presses it:
 * Playwright's click scrolls a key out of sight into view itself, a scroll that is the test's, not the
 * page's (390 px: the Follow up's send key under the list's edge). `next` is the card drawn below it;
 * when that one is not drawn (its group folded), what is drawn below it: the card after it, else the
 * next group's head, else the card before it.
 */
async function watchPlace(page: Page, card: string, next: string, ms: number, key?: Locator): Promise<void> {
  if (key) await key.scrollIntoViewIfNeeded()
  await page.evaluate(([card, named, ms, sel]) => {
    const cardOf = (id: string) => () => document.querySelector<HTMLElement>(sel.replace('ID', id))
    const drawn = [...document.querySelectorAll<HTMLElement>(sel.replace('[data-thread-id="ID"]', ''))].map((el) => el.dataset.threadId!)
    const at = drawn.indexOf(card)
    const own = cardOf(card)()?.closest<HTMLElement>('[data-testid="org-thread-group"]')
    const groups = [...document.querySelectorAll<HTMLElement>('[data-testid="org-thread-group"]')]
    const groupBelow = own ? groups[groups.indexOf(own) + 1]?.dataset.group : undefined
    const nextEl = drawn.includes(named) ? cardOf(named)
      : drawn[at + 1] ? cardOf(drawn[at + 1]!)
      : groupBelow ? () => document.querySelector<HTMLElement>(`[data-testid="org-thread-group"][data-group="${groupBelow}"]`)
      : drawn[at - 1] ? cardOf(drawn[at - 1]!) : null
    if (at < 0 || !nextEl) throw new Error(`watchPlace: card ${card} or anything beside it is not drawn`)
    const scroller = (el: Element): Element => { let s = el.parentElement; while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement; return s ?? document.documentElement }
    const place = (get: () => HTMLElement | null) => {
      const el = get()
      if (!el) return null
      const box = scroller(el)
      const r = el.getBoundingClientRect()
      return { top: r.top - box.getBoundingClientRect().top + box.scrollTop, height: r.height }
    }
    const a0 = place(cardOf(card))!
    const b0 = place(nextEl)!
    // `view`: its top in the window too (a scroll of the list is a move he sees: QA 2026-12-10, the old list's Snooze, 38 px).
    const v0 = document.querySelector<HTMLElement>(sel.replace('ID', card))!.getBoundingClientRect().top
    const d = ((window as unknown as { __drift: Record<string, number> }).__drift = { card: 0, height: 0, next: 0, gone: 0, view: 0 })
    const end = performance.now() + ms
    const tick = () => {
      const a = place(cardOf(card))
      const b = place(nextEl)
      if (!a || !b) d.gone++
      else {
        d.card = Math.max(d.card, Math.round(Math.abs(a.top - a0.top))); d.height = Math.max(d.height, Math.round(Math.abs(a.height - a0.height))); d.next = Math.max(d.next, Math.round(Math.abs(b.top - b0.top)))
        d.view = Math.max(d.view, Math.round(Math.abs(document.querySelector<HTMLElement>(sel.replace('ID', card))!.getBoundingClientRect().top - v0)))
      }
      if (performance.now() < end) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [card, next, ms, cardSel('ID')] as const)
}
/**
 * During the stay the greyed card's reply field is his to use and its label stands clear of it (2026-12-18
 * review r2, finding 1: at 390 px "Replied" with Clear all lay on the field's mic and Send): the field's
 * Send, and each key of the label (Undo, Clear all), is what a press at its centre reaches. Read where it
 * stands, nothing scrolled (the key he pressed is in his view).
 */
async function expectFieldReached(page: Page, id: string, keyed = true): Promise<void> {
  const card = page.locator(cardSel(id))
  await expect(card.getByTestId('org-thread-follow-send')).toBeVisible()
  // With a key beside its words the label is a slot; "Replied" with no key at all (no Clear all key) is the plain label.
  await expect(card.getByTestId(keyed ? 'thread-ack-stay-slot' : 'thread-ack-stay-label').first()).toBeVisible()
  const hits = await card.evaluate((c) => {
    const reach = (el: Element) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (at === el || el.contains(at)) }
    const keys = [...c.querySelectorAll('[data-testid="org-thread-follow-send"], [data-testid="thread-ack-stay-clear"], [data-testid="thread-ack-stay-undo"]')].map((k) => [k.getAttribute('data-testid'), reach(k)] as const)
    // Nothing of the label on the field's keys (its words pill takes no pointer, so the centre alone would not say).
    const box = (el: Element) => el.getBoundingClientRect()
    const over = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    const field = [...c.querySelectorAll('[data-stay-live] .chat-input-container :is(button, textarea)')].map(box).filter((r) => r.width && r.height)
    const label = [...c.querySelectorAll('[data-testid="thread-ack-stay-slot"] > *, [data-testid="thread-ack-stay-label"]')].map(box).filter((r) => r.width && r.height)
    return { keys, covered: label.some((l) => field.some((f) => over(l, f))) }
  })
  expect(hits.keys.some(([k]) => k === 'org-thread-follow-send'), 'the field\'s Send is drawn').toBe(true)
  for (const [k, ok] of hits.keys) expect(ok, `a press at the centre of ${k} reaches it`).toBe(true)
  expect(hits.covered, 'no part of the label lies on a key of the field').toBe(false)
}

const driftOf = (page: Page) => page.evaluate(() => (window as unknown as { __drift: Record<string, number> }).__drift)

/**
 * What he sees, every frame from now till stopWindow (the stay's end): each card in sight as it starts,
 * its top IN THE WINDOW, and the spot of `card` (the card, then its greyed copy once there is one),
 * the worst stray of any of them (`cards`, `spot`, px; `gone`: frames one was not drawn). `scroll`: the
 * worst frame where the list's scroll moved by other than what its content above moved (the card below
 * the spot, `next`, read in the list's content), a jump he sees. For news that inserts a group ABOVE the
 * spot, out of sight, the list's content moves while the window holds: measured here, never in content
 * coordinates (the lead 2026-12-10).
 */
async function watchWindow(page: Page, card: string, next: string, reads: string): Promise<void> {
  await page.evaluate(([card, next, sel, copySel, reads]) => {
    const live = (id: string) => document.querySelector<HTMLElement>(sel.replace('ID', id))
    const copy = () => document.querySelector<HTMLElement>(copySel.replaceAll('ID', card))
    const spotEl = () => copy() ?? live(card)
    const nextEl = live(next)!
    let box: HTMLElement = nextEl.parentElement!
    while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    const view = box.getBoundingClientRect()
    const inSight = (r: DOMRect) => r.bottom > view.top && r.top < view.bottom
    const all = [...document.querySelectorAll<HTMLElement>(sel.replace('[data-thread-id="ID"]', '[data-thread-id]'))]
    const tops = new Map(all.filter((el) => el.dataset.threadId !== card && inSight(el.getBoundingClientRect())).map((el) => [el.dataset.threadId!, el.getBoundingClientRect().top]))
    // The spot is the edge of it he sees: its top, or, where the list's view cut its top (a card taller than the phone's
    // view, read at its foot), what he reads in it over his field (`reads`): once he sent, his message and its answer grow
    // below that (the rule of 2026-12-23, "this page must be static"; before it the card's bottom was held here, which
    // pushed the words he read up). `edge` reads it every frame.
    const cut = spotEl()!.getBoundingClientRect().top < view.top
    const read = (el: HTMLElement) => el.querySelector(reads)?.getBoundingClientRect()
    const seen = read(spotEl()!)
    if (cut && !(seen && seen.top >= view.top && seen.bottom <= view.bottom)) throw new Error('what he reads is not in view as the watch starts')
    const edge = (el: HTMLElement) => (cut ? read(el)?.top ?? NaN : el.getBoundingClientRect().top)
    const spot0 = edge(spotEl()!)
    // The copy is one line in the old place (D2, 2026-12-11): the cards below it rise as it shrinks, once;
    // nothing he looks at jumps: the cards above and the spot hold, and no card below ever goes down.
    const above = new Set([...tops].filter(([, t]) => t < spotEl()!.getBoundingClientRect().top).map(([id]) => id))
    const content = () => live(next)!.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    const c0 = content()
    const s0 = box.scrollTop
    const w = window as unknown as { __win: Record<string, number>; __winStop?: boolean }
    const d = (w.__win = { cards: 0, down: 0, below: 0, spot: 0, scroll: 0, gone: 0, frames: 0, tracked: tops.size, cut: cut ? 1 : 0 })
    w.__winStop = false
    const tick = () => {
      if (w.__winStop) return
      d.frames++
      for (const [id, t] of tops) {
        const el = live(id)
        if (!el) d.gone++
        else if (above.has(id)) d.cards = Math.max(d.cards, Math.round(Math.abs(el.getBoundingClientRect().top - t)))
        else { const dy = el.getBoundingClientRect().top - t; d.down = Math.max(d.down, Math.round(dy)); d.below = Math.max(d.below, Math.round(Math.abs(dy))) }
      }
      const s = spotEl()
      if (!s || !live(next)) d.gone++
      else {
        // What he reads gone from the card is a stray as well, never a frame not read.
        const off = Math.abs(edge(s) - spot0)
        d.spot = Math.max(d.spot, Number.isNaN(off) ? 9_999 : Math.round(off))
        // The card below in the window (its content move less the list's scroll): never down.
        d.scroll = Math.max(d.scroll, Math.round((content() - c0) - (box.scrollTop - s0)))
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [card, next, cardSel('ID'), '[data-testid="thread-leaving"][data-leaving-id="ID"], [data-testid="thread-leaving"]:has([data-leaving-id="ID"])', reads] as const)
}
/**
 * The key he is about to press, and a card beside the one he presses, brought into the list's view
 * (sightScroll): at 390 px the card is taller than the list's view, and the key scrolled into view alone
 * left no other card in sight, so the window watch had nothing to look at but the card (CI 2026-12-20).
 */
async function toSight(page: Page, key: Locator, card: string, next: string): Promise<void> {
  await key.scrollIntoViewIfNeeded()
  const at = await key.evaluate((k, [card, next, sel]) => {
    const span = (el: Element | null | undefined) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom } }
    let box: HTMLElement = k.parentElement!
    while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    const cards = [...document.querySelectorAll<HTMLElement>(sel.replace('[data-thread-id="ID"]', '[data-thread-id]'))]
    const own = cards.findIndex((el) => el.dataset.threadId === card)
    return { view: span(box)!, key: span(k)!, below: span(document.querySelector(sel.replace('ID', next))), above: own > 0 ? span(cards[own - 1]) : null }
  }, [card, next, cardSel('ID')] as const)
  const d = sightScroll(at.view, at.key, at.below as Span | null, at.above as Span | null)
  expect(d, `the key and a card beside it fit in the list's view together (${JSON.stringify(at)})`).not.toBeNull()
  if (d) await key.evaluate((k, d) => {
    let box: HTMLElement = k.parentElement!
    while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    box.scrollTop += d
  }, d)
  // Two frames: the list's scroll event and its anchor's read of the new place land before the watch starts.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
}
const stopWindow = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __win: Record<string, number>; __winStop?: boolean }
  w.__winStop = true
  return w.__win
})

/**
 * The list scrolled to its very end, as when his card is near the list's bottom: a list there is scrolled
 * up by the browser by anything under it that shrinks for a moment, even unpainted (390 px, his Follow
 * up: 63 px), which a list scrolled part way hides.
 */
async function toListEnd(card: Locator): Promise<void> {
  await card.evaluate((el) => {
    let s = el.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    s!.scrollTop = s!.scrollHeight
  })
}

async function snooze(page: Page, card: Locator): Promise<void> {
  await card.getByTestId('org-thread-snooze').click()
  await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
}

for (const width of WIDTHS) {
  // `follow-up-keys`: with every message's keys at its foot (threads_keys_below), where no copy of a card that left is drawn
  // and a move that is not his says so in a line: his Clear all leaves neither (2026-12-24: "Moved to Working" stood there).
  for (const key of keysAt(width)) for (const how of key ? ['follow-up', 'follow-up-keys', 'snooze'] as const : ['follow-up', 'snooze'] as const) {
    const wrote = how !== 'snooze'
    test(`${width} px${key ? '' : ', no Clear all key'}: his ${wrote ? 'Follow up' : 'Snooze'}${how === 'follow-up-keys' ? ', its keys at the bottom,' : ''} greys the card in place for the stay, then it leaves ${key ? 'at his Clear all, never by the clock' : wrote ? 'at his next press elsewhere once the stay ended' : 'at the stay\'s end'}`, async ({ page, request }) => {
      const { ids: [, pressed, next], lead } = await open(page, width, how, key ? [] : KEY_OFF, seedOf(how, key))
      // A card of Waiting is drawn as one line: he shows it whole first.
      const card = await openCard(page, pressed)
      // The group it is drawn in at his press: it stays there for the stay, and leaves it after.
      const from = await card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')!.dataset.group!)
      const inFromSel = `[data-testid="org-thread-group"][data-group="${from}"] [data-testid="org-thread"][data-thread-id="${pressed}"]:not([data-copy])`
      const inFrom = page.locator(inFromSel)
      const shot = key ? how : `${how}-no-key`
      await still(page, `${width}-${shot}-1-before`)
      if (wrote) {
        const field = card.getByTestId('org-thread-follow-input')
        await field.click()
        await field.pressSequentially('Did the frost get the buds?')
        await toListEnd(card)
        // His press is the send: from it on nothing moves, the box keeping the height his words gave it.
        await watchPlace(page, pressed, next, 4_000, card.getByTestId('org-thread-follow-send'))
        await card.getByTestId('org-thread-follow-send').click()
      } else {
        // The card at the list's bottom, as in his walk (QA 2026-12-10: the card and the one below it moved 38 px).
        await toListEnd(card)
        await page.waitForTimeout(300)
        // From the menu's opening on (QA 2026-12-10: the opening scrolled the list, 151 px at 800 px): the
        // menu floats over the list, which never scrolls for it, nor for his pick.
        await watchPlace(page, pressed, next, 4_600, card.getByTestId('org-thread-snooze'))
        await card.getByTestId('org-thread-snooze').click()
        await page.waitForTimeout(300)
        await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
      }
      await expect(inFrom, 'greyed in place, in its group').toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await still(page, `${width}-${shot}-2-pressed`)
      // The card's reply field stays his in the stay, never under its label (review r2, finding 1).
      if (wrote) await expectFieldReached(page, pressed, key)
      // The server filed it: every frame, the card holds its place and height, and the card below it stays.
      await page.waitForTimeout(4_200)
      expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText(wrote ? 'Replied' : 'Snoozed')
      // Filed on the server as he pressed it.
      const row = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; snoozed?: unknown; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === pressed)
      if (how === 'snooze') await expect.poll(async () => !!(await row())?.snoozed, { timeout: 10_000 }).toBe(true)
      else await expect.poll(async () => (await row())?.messages.some((m) => m.text.includes('frost get the buds')) ?? false, { timeout: 15_000 }).toBe(true)
      await still(page, `${width}-${shot}-3-stay`)
      if (key) {
        // No clock lets it go where he has the key: the clock moved past the stay's old end, it is greyed there still.
        await endTimer(page)
        expect(await framesWithout(page, `${inFromSel}[data-ack-stay]`), 'greyed in its group past the stay\'s old end (frames it was not)').toBe(0)
        await clearAll(card)
        // A card under his pointer keeps its section: the pointer leaves it.
        await page.mouse.move(5, 5)
      } else {
        // The stay's end lets it go (the clock moved past it, as thread-ack-stays.spec.ts does).
        expect(await endTimer(page)).toBeGreaterThan(0)
        if (wrote) {
          // Without the key a stay's end takes no card from the turn it is in. His caret stands in its field after his send, so
          // his next press elsewhere ends the grey (stay-writing.ts); his words on their way keep the card where he wrote them,
          // live, till the press after that (turn-groups.ts, 43fbd673ca).
          const elsewhere = async () => { await page.locator(cardSel(next)).click({ position: { x: 4, y: 4 } }); await page.mouse.move(5, 5) }
          await elsewhere()
          await expect(card, 'its grey is over').not.toHaveAttribute('data-ack-stay', '')
          expect(await boxAtRest(page, cardSel(next)), 'the card below it is at rest').toBe(true)
          await expect(inFrom, 'it stands where he wrote on it').toHaveCount(1)
          await elsewhere()
          await expect(inFrom, 'it leaves its group at his next press elsewhere').toHaveCount(0, { timeout: 10_000 })
          // It leaves as a card the agent moved, which says where it went: the rest is his Clear all's.
          return
        }
      }
      await expect(inFrom, key ? 'it leaves its group at his Clear all' : 'it leaves its group once the stay ends').toHaveCount(0, { timeout: 10_000 })
      // No line where it stood (main b46159a8a1, the task owner's rule of 2026-12-11: the greyed card said
      // what he did while it stood): no "Moved to", "Replied, now in" or "Snoozed until", and once its
      // leave is over nothing below moves again for a line's time (the line's own leave was that second move).
      const line = page.getByTestId('org-rail').locator(`[data-testid="org-thread-move-note"][data-moved-id="${pressed}"]`)
      expect(await line.count(), 'no line where it stood').toBe(0)
      await expect(page.locator(`[data-testid="thread-leaving"][data-leaving-id="${pressed}"], [data-testid="thread-leaving"]:has([data-leaving-id="${pressed}"])`), 'its leave is over').toHaveCount(0, { timeout: 15_000 })
      const below = page.locator(`[data-testid="org-thread"][data-thread-id="${next}"]:not([data-copy])`)
      const topOf = async () => Math.round((await below.boundingBox())?.y ?? NaN)
      // Its leave is one glide of the rows below (260 ms): with its keys at the bottom no copy stands for it, so it is read here,
      // once the card below stood still for 30 frames (two reads a few ms apart were one frame of the glide: 462 px, at rest at 288).
      expect(await boxAtRest(page, `[data-testid="org-thread"][data-thread-id="${next}"]:not([data-copy])`), 'the card below it came to rest').toBe(true)
      const settled = await topOf()
      expect(Number.isFinite(settled), 'the card below it is drawn').toBe(true)
      await page.waitForTimeout(moveNoteMs() + 500)
      expect(await line.count(), 'still no line where it stood').toBe(0)
      expect(await topOf(), 'the card below it moves once, with its leave').toBe(settled)
      await page.waitForTimeout(800)
      await still(page, `${width}-${shot}-4-after`)
    })
  }

  test(`${width} px: his Acknowledge greys the card in place; its Follow up field stays his, its Send never under the label (review r2, finding 1)`, async ({ page }) => {
    const { ids: [, pressed] } = await open(page, width, 'ack')
    const card = await openCard(page, pressed)
    await toListEnd(card)
    await card.getByTestId('org-thread-ack').click()
    await expect(page.locator(`${cardSel(pressed)}[data-ack-stay]`), 'greyed in place').toHaveCount(1, { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label').first()).toContainText('Acknowledged')
    await expectFieldReached(page, pressed)
    await still(page, `${width}-ack-stay-field`)
  })

  test(`${width} px: his Undo of a Snooze brings the card back live in its place`, async ({ page, request }) => {
    const { ids: [, pressed], lead } = await open(page, width, 'snooze-undo')
    const card = page.locator(cardSel(pressed))
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    // Where it stands in the list's content (a scroll of the list moves nothing).
    const placeOf = () => card.evaluate((el) => {
      let s = el.parentElement
      while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
      const box = s ?? document.documentElement
      return Math.round(el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop)
    })
    const was = await placeOf()
    await snooze(page, card)
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Snoozed')
    await still(page, `${width}-snooze-undo-1-stay`)
    // Every frame through his Undo and the read after it: the card drawn, in its place, the same element
    // (QA 2026-12-10 at 1440 px: drawn nowhere for 2.5 s, then back in Needs you).
    const next = ((await page.locator('[data-testid="org-rail"] [data-testid="org-thread"]:not([data-copy])').evaluateAll((els, id) => { const i = els.findIndex((e) => e.getAttribute('data-thread-id') === id); return els[i + 1]?.getAttribute('data-thread-id') ?? els[i - 1]?.getAttribute('data-thread-id') ?? '' }, pressed)))
    await card.evaluate((el) => { (el as HTMLElement & { keptMark?: true }).keptMark = true })
    // His Undo key in the middle of the list's view first: at 390 px the centred card (its decision box shorter
    // since 2026-12-20, no field in it) left the key under the view's sticky list bar, and Chrome scrolled the
    // key it focused clear of the bar: the press's own scroll, not the list moving.
    await card.getByTestId('thread-ack-stay-undo').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await watchPlace(page, pressed, next, 4_000, card.getByTestId('thread-ack-stay-undo'))
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(card, 'live again').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
    expect(await placeOf(), 'in its place').toBe(was)
    await page.waitForTimeout(4_200)
    expect(await driftOf(page), 'drawn in its place every frame through the Undo and the read after it').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
    expect(await card.evaluate((el) => !!(el as HTMLElement & { keptMark?: true }).keptMark), 'the same element, never drawn anew').toBe(true)
    const row = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; snoozed?: unknown }> }).threads.find((t) => t.id === pressed)
    await expect.poll(async () => !!(await row())?.snoozed, { timeout: 10_000 }).toBe(false)
    await still(page, `${width}-snooze-undo-2-back`)
    // Usable: his choice on it is pressed, and it greys in place saying what he chose.
    await card.getByTestId('org-answer-option').filter({ hasText: 'This week' }).click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Chose')
    expect(await placeOf(), 'in its place').toBe(was)
  })

  test(`${width} px: a new time on a card snoozed already, then Undo: the old time is back, never no snooze (review M1)`, async ({ page, request }) => {
    const { ids: [, pressed, next], lead, until } = await open(page, width, 'resnooze')
    const card = await openCard(page, pressed)
    await expect(card.getByTestId('org-thread-snooze')).toHaveAttribute('data-snoozed', 'true')
    // From his pick on: the menu opens first (its own room is not the stay's).
    await card.getByTestId('org-thread-snooze').click()
    await page.waitForTimeout(300)
    await watchPlace(page, pressed, next, 2_000)
    await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
    const row = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; snoozed?: { until: string } }> }).threads.find((t) => t.id === pressed)
    // Filed at the new time (2h, sooner than the old 5h).
    await expect.poll(async () => Date.parse((await row())?.snoozed?.until ?? '0') < Date.parse(until!) - 3600_000, { timeout: 10_000 }).toBe(true)
    await page.waitForTimeout(2_200)
    expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 2 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
    await still(page, `${width}-resnooze-1-stay`)
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(card, 'live again').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
    await expect.poll(async () => (await row())?.snoozed?.until ?? 'none', { timeout: 10_000 }).toBe(until)
    await expect(card.getByTestId('org-thread-snooze'), 'still snoozed, in the snoozed list').toHaveAttribute('data-snoozed', 'true')
    await still(page, `${width}-resnooze-2-back`)
  })

  for (const key of keysAt(width)) for (const shape of key ? ['last', 'another', 'deny-last'] as const : ['last'] as const) {
  const named = { last: key ? 'of the last thing on the card his greys the card whole, and his Clear all lets it go, never the clock' : 'of the last thing on the card his greys the card whole, and the stay end lets it go', another: 'with another approval waiting greys only that approval; his Follow up then greys the card', 'deny-last': 'greys that approval, then his Deny of the other, the last thing his, greys the card whole, both drawn, nothing moving (QA 2026-12-10: the box vanished, -160 px)' }[shape]
  test(`${width} px${key ? '' : ', no Clear all key'}: his Approve ${named} (the lead 2026-12-10 15:00Z)`, async ({ page }) => {
    const l = leads.get(`${width}-${seedOf('approval', key)}`)!
    const APPROVAL = `ap-0f${width}a00001`
    const OTHER = `ap-0f${width}a00002`
    const approval = (id: string) => ({
      id, what: id === APPROVAL ? `Order the grafting wax ${STAMP}` : `Order the tree ties ${STAMP}`, digest: `dg-${id.slice(3)}`, mode: 'tap', status: 'pending',
      requester: { host: '__local__', taskId: l.below, taskTitle: `Orchard work ${STAMP}` }, context: { why: 'The pear tree is grafted on Friday.' },
      createdAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    })
    // The invented approvals as a server lists them, each until he answers it; his answer counted and answered as a server files it.
    const listed = shape === 'last' ? [APPROVAL] : [APPROVAL, OTHER]
    const answered = new Set<string>()
    let answers = 0
    await page.route('**/api/v1/approvals**', async (route: Route) => {
      const req = route.request()
      if (req.method() === 'GET') return route.fulfill({ json: { approvals: listed.filter((id) => !answered.has(id)).map(approval), askMe: true } })
      const id = listed.find((x) => req.url().includes(`/${x}/`))
      if (req.method() === 'POST' && id) {
        answers++
        const decision = (req.postDataJSON() as { decision: 'approve' | 'deny' }).decision
        answered.add(id)
        return route.fulfill({ json: { approval: { ...approval(id), status: decision === 'approve' ? 'approved' : 'denied', answer: { decision, at: new Date().toISOString(), mode: 'tap', device: { name: 'Chromium', kind: 'web' } } } } })
      }
      return route.continue()
    })
    const { ids: [, pressed, next] } = await open(page, width, 'approval', key ? [] : KEY_OFF, seedOf('approval', key))
    const card = await openCard(page, pressed)
    const first = card.locator(`[data-testid="thread-approval"][data-approval-id="${APPROVAL}"]`)
    await expect(first.getByTestId('approval-what')).toContainText('Order the grafting wax', { timeout: 15_000 })
    if (shape === 'another') await expect(card.locator(`[data-testid="thread-approval"][data-approval-id="${OTHER}"]`)).toBeVisible()
    await watchPlace(page, pressed, next, 4_000, first.getByTestId('approval-approve'))
    await first.getByTestId('approval-approve').click()
    await expect.poll(() => answers, { timeout: 10_000 }).toBe(1)
    if (shape === 'last') {
      // Nothing else on it waits on him: the card greys whole in place, saying Approved, as his Acknowledge does.
      await expect(card, 'the card greyed whole').toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await expect(card.getByTestId('thread-ack-stay-label').first()).toContainText('Approved')
      await still(page, `${width}-approval-last-1-approved`)
      await page.waitForTimeout(4_200)
      expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
      if (key) {
        // No clock ends it where he has the key: greyed past the stay's old end, till his Clear all.
        await endTimer(page)
        expect(await framesWithout(page, `${cardSel(pressed)}[data-ack-stay]`), 'greyed past the stay\'s old end (frames it was not)').toBe(0)
        await clearAll(card)
        await page.mouse.move(5, 5)
      } else {
        // The stay's end lets it go: no grey, no approval left on it.
        expect(await endTimer(page)).toBeGreaterThan(0)
      }
      await expect(page.locator(`${cardSel(pressed)}[data-ack-stay]`), key ? 'its grey ends at his Clear all' : 'its grey ends with the stay').toHaveCount(0, { timeout: 10_000 })
      await expect(page.locator(`${cardSel(pressed)} [data-testid="thread-approval"]`)).toHaveCount(0)
      await page.waitForTimeout(800)
      await still(page, `${width}-approval-last-2-after`)
      return
    }
    const held = card.locator('[data-testid="thread-approval"][data-approval-held][data-ack-stay-box]')
    await expect(held, 'that approval greyed').toBeVisible({ timeout: 2_000 })
    await expect(held.getByTestId('thread-ack-stay-label')).toContainText('Approved')
    await expect(card, 'the card still his').not.toHaveAttribute('data-ack-stay', '')
    if (shape === 'deny-last') {
      await page.waitForTimeout(4_200)
      const other = card.locator(`[data-testid="thread-approval"][data-approval-id="${OTHER}"]`)
      await watchPlace(page, pressed, next, 4_000, other.getByRole('button', { name: 'Deny', exact: true }))
      await other.getByRole('button', { name: 'Deny', exact: true }).click()
      await expect.poll(() => answers, { timeout: 10_000 }).toBe(2)
      await expect(card, 'the last thing his: the card greys whole').toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await page.waitForTimeout(4_200)
      expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
      await expect(card.locator('[data-testid="thread-approval"]'), 'both approvals drawn as he answered them').toHaveCount(2)
      await still(page, `${width}-approval-deny-last`)
      return
    }
    await page.waitForTimeout(4_200)
    expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
    await still(page, `${width}-approval-1-approved`)
    // His Follow up on the same card: the card greys whole in place.
    const field = card.getByTestId('org-thread-follow-input')
    await field.click()
    await field.pressSequentially('Is the grafting wax enough for both trees?')
    await watchPlace(page, pressed, next, 3_000, card.getByTestId('org-thread-follow-send'))
    await card.getByTestId('org-thread-follow-send').click()
    await expect(card, 'his Follow up greys it in place').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label').filter({ hasText: 'Replied' }).first()).toBeVisible()
    await page.waitForTimeout(3_200)
    expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 3 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0, view: 0 })
    expect(answers, 'the approval answered once').toBe(1)
    await still(page, `${width}-approval-2-followed`)
  })
  }

  // Main's rule (7897c4848f, the lead 2026-12-12): news on a card he pressed ends its grey and never
  // moves it; the card holds its group and place, drawn live, past the stay's timer, till his next input
  // elsewhere in the list. This case checked the rule before it (a greyed copy "Moved to" and the live card
  // in its new group) and now checks main's, every frame in the window as before.
  // Where he has the Clear all key his input elsewhere lets no held card go (2026-12-23): the held card
  // goes to its new group at his Clear all. Without the key his next input elsewhere moves it, as before.
  for (const key of keysAt(width)) test(`${width} px${key ? '' : ', no Clear all key'}: news on a card greyed by his Follow up ends its grey and holds its place, past the stay's timer, till ${key ? 'his Clear all' : 'his next input elsewhere'} moves it to its new group (main 7897c4848f; QA 2026-12-10: 17,797 px)`, async ({ page, request }) => {
    const { ids: [, pressed, next], lead } = await open(page, width, 'news', key ? [] : KEY_OFF, seedOf('news', key))
    const card = await openCard(page, pressed)
    const groupOf = () => card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? '')
    const from = await groupOf()
    const field = card.getByTestId('org-thread-follow-input')
    await field.click()
    await field.pressSequentially('Did the frost get the buds?')
    await still(page, `${width}-news-1-before`)
    // What he sees, every frame from his press to the stay's end, in the window: the news inserts the
    // card's new group above, out of sight, so the list's content moves while nothing he sees may.
    const send = card.getByTestId('org-thread-follow-send')
    await toSight(page, send, pressed, next)
    const h0 = (await card.boundingBox())!.height
    await watchWindow(page, pressed, next, '[data-testid="org-thread-history"]')
    await send.click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await page.waitForTimeout(1_500)
    await still(page, `${width}-news-2-pressed`)
    // The node answers on the thread (as its session does): news for him, carrying the earlier note it
    // wrote over, which he has not read (the card's unread dot, on its Earlier row: QA 2026-12-10, no dot for 6 s).
    const sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id as string
    const wrote = await request.patch(`/api/v1/tasks/${lead}/threads/${pressed}`, { data: { reply: `The frost spared the buds ${STAMP}.\n\n**Earlier on this card:** The pear cuts were sealed on Monday.`, state: 'answered' }, headers: { 'x-walnut-caller-sid': sid } })
    expect(wrote.ok(), await wrote.text()).toBe(true)
    const wroteAt = Date.now()
    await expect(card.getByTestId('org-thread-earlier-unread'), 'the unread dot lights with the news').toBeVisible({ timeout: 3_000 })
    const litIn = Date.now() - wroteAt
    await expect(card, 'the news ends its grey').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
    await expect(card).toContainText('The frost spared the buds')
    console.log(`news dot lit ${litIn} ms after the write`)
    // The news reads another group, but the card holds its place there, live, and leaves no copy.
    await expect(card.getByTestId('thread-ack-stay-label'), 'no stay word on the live card').toHaveCount(0)
    expect(await groupOf(), 'held in its group: news never moves a card he pressed').toBe(from)
    await expect(copyOf(page, pressed), 'no greyed copy: nothing left its place').toHaveCount(0)
    await page.waitForTimeout(6_200)
    await still(page, `${width}-news-3-arrived`)
    const w = await stopWindow(page)
    // The news drawn live into the held card is the one height change D1 allows (qa3j): the cards below
    // it go down by that growth and no more, and nothing he looks at moves (the cards above, the card's seen edge).
    const grew = Math.max(0, Math.round((await card.boundingBox())!.height - h0))
    console.log(`news ${width} px, in the window: ${JSON.stringify(w)}, the card grew ${grew} px`)
    expect(w.tracked, 'cards in sight besides the spot').toBeGreaterThan(0)
    expect(w.frames, 'frames read').toBeGreaterThan(100)
    expect({ cards: w.cards <= 1, down: w.down <= grew + 1, spot: w.spot <= 2, scroll: w.scroll <= grew + 1, gone: w.gone }, `the cards above and the spot in the window, and no card below going down by more than the news drawn into the card (${grew} px; every frame from the press: ${JSON.stringify(w)})`).toEqual({ cards: true, down: true, spot: true, scroll: true, gone: 0 })
    // Its card is in the list's view: never a view left empty with the card above it (390 px, r11 stills).
    expect(await card.evaluate((el) => {
      let box: HTMLElement = el.parentElement!
      while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
      const v = box.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return r.bottom > v.top + 1 && r.top < v.bottom - 1
    }), 'the held card in the list\'s view').toBe(true)
    // The stay's end: no timer holds a card that keeps only its place (its deadline is his input, not the
    // clock), so the clock moved past the stay lets nothing go and the card holds its place.
    await endTimer(page)
    await page.waitForTimeout(1_500)
    expect(await groupOf(), 'held past the timer').toBe(from)
    await expect(copyOf(page, pressed)).toHaveCount(0)
    await still(page, `${width}-news-4-stay-end`)
    // His next input elsewhere in the list (a wheel over another card in the list's view: the card below,
    // else one above; at 800 px the card below sits under the list's view, and a wheel at its place
    // landed in the chat under the panel, no input in the list at all): the card goes to its new group.
    // The wheel turns toward that card's side: Chromium reads a wheel's target once the list has scrolled
    // under the pointer, and a wheel down over a card 36 px above the held one was read in the held card.
    // At 390 px the held card, grown by the news, can fill the list's view (since 2026-12-20 its one field
    // stands after its boxes): the list is scrolled by script (no input of his) until the card below is in sight.
    await page.evaluate(([pressed, next, sel]) => {
      const held = document.querySelector<HTMLElement>(sel.replace('ID', pressed))!
      const below = document.querySelector<HTMLElement>(sel.replace('ID', next))
      let box: HTMLElement = held.parentElement!
      while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
      const v = box.getBoundingClientRect()
      const r = below?.getBoundingClientRect()
      if (r && r.top > v.bottom - 24) box.scrollTop += Math.ceil(r.top - v.bottom + 48)
    }, [pressed, next, cardSel('ID')] as const)
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const at = await page.evaluate(([pressed, next, sel]) => {
      const held = document.querySelector<HTMLElement>(sel.replace('ID', pressed))!
      let box: HTMLElement = held.parentElement!
      while (box !== document.body && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
      const v = box.getBoundingClientRect()
      const seen = (el: HTMLElement) => {
        const r = el.getBoundingClientRect()
        const top = Math.max(r.top, v.top), bottom = Math.min(r.bottom, v.bottom)
        return bottom - top > 4 && !held.contains(el) && !el.contains(held) ? { x: r.left + r.width / 2, y: top + Math.min((bottom - top) / 2, 20), up: r.top < held.getBoundingClientRect().top } : null
      }
      const others = [...document.querySelectorAll<HTMLElement>(sel.replace('[data-thread-id="ID"]', '[data-thread-id]'))].filter((el) => el.dataset.threadId !== pressed)
      const below = document.querySelector<HTMLElement>(sel.replace('ID', next))
      return (below && seen(below)) ?? others.map(seen).find((p) => p) ?? null
    }, [pressed, next, cardSel('ID')] as const)
    expect(at, 'another card in the list\'s view to wheel over').not.toBeNull()
    await page.mouse.move(at!.x, at!.y)
    await page.mouse.wheel(0, at!.up ? -40 : 40)
    if (key) {
      expect(await framesWithout(page, `[data-testid="org-thread-group"][data-group="${from}"] [data-testid="org-thread"][data-thread-id="${pressed}"]:not([data-copy])`), 'where he has the key his input elsewhere lets no held card go (frames it was not in its group)').toBe(0)
      // A card held for its place is live and draws no label, so it carries no Clear all key of its own
      // (useAckStay.tsx clearCount: greyedCount leaves it out). His Clear all on another card he greys in
      // the list lets every stay of the list go, this one too.
      await expect(page.getByTestId('org-rail').getByTestId('thread-ack-stay-clear'), 'no key while only a held card stays').toHaveCount(0)
      const other = await openCard(page, next)
      await snooze(page, other)
      await expect(other, 'the card below it greyed by his Snooze').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
      expect(await groupOf(), 'his press on another card lets no held card go').toBe(from)
      await clearAll(other)
      await page.mouse.move(5, 5)
    }
    await expect.poll(groupOf, { timeout: 10_000, message: key ? 'his Clear all lets it go: drawn in the group the news reads' : 'his input lets it go: drawn in the group the news reads' }).not.toBe(from)
    await expect(card).toContainText('The frost spared the buds')
    await page.waitForTimeout(800)
    await still(page, `${width}-news-5-let-go`)
  })

  // His Follow up from the card's one field (thread-card-field.tsx, 2026-12-20: one field per card, filed under
  // its newest box): main's rule (review C2, thread-box-input.spec.ts), by the task owner's decision
  // 2026-12-13 (round y), which takes back the 2026-12-10 hold of his words (+155 px): his words are a new box
  // at the card's end at once, the focus kept in the card's field; nothing above the box it filed under moves, that box
  // keeps its place and height, and the card may grow below it. `long`: words that wrap to three lines or
  // more in the field at every width, so the field is taller at his Send than when it is empty: the pressed
  // box keeps that height from his Send while its stay is drawn (2026-12-12: at 390 px two lines of words
  // shrank 20 px for four frames).
  // `keys`: the same with every message's keys at its foot (threads_keys_below), where a message he acknowledged is one line.
  // At 1440 only: in a narrower list that look pins no field (70482891cf), and the field he typed in holds its place instead of the card.
  for (const [how, more] of [['box-follow', ''], ['box-follow-long', ', words of three lines or more'], ...(width === 1440 ? [['box-follow-keys', ', its keys at the bottom'] as const] : [])] as const) test(`${width} px: his Follow up from the card's field greys the box it files under and stands under the field at once, the focus kept, nothing moving${more}`, async ({ page }) => {
    // Each its own card (`box-follow-long`): the short case's words stay on its card as a new box waiting for
    // an answer, so a second press there joined that question (2026-12-13, round z: red in the whole file only).
    const { ids: [, pressed, next] } = await open(page, width, how)
    const long = how === 'box-follow-long'
    const card = await openCard(page, pressed)
    const own = card.locator('.org-thread-follow.is-card-field')
    const field = own.getByTestId('org-thread-follow-input')
    await expect(field).toBeVisible({ timeout: 15_000 })
    // The box a send files under now (the newest), named on the field.
    const under = await own.getAttribute('data-files-under')
    expect(under, 'the card field files under a box').toBeTruthy()
    const filed = card.locator(`[data-testid="org-thread-entry"][data-entry="${under}"]`)
    await field.click()
    const words = long
      ? `Seal the plum cuts too, and the cherry cuts by the east wall, then wrap the young pear in the fleece before the frost comes on Thursday night ${STAMP}`
      : `Seal the plum cuts too ${STAMP}`
    await field.pressSequentially(words)
    if (long) {
      // Three lines or more as he typed them: the field's own height at the press, not a guess at the text.
      const lines = await field.evaluate((el) => { const ta = (el.matches('textarea') ? el : el.querySelector('textarea')) as HTMLTextAreaElement; const cs = getComputedStyle(ta); return (ta.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight) })
      expect(lines, 'the words wrap to three lines or more').toBeGreaterThanOrEqual(2.9)
    }
    await watchPlace(page, pressed, next, 4_000, own.getByTestId('org-thread-follow-send'))
    // The box his words file under, watched every frame with the card: its top in the window and its height.
    await filed.evaluate((box, ms) => {
      const r0 = box.getBoundingClientRect()
      const d = ((window as unknown as { __boxDrift: Record<string, number> }).__boxDrift = { top: 0, height: 0, gone: 0 })
      const end = performance.now() + ms
      const tick = () => {
        if (!box.isConnected) d.gone++
        else { const r = box.getBoundingClientRect(); d.top = Math.max(d.top, Math.round(Math.abs(r.top - r0.top))); d.height = Math.max(d.height, Math.round(Math.abs(r.height - r0.height))) }
        if (performance.now() < end) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, 4_000)
    const typed = await field.elementHandle()
    await own.getByTestId('org-thread-follow-send').click()
    await expect(filed.locator('[data-testid="thread-ack-stay-label"]').filter({ hasText: 'Replied' }).first(), 'the box it filed under says so').toBeVisible({ timeout: 5_000 })
    // His words at once in the line under the card's one field, their one place while the list holds his press
    // (351bc05e0c, sent-in-place.ts): no box of the card repeats them, the focus kept in the field, the same element.
    await expect(own.getByTestId('org-thread-sending'), 'his words under the field at once').toContainText(words, { timeout: 5_000 })
    await expect(field, 'the focus kept in the card\'s field').toBeFocused()
    expect(await field.evaluate((el, was) => el === was, typed), 'the same field, never drawn anew').toBe(true)
    expect(await timesIn(card, words), 'his words drawn once').toBe(1)
    await page.waitForTimeout(4_200)
    expect(await timesIn(card, words), 'his words drawn once, filed too').toBe(1)
    const drift = await driftOf(page)
    expect({ card: drift.card, gone: drift.gone, view: drift.view }, 'the card\'s top, in the list and in the window (px, every frame for 4 s)').toEqual({ card: 0, gone: 0, view: 0 })
    expect(drift.next, 'the card below moves only by the card\'s growth').toBeLessThanOrEqual(drift.height)
    expect(await page.evaluate(() => (window as unknown as { __boxDrift: Record<string, number> }).__boxDrift), 'the box he pressed in: its top and height (px, every frame for 4 s)').toEqual({ top: 0, height: 0, gone: 0 })
    await still(page, `${width}-${how}-1-stay`)
    expect(await endTimer(page)).toBeGreaterThan(0)
    await expect(page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${pressed}"]`).filter({ hasText: words }).first(), 'his words drawn once the stay ends').toBeVisible({ timeout: 10_000 })
    await still(page, `${width}-${how}-2-after`)
  })

  // His words from the card's one field, then more while that question of his still waits: each line stands under the
  // field, once, with no new box (b3099a93ac), and the focus stays in the card's field, so he goes on typing there (the task owner's decision
  // 2026-12-13, round zz; 2026-12-20, one field per card, filed under its newest box). By a click on Send and by Enter.
  test(`${width} px: his words from the card's field that join his question still waiting keep the focus in that field, by a click and by Enter`, async ({ page, request }) => {
    const { ids: [, pressed], lead } = await open(page, width, 'box-follow-join')
    const card = await openCard(page, pressed)
    const own = card.locator('.org-thread-follow.is-card-field')
    const field = own.getByTestId('org-thread-follow-input')
    // `answered`: the box it files under is an answer, which greys "Replied"; his own question still waiting is not greyed.
    const sendFrom = async (words: string, by: 'click' | 'enter', answered = false) => {
      const box = card.locator(`[data-testid="org-thread-entry"][data-entry="${await own.getAttribute('data-files-under')}"]`)
      await expect(field).toBeVisible({ timeout: 15_000 })
      await field.click()
      await field.pressSequentially(words)
      if (by === 'enter') await page.keyboard.press('Enter')
      else await own.getByTestId('org-thread-follow-send').click()
      if (answered) await expect(box.locator('[data-testid="thread-ack-stay-label"]').filter({ hasText: 'Replied' }).first()).toBeVisible({ timeout: 5_000 })
    }
    const filed = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads/${pressed}`)).json()) as { thread: { messages: Array<{ text: string }> } }).thread.messages.map((m) => m.text)
    const boxes = await card.getByTestId('org-thread-entry').count()
    const lines: string[] = []
    for (const [words, by] of [[`Seal the pear cuts too ${STAMP}`, 'enter'], [`And the cherry cuts ${STAMP}`, 'click'], [`And the young plum ${STAMP}`, 'enter']] as const) {
      await sendFrom(words, by, !lines.length)
      lines.push(words)
      await expect(own.getByTestId('org-thread-sending'), `by ${by}: his words under the field at once`).toContainText(words, { timeout: 5_000 })
      await expect(field, `by ${by}: the focus kept in the card's field`).toBeFocused()
      // The server has them: each line still stands once, in its place, and no box repeats one.
      await expect.poll(filed, { timeout: 20_000 }).toContain(words)
      for (const line of lines) await expect.poll(() => timesIn(card, line), { message: `"${line}" is drawn once` }).toBe(1)
      await expect(card.getByTestId('org-thread-entry'), `by ${by}: no new box`).toHaveCount(boxes)
      await expect(field, `by ${by}: the focus there after the record`).toBeFocused()
    }
    await still(page, `${width}-box-follow-join`)
  })

  test(`${width} px: a Follow up that does not go leaves the card live with his words; sent again, it greys`, async ({ page }) => {
    const WORDS = `Did the hail bruise the pears ${STAMP}?`
    // His words' send refused by the server while `refusing` (the session:send RPC answered not ok), as a node that cannot take them refuses it.
    let refusing = true
    let refused = 0
    await page.routeWebSocket(/\/ws(\?|$)/, (ws: WebSocketRoute) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        const text = typeof message === 'string' ? message : message.toString('utf8')
        let frame: { type?: string; id?: string; method?: string } | null = null
        try { frame = JSON.parse(text) } catch { /* not JSON */ }
        if (refusing && frame?.type === 'req' && frame.method === 'session:send' && frame.id && text.includes(WORDS.slice(0, 24))) {
          refused++
          ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'The node refused the message.' }))
          return
        }
        server.send(message)
      })
    })
    const { ids: [, pressed] } = await open(page, width, 'follow-fail')
    const card = await openCard(page, pressed)
    const field = card.getByTestId('org-thread-follow-input')
    await field.click()
    await field.pressSequentially(WORDS)
    await card.getByTestId('org-thread-follow-send').click()
    await expect.poll(() => refused, { timeout: 10_000 }).toBe(1)
    await expect(card, 'not sent: live').not.toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(field, 'his words back in the box').toHaveValue(WORDS)
    expect(await card.getByTestId('reply-composer').first().evaluate((el) => (el as HTMLElement).style.minHeight), 'no height held').toBe('')
    await still(page, `${width}-follow-fail-1-refused`)
    refusing = false
    await card.getByTestId('org-thread-follow-send').click()
    await expect(card, 'sent: greyed in place').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await still(page, `${width}-follow-fail-2-sent`)
  })
}

/** The ids of the cards drawn in the group `group` of the side panel, in order (copies left out). */
const drawnIn = (page: Page, group: string) => page.locator(`[data-testid="org-rail"] [data-testid="org-thread-group"][data-group="${group}"] [data-testid="org-thread"]:not([data-copy])`).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.threadId!))

// Where he has the Clear all key his act from elsewhere is one more press on the same stay (main 4cbd1f5411):
// the card is greyed where it stands, his question filed, and his Clear all files it where the list now holds it.
test('800 px: his own question on a card in its stay keeps it greyed where it stands, and his Clear all files the card where the list now holds it (the lead 2026-12-10)', async ({ page, request }) => {
  const { ids: [, pressed, next], lead } = await open(page, 800, 'his-message')
  const card = await openCard(page, pressed)
  const from = await card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')!.dataset.group!)
  // "At once, never at the stay's end": the stay's own clock (300 s, stay-clock.ts armDeadline) and every
  // other timer of the page longer than 20 s wait ten minutes, so a card filed by the stay's end outlasts
  // this test and only his question can file it (tests/helpers/wall-clock-cures.ts stretchTimersOver).
  const unstretch = await stretchTimersOver(page, 20_000)
  await snooze(page, card)
  await expect(card, 'greyed in place').toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
  await page.waitForTimeout(1_500)
  await still(page, '800-his-message-1-stay')
  // His question on the card from the chat, as the chat files it: his act, not news (a card he acknowledged:
  // his free words are never filed onto a decision waiting on him, threads_one_matter).
  const asked = Date.now()
  await send(request, 'post', `/api/v1/tasks/${lead}/threads`, { text: 'And the cherry, is it pruned too?', thread: pressed })
  // The server filed his question on the card; the page has heard of it (its words are the card's newest), and the
  // card is greyed in the group it stood in, every frame: no move, no live card, till his Clear all.
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === pressed)?.messages.some((m) => m.text.includes('is it pruned too')) ?? false, { timeout: 15_000 }).toBe(true)
  expect(await framesWithout(page, `[data-testid="org-rail"] [data-testid="org-thread-group"][data-group="${from}"] [data-testid="org-thread"][data-thread-id="${pressed}"]:not([data-copy])[data-ack-stay]`, 2_000), 'greyed where it stood after his question (frames it was not)').toBe(0)
  await clearAll(card)
  // A card under his pointer keeps its section: the pointer leaves it.
  await page.mouse.move(5, 5)
  // Neither the task on the card nor the lead is at work on it yet, so it waits (core/org/thread-status5.ts nodeStands).
  const waiting = page.locator(`[data-testid="org-rail"] [data-testid="org-thread-group"][data-group="waiting"]`)
  await expect(waiting, 'the group of what waits holds it now').toHaveCount(1, { timeout: 10_000 })
  if ((await waiting.getAttribute('data-open')) !== 'true') await waiting.getByTestId('org-thread-group-head').click()
  await expect.poll(() => drawnIn(page, 'waiting'), { timeout: 10_000, message: 'filed with what waits' }).toContain(pressed)
  console.log(`his Clear all filed the card ${Date.now() - asked} ms after his question was sent`)
  await unstretch()
  expect(await drawnIn(page, from), 'gone from where it stood').not.toContain(pressed)
  await expect(card, 'its stay is over: live').not.toHaveAttribute('data-ack-stay', '')
  await expect(card.locator('[data-ack-stay-box]')).toHaveCount(0)
  await expect(page.locator(`[data-testid="org-rail"] [data-ack-stay]`), 'no card of the list still greyed').toHaveCount(0)
  expect(await page.locator(cardSel(next)).count(), 'the card below is still drawn').toBe(1)
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(500)
  await still(page, '800-his-message-2-filed')
})

test('800 px: news that is not his and re-sorts a card in its own group waits for his Clear all; nothing moves till then (QA 2026-12-10: 17,797 px)', async ({ page, request }) => {
  // Newest change first in a group (threads_feed_stable off): news on a card sorts it first there.
  const { ids: [first, pressed, last], lead } = await open(page, 800, 'resort', ['threads_feed_stable'])
  const card = await openCard(page, pressed)
  const group = await card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')!.dataset.group!)
  expect(await drawnIn(page, group), 'one group, newest change first').toEqual([first, pressed, last])
  await still(page, '800-resort-1-before')
  // His Acknowledge of the card's first box: that box greys, the card stays his (its other box).
  const box = card.locator('[data-testid="org-thread-entry"] [data-testid="org-thread-entry-ack"]').first()
  await box.scrollIntoViewIfNeeded()
  await box.click()
  await expect(card.locator('[data-ack-stay-box]'), 'that box greyed').toHaveCount(1, { timeout: 5_000 })
  await page.mouse.move(0, 0)
  await page.waitForTimeout(1_500)
  await watchPlace(page, pressed, last, 6_000)
  // The node writes on the card (its session's reply): its newest change, so the list now sorts it first.
  const sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id as string
  const wrote = await request.patch(`/api/v1/tasks/${lead}/threads/${pressed}`, { data: { reply: `The pear is staked against the wind ${STAMP}.`, state: 'answered' }, headers: { 'x-walnut-caller-sid': sid } })
  expect(wrote.ok(), await wrote.text()).toBe(true)
  await expect(card, 'the news is drawn on it').toContainText('staked against the wind', { timeout: 10_000 })
  await page.waitForTimeout(6_200)
  const d = await driftOf(page)
  expect({ card: d.card, gone: d.gone, view: d.view }, 'its top, in the list and in the window (px, every frame for 6 s)').toEqual({ card: 0, gone: 0, view: 0 })
  expect(await drawnIn(page, group), 'held where it stood for the stay').toEqual([first, pressed, last])
  await still(page, '800-resort-2-stay')
  // He has the Clear all key (threads_ack_clear, on with every experiment): no clock ends the stay. The page's
  // clock past its old end, the order holds, every frame.
  expect(await endTimer(page)).toBeGreaterThan(0)
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  expect(await drawnIn(page, group), 'held where it stood past the stay\'s old end').toEqual([first, pressed, last])
  // His Clear all ends the stay: the card takes the place the list holds for it, first.
  await clearAll(card)
  await page.mouse.move(5, 5)
  await expect.poll(() => drawnIn(page, group), { timeout: 10_000, message: 'first once his Clear all ends the stay' }).toEqual([pressed, first, last])
  await page.waitForTimeout(800)
  await still(page, '800-resort-3-after')
})

test('800 px: a change on the card during his Follow up\'s stay is drawn into the greyed card: its live title, never the look at his press (the 2026-12-11 03:10Z amendment, D1)', async ({ page, request }) => {
  const { ids: [, pressed], lead } = await open(page, 800, 'rename')
  const card = await openCard(page, pressed)
  const field = card.getByTestId('org-thread-follow-input')
  await field.click()
  await field.pressSequentially('Are the stakes in?')
  await card.getByTestId('org-thread-follow-send').click()
  const greyed = page.locator(`${cardSel(pressed)}[data-ack-stay]`)
  await expect(greyed, 'his Follow up greys it in place').toHaveCount(1, { timeout: 5_000 })
  await page.waitForTimeout(1_500)
  const top = () => greyed.evaluate((el) => el.getBoundingClientRect().top)
  const y0 = await top()
  const title = `The pear tree, staked ${STAMP}`
  await send(request, 'patch', `/api/v1/tasks/${lead}/threads/${pressed}`, { title })
  await expect(greyed.getByTestId('org-thread-title'), 'the live title, in the greyed card').toHaveText(title, { timeout: 10_000 })
  await expect(greyed, 'still greyed: a new title is no news for him').toHaveAttribute('data-ack-stay', '')
  await expect(greyed.getByTestId('thread-ack-stay-label')).toContainText('Replied')
  expect(Math.abs((await top()) - y0), 'the card he pressed stays where it stood (px)').toBeLessThanOrEqual(2)
  await still(page, '800-rename-live-title')
})
