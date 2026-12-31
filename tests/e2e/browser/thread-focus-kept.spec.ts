/**
 * The keyboard keeps its place on a Threads list: Enter on a key that greys its card (the card's ×,
 * Acknowledge, Acknowledge of several replies, a choice, Snooze, his reply's send) leaves the focus
 * inside that same card, and the list does not scroll, in List, Tree and Time, wide and phone. A second
 * Enter does what the control under the focus does, and never takes the view elsewhere.
 *
 * 2026-12-24, a tester on the live build: Enter on a card's × dropped the focus to the page and then to
 * the group's head; Enter twice on Acknowledge ended on a card off screen and took the view there
 * (2845 px at 1440 wide, 4592 px at 390).
 *
 * Also here, asked for by name (FOCUS_KEPT_WALKS=followup): his follow-up typed on a card he greyed
 * with Acknowledge is drawn on the card at once, in place.
 *
 * Invented garden threads of a lead, every write to the real test server. Never production. Each walk
 * writes what it measured to FOCUS_KEPT_OUT/<label>-<walk>.json (the tables of the change's notes).
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { cardSel, preparePage, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { THREAD_FLAGS as FLAGS, THREAD_OFF as OFF } from './threads-switches'
import { movesSeen, noteMove, watchMoves } from './thread-place-helpers'
import { openEndField } from './thread-end-field'
import { looksThrough } from './thread-light-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.FOCUS_KEPT_OUT ?? 'test-results/focus-kept'
const LABEL = process.env.FOCUS_KEPT_LABEL ?? 'run'
const VIEWS = (process.env.FOCUS_KEPT_VIEWS ?? 'list,tree,time').split(',').filter(Boolean)
const WIDTHS = (process.env.FOCUS_KEPT_WIDTHS ?? '1440,390').split(',').filter(Boolean).map(Number)
/** FOCUS_KEPT_MOVES=1: every scroll, move of the focus and change of height from the first Enter on, with the code that made it, goes to <label>-<walk>-moves.txt. */
const MOVES = process.env.FOCUS_KEPT_MOVES === '1'
/** Walks beside the keys' own, by name: `followup` (his follow-up on a greyed card is drawn at once; its fix is thread-sending.tsx). */
const EXTRA = (process.env.FOCUS_KEPT_WALKS ?? '').split(',').filter(Boolean)
const WALKS = [...VIEWS.flatMap((v) => WIDTHS.map((w) => `${v}@${w}`)), ...EXTRA.map((k) => `${k}@1440`)]

/**
 * Every key of a card that greys it, and how the walk presses it. A new greying key joins this list
 * (tests/web/greying-keys-focus-rule.test.ts names the model's side of the same class).
 */
const KEYS: ReadonlyArray<{ key: string; pool: string; sel: string; how?: 'menu' | 'type' }> = [
  { key: 'close (×)', pool: 'Single', sel: '[data-testid="org-thread-close"]' },
  { key: 'Acknowledge', pool: 'Single', sel: '[data-testid="org-thread-ack"], [data-testid="org-thread-ack-every"], [data-testid="org-thread-entry-ack"]' },
  { key: 'Acknowledge N replies', pool: 'Double', sel: '[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack-every"], [data-testid="org-thread-ack"]' },
  { key: 'a choice', pool: 'Decide', sel: '[data-testid="org-answer-option"]' },
  { key: 'Snooze', pool: 'Single', sel: '[data-testid="org-thread-snooze"]', how: 'menu' },
  { key: 'reply send', pool: 'Single', sel: '[data-testid="org-thread-box-reply"] :is(.reply-open-plain, textarea), textarea[data-testid="org-thread-follow-input"], [data-testid="org-thread-follow-input"] textarea', how: 'type' },
]

const made: string[] = []
let restore: RestoreServerFlags | null = null
const walks = new Map<string, { project: string; lead: string; first: string; filler: string }>()

test.describe.configure({ mode: 'default' })
test.setTimeout(420_000)

const taskOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/tasks/${id}`)).json()) as { task?: { session_id?: string } }).task

test.beforeAll(async ({ request }) => {
  test.setTimeout(900_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  restore = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.mkdirSync(OUT, { recursive: true })
  let i = 0
  for (const walk of WALKS) {
    i++
    const project = `Allotment ${walk} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Allotment work ${i} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const id = (kind: string, n: number) => `th-${`0f${i.toString(16)}${kind}${n.toString(16)}`.padStart(12, '0')}`
    const msg = (tid: string, n: number, minAgo: number, q: string, a: string, read = false) => ({
      id: `tm-${tid.slice(3, 13)}${n}`.padEnd(15, '0'), at: at(minAgo + 30), text: q, via: 'chat', readsNothing: true,
      delivery: { state: 'delivered', at: at(minAgo + 30), via: lead, seen: at(minAgo + 29) }, ...(read ? { readAt: at(1) } : {}),
      answer: { text: a, at: at(minAgo), part: true },
    })
    const BEDS = ['leek', 'onion', 'carrot', 'beet', 'kale', 'chard', 'bean', 'pea']
    const single = (n: number) => { const tid = id('a', n); return { id: tid, title: `Single ${BEDS[n]} bed ${STAMP}`, titled: true, state: 'answered', createdAt: at(300 + n), updatedAt: at(10 + n), messages: [msg(tid, 1, 10 + n, `How is the ${BEDS[n]} bed?`, `The ${BEDS[n]} bed is weeded and mulched; nothing else is needed there this week.`)] } }
    const double = (n: number) => { const tid = id('b', n); return { id: tid, title: `Double ${BEDS[n]} rows ${STAMP}`, titled: true, state: 'answered', createdAt: at(320 + n), updatedAt: at(30 + n), messages: [msg(tid, 1, 32 + n, `Are the ${BEDS[n]} rows sown?`, `Both ${BEDS[n]} rows are sown and watered in.`), msg(tid, 2, 30 + n, 'And netted?', 'Netted against the pigeons since Tuesday.')] } }
    const decide = (n: number) => ({
      id: id('d', n), title: `Decide ${BEDS[n]} order ${STAMP}`, titled: true, state: 'needs', createdAt: at(50 + n), updatedAt: at(40 + n), needsAt: at(40 + n),
      opener: { text: `Seed or sets for the ${BEDS[n]} bed?`, at: at(50 + n), by: `task:${lead}` }, reply: `Seed or sets for the ${BEDS[n]} bed?`, ask: `Seed or sets for the ${BEDS[n]} bed?`,
      user_kind: 'spending', user_kind_why: 'sets cost twice what seed does',
      options: [{ id: 'o-a', label: 'Seed', recommended: true }, { id: 'o-b', label: 'Sets' }], messages: [],
    })
    const filler = (n: number) => { const tid = id('f', n); return { id: tid, title: `Read ${BEDS[n]} notes ${STAMP}`, titled: true, state: 'answered', createdAt: at(500 + n), updatedAt: at(100 + n), messages: [msg(tid, 1, 100 + n, `Any notes on the ${BEDS[n]}?`, `The ${BEDS[n]} came through the frost. The cloches stay on one more week, then come off on a dull day so the leaves do not scorch.`, true)] } }
    const threads = [single(0), decide(0), double(0), single(1), single(2), decide(1), double(1), single(3), single(4), single(5), filler(0), filler(1), filler(2), filler(3), filler(4), filler(5)]
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
    walks.set(walk, { project, lead, first: threads[0]!.id, filler: id('f', 5) })
  }
  for (const w of walks.values()) {
    await expect.poll(async () => (await taskOf(request, w.lead))?.session_id ?? '', { timeout: 120_000 }).not.toBe('')
  }
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  await restore?.(request)
})

async function open(page: Page, walk: string): Promise<void> {
  const w = walks.get(walk)!
  const [view, width] = [walk.split('@')[0]!, Number(walk.split('@')[1])]
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, FLAGS, OFF)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${w.project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(cardSel(w.first))).toBeVisible({ timeout: 30_000 })
  await resting(page, rail)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  if (view === 'tree' || view === 'time') {
    await page.getByTestId(`org-threads-view-${view}`).first().click()
    await expect.poll(() => page.locator(CARDS).count(), { message: `the ${view} view drew its cards`, timeout: 30_000 }).toBeGreaterThan(0)
  }
  await resting(page, rail)
}

const CARDS = '[data-testid="org-thread"]:not([data-copy])'

/** What the page shows of the card `id` and of the focus now. */
function read(page: Page, id: string) {
  return page.evaluate(([id, CARDS]) => {
    const card = Array.from(document.querySelectorAll<HTMLElement>(`${CARDS}[data-thread-id="${id}"]`)).find((c) => c.offsetParent !== null) ?? null
    const a = document.activeElement as HTMLElement | null
    let scroll = Math.round(window.scrollY)
    for (let el = card?.parentElement ?? null; el; el = el.parentElement) scroll += Math.round(el.scrollTop)
    const r = a && a !== document.body ? a.getBoundingClientRect() : null
    const c = card?.getBoundingClientRect() ?? null
    const name = !a || a === document.body ? 'page (body)' : `${a.tagName.toLowerCase()}[${a.dataset.testid ?? a.className.toString().split(' ')[0] ?? ''}] "${(a.getAttribute('aria-label') ?? a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 28)}"`
    const other = a?.closest<HTMLElement>(CARDS!)
    return {
      drawn: !!card,
      scroll,
      cardTop: c ? Math.round(c.top) : null,
      cardHeight: c ? Math.round(c.height) : null,
      greyed: !!card?.hasAttribute('data-ack-stay'),
      // Folded to its line by his × (a list that keeps no fold greyed draws the card anew as one line).
      folded: !!card?.querySelector('[data-testid="org-thread-show"]'),
      greyedBoxes: card ? card.querySelectorAll('[data-ack-stay-box]').length : 0,
      // In a Request each message greys by its own mark, and the Request once nothing in it is left (75cc586678, 2026-12-25).
      greyedMessages: card ? card.querySelectorAll('[data-testid="org-request-response"][data-read]').length : 0,
      focus: name,
      inCard: !!card && !!a && card.contains(a),
      inOtherCard: !!other && other !== card ? (other.querySelector('[data-testid="org-thread-head"]')?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 30) : null,
      // In whole pixels, as every place here: the browser stops its own scroll to a key within a pixel (its end was at 900.125 of 900, 2026-12-25).
      focusInView: r ? Math.round(r.top) >= 0 && Math.round(r.bottom) <= window.innerHeight : null,
      focusAway: r && c ? Math.round(r.top - c.top) : null,
    }
  }, [id, CARDS] as const)
}
type Read = Awaited<ReturnType<typeof read>>
/**
 * His press greyed what it was for: the card, its box, or one message more than `before` it. His reply greys the message it
 * answers; his own words under it wait for an answer ("No reply yet"), so the Request they stand in and its card stay live.
 */
const greyedBy = (r: Read, before: Read): boolean => r.greyed || r.greyedBoxes > 0 || r.greyedMessages > before.greyedMessages

/** The page at rest: the same read four times, 150 ms apart. */
async function rested(page: Page, id: string, ready: (r: Read) => boolean = () => true): Promise<Read> {
  let last = ''
  let same = 0
  let seen: Read | null = null
  await expect.poll(async () => {
    seen = await read(page, id)
    const now = ready(seen) ? JSON.stringify(seen) : ''
    same = now && now === last ? same + 1 : 0
    last = now
    return same >= 3
  }, { message: 'the page came to rest', timeout: 15_000, intervals: [150] }).toBe(true).catch(() => {})
  return seen ?? read(page, id)
}

/** The first card of `pool` not pressed yet that draws the key `sel`, opened and centred, its key marked. */
async function pick(page: Page, pool: string, sel: string, used: string[]): Promise<string | null> {
  for (let tries = 0; tries < 4; tries++) {
    const id = await page.evaluate(([pool, CARDS, used]) => {
      const cards = Array.from(document.querySelectorAll<HTMLElement>(CARDS as string)).filter((c) => c.offsetParent !== null && !c.hasAttribute('data-ack-stay') && !c.querySelector('[data-ack-stay-box]'))
      const card = cards.find((c) => !(used as string[]).includes(c.dataset.threadId ?? '') && (c.textContent ?? '').includes(`${pool} `))
      card?.scrollIntoView({ block: 'center' })
      return card?.dataset.threadId ?? null
    }, [pool, CARDS, used] as const)
    if (!id) return null
    used.push(id)
    const card = page.locator(`${CARDS}[data-thread-id="${id}"]`).first()
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').first().click().catch(() => {})
    // He reads it before he presses: a key for several reads only what was on his screen.
    await looksThrough(card)
    const marked = await expect.poll(() => card.evaluate((c, [sel, CARDS]) => {
      document.querySelectorAll('[data-fk-key]').forEach((k) => k.removeAttribute('data-fk-key'))
      const key = Array.from(c.querySelectorAll<HTMLElement>(sel!)).find((k) => k.closest(CARDS!) === c && k.offsetParent !== null && !(k as HTMLButtonElement).disabled)
      if (!key) return false
      key.setAttribute('data-fk-key', '')
      c.scrollIntoView({ block: 'center' })
      return true
    }, [sel, CARDS] as const), { timeout: 4_000 }).toBe(true).then(() => true, () => false)
    if (marked) return id
  }
  return null
}

const inventory = (page: Page) => page.evaluate((CARDS) => Array.from(document.querySelectorAll<HTMLElement>(CARDS)).filter((c) => c.offsetParent !== null).map((c) => ({
  id: c.dataset.threadId, title: (c.querySelector('[data-testid="org-thread-head"]')?.textContent ?? c.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40), group: c.dataset.group,
  keys: Array.from(new Set(Array.from(c.querySelectorAll<HTMLElement>('button, textarea, [tabindex]')).filter((k) => k.closest('[data-testid="org-thread"]') === c).map((k) => k.dataset.testid ?? k.tagName.toLowerCase()))),
})), CARDS)

for (const walk of WALKS.filter((w) => !EXTRA.some((k) => w.startsWith(`${k}@`)))) {
  test(`${walk}: Enter on each key that greys a card keeps the focus in that card and the list still`, async ({ page }) => {
    await open(page, walk)
    const rows: Array<Record<string, unknown>> = []
    const used: string[] = []
    const save = async () => fs.writeFileSync(`${OUT}/${LABEL}-${walk}.json`, JSON.stringify({ walk, rows, cards: await inventory(page) }, null, 1))
    await save()
    for (const k of KEYS) {
      const id = await pick(page, k.pool, k.sel, used)
      if (!id) { rows.push({ key: k.key, found: false }); expect.soft(id, `${walk}: a card draws ${k.key}`).not.toBeNull(); continue }
      // The key takes the focus as a Tab to it would (it comes into view), then the page rests: what Enter moves is read from here.
      // A reply field at rest is a plain box, a composer once pressed.
      if (k.how === 'type') await (await openEndField(page.locator(`${CARDS}[data-thread-id="${id}"]`).first())).focus()
      else await page.locator('[data-fk-key]').first().focus()
      if (k.how === 'type') await page.keyboard.type('More on this, please')
      const before = await rested(page, id)
      if (MOVES) { if (!rows.length) await watchMoves(page); await noteMove(page, `${k.key}: Enter, the card at ${before.cardTop}, scroll ${before.scroll}`) }
      await page.keyboard.press('Enter')
      if (k.how === 'menu') {
        const menu = page.getByTestId('org-thread-snooze-menu')
        await expect(menu).toBeVisible({ timeout: 5_000 })
        await menu.locator('button:not([disabled])').first().focus()
        await page.keyboard.press('Enter')
        await expect(menu).toHaveCount(0, { timeout: 5_000 })
      }
      const one = await rested(page, id, (r) => greyedBy(r, before) || r.folded)
      await page.keyboard.press('Enter')
      if (MOVES) await noteMove(page, `${k.key}: the second Enter, the card at ${one.cardTop}, scroll ${one.scroll}, focus on ${one.focus}`)
      const two = await rested(page, id)
      if (MOVES) fs.writeFileSync(`${OUT}/${LABEL}-${walk}-moves.txt`, await movesSeen(page))
      rows.push({ key: k.key, found: true, id, before, one, two, moved1: one.scroll - before.scroll, moved2: two.scroll - one.scroll })
      await save()
      // A list that keeps no fold greyed (useAckStay `folds` off) folds the card to its line at his ×: that
      // line is shorter than the card, so what is below it comes up; only the focus is this spec's there.
      const folds = one.folded && !one.greyed
      // His × in the Tree puts the card back to its row; what it draws there is the tree's own. Only its focus is held here.
      if (!k.key.startsWith('close')) expect.soft(greyedBy(one, before), `${walk} ${k.key}: the card, its box or the message he answered greyed in place`).toBe(true)
      expect.soft(one.inCard, `${walk} ${k.key}: after Enter the focus is in the same card (it is on ${one.focus}${one.inOtherCard ? ` of "${one.inOtherCard}"` : ''})`).toBe(true)
      expect.soft(one.focusInView, `${walk} ${k.key}: the focus is on something he sees`).toBe(true)
      if (k.how === 'type') {
        // His sentence is drawn over the field he types on in: the field holds its place and the list goes up by what the card grew (0dd3481def, 2026-12-26).
        const field = (r: Read) => (r.cardTop ?? 0) + (r.focusAway ?? 0)
        expect.soft(Math.abs(field(one) - field(before)), `${walk} ${k.key}: the field he types on in stayed where it was`).toBeLessThanOrEqual(1)
        expect.soft(Math.abs(one.scroll - before.scroll - ((one.cardHeight ?? 0) - (before.cardHeight ?? 0))), `${walk} ${k.key}: the list went up by his sentence and no more`).toBeLessThanOrEqual(1)
      } else if (!folds) {
        expect.soft(Math.abs(one.scroll - before.scroll), `${walk} ${k.key}: the list did not scroll at Enter`).toBeLessThanOrEqual(1)
        expect.soft(Math.abs((one.cardTop ?? 0) - (before.cardTop ?? 0)), `${walk} ${k.key}: the card stayed where it was`).toBeLessThanOrEqual(1)
      }
      expect.soft(two.inCard, `${walk} ${k.key}: after a second Enter the focus is still in the same card (it is on ${two.focus}${two.inOtherCard ? ` of "${two.inOtherCard}"` : ''})`).toBe(true)
      expect.soft(Math.abs(two.scroll - one.scroll), `${walk} ${k.key}: the list did not scroll at a second Enter`).toBeLessThanOrEqual(folds ? 600 : 1)
      // The page between two keys: the focus off the card, so the next key starts clean.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    }
    await save()
    await page.screenshot({ path: `${OUT}/${LABEL}-${walk}.png` })
  })
}

for (const walk of WALKS.filter((w) => w.startsWith('followup@'))) {
  test(`${walk}: his follow-up on a card he greyed with Acknowledge is drawn on it at once, in place`, async ({ page, request }) => {
    await open(page, walk)
    const WORDS = 'does the mulch keep the slugs off'
    const used: string[] = []
    const id = await pick(page, 'Single', KEYS[1]!.sel, used)
    expect(id, 'a card draws Acknowledge').not.toBeNull()
    const card = page.locator(`${CARDS}[data-thread-id="${id}"]`).first()
    await page.locator('[data-fk-key]').first().click()
    await rested(page, id!, (r) => r.greyed)
    const place = () => page.evaluate(([id, CARDS, WORDS]) => {
      const all = Array.from(document.querySelectorAll<HTMLElement>(CARDS!)).filter((c) => c.offsetParent !== null)
      const card = all.find((c) => c.dataset.threadId === id)
      const r = card?.getBoundingClientRect()
      const holds = card ? Array.from(card.querySelectorAll<HTMLElement>('*')).filter((e) => (e.innerText ?? '').includes(WORDS!) && !Array.from(e.children).some((c) => ((c as HTMLElement).innerText ?? '').includes(WORDS!))) : []
      return {
        greyed: !!card?.hasAttribute('data-ack-stay'),
      // Folded to its line by his × (a list that keeps no fold greyed draws the card anew as one line).
      folded: !!card?.querySelector('[data-testid="org-thread-show"]'), top: r ? Math.round(r.top) : null, height: r ? Math.round(r.height) : null,
        below: all.filter((c) => card && (card.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) && !card.contains(c)).slice(0, 4).map((c) => Math.round(c.getBoundingClientRect().top)),
        words: holds.length, wordsAt: holds.map((e) => `${e.dataset.testid ?? e.className}`), wordsHeight: holds[0] ? Math.round(holds[0].getBoundingClientRect().height) : 0,
        field: (card?.querySelector<HTMLTextAreaElement>('textarea')?.value ?? ''),
        label: (card?.querySelector<HTMLElement>('[data-testid="thread-ack-stay-label"], [data-testid="thread-ack-stay-slot"]')?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
        mark: card?.querySelector<HTMLElement>('[data-testid="org-thread-sending-mark"]')?.innerText ?? null,
        anywhere: (document.body.innerText ?? '').split(WORDS!).length - 1,
      }
    }, [id, CARDS, WORDS] as const)
    const before = await place()
    const field = card.locator('textarea[data-testid="org-thread-follow-input"], [data-testid="org-thread-follow-input"] textarea').first()
    await field.click()
    await field.pressSequentially(WORDS)
    const typed = await place()
    const sentAt = Date.now()
    await field.press('Enter')
    const shown = await expect.poll(async () => (await place()).words, { message: 'his words are drawn on the card', timeout: 10_000, intervals: [100] }).toBeGreaterThan(0).then(() => Date.now() - sentAt, () => null)
    // The server holds his words, and the list is read again (a write on another card of it): the greyed
    // card is drawn from its newer row, which is when his words went (the line ended at the card's first update).
    const w = walks.get(walk)!
    const stored = await expect.poll(async () => {
      const list = ((await (await request.get(`/api/v1/tasks/${w.lead}/threads`)).json()) as { threads?: Array<{ id: string; messages?: Array<{ text?: string }> }> }).threads ?? []
      return !!list.find((t) => t.id === id)?.messages?.some((m) => (m.text ?? '').includes(WORDS))
    }, { message: 'the server holds his words', timeout: 30_000 }).toBe(true).then(() => Date.now() - sentAt, () => null)
    await expect.poll(async () => (await place()).mark, { message: 'the send was taken', timeout: 15_000 }).toBe('Sent').catch(() => {})
    await send(request, 'patch', `/api/v1/tasks/${w.lead}/threads/${w.filler}`, { close: 'acked' }).catch(() => {})
    await expect(page.locator(`${CARDS}[data-thread-id="${w.filler}"]`)).toHaveCount(0, { timeout: 15_000 }).catch(() => {})
    // His words stay drawn: 30 reads in a row, 150 ms apart, find them; one read without them is the fault.
    let held = 0
    let lostAfterMs: number | null = null
    await expect.poll(async () => {
      if ((await place()).words > 0) held++; else lostAfterMs ??= Date.now() - sentAt
      return held >= 30 || lostAfterMs !== null
    }, { timeout: 30_000, intervals: [150] }).toBe(true)
    await rested(page, id!)
    const after = await place()
    const out: Record<string, unknown> = { walk, id, before, typed, shownAfterMs: shown, storedAfterMs: stored, lostAfterMs, after, moved: after.below.map((t, n) => t - (typed.below[n] ?? t)), grew: (after.height ?? 0) - (typed.height ?? 0) }
    fs.writeFileSync(`${OUT}/${LABEL}-${walk}.json`, JSON.stringify(out, null, 1))
    await page.screenshot({ path: `${OUT}/${LABEL}-${walk}-sent.png` })
    // What his Clear all does to them (the report: shown only then).
    const clear = page.getByTestId('thread-ack-stay-clear').first()
    if (await clear.count()) {
      await clear.click()
      await expect.poll(async () => (await place()).greyed, { timeout: 10_000 }).toBe(false).catch(() => {})
      out.afterClear = await place()
      fs.writeFileSync(`${OUT}/${LABEL}-${walk}.json`, JSON.stringify(out, null, 1))
      await page.screenshot({ path: `${OUT}/${LABEL}-${walk}-cleared.png` })
    }
    expect(shown, 'his words are on the card within 10 s of his send, before any Hide all').not.toBeNull()
    expect(stored, 'the server took his words').not.toBeNull()
    expect(lostAfterMs, 'his words stay on the card once the list read it again, till his Hide all').toBeNull()
    expect(after.greyed, 'the card stays greyed').toBe(true)
    expect(Math.abs((after.top ?? 0) - (typed.top ?? 0)), 'the card stays where it is').toBeLessThanOrEqual(1)
    // Nothing below moves more than his words' own height requires (their line and its gap).
    for (const d of out.moved as number[]) expect(Math.abs(d), 'a card below moved by at most his words\' height').toBeLessThanOrEqual(after.wordsHeight + 16)
  })
}
