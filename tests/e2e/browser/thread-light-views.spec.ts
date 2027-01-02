/**
 * The card that reads like a chat (threads_light_card) is one look in every place that draws it, at 1568 and 390 px, made-up garden threads:
 *  1. In the List and By conversation a thread with one Request greys whole at a press on Acknowledge or on an option: it stays as tall, on the
 *     same ground, in the same frame; its options keep their edge and their numbers, and its foot says "Undo" and then "Acknowledged".
 *  2. The card of a task below has no second way to fold it and no line under its options, so a pick makes it no shorter.
 *  3. In the Card view what he handled in a Request is behind the one line "Acknowledged", and his own answer has the number after the options; that number's key writes it.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.LIGHT_VIEWS_OUT ?? 'test-results/thread-light-views'
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view', 'threads_pop_up', 'threads_light_card'])]
const WIDTHS = [1568, 390] as const, VIEWS = ['List', 'By conversation', 'below', 'Card'] as const
type View = (typeof VIEWS)[number]
const CASES = VIEWS.flatMap((view) => WIDTHS.map((w) => ({ view, w })))
const leads: Array<{ project: string; lead: string }> = [], made: string[] = []
let release: RestoreServerFlags | undefined
test.setTimeout(180_000)

const hex = (k: number, n: number) => `${k.toString(16)}${n}`
const GATE = (k: number) => `th-0ea${hex(k, 1)}0000000`, HOSE = (k: number) => `th-0ea${hex(k, 2)}0000000`
function threads(k: number): { gate: unknown; hose: unknown } {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const thread = (id: string, title: string, messages: unknown[], more: Record<string, unknown> = {}) => ({ id, title, titled: true, state: 'answered', createdAt: ago(900), updatedAt: ago(4), messages, ...more })
  const ask = { ask: 'Which gate do we take?', askId: `ask-0ea${hex(k, 1)}`, text: 'Both fit the posts. The oak one lasts longer.' }
  const handled = { id: `rp-0ea${hex(k, 1)}00001`, name: 'A1', at: ago(70), filedAt: ago(70), kind: 'answer', from: 'answer', placed: true, text: 'The posts are measured.', acted: { how: 'ack', at: ago(69) } }
  return {
    gate: thread(GATE(k), 'A garden gate', [{ id: `tm-0ea${hex(k, 1)}00001`, at: ago(80), text: 'The old gate is rotten, what now?', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Pick a new gate', replies: [
      ...(k % 8 >= 6 ? [handled] : []), { id: `rp-0ea${hex(k, 1)}00002`, name: 'A2', at: ago(60), filedAt: ago(60), kind: 'ask', from: 'ask', placed: true, text: ask.text, ask: ask.ask, askId: ask.askId, options: ['Oak', 'Larch'] }] }],
    { state: 'needs', ask: ask.ask, askId: ask.askId, needsAt: ago(60), reply: ask.text, replyAt: ago(60), options: [{ id: 'o1', label: 'Oak', recommended: true }, { id: 'o2', label: 'Larch' }], user_kind: 'user_own', user_kind_why: 'Only the user knows which gate he likes' }),
    hose: thread(HOSE(k), 'The hose', [{ id: `tm-0ea${hex(k, 2)}00001`, at: ago(90), text: 'Is the hose mended?', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Mend the hose', replies: [{ id: `rp-0ea${hex(k, 2)}00001`, name: 'A1', at: ago(85), filedAt: ago(85), kind: 'answer', from: 'answer', placed: true, text: 'The hose is mended and back on its hook.' }] }]),
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  fs.mkdirSync(OUT, { recursive: true })
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_pop_up: true })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  const put = (task: string, all: unknown[]) => fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads: all }))
  const task = async (data: Record<string, unknown>) => { const { id } = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { source: 'local', ...data })).task; made.push(id); return id }
  for (const [k, { view }] of CASES.entries()) {
    const project = `Light views ${STAMP} ${k}`, { gate, hose } = threads(k)
    await task({ title: `Dig the beds ${k}`, project })
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    put(lead, view === 'below' ? [hose] : [gate, hose])
    if (view === 'below') { const child = await task({ title: 'Fruit cage', project, parent_task_id: lead }); await send(request, 'patch', `/api/tasks/${child}`, { threads_on: true }); put(child, [gate]) }
    leads.push({ project, lead })
    await startNode(request, lead)
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made) await removeTask(request, id) })

async function open(page: Page, k: number, view: View, w: number): Promise<Locator> {
  await preparePage(page, w < 500 ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1100, theme: 'light' }, FLAGS)
  await openLead(page, leads[k]!.project, HOSE(k))
  if (w < 500) await page.setViewportSize({ width: w, height: 900 }); else await page.getByTestId('org-rail-fullscreen').click()
  if (view === 'By conversation') {
    await at(page, 'org-threads-view-time').click()
    if (w < 500) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
  }
  if (view === 'Card') await at(page, 'org-threads-view-card').click()
  const card = view === 'Card' ? at(page, 'one-card-list').locator('.thread-light') : at(page, view === 'By conversation' ? 'thread-time-item' : 'org-thread').and(page.locator(`[data-thread-id="${GATE(k)}"]`)).first()
  if (view === 'Card') for (let i = 0; i < 4 && !(await card.getByText('Pick a new gate').count()); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) }
  await card.scrollIntoViewIfNeeded()
  await framesDrawn(page, 20)
  return card
}
/** What of the card's frame, its options and its foot is drawn, as the browser has it. */
const look = (card: Locator) => card.evaluate((el) => {
  const shows = (x: Element | null, pseudo?: string) => { const s = x && getComputedStyle(x, pseudo); return !!s && s.visibility === 'visible' && s.display !== 'none' && s.opacity !== '0' }
  const group = el.querySelector('.light-choices'), s = getComputedStyle(el), at = (x: Element | null | undefined) => x?.getBoundingClientRect()
  const field = [...el.querySelectorAll('.light-choices :is(.light-own-reply, .org-answer-words)')][0] ?? null
  // One colour is written in more than one way: painted, it is four numbers.
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const paint = (c: string) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); return [...pen.getImageData(0, 0, 1, 1).data].join(' ') }
  const words = [...el.querySelectorAll('.org-thread-box-end *, .light-foot *, .org-thread-entry-meta *')].filter((x) => /^(Undo|Acknowledged)$/.test(x.textContent!.trim()) && ![...x.children].some((y) => y.textContent!.trim()) && shows(x) && at(x)!.width > 4 && at(x.parentElement)!.width > 4).sort((a, b) => at(a)!.left - at(b)!.left).map((x) => x.textContent!.trim())
  return { tall: Math.round(at(el)!.height), ground: paint(s.backgroundColor), edge: `${s.borderTopWidth} ${paint(s.borderTopColor)}`, box: [...el.querySelectorAll('.is-request, .is-decision')].map((x) => paint(getComputedStyle(x).backgroundColor)).every((c) => c.endsWith(' 0') || c === paint(s.backgroundColor)), group: shows(group), number: shows(field, '::before') && getComputedStyle(field!, '::before').content !== 'none', words }
})

for (const [k, { view, w }] of CASES.entries()) {
  if (view === 'Card') test(`${view}, ${w}: what he handled is one line, and his own answer has the number after the options`, async ({ page }) => {
    const card = await open(page, k, view, w)
    await expect(card.getByText('The posts are measured.')).toHaveCount(0)
    await expect(card.locator('.org-request-fold-key')).toHaveText(/^Acknowledged/)
    await card.screenshot({ path: `${OUT}/card-${w}.png` })
    await expect.poll(() => card.locator('.light-choices .org-answer-words').evaluate((el) => getComputedStyle(el, '::before').counterIncrement)).toContain('light-option')
    await at(page, 'one-card-body').focus()
    await page.keyboard.press('3')
    await expect(card.locator('.light-choices textarea')).toBeFocused()
  })
  else test(`${view}, ${w}: one Request handled is as tall, as framed and as full as it was`, async ({ page }) => {
    const card = await open(page, k, view, w), was = await look(card)
    expect(was, 'as it waits').toMatchObject({ group: true, number: true, box: true })
    if (view === 'below') { await expect(card.getByTestId('org-thread-close')).toHaveCount(0); await expect(card.getByTestId('org-thread-goes-to').first()).toHaveCSS('width', '1px') }
    await card.screenshot({ path: `${OUT}/${view.replace(' ', '-')}-${w}-0.png` })
    await card.getByTestId('org-thread-decision-ack').click()
    await expect.poll(async () => (await look(card)).words, { message: 'its foot' }).toEqual(['Undo', 'Acknowledged'])
    await framesDrawn(page, 20)
    await card.screenshot({ path: `${OUT}/${view.replace(' ', '-')}-${w}-1-ack.png` })
    expect(await look(card)).toEqual({ ...was, words: ['Undo', 'Acknowledged'] })
    await card.getByText('Undo', { exact: true }).click()
    await expect(card.getByTestId('org-thread-decision-ack')).toBeVisible()
    await card.getByTestId('org-answer-option').first().click()
    await framesDrawn(page, 20)
    await card.screenshot({ path: `${OUT}/${view.replace(' ', '-')}-${w}-2-pick.png` })
    // A pick has its Undo too (pick-undo.tsx).
    expect(await look(card), 'picked').toEqual({ ...was, words: ['Undo', 'Acknowledged'] })
  })
}
