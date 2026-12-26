/**
 * "+ Task" on a thread's card (web/src/components/org/ThreadTaskChips.tsx) attaches a task to the thread
 * and drops it again, on each card: the node's own and a task below's in the Threads list, and the
 * chat's. For each: a press in the picker attaches it (its chip on the card), a reload keeps it, a second
 * press drops it. The picker opens over the card and moves nothing, and Escape closes it alone. Only the
 * link is written: the task starts nothing and changes nothing, and the thread keeps its node and state.
 *
 * Invented garden data on a real server; the chat's rows are mocked over the same threads. ATTACH_TASK_SHOTS
 * names where the stills go.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open as openSession, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Attach task ${STAMP}`
const SHOTS = process.env.ATTACH_TASK_SHOTS ?? 'test-results/thread-attach-task'
const FLAGS = [
  'threads_conversation_status', 'threads_ack_stays', 'threads_box_input', 'threads_card_boxes', 'threads_card_full', 'threads_card_whole',
  'threads_fold_by_state', 'threads_layers', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up',
  'threads_reply_is_card', 'threads_reply_tag', 'threads_ack_every_card', 'threads_keys_below', 'threads_chat_cards', 'threads_feed_stable',
]
const T = { own: 'th-00000000a701', newer: 'th-00000000a702', below: 'th-00000000a703', chat: 'th-00000000a704' }
const LONG = `Which of the climbing beans go up the south fence this year, and which ones stay in the pots by the kitchen door ${STAMP.slice(-4)}`
const DESC = 'The beans need a place before the last frost. See https://example.com/beans for the kinds.'
const made: string[] = []
const ids = { lead: '', below: '', chat: '', sid: '', task: '' }
const TASK = `Build a trellis for the runner beans along the south fence ${STAMP}`
const nodeOf = (id: string) => (id === T.below ? ids.below : id === T.chat ? ids.chat : ids.lead)
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'default' })
test.setTimeout(120_000)

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const ANSWER = 'AT_ANSWER The runner beans go up the fence, the dwarf ones stay in the pots.'
const thread = (id: string, title: string, more: Record<string, unknown> = {}) => ({
  id, title, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(20), latest: 'Runner beans up the fence', latest_at: at(20), description: DESC,
  messages: [{ id: id.replace('th-', 'tm-'), at: at(30), text: 'AT_ASK where do the beans go?', via: 'chat', sid: MOCK_SESSION_ID, answer: { at: at(20), text: ANSWER, part: true, sid: MOCK_SESSION_ID } }],
  ...more,
})

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
  ids.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: TASK, project: PROJECT, source: 'local' })).task.id
  made.push(ids.task)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Berry crew ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  ids.chat = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bean chat ${STAMP}`, project: `Bean chat ${STAMP}`, source: 'local' })).task.id
  made.push(ids.lead, ids.below, ids.chat)
  for (const id of [ids.below, ids.chat]) await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  writeLeadThreads(walnutHome, ids.lead, [thread(T.own, LONG), thread(T.newer, `Oil the garden gate ${STAMP}`, { updatedAt: at(10) })])
  writeLeadThreads(walnutHome, ids.chat, [thread(T.chat, LONG)])
  writeLeadThreads(walnutHome, ids.below, [thread(T.below, `Net the blueberries ${STAMP}`, { state: 'needs', ask: 'Fine net or coarse net?', needsAt: at(20), user_kind: 'user_own', user_kind_why: 'It spends his own money.' })])
  // The lead reads as its Threads alone, on Home: the whole width of the page is the list's.
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${ids.lead}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

const cardIn = (page: Page, id: string) => page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
const stored = async (request: APIRequestContext, id: string) =>
  (await (await request.get(`/api/v1/tasks/${nodeOf(id)}/threads/${id}`)).json()).thread as { state: string; tasks?: string[]; movedTo?: unknown }

/** The lead's Threads on Home, the card `id` open. */
async function openList(page: Page, id: string): Promise<Locator> {
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS, ['top_thread'])
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  await expect(page.locator(`.session-panel[data-session-id="${ids.sid}"]`).getByTestId('threads-only-view')).toBeVisible({ timeout: 30_000 })
  return openCard(page, id)
}
/** Its group and its own row opened; the row by a press on its title, which edits nothing. */
async function openCard(page: Page, id: string): Promise<Locator> {
  const card = cardIn(page, id)
  await expect(page.locator('section[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  for (let i = 0; i < 8 && !(await card.isVisible()); i++) {
    const shut = page.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]').first()
    if (!(await shut.count())) break
    await shut.click()
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  if ((await card.getAttribute('data-folded')) === 'true') {
    await card.getByTestId('org-thread-title').click()
    await expect(card).not.toHaveAttribute('data-folded', 'true')
    await expect(card.getByRole('textbox', { name: /^Thread / })).toHaveCount(0)
  }
  return card
}

/** The chat with one card of the thread, over mocked rows. */
async function openChat(page: Page): Promise<Locator> {
  await pinPageFlags(page, FLAGS, ['top_thread'])
  const open = cardOpenLine(T.chat), end = `<walnut-card thread="${T.chat}" state="answered" latest="Runner beans up the fence"/>`
  const rows = [
    { role: 'user', text: 'AT_ASK where do the beans go?', timestamp: at(30), msgId: 'at-u1' },
    { role: 'assistant', text: ANSWER, hidden: `${open}\n${end}`, timestamp: at(20), msgId: 'at-1', wrote: [{ id: T.chat, title: LONG, turnAt: at(20) }] },
  ]
  await mockSession(page, rows, 'idle', undefined, { taskId: ids.chat, project: `Bean chat ${STAMP}` })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(r.role === 'assistant' ? { rawText: `${open}\n${ANSWER}\n${end}` } : {}) })), cursor: rows.length, delta: false } })
  })
  const hist = await openSession(page)
  await waitForWs(page)
  await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
  const card = hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${T.chat}"]`)
  await expect(card).toBeVisible({ timeout: 60_000 })
  return card
}

/** What attaching must leave alone: the task's row but its own clock, and where the thread stands. */
async function untouched(request: APIRequestContext, id: string) {
  const { task } = await (await request.get(`/api/tasks/${ids.task}`)).json() as { task: Record<string, unknown> }
  const t = await stored(request, id)
  const lead = await (await request.get(`/api/tasks/${nodeOf(id)}`)).json() as { task: Record<string, unknown> }
  return { session: task.session_id ?? null, phase: task.phase, parent: task.parent_task_id ?? null, state: t.state, movedTo: t.movedTo ?? null, nodeSession: lead.task.session_id ?? null }
}
const box = (el: Locator) => el.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round) })
/** The row stands under the card's words and over its reply row (the chat's: its foot), on neither, clear of the list card's fade over that row. */
async function inPlace(card: Locator): Promise<void> {
  const gaps = () => card.evaluate((el) => {
    const r = (s: string) => el.querySelector(s)!.getBoundingClientRect()
    const ground = el.querySelector('.org-thread-boxes-ground')
    // What is below the row: the card's field, or on a card that waits on his decision its keys, his own answer being the decision's last
    // option, among the words (bee29425ec, card-foot-field.ts).
    const after = (s: string) => Array.from(el.querySelectorAll(s)).find((x) => !ground?.contains(x))
    const row = r('.org-thread-tasks'), words = r('.org-thread-boxes-ground, .chat-thread-card-words')
    const foot = (after('.org-thread-follow.is-card-field textarea, .ask-card-answer textarea, .chat-thread-card-foot') ?? after('.ask-card-answer')!).getBoundingClientRect()
    return { over: Math.round(row.top - words.bottom), under: Math.round(foot.top - row.bottom), fade: el.matches('.is-keys-below') ? 12 : 0 }
  })
  await expect.poll(async () => { const g = await gaps(); return g.over >= 0 && g.over <= 24 && g.under >= g.fade && g.under <= 48 ? 'in place' : JSON.stringify(g) }).toBe('in place')
}
async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

for (const [id, name, open] of [
  [T.own, 'own', (page: Page) => openList(page, T.own)],
  [T.below, 'below', (page: Page) => openList(page, T.below)],
  [T.chat, 'chat', openChat],
] as const) {
  test(`${name} card: a press attaches the task, a reload keeps it, a second press drops it`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const picker = page.getByTestId('attach-task-flyout')
    let card = await open(page)
    const key = () => card.getByTestId('org-thread-attach')
    const chip = () => card.locator(`[data-testid="org-thread-task"][data-task-id="${ids.task}"]`)
    const row = picker.locator(`[data-testid="attach-task-row"][data-task-id="${ids.task}"]`)
    const was = await untouched(request, id)

    await expect(key()).toBeVisible()
    await expect(card.getByTestId('org-thread-tasks').getByTestId('org-thread-task')).toHaveCount(0)
    await key().scrollIntoViewIfNeeded()
    await inPlace(card)
    await shot(page, `${name}-1-no-task`)
    // Opened, it moves nothing; Escape closes it alone.
    const stood = await box(card)
    await key().click()
    await expect(picker).toBeVisible()
    expect(await box(card)).toEqual(stood)
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(key()).toBeFocused()
    expect(await box(card)).toEqual(stood)

    // Attach: the row is checked, the chip is on the card, the picker stays where it is.
    await key().click()
    await page.keyboard.type('trellis')
    await expect(row).toBeVisible()
    // Its rows went from all to one: it takes its new place two frames after them (useMenuPlacement.ts), and that place is the one it keeps.
    let at0 = await box(picker)
    let same = 0
    await expect.poll(async () => { const last = String(at0); at0 = await box(picker); return (same = String(at0) === last ? same + 1 : 0) }, { intervals: [200] }).toBeGreaterThan(1)
    await row.click()
    await expect(row).toHaveAttribute('aria-pressed', 'true')
    await expect(chip()).toHaveText(TASK)
    await expect.poll(async () => (await stored(request, id)).tasks).toEqual([ids.task])
    await shot(page, `${name}-2-attached`)
    expect(await box(picker)).toEqual(at0)
    expect((await box(card)).slice(0, 2)).toEqual(stood.slice(0, 2))
    expect(await untouched(request, id)).toEqual(was)
    await page.keyboard.press('Escape')

    await page.reload()
    card = await open(page)
    await expect(chip()).toHaveText(TASK)
    await key().scrollIntoViewIfNeeded()
    await inPlace(card)
    await shot(page, `${name}-3-reloaded`)

    // Attached, it is first in the picker with no filter typed.
    await key().click()
    await expect(picker.getByTestId('attach-task-row').first()).toHaveAttribute('data-task-id', ids.task)
    // The task whose thread it is is never offered.
    await expect(picker.locator(`[data-task-id="${nodeOf(id)}"]`)).toHaveCount(0)
    await row.click()
    await expect(row).not.toHaveAttribute('aria-pressed', 'true')
    await expect(chip()).toHaveCount(0)
    await expect.poll(async () => (await stored(request, id)).tasks ?? []).toEqual([])
    expect(await untouched(request, id)).toEqual(was)
    expect(errors).toEqual([])
  })
}

test('narrow: the row and the picker fit a phone-wide page', async ({ page, request }) => {
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${T.own}`, { add_tasks: [ids.task, ids.chat] })
  const card = await openList(page, T.own)
  await page.setViewportSize({ width: 380, height: 800 })
  const key = card.getByTestId('org-thread-attach')
  await key.click()
  const picker = page.getByTestId('attach-task-flyout')
  await expect(picker.getByTestId('attach-task-row').first()).toBeVisible()
  await shot(page, 'narrow')
  const [x, , w] = await box(picker)
  expect(x!).toBeGreaterThanOrEqual(0)
  expect(x! + w!).toBeLessThanOrEqual(380)
  for (const part of [key, ...await card.getByTestId('org-thread-task').all()]) {
    const [l, , width] = await box(part), [cl, , cw] = await box(card)
    expect(l! + width!).toBeLessThanOrEqual(cl! + cw!)
  }
})
