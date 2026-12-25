/**
 * His Acknowledge on one message of a card with another unread (2026-12-25: a card the agent opened, two updates, one
 * press: its head said Done, and it was gone from Time until the page was loaded again). The card goes on asking for him
 * in its head, and stands in Time after a look at the List, on each kind of card. Real server, real clicks, invented garden words.
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeOpens, nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const BY = 'The barrel stands by the shed. It holds two hundred litres.', TAP = 'The tap is on the barrel now. It turns left to open.'
const SIZES = [[1568, 995], [390, 844]] as const, WHERE = ['time', 'list'] as const
/** Each walk presses on cards of its own. */
const idOf = (kind: 1 | 2, w: number, where: string) => `th-00005a01b${kind}${SIZES.findIndex(([x]) => x === w)}${where === 'time' ? 0 : 1}`
const reply = (id: string, n: number, min: number, text: string) => ({ name: `A${n}`, id: `rp-${id.slice(3)}${n}`, at: at(min), filedAt: at(min), from: 'answer', placed: true, kind: 'answer', text })
const his = (id: string, k: number, min: number, asks: string, replies: unknown[]) => ({ id: `tm-${id.slice(3)}${k}`, at: at(min), text: asks, via: 'chat', req: k, round: 'A', readsNothing: true, replies })
const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(9), latest: title })
let lead = { task: '', sid: '' }
const own = new Map<string, string>()
const made: string[] = []
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  const project = `Barrel ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Set the barrel', project, source: 'local' })).task.id)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(task)
  const walks = SIZES.flatMap(([w]) => WHERE.map((where) => ({ w, where })))
  writeLeadThreads(walnutHome, task, walks.flatMap(({ w, where }) => {
    const two = idOf(1, w, where), each = idOf(2, w, where)
    return [
      { ...base(two, 'Two answers'), messages: [his(two, 1, 40, 'where does the barrel stand', [reply(two, 1, 20, BY), reply(two, 2, 10, TAP)])] },
      { ...base(each, 'Two requests'), messages: [his(each, 1, 40, 'where does the barrel stand', [reply(each, 1, 20, BY)]), his(each, 2, 15, 'and is the tap on', [{ ...reply(each, 1, 10, TAP), id: `rp-${each.slice(3)}2` }])] },
    ]
  }))
  lead = { task, sid: await startNode(request, task) }
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  for (const { w, where } of walks) {
    const id = await nodeOpens(request, task, { title: `The rain barrel ${where} ${w} ${STAMP}`, text: BY, state: 'answered', latest: 'The barrel stands', reply: BY })
    await nodeSays(request, task, id, { state: 'answered', latest: 'The tap is on', reply: TAP })
    own.set(`${where} ${w}`, id)
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const paneOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
const time = async (page: Page) => { await paneOf(page).getByTestId('org-threads-view-time').click(); await paneOf(page).getByTestId('org-threads-time-thread').click() }

for (const [w, h] of SIZES) for (const where of WHERE) test(`one read, one left: ${where}, ${w}`, async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const pane = paneOf(page)
  await expect(pane.getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  for (const [kind, id] of [['the agent opened it', own.get(`${where} ${w}`)!], ['two answers', idOf(1, w, where)], ['two Requests', idOf(2, w, where)]] as const) await test.step(kind, async () => {
    const card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first(), head = card.getByTestId('org-thread-state').first()
    const ack = card.getByRole('button', { name: 'Acknowledge', exact: true })
    await (where === 'time' ? time(page) : pane.getByTestId('org-threads-view-list').click())
    await expect(ack).toHaveCount(2)
    await ack.first().click()
    await expect(ack).toHaveCount(1)
    await expect(head).toContainText('Needs you')
    // The server has answered, and the list was read again.
    await expect.poll(async () => Object.entries(((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; status5: { messages: Record<string, string> } }> }).threads.find((t) => t.id === id)!.status5.messages ?? {}).flatMap(([k, v]) => (k.startsWith('rp-') ? [v] : [])).sort()).toEqual(['acknowledged', 'read'])
    await expect(head).toContainText('Needs you')
    await pane.getByTestId(where === 'time' ? 'org-threads-view-list' : 'org-threads-view-tree').click()
    await time(page)
    await expect(card).toBeVisible()
    await expect(ack).toHaveCount(1)
    await expect(head).toContainText('Needs you')
  })
})
