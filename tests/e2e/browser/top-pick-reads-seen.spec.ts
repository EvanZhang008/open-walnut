/**
 * A pick on an option in the card above a chat reads the answers of its Request that were on the screen, and no other
 * (web/src/components/org/had-on-screen.ts). That card draws one message and counts the rest, or floats whole from the one row with
 * some answers under its view: what was never in sight stays unread in the store, is still his to read in the List, and the bar over
 * the card leads there. At 1568 and 390 px, for a decision with an id and one with none; `plain card` is the one with
 * threads_card_boxes off, as a new install has it. What was in sight is told by the page's own pixels, sampled frame by frame, never
 * by the code under test. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { closeMenus, pickMode } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { firstTurnOver, nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { TIME_SERVER_ON } from './thread-time-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.TOP_PICK_OUT ?? 'test-results/top-pick-reads-seen'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep', 'top_thread', 'threads_chat_cards', 'threads_modes', 'reply_thread_line']
const SERVER_ON = { ...TIME_SERVER_ON, threads_request_response: true, threads_card_boxes: true, threads_reply_is_card: true, threads_reply_tag: true, threads_answer_before_ask: true, threads_choice_reads_box: true, threads_layers: true }
const SIZES = [[1568, 995], [390, 844]] as const, FORMS = ['card', 'row', 'plain card'] as const, IDS = ['an id', 'no id'] as const
const CASES = FORMS.flatMap((form, f) => SIZES.flatMap(([w, h], s) => IDS.map((named, i) => ({ form, w, h, named, n: `${f}${s}${i}` }))))
const TREES = ['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elder', 'Fir', 'Gean', 'Hazel'], first = (tree: string) => `${tree} was looked at.`
const ASK = 'Larch or oak for the raised bed?'
const idOf = (n: string) => `th-0d1c${n}00000`, otherOf = (n: string) => `th-0d1c${n}0000f`
// One clock for both writes of a thread: an answer whose time moves has said more since.
const NOW = Date.now(), ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

const made: string[] = []
let release: RestoreServerFlags | undefined, home = ''
test.describe.configure({ mode: 'parallel' })
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(PORT)).walnutHome
  release = await holdServerFlags(request, home, SERVER_ON)
  fs.mkdirSync(OUT, { recursive: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/** The lead of a new project. */
async function leadOf(request: APIRequestContext, name: string): Promise<string> {
  const project = `Raised bed ${name} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Build the raised bed', project, source: 'local' })).task.id)
  const { id } = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task
  made.push(id)
  return id
}

/** A thread with eight long answers he has not read, and, once `asks`, the decision the node put under them. A second one, which waits on nobody. */
function threadsAs(n: string, sid: string, named: boolean, plain: boolean, asks: boolean): unknown[] {
  const filed = (k: number, min: number, more: object) => ({ id: `rp-0d1c${n}00${k}`, name: `A${k}`, at: ago(min), filedAt: ago(min), placed: true, ...more })
  const answers = TREES.map((tree, i) => filed(i + 1, 30 - i, { kind: 'answer', from: 'answer', text: [first(tree), ...Array.from({ length: 5 }, (_, p) => `${tree}, note ${p + 1}: it was looked at on Monday and again on Thursday after the rain, and what was found is written here in one plain sentence.`)].join('\n\n') }))
  const id = named ? { askId: `ask-${n}` } : {}
  const question = filed(9, 5, { kind: 'ask', from: 'ask', text: 'Larch is cheaper; oak lasts longer.', ask: ASK, options: ['Larch', 'Oak'], choices: ['Larch', 'Oak'].map((label, i) => ({ id: `o-${i}`, label })), ...id })
  const his = { id: `tm-0d1c${n}000a`, at: ago(40), text: 'How do the trees stand?', asks: 'Trees', via: 'chat', sid, readsNothing: true, req: 1, round: 'A', replies: [...answers, ...(asks ? [question] : [])],
    // The newest one on his message too, as the store keeps it: a card without boxes draws that.
    ...(plain ? { answer: { text: answers.at(-1)!.text, at: answers.at(-1)!.at, sid } } : {}) }
  const thread = { id: idOf(n), title: `Wood for the bed ${n}`, titled: true, createdAt: ago(60), updatedAt: ago(asks ? 5 : 20), user_kind: 'user_own', user_kind_why: 'Only he knows the garden', messages: [his] }
  return [
    { ...thread, ...(asks ? { state: 'needs', ask: ASK, needsAt: ago(5), options: ['Larch', 'Oak'].map((label, i) => ({ id: `o-${i}`, label })), ...id } : { state: 'answered' }) },
    { id: otherOf(n), title: `Compost ${n}`, titled: true, state: 'working', createdAt: ago(70), updatedAt: ago(65), messages: [{ id: `tm-0d1c${n}000b`, at: ago(69), text: 'Turn the compost', via: 'chat', sid, readsNothing: true }] },
  ]
}

/** From now on, how many frames each answer's first line had a clear pixel on the screen, by its words. */
const watchSight = (page: Page) => page.evaluate((lines) => {
  const frames: Record<string, number> = Object.fromEntries(lines.map((l) => [l, 0]))
  ;(window as unknown as { sight: typeof frames }).sight = frames
  const look = (): void => {
    const hit = new Set<string>()
    for (const p of document.querySelectorAll('.top-thread p, .top-row-float p')) {
      // Every paragraph of an answer begins with its tree.
      const line = lines.find((l) => p.textContent!.startsWith(l.split(' ')[0]!))
      if (!line) continue
      const r = p.getBoundingClientRect(), clear = (y: number): boolean => { const at = document.elementFromPoint(r.left + 8, y); return !!at && p.contains(at) }
      if (hit.has(line) || r.height <= 0) continue
      for (let y = Math.max(r.top, 0) + 2; y < Math.min(r.bottom, innerHeight); y += 4) if (clear(y)) { hit.add(line); frames[line]! += 1; break }
    }
    requestAnimationFrame(look)
  }
  look()
}, TREES.map(first))
const sight = (page: Page) => page.evaluate(() => (window as unknown as { sight: Record<string, number> }).sight)

/** The answers the store has as not read, by their first line. */
async function unread(request: APIRequestContext, task: string, id: string): Promise<string[]> {
  const { threads } = (await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ kind: string; text: string; acted?: unknown }> }> }> }
  return threads.find((t) => t.id === id)!.messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind !== 'ask' && !r.acted).map((r) => r.text.split('\n')[0]!)
}
const saidIn = async (request: APIRequestContext, task: string, id: string): Promise<string[]> => ((await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === id)!.messages.map((m) => m.text)

for (const { form, w, h, named, n } of CASES) test(`above the chat, ${form === 'row' ? 'the card the row floats' : `the ${form}`}, ${w}, a decision with ${named}: a pick leaves the answers that were never on the screen to be read`, async ({ page, request }) => {
  const task = await leadOf(request, n), sid = await firstTurnOver(request, home, task), id = idOf(n)
  const still = (name: string) => page.screenshot({ path: `${OUT}/${form.replace(' ', '-')}-${w}-${named.replace(' ', '-')}-${name}.png`, animations: 'disabled' })
  writeLeadThreads(home, task, threadsAs(n, sid, named === 'an id', form === 'plain card', false))
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, form === 'row' ? [...PAGE_ON, 'threads_light_card'] : PAGE_ON.filter((f) => form === 'card' || f !== 'threads_card_boxes'), form === 'plain card' ? ['threads_card_boxes'] : [])
  await seedColumns(page, [sid])
  await loadHome(page)
  // From the first card on: the boxed one stands there for a moment before the chat's own cards are picked.
  await watchSight(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await pickMode(page, panel, form === 'row' ? 'cards' : 'on')
  await closeMenus(page)
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-form', form === 'row' ? 'row' : 'card', { timeout: 60_000 })
  await expect(top).toHaveAttribute('data-thread-id', id)
  if (form === 'row') await top.getByTestId('top-thread-row-title').click()
  const card: Locator = form === 'row' ? page.locator('.top-row-float') : top.locator(`[data-thread-id="${id}"]`).first()
  // He reads what the card shows as it stands: one answer, or the first ones of the whole card.
  await expect.poll(async () => Math.max(...Object.values(await sight(page))), { message: 'an answer is in sight' }).toBeGreaterThan(60)
  await still('1-reads')

  // The node puts its decision under them. Any write of the task's threads has the page read them anew.
  writeLeadThreads(home, task, threadsAs(n, sid, named === 'an id', form === 'plain card', true))
  await nodeSays(request, task, otherOf(n), { latest: 'Half of it is turned' })
  const option = card.getByTestId('org-answer-option').filter({ hasText: 'Larch' }).last()
  await expect(option).toBeVisible({ timeout: 30_000 })
  if (form === 'plain card') await expect(card.locator('.org-thread-box'), 'it draws no boxes').toHaveCount(0)
  await option.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  await framesDrawn(page, 30)
  await still('2-asked')
  const before = await sight(page)
  expect(await unread(request, task, id), 'nothing is read before he picks').toEqual(TREES.map(first))
  const place = await option.boundingBox()
  await option.click()
  await framesDrawn(page, 3)
  // The card moves nothing at the press.
  if (await option.count() && await option.isVisible()) expect((await option.boundingBox())!.y).toBeCloseTo(place!.y, 0)
  await expect.poll(() => saidIn(request, task, id), { timeout: 30_000 }).toContain('Larch')

  const never = TREES.map(first).filter((l) => !before[l]), had = TREES.map(first).filter((l) => before[l]! > 60)
  expect(never.length, 'some answers were never in sight').toBeGreaterThan(1)
  expect(had.length, 'and some were').toBeGreaterThan(0)
  await expect.poll(async () => (await unread(request, task, id)).filter((l) => had.includes(l)), { message: 'what was in sight is read with the pick' }).toEqual([])
  expect((await unread(request, task, id)).filter((l) => never.includes(l)), 'what was never in sight stays unread in the store').toEqual(never)
  await framesDrawn(page, 60)
  await still('3-picked')

  // The thread stays above the chat for them, and Show all goes to the List, where each is his to read as before.
  await expect(top).toHaveAttribute('data-thread-id', id)
  await (form === 'row' ? top.getByTestId('top-thread-row-title').press('Escape') : Promise.resolve())
  await top.getByTestId('top-thread-whole').click()
  const whole = page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).filter({ visible: true }).last()
  await expect(whole).toBeVisible({ timeout: 30_000 })
  // Without boxes the List says no status of each answer: the store's word, above, is all there is.
  if (form !== 'plain card') await expect.poll(() => whole.evaluate((el, lines) => lines.filter((l) => [...el.querySelectorAll('p')].some((p) => p.textContent === l && !!p.closest('[data-said-at]')?.hasAttribute('data-needs-him'))), never), { message: 'and the List draws them as his to read' }).toEqual(never)
  await still('4-list')
})
