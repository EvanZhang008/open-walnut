/**
 * A question that waits for him stays on the page while its task runs a turn that is no answer of his: a message from elsewhere
 * started it (src/core/asks-through-turn.ts). The turn is held open here, so nothing rests on a race: in every frame of it the
 * question, its options and its field are drawn, his half sentence and his cursor stay in the field, and his press counts. On the
 * Threads page and above the chat, at both widths. Real server, real keys, invented greenhouse words.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { gateFiles } from './gate-files'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...PROD, 'action_needed_everywhere', 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card']
const SIZES = [[1568, 995], [390, 844]] as const
const WHY = { user_kind: 'user_own', user_kind_why: 'It is his own greenhouse.' }
/** One question a task, each a matter of its own: the same one asked by two tasks is refused at the report's door. */
const ASKS: Record<string, string> = { '1568page': 'Which lamp hangs over the seed bench?', '390page': 'Which hose waters the ferns?', '1568chat': 'Which paint covers the old door?', '390chat': 'Which stone edges the pond?' }
const GATES = gateFiles(STAMP, 'stays-through')
const made: string[] = []
let release: RestoreServerFlags | undefined

test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((k) => [k, true])))
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id); GATES.clear() })

type Status = { state?: string; actions?: Array<{ kind: string; id: string }> }
const statusOf = async (request: APIRequestContext, task: string): Promise<Status> => ((await (await request.get(`/api/tasks/${task}`)).json()) as { task: { user_status?: Status } }).task.user_status ?? {}
const running = async (request: APIRequestContext, sid: string) => ((await (await request.get(`/api/sessions/${sid}`)).json()) as { session?: { process_status?: string } }).session?.process_status === 'running'

/** From here on each frame says whether `box` is drawn with both its options and its field; the answer: how many frames, and how many without. */
async function watch(page: Page, box: string): Promise<() => Promise<{ frames: number; without: number }>> {
  await page.evaluate((at) => {
    const w = window as unknown as { seen?: { frames: number; without: number; on: boolean } }, seen = w.seen = { frames: 0, without: 0, on: true }
    const look = () => {
      if (!seen.on) return
      const el = document.querySelector(at)
      seen.frames++
      if (!el || !el.getClientRects().length || el.querySelectorAll('[data-testid="org-answer-option"]').length < 2 || !el.querySelector('textarea')) seen.without++
      requestAnimationFrame(look)
    }
    look()
  }, box)
  return () => page.evaluate(() => { const { seen } = window as unknown as { seen: { frames: number; without: number; on: boolean } }; seen.on = false; return { frames: seen.frames, without: seen.without } })
}

for (const [w, h] of SIZES) for (const where of ['page', 'chat'] as const) test(`${where === 'page' ? 'on the Threads page' : 'above the chat'} the question stays through a turn that a message from elsewhere started, and his press counts: ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const ask = ASKS[`${w}${where}`]!
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Greenhouse ${w} ${where} ${STAMP}`, project: `Greenhouse ${STAMP}`, source: 'local' })).task.id
  made.push(task)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, where === 'page' ? { threads_on: true, threads_only: true } : { threads_on: false })
  await expect(async () => {
    const res = await request.put(`/api/v1/tasks/${task}/report`, { data: { state: 'needs', ask, ask_more: 'Both are in the shed.', ask_kind: 'single', ask_options: ['The tin one', 'The glass one'], ...WHY }, headers: { 'x-walnut-caller-sid': sid } })
    expect(res.ok(), await res.text()).toBe(true)
  }).toPass({ timeout: 90_000 })
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page); await pinPageFlags(page, FLAGS, []); await seedColumns(page, [sid]); await loadHome(page)
  const column = `.main-page-session-column .session-panel[data-session-id="${sid}"]`
  const room: Locator = page.locator(`${column} [data-testid="${where === 'page' ? 'threads-only-view' : 'session-top'}"]`)
  const option = (label: string) => room.getByTestId('org-answer-option').filter({ hasText: label }).first()
  await expect(option('The glass one')).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => (await statusOf(request, task)).state, { timeout: 60_000, message: 'the first turn is over' }).toBe('needs')
  const was = (await statusOf(request, task)).actions?.find((i) => i.kind === 'ask')?.id
  const field = room.locator('[data-decision-box] textarea, .ask-card textarea, textarea').first()
  // Above the chat he is typing as the turn starts; on the Threads page he only looks, for a card he types in is held by his cursor alone.
  const begun = where === 'chat' ? 'Neither, ask' : ''
  if (begun) { await field.click(); await page.keyboard.type(begun); await expect(field).toBeFocused() }

  const seen = await watch(page, `${column} [data-testid="${where === 'page' ? 'threads-only-view' : 'session-top'}"]`)
  const gate = await GATES.make(`${w}${where}`)
  const sent = await request.post('/api/v1/messages', {
    headers: { 'x-walnut-caller-kind': 'automation', 'x-walnut-sender': 'Garden digest', 'x-walnut-caller-host': `box-${task}` },
    data: { to: task, title: 'The ferns came', text: `snapshot-long-turn:280000 until:${gate}\nThe ferns came.`, expect_reply: false },
  })
  expect(sent.ok(), await sent.text()).toBe(true)
  await expect.poll(() => running(request, sid), { timeout: 60_000, message: `its turn runs: ${await sent.text()}` }).toBe(true)
  await expect.poll(async () => (await statusOf(request, task)).state, { timeout: 30_000, message: 'the task reads Working' }).toBe('working')
  // Longer than the page's own gap between two reads of the list for a task that changed (useOrgThreads.ts OWNER_READ_GAP_MS), so it has read it in the turn.
  await page.waitForResponse((r) => r.url().includes(`/tasks/${task}/threads`), { timeout: 20_000 }).catch(() => null)
  if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${w}-${where}-read-in-the-turn.png` })
  await expect(field, 'drawn by the read made in the turn').toBeVisible()
  if (!begun) await field.click()
  await page.keyboard.type(' the smith')
  await expect(field).toHaveValue(`${begun} the smith`)
  await expect(field, 'his cursor stays').toBeFocused()
  if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${w}-${where}-in-the-turn.png` })
  expect((await statusOf(request, task)).actions?.map((i) => i.id), 'the same question on the task').toEqual([was])
  const { frames, without } = await seen()
  expect(frames).toBeGreaterThan(10)
  expect(without, `of ${frames} frames, those without the question`).toBe(0)

  // His press while that turn still runs.
  expect(await running(request, sid), 'the turn still runs').toBe(true)
  await field.fill('')
  await option('The glass one').click()
  GATES.open(gate)
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json())), { timeout: 90_000, message: 'his answer reached the task' }).toContain('The glass one')
  await expect.poll(async () => (await statusOf(request, task)).actions?.some((i) => i.id === was) ?? false, { timeout: 60_000, message: 'and the question is over' }).toBe(false)
})
