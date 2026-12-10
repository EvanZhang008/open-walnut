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
 *   2. the stream goes on to its end line and the turn ends: the card holds the whole words once (the
 *      stored answer took the live words' place), never doubled and never gone in any frame, and its
 *      top did not move (0 px) from the moment its words first showed to the stored card.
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
  await expect(live.getByTestId('org-thread-live-writing')).toHaveText('Writing')
  await expect(live).not.toContainText(SECOND)
  await expect(chat.locator('.session-panel-chat-col')).toContainText(FIRST)
  await expect(rail).not.toContainText('walnut-c')
  const card = rail.locator('[data-testid="org-thread"]').filter({ has: page.getByTestId('org-thread-live') })
  const id = (await card.getAttribute('data-thread-id'))!
  expect(id).toBeTruthy()
  fs.mkdirSync(SHOTS, { recursive: true })
  await rail.screenshot({ path: `${SHOTS}/1-half-written.png` })

  // From here every frame counts the words in the side bar (never twice, never gone) and reads the card's top.
  await page.evaluate(({ first, id }) => {
    const w = window as unknown as { __seen: number[]; __tops: number[] }
    w.__seen = []
    w.__tops = []
    const root = document.querySelector('[data-testid="org-rail"]')!
    const count = () => (root.textContent ?? '').split(first).length - 1
    const top = () => root.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)?.getBoundingClientRect().top ?? Number.NaN
    new MutationObserver(() => { w.__seen.push(count()); w.__tops.push(top()) }).observe(root, { childList: true, subtree: true, characterData: true })
    const frame = () => { w.__seen.push(count()); w.__tops.push(top()); requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
  }, { first: FIRST, id })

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
  const { seen, tops } = await page.evaluate(() => {
    const w = window as unknown as { __seen: number[]; __tops: number[] }
    return { seen: w.__seen, tops: w.__tops }
  })
  expect(seen.length).toBeGreaterThan(10)
  expect(Math.max(...seen), 'never doubled').toBe(1)
  expect(Math.min(...seen), 'never gone').toBe(1)
  const drawn = tops.filter((t) => Number.isFinite(t))
  expect(drawn.length, 'the card is drawn in every frame').toBe(tops.length)
  const moved = Math.max(...drawn.map((t) => Math.abs(t - drawn[0]!)))
  expect(moved, 'the card\'s top did not move from its live words to the stored card').toBe(0)
  await own.screenshot({ path: `${SHOTS}/2-stored-card.png` })
  expect(pageErrors).toEqual([])
})
