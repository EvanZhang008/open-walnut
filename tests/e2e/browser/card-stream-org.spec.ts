/**
 * On the Org page, a node's Threads in the side bar show its reply as it is written, as the Threads
 * beside a chat do (experiment threads_card_stream; web/src/components/org/card-stream-provider.tsx,
 * OrgTaskRail.tsx). 2026-12-10, measured with a real session on the production build: a lead's session
 * streamed a 60-line reply for 21 s in its chat while its card in the side bar showed nothing, then the
 * whole reply 1.8 s after the chat had ended.
 *
 * A lead of its own project with a mock session. On the Org page, with the side bar on Threads beside
 * the node's chat, he asks in the chat; the reply opens its thread's words and the stream pauses half
 * way (the mock CLI's gate):
 *   1. the card in the side bar already shows the first half, marked as being written, and no part
 *      of a tag shows in the side bar;
 *   2. the stream goes on: the live entry itself shows the second half before the stored card takes
 *      over (the words grow as they are written, never only on the stored card);
 *   3. the turn ends: the card holds the whole words once (the stored answer took the live words'
 *      place), never doubled and never gone in any frame. The brief's rules (2026-12-10): while
 *      written, the card's top and the words' top from the card's top do not move (rule 1) and
 *      nothing above the words changes (rule 2: the head's title, latest line and state are one); the
 *      words show once in every frame (rule 3); at the hand-over (rule 4) the card's top stays and the
 *      words move by exactly what the head gained (the subject and latest line the end line gave, which
 *      the stored card brings; the live card does not guess them), nothing else. Before 2026-12-10 the
 *      live card drew his message as one "You asked" line and the stored card drew it as an entry
 *      above the answer: at the hand-over the words' top went 230 to 510.7 px and the height 296.5 to
 *      619.2 px. The live words are now the stored entry, built and drawn by its own code
 *      (card-live-thread.ts, card-live-words.tsx). The frames are saved to frames.json.
 *
 * The switches the server acts on are held in one holdServerFlags call (card-stream.spec.ts says why).
 * Invented garden data.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { gates as gateFiles, openHome, sayDirective as say } from './card-stream-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SERVER_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard rows ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/cardstream-org/shots`
const FIRST = `The pear row ${STAMP} wants pruning before the buds swell:`
const SECOND = 'cut back to an outward bud, and keep the centre open for light.'
const made: string[] = []
const lead = { id: '', sid: '' }
let releaseServer: RestoreServerFlags | null = null
const gates = gateFiles(STAMP)

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** The words the session says, as the mock CLI reads them: `{thread}` is the thread his message went to. */
function sayDirective(gate: string): string {
  return say([
    'Here is how the orchard stands.', '',
    '<walnut-card open="{thread}"/>',
    `${FIRST} [[gate]]${SECOND}`,
    '<walnut-card thread="{thread}" state="answered" title="Pear row pruning" latest="Prune to an outward bud"/>', '',
    'Ask me about the apple row next.',
  ], gate)
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  // A project with open work, and its lead (first contact makes one) with a mock session of its own.
  made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Mulch the pear row ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.id = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.id)
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Orchard lead ready.', taskId: lead.id })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${lead.id}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  lead.sid = (await (await request.get(`/api/tasks/${lead.id}`)).json()).task.session_id
})

test.afterAll(async ({ request }) => {
  gates.clear()
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

/** The lead's node on the Org page, its side bar open on Threads beside its chat. */
async function openLeadThreads(page: Page) {
  await isolateUiPrefs(page)
  await openHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  const toggle = detail.getByTestId('org-rail-toggle')
  if ((await toggle.getAttribute('aria-pressed')) === 'false') await toggle.click()
  const rail = detail.getByTestId('org-rail')
  await expect(rail).toHaveAttribute('data-placement', 'side')
  await expect(async () => {
    await rail.getByTestId('org-top-threads').click()
    await expect(rail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads', { timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${lead.sid}"]`)
  await expect(chat.getByText('Orchard lead ready.', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  return { detail, rail, chat, composer: chat.locator('.chat-input-textarea') }
}

test('a lead\'s card in the Org side bar shows its reply as it is written, and the stored card takes over in place', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  const { rail, chat, composer } = await openLeadThreads(page)
  const gate = await gates.make('org')

  // He asks in the node's chat; the reply opens its thread's words and the stream stops half way.
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await composer.fill(sayDirective(gate))
  await composer.press('Enter')
  const live = rail.getByTestId('org-thread-live')
  await expect(live).toContainText(FIRST, { timeout: 60_000 })
  await expect(live).toHaveAttribute('data-writing', '')
  // Its time line says Writing, in the live words' own row (the stored row: card-live-words.tsx).
  await expect(rail.locator('[data-testid="org-thread-entry"]:has([data-testid="org-thread-live"])').getByTestId('org-thread-live-writing')).toHaveText('Writing')
  await expect(live).not.toContainText(SECOND)
  await expect(chat.locator('.session-panel-chat-col')).toContainText(FIRST)
  await expect(rail).not.toContainText('walnut-c')
  const card = rail.locator('[data-testid="org-thread"]').filter({ has: page.getByTestId('org-thread-live') })
  const id = (await card.getAttribute('data-thread-id'))!
  expect(id).toBeTruthy()
  fs.mkdirSync(SHOTS, { recursive: true })
  await rail.screenshot({ path: `${SHOTS}/1-half-written.png` })

  // From here every frame reads the side bar: how many times the words show (never twice, never
  // gone), whether the live entry is there and holds the second half, the card's top and height, and
  // the top of the words themselves (the text that holds FIRST).
  await page.evaluate(({ first, second, id }) => {
    type Frame = { seen: number; live: boolean; liveSecond: boolean; top: number; height: number; words: number; head: string; headH: number }
    const w = window as unknown as { __frames: Frame[] }
    w.__frames = []
    const root = document.querySelector('[data-testid="org-rail"]')!
    const read = (): Frame => {
      const card = root.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      const live = card?.querySelector('[data-testid="org-thread-live"]') ?? null
      const box = card?.getBoundingClientRect()
      let words = Number.NaN
      if (card) {
        const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const at = n.textContent?.indexOf(first) ?? -1
          if (at < 0) continue
          const r = document.createRange()
          r.setStart(n, at); r.setEnd(n, at + first.length)
          words = r.getBoundingClientRect().top
          break
        }
      }
      return {
        seen: (root.textContent ?? '').split(first).length - 1,
        live: !!live, liveSecond: !!live?.textContent?.includes(second),
        top: box?.top ?? Number.NaN, height: box?.height ?? Number.NaN, words,
        head: card ? ['org-thread-title', 'org-thread-latest'].map((x) => card.querySelector(`[data-testid="${x}"]`)?.textContent ?? '-').join('|') + `|${card.getAttribute('data-state')}` : '',
        headH: card?.querySelector('[data-testid="org-thread-head"]')?.getBoundingClientRect().height ?? Number.NaN,
      }
    }
    new MutationObserver(() => { w.__frames.push(read()) }).observe(root, { childList: true, subtree: true, characterData: true })
    const frame = () => { w.__frames.push(read()); requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
  }, { first: FIRST, second: SECOND, id })

  // The stream goes on to its end line and the turn ends: the stored card takes the live words' place.
  gates.open(gate)
  const own = rail.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(own.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
  await expect(own).toContainText(SECOND, { timeout: 30_000 })
  const text = (await own.textContent()) ?? ''
  expect(text.split(FIRST).length - 1, 'the words are on the card once').toBe(1)
  expect(text).not.toContain('Here is how the orchard stands.')
  expect(text).not.toContain('Ask me about the apple row next.')
  expect(text).not.toContain('walnut-c')
  const frames = await page.evaluate(() => (window as unknown as { __frames: Array<{ seen: number; live: boolean; liveSecond: boolean; top: number; height: number; words: number; head: string; headH: number }> }).__frames)
  fs.writeFileSync(`${SHOTS}/frames.json`, JSON.stringify(frames))
  expect(frames.length).toBeGreaterThan(10)
  expect(Math.max(...frames.map((f) => f.seen)), 'never doubled').toBe(1)
  expect(Math.min(...frames.map((f) => f.seen)), 'never gone').toBe(1)
  // The words grew in the live entry: it held the second half in some frame before it went.
  const grew = frames.findIndex((f) => f.liveSecond)
  const handOver = frames.findIndex((f) => !f.live)
  expect(grew, 'the live entry showed the second half').toBeGreaterThanOrEqual(0)
  expect(handOver, 'the stored card took over').toBeGreaterThan(grew)
  expect(frames.every((f) => Number.isFinite(f.top) && Number.isFinite(f.words)), 'the card and its words are drawn in every frame').toBe(true)
  // Rules 1 and 2 while written: every live frame against the first.
  const written = frames.slice(0, handOver)
  const px = (x: number) => Math.round(x)
  const moved = (pick: (f: (typeof frames)[number]) => number) => Math.max(...written.map((f) => Math.abs(px(pick(f)) - px(pick(written[0]!)))))
  const liveEnd = frames[handOver - 1]!
  const stored = frames[handOver]!
  const rules = {
    cardMoved: moved((f) => f.top), wordsMoved: moved((f) => f.words - f.top), heads: [...new Set(written.map((f) => f.head))],
    handover: { cardMoved: px(stored.top) - px(liveEnd.top), wordsMoved: px(stored.words - stored.top) - px(liveEnd.words - liveEnd.top), headGrew: px(stored.headH) - px(liveEnd.headH), height: px(stored.height) - px(liveEnd.height), heads: [liveEnd.head, stored.head] },
  }
  console.log(`[cardstream-org] frames=${frames.length} written=${written.length} rules=${JSON.stringify(rules)}`)
  expect.soft(rules.cardMoved, 'rule 1: the card\'s top never moves while written').toBe(0)
  expect.soft(rules.wordsMoved, 'rule 1: the words\' top from the card\'s top never moves while written').toBe(0)
  expect.soft(rules.heads, 'rule 2: nothing above the words changes while written').toHaveLength(1)
  expect.soft(rules.handover.cardMoved, 'rule 4: the card\'s top stays at the hand-over').toBe(0)
  expect.soft(rules.handover.wordsMoved, 'rule 4: the words move at the hand-over only by what the head gained').toBe(rules.handover.headGrew)
  await own.screenshot({ path: `${SHOTS}/2-stored-card.png` })
  expect(pageErrors).toEqual([])
})
