/**
 * The live thread card is on screen while it is written, and nothing moves when the stored card takes
 * over (threads_card_stream; web/src/components/org/card-stream.ts). 2026-12-10, measured by QA with a
 * real session at 1440 x 900: the card got its words in the DOM in the same sample as the chat, but on
 * screen the reply grew below the visible part of the pane, the top card and Threads only; at the end
 * of the turn the card left the list for a sample, came back 900 px lower, and its height jumped.
 *
 * A mock session's task with Threads on. He asks once and its answer lands (the card holds an older
 * answer); two other threads come in; then he follows up on that card and the reply streams onto it.
 * One rAF loop, from the first delta to 2 s after the end, reads: the card present, its top, the
 * words' top, the card's height, the visible px of the live words (cut by every clipping parent and
 * the window), the words' text length and the card's index in its list. For each surface (the Threads
 * pane beside the chat, Threads only), in both layouts of a card (its follow-ups as boxes,
 * threads_card_boxes on, and its entries, off), a reply longer than the box and a short one:
 *   1. the card is in the DOM in every frame, the text length never drops;
 *   2. the card keeps its index in the list across the end;
 *   3. while written (2026-12-10 brief, rules 1 to 3): the card's top in its list and the words' top
 *      from the card's top never move, its head (title, latest line, state) is one, and the words are
 *      drawn once in every frame up to the stored card's first; at the hand-over (rule 4) the card's
 *      top stays and the words move only by what the head changed (a latest line the store wrote).
 * Not here yet (the change that keeps new words in sight while they are written): the words on screen
 * from the first delta and growing there (boxes in the pane: 19 px seen, never more), and the top card
 * above the chat (its card is not this thread's). The visible px are logged.
 * The switches the server acts on are held (holdServerFlags); the ones that only choose what the page
 * draws are pinned on its page (pinPageFlags). Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mainComposer } from './threads-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { helperWithThreads, threadsOnlyView } from './card-stream-helpers'
import { threadsOf } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SERVER_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
const PAGE_ON = ['top_thread', 'threads_modes']
/** Both layouts of a card: its follow-ups as boxes (threads_card_boxes on), and its entries (off). */
const LAYOUTS = ['boxes', 'entries'] as const
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
let releaseServer: RestoreServerFlags | null = null

test.describe.configure({ mode: 'default' })
test.setTimeout(150_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  releaseServer = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, SERVER_ON)
})

// Every case's frames on disk, passed or not (its name in the 'frames' annotation, set once its watch began).
test.afterEach(async ({ page }, info) => {
  const name = info.annotations.find((a) => a.type === 'frames')?.description
  if (name) await saveFrames(page, `${name}-${info.status}`)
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

/** A reply of `n` lines, its first naming `mark`, each a list row of plain garden words. */
function replyLines(mark: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => `- ${i === 0 ? mark : `Row ${i + 1}`} of the bed takes lettuce, spaced a hand apart, watered at dusk.`)
}

/**
 * The words the session says for one turn on the thread his message went to (`{thread}`), read by the
 * mock CLI from a file of the fixture's (its sayfile mode), so his message on the card stays one line.
 */
async function say(name: string, lines: readonly string[], latest: string, delayMs: number): Promise<string> {
  const file = `${(await discoverBrowserFixture(TEST_PORT)).fixtureRoot}/card-onscreen-${STAMP}-${name}.txt`
  fs.writeFileSync(file, ['<walnut-card open="{thread}"/>', ...lines, `<walnut-card thread="{thread}" state="answered" title="Lettuce bed ${STAMP}" latest="${latest}"/>`].join('\n'))
  said.push(file)
  return `chunk-delay:${delayMs} stream-partial-sayfile:${file}`
}
const said: string[] = []

interface Frame { boxes: string; inList: number | null; fromCard: number | null; count: number; head: string; headH: number | null; at: number; present: boolean; cardTop: number | null; wordsTop: number | null; height: number | null; visible: number; text: number; index: number; live: boolean }

/** From now on, every frame: the card of thread `id` under `root` and the words holding `mark` in it. */
async function watch(page: Page, root: string, id: string, mark: string): Promise<void> {
  await page.evaluate(([root, id, mark]) => {
    const w = window as unknown as { __frames: Frame[]; __stop?: boolean }
    w.__frames = []
    w.__stop = false
    const visibleOf = (el: Element): number => {
      const r = el.getBoundingClientRect()
      let top = Math.max(r.top, 0)
      let bottom = Math.min(r.bottom, window.innerHeight)
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (s.overflowY === 'visible' && s.overflow === 'visible') continue
        const b = p.getBoundingClientRect()
        top = Math.max(top, b.top)
        bottom = Math.min(bottom, b.bottom)
      }
      return Math.max(0, bottom - top)
    }
    const frame = () => {
      if (w.__stop) return
      const scope = document.querySelector(root!)
      const cards = scope ? Array.from(scope.querySelectorAll('[data-testid="org-thread"]:not([data-copy])')) : []
      const card = cards.find((c) => c.getAttribute('data-thread-id') === id) ?? null
      const words = card ? Array.from(card.querySelectorAll('[data-testid="org-thread-reply"]')).find((r) => (r.textContent ?? '').includes(mark!)) ?? null : null
      const cr = card?.getBoundingClientRect()
      // Every place on the surface that draws the words (the innermost element holding them).
      const holders = scope ? Array.from(scope.querySelectorAll('[data-testid="org-thread-reply"]')).filter((r) => (r.textContent ?? '').includes(mark!)) : []
      const count = holders.filter((r) => !holders.some((o) => o !== r && r.contains(o))).length
      const head = card ? ['org-thread-title', 'org-thread-latest'].map((x) => card.querySelector(`[data-testid="${x}"]`)?.textContent ?? '-').join('|') + `|${card.getAttribute('data-state')}` : ''
      const boxes = card ? Array.from(card.querySelectorAll('[data-testid="org-thread-entry"], [data-testid="org-thread-history"], [data-testid="org-thread-earlier-answers"]')).map((b) => `${b.getAttribute('data-entry') ?? b.getAttribute('data-testid')}@${Math.round(b.getBoundingClientRect().top - cr!.top)}+${Math.round(b.getBoundingClientRect().height)}`).join(' ') : ''
      w.__frames.push({
        boxes, count, head, headH: card ? Math.round(card.querySelector('[data-testid="org-thread-head"]')?.getBoundingClientRect().height ?? 0) : null,
        inList: cr && cards[0] ? Math.round(cr.top - cards[0].getBoundingClientRect().top) : null,
        fromCard: words && cr ? Math.round(words.getBoundingClientRect().top - cr.top) : null,
        at: performance.now(), present: !!card && card.getClientRects().length > 0,
        cardTop: cr ? Math.round(cr.top) : null, height: cr ? Math.round(cr.height) : null,
        wordsTop: words ? Math.round(words.getBoundingClientRect().top) : null,
        visible: words ? Math.round(visibleOf(words)) : 0, text: (words?.textContent ?? '').length,
        index: card ? cards.indexOf(card) : -1, live: !!words?.closest('[data-testid="org-thread-live"]'),
      })
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, [root, id, mark] as const)
}

/**
 * The brief's rules 1 to 3 over every frame from the first live words to the stored card's first
 * (the hand-over included): how far the card moved in its list and the words from the card's top,
 * how many distinct heads (title, latest line, state) the card showed while written, and the frames
 * that drew the words other than once.
 */
function rulesOf(frames: readonly Frame[]) {
  const first = frames.findIndex((f) => f.live && f.text > 0)
  const run = frames.slice(first)
  const lastLive = run.map((f) => f.live).lastIndexOf(true)
  const storedAt = run.findIndex((f, i) => i > lastLive && f.present && f.text > 0)
  // Rules 1 and 2 hold while written; the hand-over may change once what the store changed above the words (rule 4).
  const span = run.slice(0, lastLive + 1).filter((f) => f.present)
  const live = run[lastLive]
  const stored = storedAt < 0 ? null : run[storedAt]
  const spread = (xs: Array<number | null>) => { const v = xs.filter((x): x is number => x !== null); return v.length ? Math.max(...v) - Math.min(...v) : 0 }
  return {
    first, lastLive, storedAt,
    cardMoved: spread(span.map((f) => f.inList)), wordsMoved: spread(span.map((f) => f.fromCard)),
    heads: [...new Set(run.slice(0, lastLive + 1).filter((f) => f.present).map((f) => f.head))],
    notOnce: run.slice(0, storedAt < 0 ? lastLive + 1 : storedAt + 1).filter((f) => f.present && f.count !== 1).length, frames: span.length,
    // Rule 4: the words move at the hand-over by what the head changed (a latest line the store wrote), nothing else.
    handover: live && stored ? { cardMoved: (stored.inList ?? 0) - (live.inList ?? 0), wordsMoved: (stored.fromCard ?? 0) - (live.fromCard ?? 0), headGrew: (stored.headH ?? 0) - (live.headH ?? 0), height: (stored.height ?? 0) - (live.height ?? 0) } : null,
  }
}
function expectRules(r: ReturnType<typeof rulesOf>): void {
  expect.soft(r.cardMoved, 'rule 1: the card\'s top never moves in its list while written').toBe(0)
  expect.soft(r.wordsMoved, 'rule 1: the words\' top from the card\'s top never moves while written').toBe(0)
  expect.soft(r.handover?.cardMoved, 'rule 4: the card\'s top stays at the hand-over').toBe(0)
  expect.soft(r.handover?.wordsMoved, 'rule 4: the words move at the hand-over only by what the store changed above them (the head)').toBe(r.handover?.headGrew)
  expect.soft(r.heads, 'rule 2: nothing above the words changes while written').toHaveLength(1)
  expect.soft(r.notOnce, 'rule 3: the words are drawn exactly once in every frame').toBe(0)
}

const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)
const FRAMES = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/cardstream-onscreen`
/** The case's frames on disk (`name`), read whether it passed or not. */
async function saveFrames(page: Page, name: string): Promise<void> {
  const frames = await framesOf(page).catch(() => null)
  if (!frames) return
  fs.mkdirSync(FRAMES, { recursive: true })
  fs.writeFileSync(`${FRAMES}/${name.replace(/\W+/g, '-')}.json`, JSON.stringify(frames))
}
/** The live words came in some frame (the rAF loop sees every one, a locator's poll may fall between them). */
const liveCame = async (page: Page) => (await framesOf(page)).some((f) => f.live && f.text > 0)

type Surface = 'pane' | 'threads-only'
const ROOT: Record<Surface, string> = { pane: '[data-testid="session-threads-pane"]', 'threads-only': '[data-testid="threads-only-view"]' }

/** The surface's card of thread `id`, its Follow up field and send. */
async function followUp(list: Locator, id: string, text: string): Promise<void> {
  const own = list.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  const input = own.getByTestId('org-thread-follow-input')
  await input.fill(text)
  await own.getByTestId('org-thread-follow-send').click()
  await expect(input).toHaveValue('', { timeout: 20_000 })
}

for (const layout of LAYOUTS) for (const surface of ['pane', 'threads-only'] as const) {
  for (const lines of [60, 14]) {
    test(`${layout}, ${surface}, a reply of ${lines} lines: on screen while it is written, and nothing moves at its end`, async ({ page, request }) => {
      const pageErrors: string[] = []
      page.on('pageerror', (e) => pageErrors.push(e.message))
      await pinPageFlags(page, layout === 'boxes' ? [...PAGE_ON, 'threads_card_boxes'] : PAGE_ON, layout === 'boxes' ? [] : ['threads_card_boxes'])
      const { panel, pane, sessionId, taskId } = await helperWithThreads(page, made, `Lettuce helper ${STAMP} ${layout} ${surface} ${lines}`)
      const list = surface === 'threads-only' ? await threadsOnlyView(page, panel) : pane

      // He asks once; its answer lands on the card (the older answer the new reply follows).
      const OLD = `The lettuce bed ${STAMP} was dug last week.`
      await mainComposer(panel).fill(await say(`old-${layout}-${surface}-${lines}`, [OLD, ...replyLines('Dug row', 12).slice(1)], 'Bed dug', 5))
      await mainComposer(panel).press('Enter')
      const card = list.locator('[data-testid="org-thread"]:not([data-copy])').filter({ hasText: OLD })
      await expect(card).toHaveCount(1, { timeout: 60_000 })
      await expect(card.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
      const id = (await card.getAttribute('data-thread-id'))!
      // Two other threads come in.
      const others = threadsOf({ task: taskId, sid: sessionId })
      await others.answered(request, `fence ${layout} ${surface} ${lines}`)
      await others.answered(request, `shed ${layout} ${surface} ${lines}`)
      await expect(list.locator('[data-testid="org-thread"]:not([data-copy])')).toHaveCount(3, { timeout: 30_000 })

      // He follows up on that card; the reply streams onto it.
      const MARK = `Lettuce rows ${STAMP} ${lines}`
      await watch(page, ROOT[surface], id, MARK)
      test.info().annotations.push({ type: 'frames', description: `${layout}-${surface}-${lines}` })
      await followUp(list, id, await say(`new-${layout}-${surface}-${lines}`, replyLines(MARK, lines), 'Rows planted', 15))
      const scope = page.locator(ROOT[surface])
      await expect.poll(() => liveCame(page), { timeout: 60_000 }).toBe(true)
      await expect(scope.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 90_000 })
      await expect(scope.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)).toContainText(`Row ${lines}`, { timeout: 30_000 })
      // 2 s after the end, in frames: count them, never a clock.
      const ended = (await framesOf(page)).length
      await expect.poll(async () => (await framesOf(page)).length, { timeout: 30_000 }).toBeGreaterThan(ended + 120)
      await page.evaluate(() => { (window as unknown as { __stop: boolean }).__stop = true })
      const frames = await framesOf(page)

      const first = frames.findIndex((f) => f.live && f.text > 0)
      expect(first, 'the live words came').toBeGreaterThanOrEqual(0)
      const run = frames.slice(first)
      const lastLive = run.map((f) => f.live).lastIndexOf(true)
      const liveRun = run.slice(0, lastLive + 1)
      const after = run.slice(lastLive + 1)
      const endLive = liveRun[liveRun.length - 1]!
      const endStored = after.find((f) => f.present && f.text > 0) ?? null
      const summary = {
        frames: run.length, live: liveRun.length,
        absent: run.filter((f) => !f.present).length,
        maxVisibleLive: Math.max(...liveRun.map((f) => f.visible)), zeroVisibleLive: liveRun.filter((f) => f.visible === 0).length,
        end: { live: endLive, stored: endStored },
        textDrops: run.filter((f, i) => i > 0 && f.present && f.text < run[i - 1]!.text).length,
        indexes: [...new Set(run.map((f) => f.index))],
      }
      const rules = rulesOf(frames)
      console.log(`[onscreen] ${layout} ${surface} ${lines}: ${JSON.stringify(summary)} rules=${JSON.stringify(rules)}`)
      expectRules(rules)
      // 1. Drawn where it will stay.
      expect.soft(summary.absent, 'the card is in the DOM in every frame').toBe(0)
      expect.soft(endStored, 'the stored card took over').not.toBeNull()
      expect.soft(summary.textDrops, 'the text length never drops').toBe(0)
      // 2. The list does not re-order under him at the end.
      expect.soft(summary.indexes, 'the card keeps its place in the list').toHaveLength(1)
      expect(pageErrors).toEqual([])
    })
  }
}

/**
 * The end line decides what the card draws, and the live card reads it from that line (2026-12-10 live
 * slot review, M3 and M4: the kept rooms bet on an answer that ends answered with a fresh latest line).
 * The Threads pane, a reply of 14 lines, each end: the hand-over moves nothing.
 *
 * The live side never reads the end line (card-live-thread.ts, rule 2), so each end is a case of rules
 * 1 to 3 through the whole write, measured in Threads only: in the pane the card being written may
 * fold into "in progress" while he reads the list (the folding is not this change's).
 */
test.describe('the end line\'s own state and latest line', () => {
  /** The words of one turn with the end line's attributes given (`attrs`, after its thread). */
  async function sayLine(name: string, lines: readonly string[], attrs: string, delayMs: number): Promise<string> {
    const file = `${(await discoverBrowserFixture(TEST_PORT)).fixtureRoot}/card-onscreen-${STAMP}-${name}.txt`
    fs.writeFileSync(file, ['<walnut-card open="{thread}"/>', ...lines, `<walnut-card thread="{thread}" ${attrs}/>`].join('\n'))
    said.push(file)
    return `chunk-delay:${delayMs} stream-partial-sayfile:${file}`
  }
  const ENDS = {
    'ends working': 'state="working"',
    'the same latest line again': 'state="answered" latest="Bed dug"',
    'no latest line': 'state="answered"',
  } as const
  for (const layout of LAYOUTS) for (const [end, attrs] of Object.entries(ENDS)) {
    test(`${layout}, threads only, a reply that ${end}: nothing above the words moves while written, nor at its end`, async ({ page }) => {
      const pageErrors: string[] = []
      page.on('pageerror', (e) => pageErrors.push(e.message))
      await pinPageFlags(page, layout === 'boxes' ? [...PAGE_ON, 'threads_card_boxes'] : PAGE_ON, layout === 'boxes' ? [] : ['threads_card_boxes'])
      const { panel } = await helperWithThreads(page, made, `Lettuce end ${STAMP} ${layout} ${end}`)
      const pane = await threadsOnlyView(page, panel)
      // The mock reads the file named after the word: no space in it.
      const slug = `${layout}-${end.replace(/\W+/g, '-')}`
      const OLD = `The lettuce bed ${STAMP} ${layout} ${end} was dug last week.`
      await mainComposer(panel).fill(await say(`end-old-${slug}`, [OLD], 'Bed dug', 5))
      await mainComposer(panel).press('Enter')
      const card = pane.locator('[data-testid="org-thread"]:not([data-copy])').filter({ hasText: OLD })
      await expect(card).toHaveCount(1, { timeout: 60_000 })
      await expect(card.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
      const id = (await card.getAttribute('data-thread-id'))!
      // Words no other part of the page holds (the task's name starts "Lettuce end").
      const MARK = `Radish rows ${STAMP} ${slug}`
      await watch(page, ROOT['threads-only'], id, MARK)
      test.info().annotations.push({ type: 'frames', description: `end-${slug}` })
      await followUp(pane, id, await sayLine(`end-new-${slug}`, replyLines(MARK, 14), attrs, 15))
      await expect.poll(() => liveCame(page), { timeout: 60_000 }).toBe(true)
      await expect(pane.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 90_000 })
      const ended = (await framesOf(page)).length
      await expect.poll(async () => (await framesOf(page)).length, { timeout: 30_000 }).toBeGreaterThan(ended + 120)
      await page.evaluate(() => { (window as unknown as { __stop: boolean }).__stop = true })
      const frames = await framesOf(page)
      const run = frames.slice(frames.findIndex((f) => f.live && f.text > 0))
      const lastLive = run.map((f) => f.live).lastIndexOf(true)
      const endLive = run[lastLive]!
      const endStored = run.slice(lastLive + 1).find((f) => f.present && f.text > 0) ?? null
      const rules = rulesOf(frames)
      console.log(`[onscreen-end] ${layout} ${end}: ${JSON.stringify({ live: endLive, stored: endStored })} rules=${JSON.stringify(rules)}`)
      expectRules(rules)
      expect(endStored, 'the stored card took over').not.toBeNull()
      // Below the words the stored rows may differ from the live ones (a holding row's footer, its key): rule 4, once.
      expect(pageErrors).toEqual([])
    })
  }
})
