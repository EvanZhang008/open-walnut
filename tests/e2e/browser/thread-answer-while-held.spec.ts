/**
 * He presses an option of a card in List, and the agent writes its result on the same Request while the card stands greyed
 * under his press: the result is on the card at once, unread, with its own Acknowledge, under what he answered, with no
 * reload and no other view in between (2026-12-25: the card said "Needs you, updated just now" and nothing on it was
 * unread). What he looks at stays where it is, his choice stays greyed with its word, and the update that stood over the
 * decision in its Request is read by his choice (2026-12-29), so the result alone asks him.
 * Every act and every view: tests/web/answer-while-held.test.ts. Invented garden data; the agent writes as an agent does,
 * by the thread's PATCH.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pressHeaderTool } from './header-tool-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const UPDATE = 'The beds were measured this morning: both take forty plants.'
const QUESTION = 'Which day does the van come?'
const RESULT = 'The van is booked for Monday at nine.'
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (n: number, minAgo: number, text: string, more: object = {}) => ({ id: `rp-00000008000${n}`, name: `A${n}`, at: at(minAgo), filedAt: at(minAgo), kind: 'answer', text, from: 'answer', placed: true, ...more })
const OPTIONS = [{ id: 'o1', label: 'On Monday', recommended: true }, { id: 'o2', label: 'On Friday' }]
const ASK = 'The van is free on two days. My pick is Monday.'
const card = (id: string) => ({
  id, title: 'The plant order', titled: true, state: 'needs', createdAt: at(130), updatedAt: at(110), needsAt: at(110), ask: QUESTION, askId: 'ask-8', options: OPTIONS, reply: ASK, replyAt: at(110),
  latest: 'Pick a day for the van', description: 'Order the plants in as few trips as we can.',
  messages: [{ id: 'tm-000000800001', at: at(130), text: 'Fewer trips please, put them in one van', via: 'follow-up', readsNothing: true, req: 1, round: 'A', answer: { text: ASK, at: at(110), part: true }, replies: [reply(1, 125, UPDATE), reply(2, 110, ASK, { kind: 'ask', ask: QUESTION, askId: 'ask-8', options: OPTIONS.map((o) => o.label) })] }],
})

const made: string[] = []
let release: RestoreServerFlags | null = null
let fixture: Awaited<ReturnType<typeof discoverBrowserFixture>>
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  fixture = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, fixture.walnutHome, { ...LIVE_THREADS_FLAGS })
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id).catch(() => {})
  if (release) await release(request)
})

const topOf = async (l: Locator) => Math.round((await l.boundingBox())!.y)
const listOf = (page: Page) => page.getByTestId('org-threads-view-list').filter({ visible: true }).first()

for (const [width, height] of [[2504, 1363], [390, 844]] as const) test(`${width}: the result of his choice is on the card at once, unread`, async ({ page, request }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const id = `th-${width === 390 ? '0000003900' : '0000025040'}09`
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden helper ${width}`, source: 'local' })).task.id
  made.push(task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  fs.mkdirSync(path.join(fixture.walnutHome, 'org', 'threads'), { recursive: true })
  fs.writeFileSync(path.join(fixture.walnutHome, 'org', 'threads', `${task}.json`), JSON.stringify({ version: 1, taskId: task, threads: [card(id)] }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: path.join(fixture.fixtureRoot, 'projects', 'walnut'), message: 'snapshot-clean-turn:Garden helper ready', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')

  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await seedColumns(page, [sid])
  await loadHome(page)
  if (width !== 390) await page.setViewportSize({ width, height })
  const panel = page.locator(`.session-panel[data-session-id="${sid}"]`).filter({ visible: true }).first()
  if ((await panel.getByTestId('session-threads-chip').getAttribute('aria-pressed')) !== 'true') await pressHeaderTool(page, panel, 'threads')
  if (width === 390) await page.setViewportSize({ width, height })
  await listOf(page).click()

  const it = page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).filter({ visible: true }).first()
  const option = it.getByText('On Monday', { exact: true }).filter({ visible: true }).first()
  await option.scrollIntoViewIfNeeded()
  await option.click()
  await expect(it).toContainText('Chose On Monday')
  const question = it.getByText(QUESTION, { exact: true }).first()
  await expect(it.getByText(UPDATE)).toBeVisible()
  await page.screenshot({ path: info.outputPath(`${width}-1-chosen.png`) })
  const before = await topOf(question)

  const wrote = await request.patch(`/api/v1/tasks/${task}/threads/${id}`, { data: { reply: RESULT, state: 'answered' }, headers: { 'x-walnut-caller-sid': sid } })
  expect(wrote.ok(), await wrote.text()).toBe(true)
  const result = it.getByText(RESULT, { exact: true })
  await expect(result).toHaveCount(1)
  await expect(result).toBeVisible()
  const box = it.locator('[data-testid="org-thread-entry"]').filter({ has: page.getByText(RESULT, { exact: true }) })
  const key = box.getByRole('button', { name: /^Acknowledge/ }).first()
  await expect(key).toBeVisible()
  await expect(box).toContainText('Needs you')
  expect(await topOf(question), 'what he looks at stays where it is').toBe(before)
  expect(await topOf(result), 'under the question he answered').toBeGreaterThan(before)
  await expect(it).toContainText('Chose On Monday')
  // The update that stood over the decision in its Request was read by his choice: in its place, asking nothing more.
  const older = it.locator('[data-testid="org-request-response"], [data-testid="org-thread-entry"]').filter({ has: page.getByText(UPDATE) }).last()
  await expect(older.getByText(UPDATE)).toBeVisible()
  await expect(older.getByRole('button', { name: /^Acknowledge/ })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath(`${width}-2-result.png`) })

  const unread = async () => { const all = await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json(); const s = all.threads.find((t: { id: string }) => t.id === id).status5.messages as Record<string, string>; return Object.keys(s).filter((k) => s[k] === 'read') }
  const asking = await unread()
  expect(asking, 'the result alone').toHaveLength(1)
  expect(asking).not.toContain('rp-000000080001')
  await key.click()
  await expect.poll(unread, { message: 'and it is read by its own key' }).toEqual([])
  await expect(result).toBeVisible()
  await expect(box).toContainText('Acknowledged')
  await expect(it.locator('[data-needs-him]')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath(`${width}-3-acknowledged.png`) })
})
