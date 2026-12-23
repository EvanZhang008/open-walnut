/**
 * A card that is open in his list when its answer starts being written stays open in place while the
 * words grow, and the stored answer takes their place with no move and no change of height
 * (threads_card_stream with threads_fold_by_state; web/src/components/org/thread-fold.tsx
 * useThreadFold, turn-groups.ts). 2026-12-11, measured on a deployed build with a real session, a sample every
 * 100 ms in a task's Threads pane: a thread its node opened (answered, its reply as the summary, no
 * message of his) stood open; he followed it up and its card folded to its one line ("Writing") for
 * 12.5 s with no words, then opened 1620 px taller at the turn's end, moving the card below each time.
 * The card answered from his own message stayed open but grew 21 px when the stored answer came.
 *
 * A mock session's task with Threads, grouped by state as production draws them. One rAF loop from his
 * send to well after the end reads the card (folded or open, its top, its height, the live words'
 * length) and the tops of the other cards. For both shapes (the node's own thread, and one answered from
 * his message), in both layouts of a card (its follow-ups as boxes, and its entries):
 *   1. the card is drawn in every frame (never left in a folded group) and is never the folded row;
 *   2. while it streams its top in the list never moves, a card below it never moves up and one
 *      above it never moves;
 *   3. the live words are drawn, and their length never drops;
 *   4. for his card answered once before, in boxes: at the swap its height changes by at most 1 px and
 *      its head's not at all (the head's room and the card's live height are kept past the turn until
 *      his next input in the list: thread-fold.tsx), for every way the end line leaves it (with a latest line, Working, no
 *      latest line, Waiting: ENDS); the other shapes' swap is logged (why each still moves is said at the check).
 * And a folded Working card whose session writes on it by itself, no message of his waiting there,
 * stays its one line and moves nothing below it (2026-12-22).
 * Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { helperWithThreads } from './card-stream-helpers'
import { call } from './thread-close-motion-helpers'
import { mainComposer } from './threads-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SERVER_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
/** The page as production draws a task's Threads: grouped by state, each quiet card one line. */
const PAGE_ON = ['threads_modes', 'threads_fold_by_state', 'threads_feed_stable']
const LAYOUTS = ['boxes', 'entries'] as const
const SHAPES = ['node-opened', 'his-message'] as const
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/card-stays-open`
const made: string[] = []
const said: string[] = []
let releaseServer: RestoreServerFlags | null = null

test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 900 } })

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  releaseServer = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, SERVER_ON)
})

// Every case's frames on disk, passed or not (its name in the 'frames' annotation, set once its watch began).
test.afterEach(async ({ page }, info) => {
  const name = info.annotations.find((a) => a.type === 'frames')?.description
  const frames = name ? await framesOf(page).catch(() => null) : null
  if (!frames) return
  fs.mkdirSync(STILLS, { recursive: true })
  fs.writeFileSync(`${STILLS}/${name}-${info.status}-frames.json`, JSON.stringify(frames))
})

test.afterAll(async ({ request }) => {
  for (const f of said) fs.rmSync(f, { force: true })
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

/**
 * How the turn's end line leaves the card: answered with a latest line (the usual), Working (a reply that
 * goes on), answered with no latest line, or Waiting (a word that starts folded: 2026-12-12 review, the
 * card folded at the swap). Each but the first is drawn for his card answered once before, in boxes.
 */
const ENDS = {
  'with latest': (latest: string) => `state="answered" title="Bean row ${STAMP}" latest="${latest}"`,
  'ends working': () => 'state="working"',
  'no latest line': () => 'state="answered"',
  'ends waiting': () => 'state="waiting"',
} as const
type End = keyof typeof ENDS

/** The words the session says for one turn on the thread his message went to (`{thread}`), read by the mock CLI from a file. */
async function say(name: string, lines: readonly string[], latest: string, delayMs: number, end: End = 'with latest'): Promise<string> {
  const file = `${(await discoverBrowserFixture(TEST_PORT)).fixtureRoot}/card-stays-${STAMP}-${name}.txt`
  fs.writeFileSync(file, ['<walnut-card open="{thread}"/>', ...lines, `<walnut-card thread="{thread}" ${ENDS[end](latest)}/>`].join('\n'))
  said.push(file)
  return `chunk-delay:${delayMs} stream-partial-sayfile:${file}`
}
const rowsOf = (mark: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `- ${i === 0 ? mark : `Row ${i + 1}`} of the bean bed takes a cane, tied loose, watered at dusk.`)

interface Frame { present: boolean; folded: boolean; top: number | null; height: number | null; headH: number | null; live: number; stored: number; others: Record<string, number>; order: string }

/** Every frame from now: card `id` under `root`, the words holding `mark` in it, and the tops of the other cards. */
async function watch(page: Page, root: string, id: string, mark: string): Promise<void> {
  await page.evaluate(([root, id, mark]) => {
    const w = window as unknown as { __frames: Frame[]; __stop?: boolean }
    w.__frames = []
    w.__stop = false
    const frame = () => {
      if (w.__stop) return
      const scope = document.querySelector(root!)
      const cards = scope ? Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')).filter((c) => c.getClientRects().length > 0) : []
      const at = cards.findIndex((c) => c.getAttribute('data-thread-id') === id)
      const card = at >= 0 ? cards[at]! : null
      const r = card?.getBoundingClientRect()
      // Tops in the list itself (its root moves with the pane's scroll): only a move in the list counts.
      const base = scope?.querySelector('[data-testid="org-threads"]')?.getBoundingClientRect().top ?? 0
      const live = card?.querySelector('[data-testid="org-thread-live"]')
      const stored = card ? Array.from(card.querySelectorAll('[data-testid="org-thread-reply"]')).find((x) => !x.closest('[data-testid="org-thread-live"]') && (x.textContent ?? '').includes(mark!)) : null
      w.__frames.push({
        present: !!card, folded: card?.getAttribute('data-user-folded') === 'true',
        top: r ? Math.round(r.top - base) : null, height: r ? Math.round(r.height) : null,
        headH: card ? Math.round(card.querySelector('[data-testid="org-thread-head"]')?.getBoundingClientRect().height ?? 0) : null,
        live: live && (live.textContent ?? '').includes(mark!) ? (live.textContent ?? '').length : 0,
        stored: (stored?.textContent ?? '').length,
        others: Object.fromEntries(cards.filter((c) => c !== card).map((c) => [c.getAttribute('data-thread-id') ?? '', Math.round(c.getBoundingClientRect().top - base)])),
        order: cards.map((c) => `${c.getAttribute('data-thread-id')}:${c.getAttribute('data-group')}`).join(' '),
      })
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, [root, id, mark] as const)
}
const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)

/** The card's Follow up field and send. */
async function followUp(list: Locator, id: string, text: string): Promise<void> {
  const own = list.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  const input = own.getByTestId('org-thread-follow-input')
  await input.fill(text)
  await own.getByTestId('org-thread-follow-send').click()
  await expect(input).toHaveValue('', { timeout: 20_000 })
}

async function still(locator: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await locator.screenshot({ path: `${STILLS}/${name}.png` }).catch(() => undefined)
}

/** Two of the page's frames: what a press or key let go of is drawn by then. */
const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

/**
 * His press on the held card's Follow up field, then a key in it: the field's box at the press's start
 * and when its click lands (read in the page, at each event), and the card's head and height before
 * and right after.
 */
async function pressHeld(page: Page, own: Locator): Promise<{ moved: number; seen: string[]; before: number[]; after: number[] }> {
  const input = own.getByTestId('org-thread-follow-input')
  const sizes = () => own.evaluate((c) => [Math.round(c.getBoundingClientRect().height), Math.round(c.querySelector('[data-testid="org-thread-head"]')?.getBoundingClientRect().height ?? -1)])
  // Read at the page's own pointerdown and click (capture), the field found again each time: the click
  // may land on an ancestor, and the field may be drawn anew on focus.
  await own.evaluate((c) => {
    const w = c.ownerDocument.defaultView as unknown as { __press: string[] }
    w.__press = []
    const top = (e: Event) => w.__press.push(`${e.type}:${c.querySelector('[data-testid="org-thread-follow-input"]')?.getBoundingClientRect().top ?? 'none'}`)
    c.ownerDocument.addEventListener('pointerdown', top, { capture: true, once: true })
    c.ownerDocument.addEventListener('click', top, { capture: true, once: true })
  })
  const before = await sizes()
  const box = (await input.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await twoFrames(page)
  await page.mouse.up()
  await twoFrames(page)
  await page.keyboard.press('KeyB')
  await twoFrames(page)
  const seen = await page.evaluate(() => (window as unknown as { __press: string[] }).__press)
  const top = (type: string) => Number(seen.find((x) => x.startsWith(`${type}:`))?.slice(type.length + 1))
  const moved = Math.round(Math.abs(top('click') - top('pointerdown')))
  return { moved: Number.isNaN(moved) ? -1 : moved, seen, before, after: await sizes() }
}

const ROOT = '[data-testid="session-threads-pane"]'

const CASES: Array<{ shape: typeof SHAPES[number]; layout: typeof LAYOUTS[number]; end: End }> = [
  ...SHAPES.flatMap((shape) => LAYOUTS.map((layout) => ({ shape, layout, end: 'with latest' as End }))),
  ...(Object.keys(ENDS) as End[]).filter((end) => end !== 'with latest').map((end) => ({ shape: 'his-message' as const, layout: 'boxes' as const, end })),
]

for (const { shape, layout, end } of CASES) {
  const named = end === 'with latest' ? `${shape}, ${layout}` : `${shape}, ${layout}, a reply that ${end}`
  const slug = `${shape}-${layout}${end === 'with latest' ? '' : `-${end.replace(/\W+/g, '-')}`}`
  test(`${named}: a card open when its answer is written stays open in place and its words grow`, async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    // The card's one Follow up field, never each box's own (threads_box_input off): a spec running beside
    // this one may hold production's switches on the shared server (task-threads-groups holds
    // every_experiment), and the page reads every switch not pinned here from the server.
    await pinPageFlags(page, layout === 'boxes' ? [...PAGE_ON, 'threads_card_boxes'] : PAGE_ON, layout === 'boxes' ? ['threads_box_input'] : ['threads_card_boxes', 'threads_box_input'])
    const { panel, pane, sessionId, taskId } = await helperWithThreads(page, made, `Bean helper ${STAMP} ${slug}`)
    const cards = pane.locator('[data-testid="org-thread"]:not([data-copy])')
    const url = `/api/v1/tasks/${taskId}/threads`
    let id: string
    if (shape === 'node-opened') {
      // Its node opens it answered, the reply its summary, with no message of his on it.
      const { thread } = await call<{ thread: { id: string } }>(request, 'post', `${url}/open`, { title: `The bean canes ${STAMP} ${layout}`, text: 'The bean canes went in along the north fence.', from: 'node', state: 'answered', reply: `The bean canes ${STAMP} stand in two rows, tied at the top, each a stride apart.` }, sessionId)
      id = thread.id
    } else {
      // He asks once in the chat; its answer lands on the card.
      const OLD = `The bean bed ${STAMP} ${slug} was dug last week.`
      await mainComposer(panel).fill(await say(`old-${slug}`, [OLD, ...rowsOf('Dug row', 8).slice(1)], 'Bed dug', 5))
      await mainComposer(panel).press('Enter')
      const card = cards.filter({ hasText: OLD })
      await expect(card).toHaveCount(1, { timeout: 60_000 })
      await expect(card.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
      id = (await card.getAttribute('data-thread-id'))!
    }
    // A second card the node opens, drawn after it in the same group.
    await call(request, 'post', `${url}/open`, { title: `The pea netting ${STAMP} ${layout}`, text: 'The pea netting is up.', from: 'node', state: 'answered', reply: 'The pea netting is up on both beds and pegged down at the ends.' }, sessionId)
    const own = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    await expect(own.getByTestId('org-thread-follow-input')).toBeVisible({ timeout: 30_000 })
    // A new card waits behind the feed's dot (threads_feed_stable): his click lands it.
    await expect(async () => {
      const dot = pane.getByTestId('thread-feed-dot').first()
      if (await dot.count()) await dot.click()
      await expect(cards).toHaveCount(2, { timeout: 3_000 })
    }).toPass({ timeout: 30_000 })

    const MARK = `Bean rows ${STAMP} ${slug}`
    await watch(page, ROOT, id, MARK)
    test.info().annotations.push({ type: 'frames', description: slug })
    await followUp(pane, id, await say(`new-${slug}`, rowsOf(MARK, 40), 'Canes tied', 20, end))
    // Its words on the card, live or stored (judged from the frames below, so a fold that hides them is measured, not timed out).
    await expect.poll(async () => (await framesOf(page)).some((f) => f.live > 0 || f.stored > 0), { timeout: 90_000 }).toBe(true)
    await still(own, `${slug}-1-written`)
    await expect(own).toContainText('Row 40', { timeout: 90_000 })
    await expect(pane.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 90_000 })
    // Well after the end, in frames: count them, never a clock.
    const ended = (await framesOf(page)).length
    await expect.poll(async () => (await framesOf(page)).length, { timeout: 30_000 }).toBeGreaterThan(ended + 120)
    await page.evaluate(() => { (window as unknown as { __stop: boolean }).__stop = true })
    await still(own, `${slug}-2-stored`)
    const frames = await framesOf(page)

    const present = frames.filter((f) => f.present)
    const firstLive = frames.findIndex((f) => f.live > 0)
    const lastLive = frames.map((f) => f.live > 0).lastIndexOf(true)
    const liveRun = frames.slice(firstLive, lastLive + 1)
    const storedAt = frames.findIndex((f, i) => i > lastLive && f.stored > 0)
    const spread = (xs: Array<number | null>) => { const v = xs.filter((x): x is number => x !== null); return v.length ? Math.max(...v) - Math.min(...v) : 0 }
    // While it streams (from the first live words): his send and its filing reshape the card before that.
    const streamed = frames.slice(Math.max(0, firstLive)).filter((f) => f.present)
    // The other cards: one below it never moves up, one above it never moves.
    const start = streamed[0]
    const othersMoved = start ? Object.entries(start.others).map(([oid, top0]) => {
      const tops = streamed.map((f) => f.others[oid]).filter((x): x is number => x !== undefined)
      return top0 > (start.top ?? 0) ? Math.max(0, ...tops.map((x) => top0 - x)) : spread(tops)
    }) : []
    const summary = {
      frames: frames.length, folded: frames.filter((f) => f.folded).length, absent: frames.length - present.length,
      topMoved: spread(streamed.map((f) => f.top)), firstLive, lastLive, storedAt,
      liveDrops: liveRun.filter((f, i) => i > 0 && f.live < liveRun[i - 1]!.live).length,
      othersMoved, others: start ? Object.keys(start.others).length : 0,
      swap: storedAt < 0 || lastLive < 0 ? null : { live: frames[lastLive]!.height, stored: frames[storedAt]!.height, liveHead: frames[lastLive]!.headH, storedHead: frames[storedAt]!.headH },
      orders: [...new Set(frames.map((f) => f.order))],
      heights: [...new Set(present.map((f) => f.height))].slice(0, 40),
    }
    console.log(`[stays-open] ${slug}: ${JSON.stringify(summary)}`)
    expect.soft(summary.absent, 'the card is drawn in every frame').toBe(0)
    expect.soft(summary.folded, 'the card is never the folded row').toBe(0)
    expect.soft(firstLive, 'the live words were drawn').toBeGreaterThanOrEqual(0)
    expect.soft(summary.liveDrops, 'the live words only grow').toBe(0)
    expect.soft(summary.topMoved, 'the card\'s top never moves').toBe(0)
    expect.soft(summary.others, 'another card is drawn beside it').toBeGreaterThan(0)
    expect.soft(Math.max(0, ...othersMoved), 'a card below never moves up, one above never moves').toBe(0)
    expect.soft(storedAt, 'the stored answer took the live words\' place').toBeGreaterThan(0)
    // The swap's height, for his card answered once before in boxes (production's layout): the 21 px
    // the stored answer's latest line added (card-live-words.tsx LiveLatestRoom). Logged, not yet held:
    // with entries the stored answered card trades its entry's own Acknowledge for the card's row
    // (+42 px, thread-card-actions.ts entryAcks: a state the live side cannot know before the end line);
    // on the node's own card the stored answer takes its summary's box off (-78 px), which the live rows
    // (card-live-thread.ts liveRowsThread) keep open.
    // Every ending in that layout: the head keeps its latest line's room past the turn when the stored
    // answer writes none (thread-fold.tsx useKeptRoom), so the head moves nothing either.
    if (summary.swap && layout === 'boxes' && shape === 'his-message') {
      expect.soft(Math.abs(summary.swap.stored! - summary.swap.live!), 'the swap keeps the card\'s height (within 1 px)').toBeLessThanOrEqual(1)
    }
    // Every shape: the head's latest line is drawn as it was when the turn began (thread-fold.tsx
    // latestHeld). The node's own card drew none: the stored answer's line waits for his next input,
    // so its head moves nothing at the swap either (2026-12-12 review F2: +21 px).
    if (summary.swap) expect.soft(summary.swap.storedHead, 'the swap keeps the head\'s height').toBe(summary.swap.liveHead)
    // His press and key in the held card after the swap move nothing of it (2026-12-12 review 2,
    // finding 1: the room let go at pointerdown, so his Follow up box moved 21 px before his click).
    if (end === 'ends working') {
      const press = await pressHeld(page, own)
      console.log(`[stays-open] ${slug} press: ${JSON.stringify(press)}`)
      expect.soft(press.moved, 'the pressed control\'s box at the press\'s start equals its box when the click lands').toBe(0)
      expect.soft(press.after, 'the card\'s head and height right after his press and key').toEqual(press.before)
    }
    expect(pageErrors).toEqual([])
  })
}

test('a folded Working card its session writes on by itself stays one line, and the card below it never moves', async ({ page, request }) => {
  await pinPageFlags(page, [...PAGE_ON, 'threads_card_boxes'], ['threads_box_input'])
  const { panel, pane, sessionId, taskId } = await helperWithThreads(page, made, `Bean helper ${STAMP} own news`)
  const opened = async (title: string) => (await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${taskId}/threads/open`, { title: `${title} ${STAMP}`, text: `${title} goes on.`, from: 'node', state: 'working' }, sessionId)).thread.id
  const ids = [await opened('Digging the bean bed'), await opened('Mending the pea net')]
  const working = pane.locator('[data-testid="org-thread-group"][data-group="working"]')
  await expect(working).toBeVisible({ timeout: 30_000 })
  if ((await working.getAttribute('data-open')) !== 'true') await working.getByTestId('org-thread-group-head').click()
  const drawn = working.locator('[data-testid="org-thread"]:not([data-copy])')
  await expect(drawn).toHaveCount(2, { timeout: 30_000 })
  // The upper of the two is the one written on.
  const [id, below] = await drawn.evaluateAll((cards) => cards.map((c) => c.getAttribute('data-thread-id')!))
  expect(ids).toContain(id)
  await expect(working.locator(`[data-thread-id="${id}"]`).first()).toHaveAttribute('data-user-folded', 'true')

  // His message goes to a card of its own; the session then writes on the other by itself.
  const MARK = `Dug rows ${STAMP}`
  const file = `${(await discoverBrowserFixture(TEST_PORT)).fixtureRoot}/card-stays-${STAMP}-own.txt`
  fs.writeFileSync(file, ['<walnut-card open="{thread}"/>', 'The shed is open.', '<walnut-card thread="{thread}" state="answered" latest="Shed open"/>', '', `<walnut-card open="${id}"/>`, ...rowsOf(MARK, 40), `<walnut-card thread="${id}" state="working" latest="Half the bed is dug"/>`].join('\n'))
  said.push(file)
  await watch(page, ROOT, id!, MARK)
  test.info().annotations.push({ type: 'frames', description: 'own-news' })
  await mainComposer(panel).fill(`chunk-delay:20 stream-partial-sayfile:${file}`)
  await mainComposer(panel).press('Enter')
  await expect(pane.getByTestId('org-thread-folded-writing').first(), 'its line says it is being written').toBeVisible({ timeout: 90_000 })
  await still(pane, 'own-news-1-writing')
  await expect(working.locator(`[data-thread-id="${id}"]`).first()).toContainText('Half the bed is dug', { timeout: 90_000 })
  await expect(pane.getByTestId('org-thread-folded-writing')).toHaveCount(0, { timeout: 90_000 })
  await page.evaluate(() => { (window as unknown as { __stop: boolean }).__stop = true })
  const frames = (await framesOf(page)).filter((f) => f.present)
  // From the card's own top: his message's card may come in above both.
  const gaps = [...new Set(frames.map((f) => f.others[below!]).map((top, i) => (top === undefined ? null : top - frames[i]!.top!)))]
  console.log(`[stays-open] own news: ${JSON.stringify({ frames: frames.length, open: frames.filter((f) => !f.folded).length, gaps })}`)
  expect(frames.filter((f) => !f.folded).length, 'never opened by itself').toBe(0)
  expect(gaps, 'the card below keeps its distance in every frame').toEqual([gaps[0]])
})
