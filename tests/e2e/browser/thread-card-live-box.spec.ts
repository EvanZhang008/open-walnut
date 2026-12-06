/**
 * The boxed card's live words go to the box of the question the running turn answers, never to his
 * next question still waiting in the queue behind it (threads_card_boxes + threads_card_stream;
 * src/core/org/turn-queued.ts, web/src/components/org/card-stream-model.ts answeredByLive).
 *
 * 2026-12-06, found by the builder of the per-message fence: he asked, and while the reply was being
 * written he typed a second question on the same card. The words being written moved to the second
 * question's box until the turn ended, then the stored answer landed under the first.
 *
 * The built page, a real session on the stand-in CLI (tests/providers/mock-claude.mjs): the first
 * reply stops half way at a gate, his second question goes from the card's Follow up and waits in
 * the queue; every frame from his send on, the words are in the first question's box or in none,
 * never in the second's nor in a box of their own. A second test runs a turn of two messages on the thread (its Stop hook sent it on):
 * the box being answered shows both messages' words joined (lib/card-turn.ts joinTurnWords), the
 * queued question's box none of them. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { mainComposer } from './threads-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Seed frames ${STAMP}`
const STILLS = process.env.CARDBOX_STILLS ?? 'test-results/cardbox-stills'
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off', 'threads_card_boxes', 'threads_card_stream']
const START = 'snapshot-clean-turn:Started.'
const FIRST = `The seed frames ${STAMP} go on the south wall:`
const REST = 'they take the most sun there from March on.'
const SECOND_ANSWER = `Glass lids, ${STAMP}, hinged at the back so they prop open.`
const b64 = (lines: string[]) => Buffer.from(lines.join('\n')).toString('base64url')
const firstAsk = (gate: string) => `chunk-delay:60 stream-partial-say:${b64(['Here is where the frames stand.', '', '<walnut-card open="{thread}"/>', `${FIRST} [[gate]]${REST}`, '<walnut-card thread="{thread}" state="answered" title="Seed frames" latest="South wall"/>'])} gate:${gate}`
const secondAsk = `stream-partial-say:${b64(['<walnut-card open="{thread}"/>', SECOND_ANSWER, '<walnut-card thread="{thread}" state="answered" latest="Glass lids"/>'])}`
const made: string[] = []
const NEXT_FIRST = `The cold frame ${STAMP} takes forty seed trays.`
const NEXT_MORE = 'One more thing: line each tray'
const NEXT_REST = ' with newspaper so the soil stays in.'
const NEXT_SECOND = `Peat-free compost, ${STAMP}, sieved fine.`
/** One turn of two messages for the thread, the second stopping half way at the gate. */
const twoMessageAsk = (gate: string) => `chunk-delay:60 stream-partial-saymulti:${b64(['<walnut-card open="{thread}"/>', NEXT_FIRST, '<walnut-card thread="{thread}" state="answered" title="Cold frame" latest="Forty trays"/>', '[[next]]', '<walnut-card open="{thread}"/>', `${NEXT_MORE}[[gate]]${NEXT_REST}`, '<walnut-card thread="{thread}" state="answered" latest="Trays lined"/>'])} gate:${gate}`
const nextSecondAsk = `stream-partial-say:${b64(['<walnut-card open="{thread}"/>', NEXT_SECOND, '<walnut-card thread="{thread}" state="answered" latest="Compost"/>'])}`

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

interface Listed { id: string; queued?: Record<string, string[]>; messages: Array<{ id: string; text: string; answer?: { text: string } }> }

/** A task with threads on, its session started on the stand-in CLI, and its Threads pane open on Home. */
async function openPane(page: Page, request: APIRequestContext, title: string, fixtureRoot: string): Promise<{ task: string; sid: string; pane: Locator; panel: Locator }> {
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id
  made.push(task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()) as { session?: { turnEnds?: { last?: string } } }).session?.turnEnds?.last ?? '', { timeout: 60_000 }).not.toBe('')
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane).toBeVisible()
  return { task, sid, pane, panel }
}

/** How many frames the watcher (watchBoxes) has recorded so far. */
const framesSoFar = (page: Page) => () => page.evaluate(() => (window as unknown as { __in?: string[] }).__in?.length ?? 0)

/** From now on, every frame: the boxes whose live words hold `words` (his message's id, `live` for a box of their own), `-` for none. */
async function watchBoxes(pane: Locator, words: string): Promise<void> {
  await pane.evaluate((root, w) => {
    const win = window as unknown as { __in: string[] }
    win.__in = []
    const frame = () => {
      const at = Array.from(root.querySelectorAll('[data-testid="org-thread-entry"]')).filter((e) => e.querySelector('[data-testid="org-thread-live"]')?.textContent?.includes(w)).map((e) => e.getAttribute('data-entry') ?? '')
      win.__in.push(at.join(',') || '-')
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, words)
}

test('his second question waits in the queue: the words being written stay in the first question\'s box', async ({ page, request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const release = await holdServerFlags(request, walnutHome, { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_kept_by_walnut: true, threads_card_stream: true })
  const gate = `${fixtureRoot}/live-box-gate-${STAMP}`
  fs.rmSync(gate, { force: true })
  try {
    const { task, sid, pane, panel } = await openPane(page, request, `Seed frames ${STAMP}`, fixtureRoot)

    // He asks in the chat; the reply opens its thread's words and stops half way.
    const composer = mainComposer(panel)
    await composer.fill(firstAsk(gate))
    await composer.press('Enter')
    const live = pane.locator('[data-testid="org-thread-entry"] [data-testid="org-thread-live"]')
    await expect(live).toContainText(FIRST, { timeout: 60_000 })
    const card = pane.locator('[data-testid="org-thread"]:has([data-testid="org-thread-live"]):not([data-copy])')
    const id = (await card.getAttribute('data-thread-id'))!
    const read = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
    const q1 = (await read()).messages[0]!.id
    await expect(pane.locator(`[data-testid="org-thread-entry"][data-entry="${q1}"] [data-testid="org-thread-live"]`)).toContainText(FIRST)

    // From his second send on, every frame: in which of his boxes the words being written are.
    await watchBoxes(pane, FIRST)
    // His second question on the same card's Follow up, while the first turn is still being written.
    const own = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    const input = own.getByTestId('org-thread-follow-input')
    await input.fill(secondAsk)
    await own.getByTestId('org-thread-follow-send').click()
    await expect(input).toHaveValue('', { timeout: 20_000 })
    let q2 = ''
    // The server names it as still waiting in the session's queue, and only it.
    await expect.poll(async () => { const t = await read(); q2 = t.messages.find((m) => m.text === secondAsk)?.id ?? ''; return !!q2 && JSON.stringify(t.queued?.[sid]) === JSON.stringify([q2]) }, { timeout: 30_000 }).toBe(true)
    // His second question is drawn as its own box, waiting; the words stay in the first's box.
    await expect(pane.locator(`[data-testid="org-thread-entry"][data-entry="${q2}"]`)).toBeVisible({ timeout: 30_000 })
    await expect(pane.locator(`[data-testid="org-thread-entry"][data-entry="${q2}"] [data-testid="org-thread-live"]`)).toHaveCount(0)
    await expect(pane.locator(`[data-testid="org-thread-entry"][data-entry="${q1}"] [data-testid="org-thread-live"]`)).toContainText(FIRST)
    await expect.poll(framesSoFar(page), { timeout: 10_000 }).toBeGreaterThan(30)
    fs.mkdirSync(STILLS, { recursive: true })
    await own.screenshot({ path: `${STILLS}/Q-live-in-first-while-second-waits.png`, animations: 'disabled' })

    // The first turn ends: its answer under the first; then the second's turn answers the second, in its box.
    fs.writeFileSync(gate, 'open')
    await expect.poll(async () => (await read()).messages.find((m) => m.id === q1)?.answer?.text ?? '', { timeout: 60_000 }).toContain(REST)
    await expect.poll(async () => (await read()).messages.find((m) => m.id === q2)?.answer?.text ?? '', { timeout: 60_000 }).toContain(SECOND_ANSWER)
    await expect(pane.locator(`[data-testid="org-thread-entry"][data-entry="${q2}"]`)).toContainText(SECOND_ANSWER, { timeout: 30_000 })
    await expect(pane.locator(`[data-testid="org-thread-entry"][data-entry="${q1}"]`)).toContainText(REST)
    const frames = await page.evaluate(() => (window as unknown as { __in: string[] }).__in)
    expect(frames.length).toBeGreaterThan(30)
    expect(frames, 'the words being written were in the first question\'s box').toContain(q1)
    expect(frames.filter((f) => f !== q1 && f !== '-'), 'every frame: the words in the first question\'s box or in none; never the second\'s, never a box of their own').toEqual([])
    expect(errors).toEqual([])
  } finally {
    fs.rmSync(gate, { force: true })
    await release(request)
  }
})

// The join rule on the live card (lib/card-turn.ts joinTurnWords): a turn of two messages for the
// thread, his next question queued behind it. Both messages' words are in the first question's box,
// joined; the queued question's box holds none of them, every frame.
test('a turn of two messages while his next question is queued: both messages\' words joined in the box being answered, none in the queued one', async ({ page, request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const release = await holdServerFlags(request, walnutHome, { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_kept_by_walnut: true, threads_card_stream: true })
  const gate = `${fixtureRoot}/live-box-two-gate-${STAMP}`
  fs.rmSync(gate, { force: true })
  try {
    const { task, sid, pane, panel } = await openPane(page, request, `Cold frame ${STAMP}`, fixtureRoot)
    const composer = mainComposer(panel)
    await composer.fill(twoMessageAsk(gate))
    await composer.press('Enter')
    // The second message is being written: the live words are both messages', joined.
    const live = pane.locator('[data-testid="org-thread-entry"] [data-testid="org-thread-live"]')
    await expect(live).toContainText(NEXT_MORE, { timeout: 60_000 })
    const card = pane.locator('[data-testid="org-thread"]:has([data-testid="org-thread-live"]):not([data-copy])')
    const id = (await card.getAttribute('data-thread-id'))!
    const read = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
    const q1 = (await read()).messages[0]!.id
    const inFirst = pane.locator(`[data-testid="org-thread-entry"][data-entry="${q1}"] [data-testid="org-thread-live"]`)
    await expect(inFirst).toContainText(NEXT_FIRST)
    await expect(inFirst).toContainText(NEXT_MORE)
    await watchBoxes(pane, NEXT_FIRST)
    const own = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    const input = own.getByTestId('org-thread-follow-input')
    await input.fill(nextSecondAsk)
    await own.getByTestId('org-thread-follow-send').click()
    await expect(input).toHaveValue('', { timeout: 20_000 })
    let q2 = ''
    await expect.poll(async () => { const t = await read(); q2 = t.messages.find((m) => m.text === nextSecondAsk)?.id ?? ''; return !!q2 && JSON.stringify(t.queued?.[sid]) === JSON.stringify([q2]) }, { timeout: 30_000 }).toBe(true)
    const inSecond = pane.locator(`[data-testid="org-thread-entry"][data-entry="${q2}"]`)
    await expect(inSecond).toBeVisible({ timeout: 30_000 })
    await expect(inSecond.locator('[data-testid="org-thread-live"]')).toHaveCount(0)
    await expect(inSecond).not.toContainText(NEXT_FIRST)
    await expect(inSecond).not.toContainText(NEXT_MORE)
    await expect(inFirst).toContainText(NEXT_FIRST)
    await expect(inFirst).toContainText(NEXT_MORE)
    await expect.poll(framesSoFar(page), { timeout: 10_000 }).toBeGreaterThan(30)
    fs.mkdirSync(STILLS, { recursive: true })
    await own.screenshot({ path: `${STILLS}/Q-two-messages-joined-while-second-waits.png`, animations: 'disabled' })

    // The turn ends: both messages' words under the first; then the second's turn answers the second.
    fs.writeFileSync(gate, 'open')
    await expect.poll(async () => (await read()).messages.find((m) => m.id === q1)?.answer?.text ?? '', { timeout: 60_000 }).toBe(`${NEXT_FIRST}\n\n${NEXT_MORE}${NEXT_REST}`)
    await expect.poll(async () => (await read()).messages.find((m) => m.id === q2)?.answer?.text ?? '', { timeout: 60_000 }).toContain(NEXT_SECOND)
    await expect(inSecond).toContainText(NEXT_SECOND, { timeout: 30_000 })
    await expect(inSecond).not.toContainText(NEXT_FIRST)
    const frames = await page.evaluate(() => (window as unknown as { __in: string[] }).__in)
    expect(frames.length).toBeGreaterThan(30)
    expect(frames, 'the turn\'s words were in the first question\'s box').toContain(q1)
    expect(frames.filter((f) => f !== q1 && f !== '-'), 'every frame: the turn\'s words in the first question\'s box or in none; never the queued one\'s, never a box of their own').toEqual([])
    expect(errors).toEqual([])
  } finally {
    fs.rmSync(gate, { force: true })
    await release(request)
  }
})
