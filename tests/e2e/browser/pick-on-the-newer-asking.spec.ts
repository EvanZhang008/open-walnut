/**
 * A question asked twice, with "In March" and "In April", then "In March" and "In May": the same question, by its id or by the agent's word. The user presses
 * "In May": wherever the page says what was chosen it says that alone, never the option that stood in its place on the older asking. In the
 * list and by conversation, at 1568 and 390 px, after the press and after a reload. Made-up data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.PICK_SHOTS ?? 'test-results/pick-on-the-newer-asking'
const ON = [...PROD, 'threads_keys_below', 'threads_ack_clear', 'threads_conversation_status', 'threads_requests', 'threads_request_response', 'threads_answer_before_ask', 'threads_reply_is_card', 'threads_reply_tag', 'threads_reply_said', 'threads_ack_boxes', 'threads_node_closes_finished', 'threads_time_view']
const WIDTHS = [1568, 390] as const, VIEWS = ['list', 'conversation'] as const, WAYS = ['joined by the older id', 'asked again as the same'] as const
const ASK = 'When do we sow the beans?', SAYS = 'The bed is ready for the beans.', AGAIN = 'When do we sow the beans, then?', COLD = 'April is too cold this year.', DONE = 'The beans go in on the first dry day of May.'
const now = Date.now(), ago = (m: number) => new Date(now - m * 60_000).toISOString()
const made: string[] = [], nodes = new Map<string, { node: string; sid: string; id: string }>()
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'default', timeout: 240_000 })
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  fs.mkdirSync(SHOTS, { recursive: true })
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(ON.map((f) => [f, true])))
  let k = 0
  for (const w of WIDTHS) for (const v of VIEWS) for (const [y, way] of WAYS.entries()) {
    const at = `Bed ${w} ${v} ${y} ${STAMP}`, id = `th-0000000f${String(k += 1).padStart(4, '0')}`, tm = id.replace('th-', 'tm-')
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shelf ${at}`, project: at, source: 'local' })).task.id)
    const node = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: at })).task.id
    made.push(node)
    writeLeadThreads(walnutHome, node, [{
      id, title: at, titled: true, state: 'answered', reply: 'It is two boards high.', replyAt: ago(79), latest: 'The raised bed', createdAt: ago(90), updatedAt: ago(70), by: `task:${node}`,
      messages: [{ id: tm, at: ago(80), text: 'How high is the bed?', asks: 'How high the bed is', via: 'chat', req: 1, round: 'A', readAt: ago(70), readsNothing: true, answer: { text: 'It is two boards high.', at: ago(79), part: true },
        replies: [{ name: 'A1', id: id.replace('th-', 'rp-'), at: ago(79), filedAt: ago(79), kind: 'answer', text: 'It is two boards high.', from: 'answer', acted: { how: 'ack', at: ago(70) } }] }],
    }])
    nodes.set(`${w}${v}${way}`, { node, id, sid: await startNode(request, node) })
    await send(request, 'patch', `/api/tasks/${node}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

for (const w of WIDTHS) for (const v of VIEWS) for (const [y, way] of WAYS.entries()) {
  test(`${w} ${v}, ${way}: the pick on the newer asking is the one choice the page names, a reload too`, async ({ page, request }) => {
    const { node, sid, id } = nodes.get(`${w}${v}${way}`)!
    const agent = async (patch: object) => { const res = await request.patch(`/api/v1/tasks/${node}/threads/${id}`, { headers: { 'x-walnut-caller-sid': sid }, data: patch }); expect(res.status(), await res.text()).toBe(200) }
    const stored = async () => ((await (await request.get(`/api/v1/tasks/${node}/threads/${id}`)).json()) as { thread: { askId?: string; state: string } }).thread
    const kind = { user_kind: 'user_own', user_kind_why: 'The month to sow in is a matter of taste, and both hold' }
    const months = (...labels: string[]) => labels.map((label) => ({ label }))
    await agent({ state: 'needs', ask: ASK, reply: SAYS, options: months('In March', 'In April'), ...kind })
    const older = (await stored()).askId!
    if (way === 'joined by the older id') await agent({ state: 'needs', decision: 'new', ask: AGAIN, reply: COLD, options: months('In March', 'In May'), ...kind })
    await agent({ state: 'needs', decision: way === 'joined by the older id' ? older : 'same', ask: AGAIN, reply: COLD, options: months('In March', 'In May'), ...kind })
    const open = async (): Promise<Locator> => {
      const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
      if (v === 'conversation') {
        await pane.getByTestId('org-threads-view-time').click()
        await pane.getByTestId('org-threads-time-conversation').click()
        return pane
      }
      const c = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      await expect(c).toHaveCount(1, { timeout: 30_000 })
      const show = c.getByTestId('org-thread-show')
      if (await show.count()) await show.first().click()
      return c
    }
    const chosen = async (c: Locator) => [...new Set((await c.innerText()).match(/Chose In \w+(, Chose In \w+)*/g) ?? [])]
    await page.setViewportSize({ width: w, height: 1100 })
    await isolateUiPrefs(page); await pinPageFlags(page, ON, []); await seedColumns(page, [sid])
    await loadHome(page)
    let c = await open()
    const may = c.getByTestId('org-answer-option').filter({ visible: true, hasText: 'In May' })
    await expect(may).toHaveCount(1, { timeout: 30_000 })
    const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${w}-${v}-${y}-${name}.png` })
    await shot('1-asked')
    await may.click()
    await expect.poll(async () => (await stored()).state, { timeout: 30_000 }).not.toBe('needs')
    await shot('2-pressed')
    // The agent answers the pick: the card has something to read, and what is over is a line.
    await agent({ state: 'answered', reply: DONE })
    await page.reload()
    c = await open()
    await expect(c.getByText(DONE).first()).toBeVisible({ timeout: 30_000 })
    await shot('3-after-a-reload')
    // The line of what is handled, opened: the one choice it names, and every option marked as the pick, on whichever asking.
    for (const fold of await c.getByTestId('org-request-read').filter({ visible: true }).all()) if ((await fold.getAttribute('aria-expanded')) === 'false') await fold.click()
    const marked = async () => [...new Set(await c.locator('[data-testid="org-answer-option"][data-chosen]').filter({ visible: true }).allInnerTexts())].map((x) => x.split('\n')[0])
    await expect.poll(marked, { timeout: 15_000 }).toEqual(['In May'])
    await expect.poll(() => chosen(c), { timeout: 15_000 }).toEqual(['Chose In May'])
    await shot('4-opened')
  })
}
