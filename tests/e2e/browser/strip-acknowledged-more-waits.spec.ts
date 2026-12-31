/**
 * Above the chat of a task with Threads off, two things wait on him: its own question and a letter. He acknowledges the
 * question: its page stays with its Undo, and says that one more waits on him, one press from the letter. Until then that
 * page said "2/2" alone, which reads as everything done. Real server, invented bakery words.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'action_needed_everywhere', 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_light_card', 'threads_request_response', 'threads_ack_every_card']
const SIZES = [[390, 844], [1280, 700], [1568, 900]] as const
const WHY = { user_kind: 'user_own', user_kind_why: 'It is his own bakery and his own morning.' }
const MORE = 'Dawn frees the oven for the pastries by eight. Noon gives the starter four more hours.'
const OPTIONS = ['At dawn, with the pastries after', 'At noon, with a longer rise', 'In the evening, for the next day', 'Not this week']
const made: string[] = []
const sids = new Map<number, { task: string; sid: string }>()
let release: RestoreServerFlags | undefined

async function askItem(request: APIRequestContext, task: string): Promise<{ id?: string; threadId?: string }> {
  const { task: t } = await (await request.get(`/api/tasks/${task}`)).json() as { task?: { user_status?: { actions?: Array<{ kind: string; id: string; threadId?: string }> } } }
  return t?.user_status?.actions?.find((a) => a.kind === 'ask') ?? {}
}

async function kindsOf(request: APIRequestContext, task: string): Promise<string[]> {
  const { task: t } = await (await request.get(`/api/tasks/${task}`)).json() as { task?: { user_status?: { actions?: Array<{ kind: string }> } } }
  return (t?.user_status?.actions ?? []).map((a) => a.kind)
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ask_threads: true, action_needed_everywhere: true, threads_request_response: true })
  for (const [w] of SIZES) {
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rye loaves ${w} ${STAMP}`, project: `Bakery ${STAMP}`, source: 'local' })).task.id
    made.push(task)
    const { sessionId: sid } = await send<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `Ovens ready ${STAMP}`, taskId: task })
    sids.set(w, { task, sid })
    await expect.poll(async () => JSON.stringify(await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()), { timeout: 60_000 }).toContain('Ovens ready')
    await send(request, 'patch', `/api/tasks/${task}`, { threads_on: false })
    await send(request, 'patch', `/api/tasks/${task}`, { phase: 'NEED_ACTION' })
    await send(request, 'put', `/api/v1/tasks/${task}/report`, { state: 'needs', ask: `When do we bake the rye loaves, ${w}? ${STAMP}`, ask_more: MORE, ask_kind: 'single', ask_options: OPTIONS, ...WHY })
    await expect.poll(async () => (await askItem(request, task)).threadId ?? '', { timeout: 60_000 }).not.toBe('')
    const res = await request.post('/api/v1/human-inbox', {
      headers: { 'x-walnut-caller-sid': sid },
      data: { subject: `Paint the shop door ${w} ${STAMP}?`, type: 'action_required', ...WHY, same_ask_reason: 'It asks about the door, not the loaves', markdown: 'The door is bare wood. Two colours are in the shed.', actions: [{ id: 'red', label: 'Paint it red' }, { id: 'blue', label: 'Paint it blue' }] },
    })
    expect(res.ok(), await res.text()).toBe(true)
    await expect.poll(async () => (await kindsOf(request, task)).sort().join(), { timeout: 60_000 }).toBe('ask,letter')
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.LOOK_SHOTS) await page.screenshot({ path: `${process.env.LOOK_SHOTS}/strip-acked-${name}.png` }) }

for (const [w, h] of SIZES) test(`an acknowledged question above a chat says that a letter still waits, and leads to it, ${w}`, async ({ page }) => {
  test.setTimeout(120_000)
  const { task, sid } = sids.get(w)!
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const top = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('session-top')
  const card = top.locator(`[data-testid="thread-ask-card"][data-task-id="${task}"]`), waits = top.getByTestId('action-page-waits')
  await expect(card).toBeVisible({ timeout: 60_000 })
  await shot(page, `${w}-0-asks`)
  await card.getByTestId('org-thread-decision-ack').click({ timeout: 10_000 })
  await expect(top.getByRole('button', { name: 'Undo' }).first()).toBeVisible()
  await expect(waits).toHaveText('1 more waits on you')
  await shot(page, `${w}-1-acknowledged`)
  // Whole in the room it stands in, and it takes the press.
  const [key, room] = [(await waits.boundingBox())!, (await top.boundingBox())!]
  expect(key.x).toBeGreaterThanOrEqual(room.x)
  expect(key.x + key.width).toBeLessThanOrEqual(room.x + room.width)
  await waits.click()
  await expect(top.getByRole('button', { name: 'Paint it red' })).toBeVisible()
  await expect(waits).toHaveCount(0)
  await shot(page, `${w}-2-letter`)
})
