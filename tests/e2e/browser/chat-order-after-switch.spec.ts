/**
 * A task that goes from Claude Code to Codex and back reads as one conversation in the order it
 * happened (web/src/components/sessions/task-stages.ts): what Codex did stands between this session's
 * words before it was left and those after it came back, never above its first message. Its fold says
 * how many turns it holds, the dividers say what went along, and Open shows that session's panel alone.
 *
 * Real pipeline: the mock Claude CLI and the mock ACP agent (Codex's slot), three real switches through
 * the switch route. Only the paging test answers a transcript itself (a session of many turns).
 */
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { isolateUiPrefs } from './todo-panel-helpers'

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

const SHOTS = process.env.PW_SHOTS_DIR
const COLUMNS_KEY = 'open-walnut-home-session-columns'
const litter: { tasks: string[]; sessions: string[] } = { tasks: [], sessions: [] }

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1280, height: 900 })
})
test.afterAll(async ({ request }) => {
  for (const sid of litter.sessions) await request.post(`/api/sessions/${sid}/terminate`).catch(() => undefined)
  for (const id of litter.tasks) await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
})

async function fixtureCwd(request: APIRequestContext): Promise<string> {
  const dirs = (await (await request.get('/api/sessions/working-dirs')).json()) as { dirs: Array<{ cwd: string }> }
  const cwd = dirs.dirs.find((d) => /\/ps-fixture\/projects\/walnut$/.test(d.cwd))?.cwd
  expect(cwd, 'ps-fixture/projects/walnut seed').toBeTruthy()
  return cwd!
}

/** The turn with `words` is over: an answer after them in the session's transcript, and the session idle. */
async function answered(request: APIRequestContext, sid: string, words: string): Promise<void> {
  await expect.poll(async () => {
    const b = (await (await request.get(`/api/v1/sessions/${sid}/transcript?fresh=1`)).json()) as { messages?: Array<{ role: string; text: string }> }
    const rows = b.messages ?? []
    const at = rows.findIndex((m) => m.role === 'user' && m.text.includes(words.split('\n')[0]))
    return at >= 0 && rows.slice(at + 1).some((m) => m.role === 'assistant')
  }, { timeout: 60_000, message: `an answer to "${words}"` }).toBe(true)
}

async function say(request: APIRequestContext, sid: string, text: string): Promise<void> {
  const res = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text } })
  expect(res.ok(), await res.text()).toBe(true)
  await answered(request, sid, text)
}

async function switchTo(request: APIRequestContext, taskId: string, engine: string, text: string): Promise<string> {
  const res = await request.post(`/api/v1/tasks/${taskId}/switch-engine`, { data: { engine, text, wait_ms: 120_000 }, timeout: 150_000 })
  expect(res.ok(), await res.text()).toBe(true)
  const body = (await res.json()) as { state: string; sessionId: string }
  expect(body.state).toBe('done')
  litter.sessions.push(body.sessionId)
  if (text) await answered(request, body.sessionId, text)
  return body.sessionId
}

async function startClaude(request: APIRequestContext, first: string): Promise<{ taskId: string; sid: string }> {
  // MOCK_PERSIST_TURNS: the mock CLI files each turn as its transcript, as the real one does.
  const res = await request.post('/api/sessions/quick-start', { data: { cwd: await fixtureCwd(request), message: `${first} MOCK_PERSIST_TURNS`, engine: 'claude' } })
  expect(res.ok(), await res.text()).toBe(true)
  const { taskId, sessionId } = (await res.json()) as { taskId: string; sessionId: string }
  litter.tasks.push(taskId); litter.sessions.push(sessionId)
  await answered(request, sessionId, first)
  return { taskId, sid: sessionId }
}

async function openColumn(page: Page, sid: string): Promise<Locator> {
  await page.addInitScript(({ key, id }) => {
    try { sessionStorage.setItem(key, JSON.stringify([{ id, locked: false }])) } catch { /* ignore */ }
  }, { key: COLUMNS_KEY, id: sid })
  await page.goto('/')
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toHaveCount(1, { timeout: 30_000 })
  return panel
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' })
}

/** What the chat shows from top to bottom: the person's words, the folds and the dividers. */
const MINE = '.session-msg-user:not(.session-initial-prompt)'
const reads = (panel: Locator): Promise<string[]> => panel.locator('.session-history').evaluate((box, mine) => (
  [...box.querySelectorAll(`${mine}, .task-earlier-toggle, [data-testid="engine-switch-divider"]`)]
    .filter((el) => !el.closest('.task-earlier-body'))
    .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
), MINE)
/** To the top of what the chat drew, as a reader goes there: the button that loads the turns before stands there. */
async function wheelToTop(page: Page, panel: Locator): Promise<void> {
  const box = (await panel.locator('.session-history').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect.poll(async () => { await page.mouse.wheel(0, -4_000); return panel.locator('.session-history').evaluate((el) => el.scrollTop) }).toBe(0)
}
/** Where `loc` stands on the screen once it stands still (an opened fold is brought into view first). */
async function restingY(loc: Locator): Promise<number> {
  let last = NaN
  await expect.poll(async () => { const y = (await loc.boundingBox())!.y; const same = y === last; last = y; return same }, { intervals: [300] }).toBe(true)
  return last
}
/** Where `words` stand in that list, in the order asked. */
const places = (list: string[], words: RegExp[]): number[] => words.map((w) => list.findIndex((t) => w.test(t)))

test('back on Claude Code: each part stands where it ran, its fold counts its turns, and Open shows its panel alone', async ({ page, request }) => {
  const { taskId, sid } = await startClaude(request, 'Plan the garden walk')
  // Long enough that the chat scrolls: a chat that fits its box has no place to hold.
  await say(request, sid, `Add a stop at the lighthouse\n\n${Array.from({ length: 24 }, (_, i) => `- bench ${i + 1}`).join('\n')}`)
  const codex = await switchTo(request, taskId, 'codex', 'Count the steps to the lighthouse')
  await say(request, codex, 'And the steps back')
  expect(await switchTo(request, taskId, 'claude', 'Write the plan down')).toBe(sid)
  expect(await switchTo(request, taskId, 'codex', 'Check the tide times')).toBe(codex)
  expect(await switchTo(request, taskId, 'claude', 'Put the tide times in')).toBe(sid)

  // The list of sessions comes a moment after the chat: its folds land above the line read, which stays.
  let letIn = () => {}
  const held = new Promise<void>((r) => { letIn = r })
  await page.route((url) => url.pathname === `/api/v1/tasks/${taskId}/sessions`, async (route) => { await held; await route.continue() })
  const panel = await openColumn(page, sid)
  const newest = panel.locator('.session-msg-user').filter({ hasText: 'Put the tide times in' })
  await expect(newest).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.session-msg-user').filter({ hasText: 'Plan the garden walk' })).toHaveCount(1)
  const was = await restingY(newest)
  letIn()
  await expect(panel.getByTestId('task-earlier-session')).toHaveCount(2, { timeout: 30_000 })
  const now = await restingY(newest)
  expect(Math.abs(now - was), `the newest message moved from ${was} to ${now}`).toBeLessThan(4)
  const list = await reads(panel)
  await shot(page, 'round-trip-closed')
  const wanted = [
    /^Plan the garden walk/, /^Add a stop at the lighthouse/,
    /^Switched Claude → Codex · the whole conversation went along$/, /^Codex session · Mock GPT Best · 2 turns · /, /^Switched Codex → Claude · .* · the 2 turns it missed went along$/,
    /^Write the plan down/,
    /^Switched Claude → Codex · the 1 turn it missed went along$/, /^Codex session.* · 1 turn · /, /^Switched Codex → Claude · .* · the 1 turn it missed went along$/,
    /^Put the tide times in/,
  ]
  expect(list, list.join('\n')).toHaveLength(wanted.length)
  wanted.forEach((w, i) => expect(list[i], list.join('\n')).toMatch(w))

  // Each fold holds its own part of the one Codex session.
  const [first, second] = [panel.getByTestId('task-earlier-session').nth(0), panel.getByTestId('task-earlier-session').nth(1)]
  await second.locator('.task-earlier-toggle').click()
  await expect(second.getByText('Check the tide times', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(second.getByText('And the steps back', { exact: true })).toHaveCount(0)
  await first.locator('.task-earlier-toggle').click()
  await expect(first.getByText('And the steps back', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(first.getByText('Check the tide times', { exact: true })).toHaveCount(0)
  await shot(page, 'round-trip-open')

  await first.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${codex}"]`)).toHaveCount(1, { timeout: 20_000 })
  // The task's window used to open once the session was read: give it the time it took.
  await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${codex}"] .session-msg-user`).first()).toBeVisible({ timeout: 20_000 })
  // That panel reads in order too: the Claude parts above its first message, between its two parts and after them.
  const there = page.locator(`.main-page-session-column .session-panel[data-session-id="${codex}"]`)
  await expect(there.getByTestId('task-earlier-session')).toHaveCount(3, { timeout: 20_000 })
  const other = (await reads(there)).filter((t) => !t.startsWith('Switched'))
  expect(other.map((t) => (/^Claude session/.test(t) ? 'Claude' : t.replace(/(back|lighthouse|times).*/, '$1'))), other.join('\n'))
    .toEqual(['Claude', 'Count the steps to the lighthouse', 'And the steps back', 'Claude', 'Check the tide times', 'Claude'])
  await expect(page.locator('.task-detail-modal')).toHaveCount(0)
  await shot(page, 'opened-codex')
})

test('back with no message yet: the newest part is the last thing in the chat, and parts side by side are one line', async ({ page, request }) => {
  const { taskId, sid } = await startClaude(request, 'Name the boats')
  await switchTo(request, taskId, 'codex', 'Sort the boats by length')
  const other = await switchTo(request, taskId, 'opencode', 'Paint the longest boat')
  expect(other).toBeTruthy()
  expect(await switchTo(request, taskId, 'claude', '')).toBe(sid)
  const panel = await openColumn(page, sid)
  const group = panel.getByTestId('task-earlier-group')
  await expect(group).toHaveCount(1, { timeout: 30_000 })
  await expect(group.locator('.task-earlier-toggle').first()).toHaveText(/^2 earlier parts · Codex, OpenCode · 2 turns · /)
  // Nothing was said here since: the newest part is open, so the last answer is on screen with no press.
  await expect(group.getByTestId('task-earlier-session')).toHaveCount(2)
  await expect(group.getByTestId('task-earlier-session').last().locator('.session-msg-assistant').last()).toBeInViewport({ timeout: 20_000 })
  await expect(group.getByTestId('task-earlier-session').first().locator('.task-earlier-toggle')).toHaveAttribute('aria-expanded', 'false')
  const open = await reads(panel)
  expect(open.at(-1), open.join('\n')).toMatch(/^Switched OpenCode → Claude /)
  expect(open[0]).toMatch(/^Name the boats/)
  const order = places(open, [/^Name the boats/, /^Switched Claude → Codex/, /^Codex session/, /^Switched Codex → OpenCode/, /^OpenCode session/, /^Switched OpenCode → Claude /])
  expect([...order].sort((a, b) => a - b), open.join('\n')).toEqual(order)
  expect(order, open.join('\n')).not.toContain(-1)
  await shot(page, 'side-by-side-open')
  await group.locator('.task-earlier-toggle').first().click()
  await expect(group.getByTestId('task-earlier-session')).toHaveCount(0)
  await shot(page, 'side-by-side-closed')
})

test('an engine tried and left with no message leaves no line and no gap; a long message reads whole in its part', async ({ page, request }) => {
  const { taskId, sid } = await startClaude(request, 'Count the oars')
  const tried = await switchTo(request, taskId, 'opencode', '')
  expect(await switchTo(request, taskId, 'claude', '')).toBe(sid)
  const log = `Oar log\n\n${'one oar more. '.repeat(3_000)}and the last oar is blue.`
  await say(request, sid, log)
  const panel = await openColumn(page, sid)
  await expect(panel.locator(MINE).filter({ hasText: 'the last oar is blue' })).toBeVisible({ timeout: 30_000 })
  await expect(panel.getByTestId('task-earlier-sessions')).toHaveCount(0)
  await shot(page, 'tried-and-left')

  // In the tried engine's own chat, its two Claude parts are one: nothing stands between them.
  expect(await switchTo(request, taskId, 'opencode', 'Name the blue oar')).toBe(tried)
  const there = await openColumn(page, tried)
  const part = there.getByTestId('task-earlier-session')
  await expect(part).toHaveCount(1, { timeout: 30_000 })
  const list = await reads(there)
  expect(list, list.join('\n')).toHaveLength(3)
  expect(list[0]).toMatch(/^Claude session.* · 2 turns · /)
  expect(list[1]).toMatch(/^Switched Claude → OpenCode · .* · the 1 turn it missed went along$/)
  await part.locator('.task-earlier-toggle').click()
  await expect(part.getByText('the last oar is blue', { exact: false }).first()).toBeVisible({ timeout: 20_000 })
  await shot(page, 'long-message-whole')
})

test('an engine left before anything was said there has no part: the line goes on from the one before it', async ({ page, request }) => {
  const { taskId } = await startClaude(request, 'List the spare sails')
  await switchTo(request, taskId, 'codex', '')
  const panel = await openColumn(page, await switchTo(request, taskId, 'opencode', 'Mend the oldest sail'))
  await expect(panel.getByTestId('task-earlier-session')).toHaveCount(1, { timeout: 30_000 })
  const list = await reads(panel)
  expect(list, list.join('\n')).toHaveLength(3)
  expect(list[0]).toMatch(/^Claude session.* · 1 turn · /)
  expect(list[1]).toMatch(/^Switched Claude → OpenCode · .* · the whole conversation went along$/)
  expect(list[2]).toMatch(/^Mend the oldest sail/)
  await shot(page, 'left-at-once')
})

test('a long part shows its newest turns and a button that brings the ones before, to its first', async ({ page, request }) => {
  const { taskId, sid } = await startClaude(request, 'Start the log')
  const codex = await switchTo(request, taskId, 'codex', 'Keep the log')
  const TURNS = 70
  const t0 = Date.now()
  const rows = Array.from({ length: TURNS }, (_, i) => [
    { role: 'user', text: `Entry number ${i + 1}.`, timestamp: new Date(t0 - (TURNS - i) * 60_000).toISOString() },
    { role: 'assistant', text: `Logged ${i + 1}. ${'The sea was calm. '.repeat(6)}`, timestamp: new Date(t0 - (TURNS - i) * 60_000 + 1000).toISOString() },
  ]).flat()
  // Claude Code's first session, answered as the server pages it: 100 rows, then what is before them.
  await page.route((url) => url.pathname === `/api/v1/sessions/${sid}/transcript`, (route) => {
    const before = new URL(route.request().url()).searchParams.get('before')
    const older = before ? rows.filter((r) => r.timestamp < before) : rows
    return route.fulfill({ json: { version: 1, sessionId: sid, truncated: older.length > 100, messages: older.slice(-100), rich: true, pageable: true } })
  })
  const panel = await openColumn(page, codex)
  const block = panel.getByTestId('task-earlier-session')
  await block.locator('.task-earlier-toggle').click()
  await expect(block.getByText('Entry number 70.')).toHaveCount(1, { timeout: 20_000 })
  await expect(block.getByText('Entry number 1.', { exact: true })).toHaveCount(0)
  const older = block.getByRole('button', { name: 'Load earlier turns' })
  const anchor = block.getByText('Entry number 21.', { exact: true })
  await wheelToTop(page, panel)
  const was = await restingY(anchor)
  await shot(page, 'long-part-before')
  await older.click()
  await expect(block.getByText('Entry number 1.', { exact: true })).toHaveCount(1)
  await expect(older).toHaveCount(0)
  // The rows open above the reader: what they read stays where it was (the button itself is gone).
  expect(Math.abs(await restingY(anchor) - was)).toBeLessThan(4)
  await block.getByText('Entry number 1.', { exact: true }).scrollIntoViewIfNeeded()
  await shot(page, 'long-part-start')
})

test('a long chat loaded in pages: the other engine\'s part comes with the rows around it, and nothing read moves', async ({ page, request }) => {
  const { taskId, sid } = await startClaude(request, 'Open the ledger')
  await switchTo(request, taskId, 'codex', 'Rule the columns')
  expect(await switchTo(request, taskId, 'claude', 'Head the columns')).toBe(sid)
  const ENTRIES = 24
  for (let i = 1; i <= ENTRIES; i++) await say(request, sid, `Ledger line ${i} of the day`)
  const panel = await openColumn(page, sid)
  const mine = (text: string) => panel.locator(MINE).filter({ hasText: text })
  await expect(mine(`Ledger line ${ENTRIES} of`)).toBeVisible({ timeout: 30_000 })
  const older = panel.getByRole('button', { name: 'Load earlier turns' })
  await expect(older).toHaveCount(1)
  // Its place is in the rows not drawn yet: no fold over the newest turns, and no jump when it comes.
  await expect(panel.getByTestId('task-earlier-session')).toHaveCount(0)
  for (let i = 0; i < 8 && await older.count(); i++) {
    await wheelToTop(page, panel)
    const top = panel.locator(MINE).first()
    const words = (await top.textContent())!.match(/Ledger line \d+ of|Head the columns/)![0]
    const was = await restingY(mine(words))
    await older.click()
    await expect.poll(async () => (await panel.locator(MINE).first().textContent())!.includes(words)).toBe(false)
    expect(Math.abs(await restingY(mine(words)) - was), words).toBeLessThan(4)
  }
  const list = await reads(panel)
  expect(list[0]).toMatch(/^Open the ledger/)
  expect(list[1]).toMatch(/^Switched Claude → Codex/)
  expect(list[2]).toMatch(/^Codex session.* · 1 turn · /)
  expect(list[3]).toMatch(/^Switched Codex → Claude/)
  expect(list[4]).toMatch(/^Head the columns/)
  expect(list[5]).toMatch(/^Ledger line 1 of/)
  await shot(page, 'long-chat-start')
})

for (const beside of [true, false]) {
  test(`words sent from an earlier session show at once in the chat they went to, ${beside ? 'open beside it' : 'closed by then'}, however long its engine takes`, async ({ page, request }) => {
    const { taskId, sid } = await startClaude(request, 'Plan the harbour tour')
    const codex = await switchTo(request, taskId, 'codex', `Count the buoys\n\n${Array.from({ length: 40 }, (_, i) => `- buoy ${i + 1}`).join('\n')}`)
    const panel = await openColumn(page, codex)
    const fold = panel.getByTestId('task-earlier-session').first()
    await expect(fold).toBeVisible({ timeout: 30_000 })
    // Read from further up, where the earlier session's fold stands: the chat keeps that place for its next opening.
    await wheelToTop(page, panel)
    await fold.getByRole('button', { name: 'Open', exact: true }).click()
    const earlier = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
    await expect(earlier).toHaveCount(1, { timeout: 20_000 })
    await expect(earlier.locator('.session-msg-user').first()).toBeVisible({ timeout: 20_000 })
    if (!beside) {
      await panel.getByRole('button', { name: 'Close session panel' }).first().click()
      await expect(panel).toHaveCount(0)
    }
    const name = `sent-from-earlier-${beside ? 'beside' : 'alone'}`
    await shot(page, `${name}-1-open`)
    const box = earlier.locator('.chat-input-textarea')
    await box.fill('engine-goes-quiet: name the red buoy')
    await box.press('Enter')
    await expect(earlier).toHaveCount(0, { timeout: 20_000 })
    const mine = panel.locator('.session-msg-user').filter({ hasText: 'name the red buoy' })
    await expect(mine).toHaveCount(1, { timeout: 5_000 })
    await expect(mine).toBeInViewport()
    await shot(page, `${name}-2-sent`)
    // Still there, and only once, after the next read of the queue, which no longer lists what the engine took.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(async () => mine.evaluateAll((els) => els.map((el) => !!el.closest('.session-msg-delivered') || !el.closest('[data-queue-id]')))).toEqual([true])
    await expect(mine).toBeInViewport()
    await shot(page, `${name}-3-later`)
  })
}

test('a narrow window reloaded shows its own task from the first frame, not the one another window opened since', async ({ page, request }) => {
  const mine = await startClaude(request, 'Sort the seed packets')
  const other = await startClaude(request, 'Mend the garden fence')
  const open = async (on: Page, title: string, sid: string) => {
    await on.locator('#home-task-navigation').getByText(title).first().click()
    await expect(panelOf(on, sid)).toBeVisible({ timeout: 30_000 })
  }
  const panelOf = (on: Page, sid: string) => on.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await page.goto('/')
  await open(page, 'Sort the seed packets', mine.sid)
  await page.setViewportSize({ width: 700, height: 800 })
  await expect(panelOf(page, mine.sid)).toBeInViewport()
  const second = await page.context().newPage()
  await second.setViewportSize({ width: 1280, height: 900 })
  await second.goto('/')
  await open(second, 'Mend the garden fence', other.sid)
  // Both windows keep their columns in one place: with this one closed over there, only the address still names it.
  if (await panelOf(second, mine.sid).count()) await panelOf(second, mine.sid).getByRole('button', { name: 'Close session panel' }).first().click()
  await expect(panelOf(second, mine.sid)).toHaveCount(0)
  await expect.poll(() => second.evaluate(() => localStorage.getItem('open-walnut-layout:home-columns'))).not.toContain(mine.sid)
  // A slow server: the list of tasks comes long after the page.
  let letIn = () => {}
  const held = new Promise<void>((r) => { letIn = r })
  await page.route((url) => url.pathname.startsWith('/api/tasks'), async (route) => { await held; await route.continue().catch(() => undefined) })
  await page.reload()
  await expect(page.locator('.main-page-session-column .session-panel:visible').first()).toBeVisible({ timeout: 30_000 })
  await shot(page, 'narrow-reload')
  await expect(panelOf(page, other.sid).filter({ visible: true })).toHaveCount(0)
  await expect(panelOf(page, mine.sid)).toBeInViewport()
  letIn()
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 45_000 })
  await expect(panelOf(page, mine.sid)).toBeInViewport()
  await second.close()
})
