/**
 * A card opened by id from a search hit stays in view, marked, while the pointer rests on the list.
 *
 * The walk: a task holding 25 tall threads (the one asked for some tens of thousands of px down),
 * Home's search with the Threads filter on, the second hit pressed with the real mouse, and the
 * pointer left where it is. At 800 wide the task opens as a layer whose Threads list comes up under
 * that pointer, on a card. The focus aligns the card asked for (thread-focus.ts); the reading hold
 * (useScrollAnchor) must take that jump as his own, never write the old place back nor glide the
 * list over the distance it jumped (2026-12-09, measured on the live build: the list went back to
 * its start, then slid down for about 49 s). The same at 1440 (the column: the pointer on the pane's
 * bar) and at 390 (the phone sheet, a tap: no pointer rests).
 *
 * Read every 100 ms: the card stays inside the list's view from the first read it is in view to the
 * last, no row of the list is drawn further from its place than a glide may go (GLIDE_MAX_PX), and
 * the focus mark is on the card a second after the card came to rest.
 *
 * Real: server, task, session, threads, page, search panel and opener. Stubbed: the thread lane of
 * the search answer (the shared fixture runs with its index off), with the real threads' ids.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { nodeSays } from './thread-reply-card-helpers'
import { GLIDE_MAX_PX } from '../../../web/src/components/org/close-motion'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WORD = `medlarjelly${STAMP}`
const OUT = process.env.FOCUSGLIDE_OUT ?? ''
const made: string[] = []
let release: RestoreServerFlags | undefined

test.setTimeout(300_000)

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { threads_search: true })
})
test.afterAll(async ({ request }) => {
  for (const id of made.splice(0)) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
  await release?.(request)
})

/** What he asked, in none of the answer's words: a summary that says his message back to him is refused (thread-summary-content.ts summaryRepeatsHim). */
const ASKED = 'Tell me where each vegetable should stand this summer, how often the watering can comes out, what covers the soil against drying, and how the heap in the corner is kept going. Say it so I can follow it on Saturday with the gloves already on, and leave nothing for me to look up.'
const PARA = 'The raised bed by the north fence gets the morning sun only, so the lettuce and the spinach stay there through the summer while the tomatoes move to the south wall. Water at dawn, mulch with straw after the first warm week, and turn the compost every second weekend.'

/** A task with Threads on and `n` answered threads, each reply long; the first one filed is the one asked for (drawn last). */
async function tallNode(request: APIRequestContext, n: number, tag: string): Promise<{ taskId: string; target: string; others: string[] }> {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const title = `Kitchen garden ${STAMP} ${tag}`
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: title, source: 'local' })
  made.push(task.id)
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ role?: string }> }).messages?.some((m) => m.role === 'assistant') ?? false, { timeout: 90_000 }).toBe(true)
  let target = ''
  const others: string[] = []
  for (let i = 0; i < n; i++) {
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${task.id}/threads`, { text: `Bed ${i}: ${ASKED}` })
    const reply = Array.from({ length: 18 }, (_, k) => `${k + 1}. ${PARA}`).join('\n\n') + (i === 0 ? ` ${WORD}` : '')
    await nodeSays(request, task.id, thread.id, { title: `Garden bed ${i}`, reply, state: 'answered' })
    if (i === 0) target = thread.id
    else others.push(thread.id)
  }
  return { taskId: task.id, target, others }
}

/** The thread lane answers three hits for WORD, the one asked for second. */
async function stubLane(page: Page, taskId: string, target: string, others: string[]): Promise<void> {
  await page.route((url) => url.pathname === '/api/search', async (route) => {
    const url = new URL(route.request().url())
    const types = url.searchParams.get('types') ?? ''
    if (!types.split(',').includes('thread')) return route.continue()
    const own = types === 'thread' ? [] : (((await (await route.fetch()).json()) as { results?: unknown[] }).results ?? [])
    const hit = (id: string, title: string, score: number) => ({
      type: 'thread', title, taskId, score, matchField: 'thread',
      snippet: `Turn the compost <mark>${WORD}</mark>.`,
      thread: { node: taskId, threadId: id, req: 1, messageId: 'tm-unknown', status: 'done', closed: false, done: true, at: new Date().toISOString() },
    })
    const results = (url.searchParams.get('q') ?? '').includes(WORD) ? [hit(others[0]!, 'Garden bed 3', 0.9), hit(target, 'Garden bed 0', 0.8), hit(others[1]!, 'Garden bed 5', 0.7)] : []
    await route.fulfill({ json: { results: [...own, ...results] } })
  })
}

/** One read: ms since the press, the card's top and bottom in the list's view (null: not drawn), the view's height, the furthest a row of the list is drawn from its place, the mark, and whether the pointer is on a card. */
type Read = { t: number; top: number | null; bottom: number | null; view: number; shift: number; marked: boolean; onCard: boolean }

/** Reads every 100 ms for `ms` after the press (the page's own clock). */
async function readFor(page: Page, target: string, pointer: { x: number; y: number } | null, ms: number): Promise<Read[]> {
  return page.evaluate(async ({ id, at, ms }) => {
    const out: Read[] = []
    const t0 = performance.now()
    const scrolls = (el: Element) => { const o = getComputedStyle(el).overflowY; return (o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight }
    while (performance.now() - t0 < ms) {
      const card = document.querySelector<HTMLElement>(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      let box: Element | null = card?.parentElement ?? null
      while (box && !scrolls(box)) box = box.parentElement
      const r = card?.getBoundingClientRect()
      const b = box?.getBoundingClientRect()
      let shift = 0
      for (const c of Array.from(box?.children ?? [])) {
        const y = parseFloat(getComputedStyle(c).translate.split(/\s+/)[1] ?? '0') || 0
        if (Math.abs(y) > Math.abs(shift)) shift = y
      }
      const under = at ? document.elementFromPoint(at.x, at.y) : null
      out.push({
        t: Math.round(performance.now() - t0),
        top: r && b && r.height > 0 ? Math.round(r.top - b.top) : null,
        bottom: r && b && r.height > 0 ? Math.round(r.bottom - b.top) : null,
        view: b ? Math.round(b.height) : 0,
        shift: Math.round(shift),
        marked: card?.dataset.focused === 'true',
        onCard: !!under?.closest('[data-testid="org-thread"]'),
      })
      await new Promise((r) => setTimeout(r, 100))
    }
    return out
  }, { id: target, at: pointer, ms })
}

/** The checks on the reads; `onList`: the pointer must rest on a card of the list once it is drawn (the measured walk). */
function judge(reads: Read[], label: string, onList: boolean): void {
  if (OUT) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(`${OUT}/reads-${label}.json`, JSON.stringify(reads, null, 0)) }
  const shown = (r: Read) => r.top !== null && r.bottom !== null && r.bottom > 0 && r.top < r.view
  const first = reads.findIndex(shown)
  expect(first, `${label}: the card came into view`).toBeGreaterThanOrEqual(0)
  if (onList) expect(reads.slice(first).some((r) => r.onCard), `${label}: the pointer rests on a card of the list`).toBe(true)
  const out = reads.slice(first).filter((r) => !shown(r))
  expect(out.map((r) => `${r.t}ms top=${r.top}`), `${label}: the card stays in view to the end`).toEqual([])
  const far = reads.filter((r) => Math.abs(r.shift) > GLIDE_MAX_PX + 0.5)
  expect(far.map((r) => `${r.t}ms ${r.shift}px`), `${label}: no glide past its cap`).toEqual([])
  // Came to rest: the first read from which its top stays within a pixel of the read before.
  let rest = first
  for (let i = first + 1; i < reads.length; i++) if (Math.abs((reads[i]!.top ?? 0) - (reads[i - 1]!.top ?? 0)) > 1) rest = i
  const restAt = reads[rest]!.t
  const later = reads.find((r) => r.t >= restAt + 1_000)
  expect(later, `${label}: a read a second after the card came to rest`).toBeTruthy()
  expect(later!.marked, `${label}: the focus mark is on the card a second after it came to rest (${restAt} ms)`).toBe(true)
}

for (const width of [800, 1440]) {
  test(`at ${width} wide, a search hit pressed with the mouse left resting: the card it opens stays in view, marked, and no glide runs past its cap`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 })
    const { taskId, target, others } = await tallNode(request, 25, `w${width}`)
    await isolateUiPrefs(page)
    // Every experiment on, as the measured walk had them (the feed's own hold among them).
    await pinPageFlags(page, ['every_experiment', 'threads_search'])
    await stubLane(page, taskId, target, others)
    await loadHome(page)
    await page.locator('.todo-search-input').fill(WORD)
    const toggle = page.getByTestId('fb-threads-toggle')
    await expect(toggle).toHaveText(/Threads \(\d+\)/, { timeout: 20_000 })
    await toggle.click()
    const row = page.locator(`[data-thread-hit="${target}"]`)
    await expect(row).toBeVisible()
    const hb = (await row.boundingBox())!
    await row.click()
    // At 800 the task opens as a layer beside the panel: the pointer goes on to where its Threads list
    // comes up and rests there, a hand's tremor of a pixel until the list's first cards are drawn, so
    // the hold knows the card under it (the measured walk: the list drawn under a resting pointer, on
    // a card). At 1440 it rests on the hit.
    const at = width === 800 ? { x: 400, y: 480 } : { x: Math.round(hb.x + hb.width / 2), y: Math.round(hb.y + hb.height / 2) }
    if (width === 800) {
      const cards = page.locator('[data-testid="org-thread"]')
      for (let i = 0; i < 200 && (await cards.count()) === 0; i++) await page.mouse.move(at.x + (i % 2), at.y)
      await page.mouse.move(at.x, at.y)
    }
    const reads = await readFor(page, target, at, 7_000)
    judge(reads, `w${width}`, width === 800)
    if (OUT && width === 800) await page.screenshot({ path: `${OUT}/focus-800.png` })
  })
}

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('at 390 wide, a thread hit tapped in the phone search: the card it opens stays in view, marked, and no glide runs past its cap', async ({ page, request }) => {
    const { taskId, target, others } = await tallNode(request, 25, 'w390')
    await isolateUiPrefs(page)
    await stubLane(page, taskId, target, others)
    await page.goto('/')
    await page.locator('.todo-search-input').tap({ timeout: 30_000 })
    const layer = page.getByTestId('phone-search-layer')
    await expect(layer).toBeVisible({ timeout: 10_000 })
    await page.locator('.phone-search-input').fill(WORD)
    const rows = layer.getByRole('region', { name: 'Threads' }).locator('.phone-search-row')
    await expect(rows).toHaveCount(3, { timeout: 20_000 })
    await rows.nth(1).tap()
    judge(await readFor(page, target, null, 7_000), 'w390', false)
  })
})
