/**
 * A reply linked to the threads its turn wrote (experiment reply_turn_threads; src/core/org/turn-wrote.ts,
 * web/src/components/sessions/SessionMessage.tsx): a turn of a lead's chat calls thread_create in its
 * shell (the mock CLI's `op-hold-turn`: its Bash row shows the call's id), the spec plays that call
 * (two thread_create writes as the session, under that call id), and the turn answers in the chat;
 * that reply shows one thread line per thread, the same line as under an answer on a thread, and a
 * click opens that card. After a reload the lines are still there. With no reload: the lines stand
 * under a live reply, a write heard after it joins them, and a line drawn under a turn's words while
 * it still runs moves to its last words when it ends, shown once. A thread an earlier turn's reply
 * lists that he merges twice with the page open: the line names the last one with no reload (the
 * wide read, src/lib/threads-change.ts LINE_KINDS), as a reload draws it.
 * The fixture is shared: this file makes its own project and tasks, and holds its server switches.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Turn lines ${STAMP}`
const made: string[] = []
const ids = { lead: '', leadSid: '', seeds: '', fence: '' }
const SAID = `The seed order and the fence are both settled. ${STAMP}`
/** The turn's one thread_create call: its id rides its writes (x-walnut-op-id) and shows in its Bash row. */
const CALL = `oc-turnlines${STAMP}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 51)
let holdDir = ''
const SHOTS = process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/shots` : 'test-results/shots'
const SEEDS = `Seed order for spring ${STAMP}`
const FENCE = `Fence by the beds ${STAMP}`
let releaseServer: RestoreServerFlags | null = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown, sid?: string, opId?: string): Promise<T> {
  const res = await request.post(url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid, ...(opId ? { 'x-walnut-op-id': opId } : {}) } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

interface Row { role: string; text: string; wrote?: Array<{ id: string }> }

async function rows(request: APIRequestContext): Promise<Row[]> {
  return ((await (await request.get(`/api/sessions/${ids.leadSid}/history`)).json()) as { messages?: Row[] }).messages ?? []
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(PROJECT))
}

/** The lead's transcript, where the mock CLI persists its turns (MOCK_CLAUDE_PERSIST_DIR). */
function transcriptOf(walnutHome: string, sid: string): string {
  const root = path.join(walnutHome, '.claude', 'projects')
  for (const dir of fs.readdirSync(root)) {
    const file = path.join(root, dir, `${sid}.jsonl`)
    if (fs.existsSync(file)) return file
  }
  throw new Error(`no transcript of ${sid} under ${root}`)
}

/** Lines appended as Claude Code writes them, each chained after the last and at its own time. */
function appendLines(file: string, lines: Array<Record<string, unknown>>): void {
  const prior = fs.readFileSync(file, 'utf8').trim().split('\n')
  let parent = (JSON.parse(prior[prior.length - 1]!) as { uuid?: string }).uuid ?? null
  const out = lines.map((line) => {
    const uuid = `${STAMP}-${Math.random().toString(36).slice(2, 10)}`
    const row = { sessionId: ids.leadSid, cwd: '', timestamp: new Date().toISOString(), isSidechain: false, ...line, uuid, parentUuid: parent }
    parent = uuid
    return JSON.stringify(row)
  })
  fs.appendFileSync(file, out.join('\n') + '\n')
}

const chat = (page: Page) => page.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
const answerLine = (page: Page, id: string) => chat(page).locator(`[data-testid="msg-reply-thread"][data-side="answer"][data-thread-id="${id}"]`)

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  holdDir = path.join(walnutHome, `op-holds-${STAMP}`)
  fs.mkdirSync(holdDir, { recursive: true })
  releaseServer = await holdServerFlags(request, walnutHome, { reply_thread_line: true, reply_turn_threads: true })
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Seeds ${STAMP}`, `Fences ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started. MOCK_PERSIST_TURNS', taskId: ids.lead })
  await expect.poll(async () => (ids.leadSid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => (await rows(request)).some((r) => r.role === 'assistant' && r.text.includes('Started')), { timeout: 90_000 }).toBe(true)
})

test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL: `http://localhost:${TEST_PORT}` })
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
  await request.dispose()
})

test('a reply shows a line for each thread its turn wrote; a click opens that card, and a reload keeps them', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, ['reply_thread_line'], ['top_thread'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  // A turn in the lead's chat that calls thread_create in its shell and waits inside that call.
  const hold = path.join(holdDir, 'hold-1')
  const spec = Buffer.from(JSON.stringify({ op: 'thread_create', args: { _call_id: CALL }, hold, text: SAID })).toString('base64url')
  const composer = chat(page).locator('.chat-input-textarea[data-draft-key^="draft:session:"]')
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await composer.click()
  await page.keyboard.type(`op-hold-turn:${spec}`, { delay: 5 })
  await composer.press('Enter')
  await expect.poll(() => fs.existsSync(`${hold}.called`), { timeout: 60_000 }).toBe(true)
  // The call: two threads opened as the session, both writes under the call's id.
  const open = async (title: string, text: string, seq: number) => (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title, text, from: 'task', state: 'answered', reply: text }, ids.leadSid, `${CALL}-0a1b2c3d-${seq}`)).thread.id
  ids.seeds = await open(SEEDS, 'The seed order went out: tomatoes, beans and peas arrive next week.', 0)
  ids.fence = await open(FENCE, 'The fence posts by the beds are set; the wire goes on Friday.', 1)
  fs.writeFileSync(hold, 'ok')
  await expect(chat(page).getByText(SAID)).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => (await rows(request)).find((r) => r.text.includes(SAID))?.wrote?.map((t) => t.id).sort().join(',') ?? '', { timeout: 30_000 })
    .toBe([ids.seeds, ids.fence].sort().join(','))
  // Only that reply: the first turn's carries no line.
  expect((await rows(request)).filter((r) => r.wrote?.length).map((r) => r.text)).toEqual([expect.stringContaining(SAID)])
  await page.reload()
  await openLead(page)

  const seeds = answerLine(page, ids.seeds)
  const fence = answerLine(page, ids.fence)
  await expect(seeds).toBeVisible({ timeout: 30_000 })
  await expect(fence).toBeVisible()
  await expect(seeds).toHaveText(SEEDS)
  await expect(fence).toHaveText(FENCE)
  await expect(seeds.getByTestId('msg-reply-thread-arc')).toBeVisible()
  // Both lines sit under the one reply, one per thread.
  const reply = chat(page).locator('.session-msg-assistant').filter({ has: page.locator(`[data-testid="msg-reply-thread"][data-thread-id="${ids.seeds}"]`) })
  await expect(reply).toHaveCount(1)
  await expect(reply.locator('[data-testid="msg-reply-thread"]')).toHaveCount(2)
  await expect(reply.getByTestId('msg-reply-thread-open').first()).toHaveClass(/msg-reply-thread-link/)
  fs.mkdirSync(SHOTS, { recursive: true })
  await reply.screenshot({ path: `${SHOTS}/reply-turn-threads-lines-${test.info().project.name}.png` })

  // A click on the second line opens that card on the lead's Threads.
  await fence.getByTestId('msg-reply-thread-open').click()
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${ids.fence}"]`)
  await expect(card).toHaveAttribute('data-focused', 'true', { timeout: 15_000 })
  await expect(card).toBeInViewport()

  // After a reload the reply still carries both lines.
  await page.reload()
  await openLead(page)
  await expect(answerLine(page, ids.seeds)).toBeVisible({ timeout: 30_000 })
  await expect(answerLine(page, ids.fence)).toBeVisible()
  expect(pageErrors).toEqual([])
})

test('the lines stand under a live reply with no reload, and a write heard after the reply joins them', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, ['reply_thread_line'], ['top_thread'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const call = `oc-livelines${STAMP}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 51)
  const said = `The compost and the hedge are both handled. ${STAMP}`
  const hold = path.join(holdDir, 'hold-live')
  const spec = Buffer.from(JSON.stringify({ op: 'thread_create', args: { _call_id: call }, hold, text: said })).toString('base64url')
  const composer = chat(page).locator('.chat-input-textarea[data-draft-key^="draft:session:"]')
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await composer.click()
  await page.keyboard.type(`op-hold-turn:${spec}`, { delay: 5 })
  await composer.press('Enter')
  await expect.poll(() => fs.existsSync(`${hold}.called`), { timeout: 60_000 }).toBe(true)
  // Two writes in the middle of the turn, while it still runs.
  const open = async (title: string, text: string, seq: number) => (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title, text, from: 'task', state: 'answered', reply: text }, ids.leadSid, `${call}-0a1b2c3d-${seq}`)).thread.id
  const compost = await open(`Compost bins ${STAMP}`, 'The compost bins are turned and covered for the rain.', 0)
  const hedge = await open(`Hedge trim ${STAMP}`, 'The hedge along the path is trimmed back to the line.', 1)
  fs.writeFileSync(hold, 'ok')
  await expect(chat(page).getByText(said)).toBeVisible({ timeout: 60_000 })
  // No reload, no click: the lines stand under the reply as soon as the reply is in.
  const reply = chat(page).locator('.session-msg-assistant').filter({ hasText: said })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${compost}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${hedge}"]`)).toBeVisible()
  fs.mkdirSync(SHOTS, { recursive: true })
  await reply.screenshot({ path: `${SHOTS}/reply-turn-threads-live-${test.info().project.name}.png` })
  // A write of that call heard after the reply (a late door of the same turn) joins its lines, still with no reload.
  const shed = await open(`Tool shed ${STAMP}`, 'The tool shed door is oiled and closes again.', 2)
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${shed}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(reply.locator('[data-testid="msg-reply-thread"]')).toHaveCount(3)
  await reply.screenshot({ path: `${SHOTS}/reply-turn-threads-live-late-${test.info().project.name}.png` })
  // A reload draws the same three lines under the same reply, once each.
  await page.reload()
  await openLead(page)
  const again = chat(page).locator('.session-msg-assistant').filter({ hasText: said })
  await expect(again.locator(`[data-testid="msg-reply-thread"][data-thread-id="${shed}"]`)).toBeVisible({ timeout: 30_000 })
  await expect(again.locator('[data-testid="msg-reply-thread"]')).toHaveCount(3)
  await expect(chat(page).locator(`[data-testid="msg-reply-thread"][data-thread-id="${compost}"]`)).toHaveCount(1)
  expect(pageErrors).toEqual([])
})

test('a line on the words of a turn still running moves to its last words when it ends: shown once, with no reload', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, ['reply_thread_line'], ['top_thread'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const call = `oc-movelines${STAMP}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 51)
  const interim = `Watering the beans first, then the peas. ${STAMP}`
  const said = `The beans and the peas are both watered. ${STAMP}`
  const hold = path.join(holdDir, 'hold-move')
  const hold2 = path.join(holdDir, 'hold-move-2')
  const spec = Buffer.from(JSON.stringify({ op: 'thread_create', args: { _call_id: call }, hold, hold2, interim, text: said })).toString('base64url')
  const composer = chat(page).locator('.chat-input-textarea[data-draft-key^="draft:session:"]')
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await composer.click()
  await page.keyboard.type(`op-hold-turn:${spec}`, { delay: 5 })
  await composer.press('Enter')
  await expect.poll(() => fs.existsSync(`${hold}.called`), { timeout: 60_000 }).toBe(true)
  const open = async (title: string, text: string, seq: number) => (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title, text, from: 'task', state: 'answered', reply: text }, ids.leadSid, `${call}-0a1b2c3d-${seq}`)).thread.id
  const beans = await open(`Bean rows ${STAMP}`, 'The bean rows are watered at the roots.', 0)
  fs.writeFileSync(hold, 'ok')
  // The turn says its interim words and waits again; a write of the same call now is read mid-turn.
  await expect.poll(() => fs.existsSync(`${hold}.interim`), { timeout: 60_000 }).toBe(true)
  const peas = await open(`Pea trellis ${STAMP}`, 'The pea trellis is tied and watered.', 1)
  const early = chat(page).locator('.session-msg-assistant').filter({ hasText: interim })
  await expect(early.locator(`[data-testid="msg-reply-thread"][data-thread-id="${peas}"]`)).toBeVisible({ timeout: 15_000 })
  // The turn ends: the lines stand under its last words, and the interim words no longer draw them.
  fs.writeFileSync(hold2, 'ok')
  const reply = chat(page).locator('.session-msg-assistant').filter({ hasText: said })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${beans}"]`)).toBeVisible({ timeout: 30_000 })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${peas}"]`)).toBeVisible()
  await expect(chat(page).locator(`[data-testid="msg-reply-thread"][data-thread-id="${peas}"]`)).toHaveCount(1, { timeout: 15_000 })
  await expect(chat(page).locator(`[data-testid="msg-reply-thread"][data-thread-id="${beans}"]`)).toHaveCount(1)
  await expect(early.locator('[data-testid="msg-reply-thread"]')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('a turn Walnut sent back, then a peer\'s turn: the first reply stays in view with its line, the peer\'s reply is a turn of its own', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const file = transcriptOf(walnutHome, ids.leadSid)
  const call = `oc-sentback${STAMP}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 51)
  const first = `Fit a diverter on the rain barrel. ${STAMP}`
  const next = `The seed trays are watered. ${STAMP}`
  const said = (id: string, content: unknown[]) => ({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'mock-model', content } })
  // His turn: a thread_create call in the shell, its answer, then the Stop check's sent-back note
  // (the session's answer to it was card lines alone, which the history folds into that answer).
  appendLines(file, [
    { type: 'user', message: { role: 'user', content: `Does the rain barrel overflow? ${STAMP}` } },
    said(`msg_sb_call_${STAMP}`, [{ type: 'tool_use', id: `toolu_sb_${STAMP}`, name: 'Bash', input: { command: `walnut tools call thread_create '${JSON.stringify({ _call_id: call })}'` } }]),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_sb_${STAMP}`, content: 'ok' }] } },
    said(`msg_sb_reply_${STAMP}`, [{ type: 'text', text: first }]),
    { type: 'user', isMeta: true, message: { role: 'user', content: 'Stop hook feedback:\nWalnut: your reply holds no card line for a thread.' } },
  ])
  const barrel = (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title: `Rain barrel ${STAMP}`, text: 'A diverter sends the overflow to the beds.', from: 'task', state: 'answered', reply: 'A diverter sends the overflow to the beds.' }, ids.leadSid, `${call}-0a1b2c3d-0`)).thread.id
  // A peer's note opens the next turn: no person wrote it.
  appendLines(file, [
    { type: 'user', message: { role: 'user', content: buildWalnutMessage({ kind: 'peer-note', attrs: { from: `Seed trays [0000beef]` }, body: 'Water the seed trays.' }) } },
    said(`msg_sb_next_${STAMP}`, [{ type: 'text', text: next }]),
  ])
  await expect.poll(async () => (await rows(request)).find((r) => r.text.includes(first))?.wrote?.map((t) => t.id).join(',') ?? '', { timeout: 30_000 }).toBe(barrel)

  await pinPageFlags(page, ['reply_thread_line'], ['top_thread'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  // The first reply shows, unfolded, with its line under it.
  const reply = chat(page).locator('.session-msg-assistant').filter({ hasText: first })
  await expect(reply).toBeVisible({ timeout: 30_000 })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${barrel}"]`)).toBeVisible()
  // The peer's reply answers its own turn and carries no line of the turn before.
  const peers = chat(page).locator('.session-msg-assistant').filter({ hasText: next })
  await expect(peers).toBeVisible()
  await expect(peers.locator('[data-testid="msg-reply-thread"]')).toHaveCount(0)
  await expect(chat(page).locator(`[data-testid="msg-reply-thread"][data-thread-id="${barrel}"]`)).toHaveCount(1)
  fs.mkdirSync(SHOTS, { recursive: true })
  await chat(page).screenshot({ path: `${SHOTS}/reply-turn-threads-sent-back-${test.info().project.name}.png` })
  expect(pageErrors).toEqual([])
})

test('a thread a reply of an earlier turn lists is merged twice with the page open: the line follows to the last one, with no reload, as a reload shows it', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await pinPageFlags(page, ['reply_thread_line'], ['top_thread'])
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  // The first test's reply lists both threads; the turns since then are later ones, so that reply is not the turn the chat is in.
  const reply = chat(page).locator('.session-msg-assistant').filter({ hasText: SAID })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${ids.seeds}"]`)).toBeVisible({ timeout: 30_000 })
  const PLAN = `Garden plan for the year ${STAMP}`
  const plan = (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads/open`, { title: PLAN, text: 'The beds, the fence and the seeds in one plan.', from: 'task', state: 'answered', reply: 'One plan for the year.' })).thread.id
  const merge = async (from: string, into: string) => {
    const res = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${from}`, { data: { merge_into: into } })
    expect(res.ok(), await res.text()).toBe(true)
  }
  // He merges the seeds into the fence, then the fence into the plan, from the Threads: no turn of the session made either.
  await merge(ids.seeds, ids.fence)
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${ids.seeds}"]`)).toHaveCount(0, { timeout: 15_000 })
  await expect(reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${ids.fence}"]`)).toHaveCount(1)
  await merge(ids.fence, plan)
  const line = reply.locator(`[data-testid="msg-reply-thread"][data-thread-id="${plan}"]`)
  await expect(line).toHaveText(PLAN, { timeout: 15_000 })
  await expect(reply.locator('[data-testid="msg-reply-thread"]')).toHaveCount(1)
  fs.mkdirSync(SHOTS, { recursive: true })
  await reply.screenshot({ path: `${SHOTS}/reply-turn-threads-merged-twice-${test.info().project.name}.png` })
  // A reload draws the same one line.
  await page.reload()
  await openLead(page)
  const again = chat(page).locator('.session-msg-assistant').filter({ hasText: SAID })
  await expect(again.locator(`[data-testid="msg-reply-thread"][data-thread-id="${plan}"]`)).toHaveText(PLAN, { timeout: 30_000 })
  await expect(again.locator('[data-testid="msg-reply-thread"]')).toHaveCount(1)
  expect(pageErrors).toEqual([])
})
