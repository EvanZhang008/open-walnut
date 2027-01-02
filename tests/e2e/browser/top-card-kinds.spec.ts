/**
 * Every kind of card above a chat is the lighter card of the Threads list (threads_light_card): a result to read, a decision, a letter,
 * a choice of a Board, and a task's report question with one pick or a tick list, with Threads on and off.
 *
 *   1. Each of its parts is the list's own: the name, his bubble, the question, the numbered options in one frame with his own row last,
 *      the time at the left of the last row and Acknowledge at its right, the red dot in the margin. Read off the page beside the same
 *      card in the list: the same classes, type, corners and edges.
 *   2. It takes at most half of what he sees, and the question, the first option, his own row and Acknowledge stand in it.
 *   3. After his answer it stands in the same look, his pick marked, and no part of it over another.
 *
 * Real: the fixture server, a mock CLI session, the threads, inbox, Board and report routes. TOP_KINDS_SHOTS=<dir> writes pictures.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, presetPanelMode, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { holdPanelCountLock } from './panel-count-lock'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { backButton } from './phone-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { crowded } from './thread-light-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden kinds ${STAMP}`
const SHOTS = process.env.TOP_KINDS_SHOTS
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off', 'threads_card_boxes', 'top_thread', 'threads_ack_stays', 'chat_glass_edges', 'threads_light_card']
const WHY = 'Hornbeam keeps its leaves through winter and takes hard pruning; beech is slower and dearer. '
const HEAP = 'The heap is ready. It smells of earth, and the worms have left it.'
const SIZES = { desk: { width: 1568, height: 995 }, phone: { width: 390, height: 844 }, small: { width: 320, height: 844 } } as const
type Size = keyof typeof SIZES

interface Who { id: string; sid: string; name: string }
const made: string[] = []
let release: RestoreServerFlags | null = null
/** A lead with a result, a decision, a letter and a Board's choice, each by the thread that is it: the second is answered on the phone; and a task each for a report's question. */
interface Lead extends Who { kinds: Record<'told' | 'decision' | 'letter' | 'choice', string> }
let looked: Lead, answered: Lead
/** A report's question, a task each. */
const reports: Record<string, Who> = {}

test.describe.configure({ mode: 'default' })
test.setTimeout(420_000)
test.use({ actionTimeout: 20_000 })
holdPanelCountLock('test')

const json = async (request: APIRequestContext, url: string) => (await request.get(url)).json()
async function task(request: APIRequestContext, fixtureRoot: string, title: string, threads: boolean, before?: (id: string) => void): Promise<Who> {
  const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id
  made.push(id)
  before?.(id)
  await send(request, 'patch', `/api/tasks/${id}`, { threads_on: threads })
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `snapshot-clean-turn:The beds stand as they stood on Monday. ${WHY.repeat(8)}`, taskId: id })
  let sid = ''
  await expect.poll(async () => (sid = (await json(request, `/api/tasks/${id}`)).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => JSON.stringify(await json(request, `/api/v1/sessions/${sid}/history?tail=80`)), { timeout: 90_000 }).toContain('The beds stand')
  await expect.poll(async () => ((await json(request, `/api/tasks/${id}`)).task?.status_report?.state ?? '') as string, { timeout: 90_000 }).not.toBe('')
  return { id, sid, name: title }
}

async function leads(request: APIRequestContext, walnutHome: string, fixtureRoot: string, n: number): Promise<Lead> {
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  const ask = 'Which hedge do we plant along the north fence?', askId = `ask-00000000f${n}02`, options = [['Hornbeam', 'In stock, two days to plant'], ['Beech', 'Slower, and dearer by a third'], ['Privet', 'Cheap, cut three times a year']]
  const kinds: Lead['kinds'] = { told: `th-00000000f${n}01`, decision: `th-00000000f${n}02`, letter: '', choice: '' }
  const lead = await task(request, fixtureRoot, `Garden lead ${n} ${STAMP}`, true, (id) => {
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${id}.json`, JSON.stringify({ version: 1, taskId: id, threads: [
      { id: kinds.told, title: `Compost for the beds ${STAMP}`, titled: true, state: 'answered', latest: 'The heap is ready to spread', reply: HEAP, replyAt: at(40), createdAt: at(200), updatedAt: at(40),
        messages: [{ id: `tm-00000000f${n}11`, at: at(50), text: 'How is the compost?', via: 'chat', readsNothing: true, replies: [{ id: `rp-00000000f${n}11`, name: 'A1', at: at(40), filedAt: at(40), placed: true, kind: 'answer', from: 'answer', text: HEAP }], answer: { text: HEAP, at: at(40) } }] },
      { id: kinds.decision, title: `North fence ${STAMP}`, titled: true, state: 'needs', latest: 'Three hedges fit the fence', ask, askId, reply: WHY, replyAt: at(20), needsAt: at(20), options: options.map(([label, detail], k) => ({ id: `o${k + 1}`, label, detail, ...(k ? {} : { recommended: true }) })), createdAt: at(190), updatedAt: at(20),
        messages: [{ id: `tm-00000000f${n}21`, at: at(30), text: 'What do we plant along the fence?', via: 'chat', readsNothing: true, replies: [{ id: `rp-00000000f${n}21`, name: 'A1', at: at(20), filedAt: at(20), placed: true, kind: 'ask', from: 'ask', text: WHY, ask, askId, options: options.map(([l]) => l) }] }] },
    ] }))
  })
  const caller = { 'x-walnut-caller-sid': lead.sid }
  const sent = await request.post('/api/v1/human-inbox', { headers: caller, data: { subject: `Open the garden gate this weekend ${n} ${STAMP}?`, type: 'action_required', markdown: 'The paths are dry now and the gate has its first coat of paint.', actions: [{ id: 'closed', label: 'Keep it closed', recommended: true }, { id: 'open', label: 'Open it' }], user_kind: 'user_own', user_kind_why: 'He decides who visits the garden' } })
  expect(sent.ok(), await sent.text()).toBe(true)
  await send(request, 'put', `/api/v1/tasks/${lead.id}/board`, { html: `<html><body><h1>Orchard</h1><walnut-choice id="net-when" title="Net the cherries now or in May ${n} ${STAMP}?" options="now:Now,may:In May" recommended="may"></walnut-choice></body></html>` })
  for (const kind of ['letter', 'choice'] as const) await expect.poll(async () => (kinds[kind] = ((await json(request, `/api/v1/tasks/${lead.id}/threads`)) as { threads: Array<{ id: string; letter?: unknown; choice?: unknown }> }).threads.find((t) => !!t[kind])?.id ?? ''), { timeout: 30_000 }).not.toBe('')
  return { ...lead, kinds }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, { ask_threads: true, action_needed_everywhere: true, brief_off: true, letters_as_threads: true, threads_request_response: true, threads_light_card: true })
  looked = await leads(request, walnutHome, fixtureRoot, 1)
  answered = await leads(request, walnutHome, fixtureRoot, 2)
  for (const [kind, threads, form] of [['report', true, 'single'], ['ticks', true, 'multi'], ['report-off', false, 'single'], ['ticks-off', false, 'multi']] as const) {
    const who = reports[kind] = await task(request, fixtureRoot, `Bulbs ${kind} ${STAMP}`, threads)
    await send(request, 'patch', `/api/tasks/${who.id}`, { phase: 'NEED_ACTION' })
    await send(request, 'put', `/api/v1/tasks/${who.id}/report`, { state: 'needs', ask: `Which bulbs go in the front bed ${STAMP}?`, ask_more: WHY, ask_kind: form, ask_options: ['Snowdrops', 'Crocuses', 'Daffodils'].map((label, k) => ({ label, detail: `Bulb ${k + 1}, in the shed` })), user_kind: 'user_own', user_kind_why: 'It is his own garden.' })
    await expect.poll(async () => ((await json(request, `/api/tasks/${who.id}`)).task?.user_status?.actions ?? []).some((a: { kind: string; threadId?: string }) => a.kind === 'ask' && !!a.threadId), { timeout: 60_000 }).toBe(true)
  }
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made) await removeTask(request, id)
})

async function openTop(page: Page, size: Size, who: Who): Promise<{ panel: Locator; top: Locator; card: Locator }> {
  await page.setViewportSize(SIZES[size])
  await isolateUiPrefs(page)
  await pinPageFlags(page, dailyPageFlags(ON))
  await seedColumns(page, [who.sid])
  let panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${who.sid}"]`)
  if (size === 'desk') { await presetPanelMode(page, '1'); await loadHome(page) } else {
    await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
    await page.waitForLoadState('load')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    await page.getByRole('button', { name: new RegExp(`^${who.name}`) }).first().click()
    panel = page.locator(`.session-panel.is-phone-layer[data-session-id="${who.sid}"]`)
  }
  const top = panel.getByTestId('session-top'), card = top.getByTestId('org-thread')
  await expect(card).toBeVisible({ timeout: 60_000 })
  return { panel, top, card }
}

async function pageTo(panel: Locator, top: Locator, id: string): Promise<void> {
  const at = top.getByTestId('top-thread')
  for (const dir of ['top-thread-next', 'top-thread-prev'] as const) for (let i = 0; i < 8 && (await at.getAttribute('data-thread-id')) !== id && await top.getByTestId(dir).isEnabled(); i++) await top.getByTestId(dir).click()
  await expect(at).toHaveAttribute('data-thread-id', id)
  // While he pages the top keeps the height it had (top-held-height.ts): a wheel of his over the chat lets it go.
  const composer = (await panel.locator('.session-panel-input').boundingBox())!
  await panel.page().mouse.move(composer.x + composer.width / 2, composer.y - 40)
  await panel.page().mouse.wheel(0, 4000)
  await expect(top).not.toHaveAttribute('data-held', '')
  await still(panel)
}

/** The card stands: two equal reads, further apart than the chat's wait before it follows its end. */
async function still(panel: Locator): Promise<void> {
  let last = ''
  await expect.poll(async () => { const now = await panel.evaluate((el) => `${el.querySelector('[data-testid="session-top"]')?.getBoundingClientRect().height} ${[...el.querySelectorAll('.session-history p')].pop()?.getBoundingClientRect().bottom}`), same = now === last; last = now; return same }, { intervals: [350] }).toBe(true)
}

/** How each part of `card` is drawn: which classes of the lighter look it has, its type, its edge and its corners. None: the card has no such part. */
const drawing = (card: Locator) => card.evaluate((root) => {
  const of = (sel: string, ...props: string[]) => { const el = [...root.querySelectorAll<HTMLElement>(sel)].find((x) => x.getClientRects().length > 0), cs = el && getComputedStyle(el); return cs ? props.map((p) => cs.getPropertyValue(p)).join(' | ') : null }
  const type = ['font-size', 'font-weight', 'line-height', 'color'], frame = ['border-top-width', 'border-top-color', 'border-top-left-radius', 'background-color']
  const own = getComputedStyle(root)
  return {
    light: root.classList.contains('thread-light'),
    card: frame.map((p) => own.getPropertyValue(p)).join(' | '),
    name: of('.org-thread-title', ...type), latest: of('.thread-light-latest', ...type),
    bubble: of('.org-request-mine .org-thread-bubble', 'font-size', 'border-top-left-radius', 'background-color'), time: of('.org-request-mine .org-request-when', ...type),
    question: of('.org-thread-decision-question', ...type), words: of('.org-thread-decision-words, .org-request-words', 'font-size', 'line-height'),
    frame: of('.light-choices', ...frame), option: of('.light-option', ...type, 'padding-left', 'border-bottom-width'), label: of('.light-option-label', ...type),
    row: of('.light-choices textarea', 'font-size', 'line-height'), hint: root.querySelector('.light-choices textarea')?.getAttribute('placeholder') ?? null,
    when: of('.org-thread-box.is-decision > .org-thread-entry-meta > .org-thread-entry-by, .org-request-foot .org-request-when', 'font-size', 'color'), ack: of('.org-request-seat', ...type, ...frame, 'height'),
    dots: [...root.querySelectorAll('[data-needs-him]')].map((x) => { const cs = getComputedStyle(x, '::before'); return [cs.width, cs.left, cs.backgroundColor].join(' | ') }),
  }
})

/** What a low room may leave out of the card (top-thread-light.css). */
const ROOM_LEAVES = ['name', 'latest', 'bubble', 'time', 'when'] as const

/** At most half of what he sees between the header and the composer, and what he answers with in the card, under no other box. */
const faults = (panel: Locator): Promise<string[]> => panel.evaluate((el) => {
  const room = el.querySelector<HTMLElement>('[data-testid="session-top"]')!, t = room.getBoundingClientRect(), out: string[] = []
  const from = Math.max(room.parentElement!.getBoundingClientRect().top, el.querySelector(':scope > .session-panel-header')?.getBoundingClientRect().bottom ?? 0), to = el.querySelector('.session-panel-input')!.getBoundingClientRect().top
  if (t.height > (to - from) / 2 + 1) out.push(`${Math.round(t.height)} px of ${Math.round(to - from)}`)
  // While he types the top keeps its height and the card may stand over the chat (data-held).
  const held = room.hasAttribute('data-held')
  if (!held && room.scrollHeight - room.clientHeight > 1) out.push(`runs ${room.scrollHeight - room.clientHeight} px over the chat`)
  const shown = (x: Element) => x.getClientRects().length > 0 && getComputedStyle(x).visibility !== 'hidden'
  for (const [what, x] of [['the question', '.org-thread-decision-question'], ['the first option', '[data-testid="org-answer-option"]'], ['his own row', '.org-thread-box[data-kind="decision"] textarea'], ['Acknowledge', '[data-testid="org-thread-decision-ack"], [data-testid="org-thread-entry-ack"]']] as const) {
    const part = [...room.querySelectorAll<HTMLElement>(x)].find(shown)
    if (!part) continue
    // After words alone it stands at their end, as in the list: a scroll brings it.
    if (what === 'Acknowledge' && !room.querySelector('.org-thread-box[data-kind="decision"]')) part.scrollIntoView({ block: 'nearest' })
    const r = part.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 12))
    if (!held && (r.top < t.top - 1 || r.bottom > t.bottom + 1)) out.push(`${what} is out of the card`)
    else if (!hit || !(part.contains(hit) || hit.contains(part))) out.push(`${what} is under ${(hit as HTMLElement | null)?.className}`)
  }
  return out
})

async function shot(of: Locator, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await of.page().mouse.move(2, 2)
  await of.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** How the same card is drawn in the chat's Threads, and back to the chat. */
async function inList(panel: Locator, id: string, name: string): Promise<Awaited<ReturnType<typeof drawing>>> {
  const page = panel.page(), phone = name.startsWith('phone') || name.startsWith('small')
  if (phone) {
    await page.locator('.phone-topbar').getByRole('button', { name: 'More actions' }).click()
    await page.getByTestId('phone-row-threads').click()
  } else await panel.getByTestId('session-threads-chip').click()
  const card = page.getByTestId('session-threads-pane').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
  await card.scrollIntoViewIfNeeded()
  await expect(card.locator('.thread-light-head')).toBeVisible()
  const is = await drawing(card)
  await shot(card, `${name}-list`)
  await (phone ? backButton(page) : panel.getByTestId('session-threads-chip')).click()
  await expect(panel.getByTestId('session-top')).toBeVisible()
  return is
}

for (const size of Object.keys(SIZES) as Size[]) for (const scheme of ['light', 'dark'] as const) test(`${size}, ${scheme}: each kind above the chat is the list's card`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme })
  const check = async (panel: Locator, card: Locator, name: string, id: string | null) => {
    await shot(panel.getByTestId('session-top'), `${name}-top`)
    const is = await drawing(card)
    expect.soft(is.light, `${name}: the lighter card`).toBe(true)
    expect.soft(await faults(panel), name).toEqual([])
    // At 320 px his own row holds the microphone and Acknowledge beside its hint, which ends in "…" there.
    expect.soft((await crowded(card)).filter((x) => !(size === 'small' && x.startsWith('hint cut:'))), name).toEqual([])
    if (!id) return
    // A low room leaves out the line under the name, his bubble and a time: what stands is the list's own.
    const listed = await inList(panel, id, name), stands = <T extends object>(of: T) => Object.fromEntries(Object.entries(of).filter(([part]) => !(ROOM_LEAVES as readonly string[]).includes(part) || is[part as keyof typeof is] !== null))
    // In the tightest rooms the lines of a choice stand closer: the same type, 20 px a line.
    const tight = await panel.getByTestId('session-top').getAttribute('data-tight') !== null, lines = <T extends object>(of: T) => (tight ? Object.fromEntries(Object.entries(of).map(([part, v]) => [part, part === 'option' || part === 'label' ? String(v).split(' | ').filter((_, k) => k !== 2).join(' | ') : v])) : of)
    expect.soft(lines(stands(is)), `${name}: above the chat as in the list`).toEqual(lines(stands(listed)))
  }
  const own = await openTop(page, size, looked)
  for (const [kind, id] of Object.entries(looked.kinds)) { await pageTo(own.panel, own.top, id); await check(own.panel, own.card, `${size}-${scheme}-${kind}`, id) }
  for (const [kind, who] of Object.entries(reports)) {
    const { panel, card } = await openTop(page, size, who)
    await still(panel)
    await check(panel, card, `${size}-${scheme}-${kind}`, kind.endsWith('-off') ? null : await card.getAttribute('data-thread-id'))
  }
})

for (const size of ['desk', 'phone'] as const) test(`${size}: after his answer each kind stands in the same look`, async ({ page }) => {
  const after = async (panel: Locator, card: Locator, name: string, answer: () => Promise<void>, marks: number) => {
    await answer()
    const top = panel.getByTestId('session-top')
    await expect(top.locator('.light-option.is-picked')).toHaveCount(marks, { timeout: 20_000 })
    await still(panel)
    await shot(top, `${size}-after-${name}`)
    expect.soft((await drawing(card)).light, `${name}: the lighter card`).toBe(true)
    expect.soft(await faults(panel), name).toEqual([])
    // In the lowest room the name is one line that scrolls in its own place (top-thread.css --one-title): cut there is as meant.
    const one = await top.getAttribute('data-one') !== null, name1 = (await card.getByTestId('org-thread-title').innerText()).slice(0, 20)
    expect.soft((await crowded(card)).filter((x) => !(one && x.startsWith('cut:') && x.includes(name1))), name).toEqual([])
  }
  const lead = size === 'desk' ? looked : answered, own = await openTop(page, size, lead)
  const pick = (top: Locator, n: number) => () => top.getByTestId('org-answer-option').nth(n).click()
  const write = (top: Locator) => async () => { const field = top.locator('.light-choices textarea').first(); await field.fill('Ask me again in May'); await field.press('Enter'); await expect(top.getByText('Ask me again in May').filter({ visible: true }).first()).toBeVisible() }
  const answers: Array<[keyof Lead['kinds'], () => Promise<void>, number]> = size === 'desk'
    ? [['told', () => own.top.getByTestId('org-thread-entry-ack').or(own.top.getByTestId('org-response-ack')).first().click(), 0], ['decision', pick(own.top, 1), 1], ['letter', pick(own.top, 1), 1], ['choice', pick(own.top, 0), 1]]
    : [['letter', write(own.top), 0], ['choice', () => own.top.getByTestId('org-thread-decision-ack').click(), 0], ['decision', write(own.top), 0]]
  for (const [kind, answer, marks] of answers) { await pageTo(own.panel, own.top, lead.kinds[kind]); await after(own.panel, own.card, kind, answer, marks) }
  for (const kind of Object.keys(reports).filter((k) => k.endsWith('-off') === (size === 'phone'))) {
    const { panel, top, card } = await openTop(page, size, reports[kind]!)
    await still(panel)
    const several = kind.startsWith('ticks'), answer = several ? async () => { for (const n of [0, 1]) await top.getByTestId('org-answer-check').nth(n).click(); await shot(top, `${size}-ticked-${kind}`); await top.getByTestId('org-answer-send-picked').click() } : pick(top, 0)
    if (!kind.endsWith('-off')) { await after(panel, card, kind, answer, several ? 2 : 1); continue }
    // With Threads off nothing keeps an answered question: its card goes.
    await answer()
    await expect(card).toHaveCount(0, { timeout: 30_000 })
  }
})
