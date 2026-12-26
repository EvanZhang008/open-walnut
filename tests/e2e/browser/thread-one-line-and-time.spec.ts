/**
 * What he is done with is one line in its place, and Time draws only what needs him (2026-12-25). Cut from the walk an
 * agent made who did not write the feature:
 *  - a decision asked through the server is drawn whole, and his pick leaves it where it is, whole;
 *  - in Time a reply he sent stays, once, also as he presses Reply again, and once all is handled a visit of Time says
 *    so over the one line of the rest;
 *  - in the List the key he presses stays under his pointer: the line of handled Requests, one Request in it, Expand all
 *    and Collapse all, and the line closed over words he has not sent, which stay.
 * Real server, real clicks and wheel, invented garden threads.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const SIZES = [{ w: 1568, h: 995 }, { w: 390, h: 844 }] as const
type Size = (typeof SIZES)[number]
const WAYS = ['thread', 'conversation'] as const
/** A key under a still pointer that moved less than this did not move (px). */
const STILL_PX = 2

const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString()
const hex = (s: Size, kind: number, n: number) => `th-000005${s.w === 390 ? 2 : 1}${kind}${n.toString(16).padStart(2, '0')}00`
const rp = (id: string, k: number) => `rp-${id.slice(3)}${k.toString(16)}0`
const tm = (id: string, k: number) => `tm-${id.slice(3)}${k.toString(16)}`
const long = (what: string, n: number) => Array.from({ length: n }, (_, i) => `- ${what}, row ${i + 1}: the soil is loose and the string is up.`).join('\n')
const answer = (id: string, k: number, m: number, text: string, read: boolean) => ({ name: 'A1', id: rp(id, k), at: at(m), filedAt: at(m), from: 'answer', placed: true, kind: 'answer', text, ...(read ? { acted: { how: 'ack', at: at(m - 0.5) } } : {}) })
const mine = (id: string, k: number, m: number, asks: string, replies: unknown[]) => ({ id: tm(id, k), at: at(m), text: asks.toLowerCase(), via: 'chat', req: k, round: 'A', readsNothing: true, asks, replies })
const asked = (id: string, k: number, m: number, asks: string, words: string, ask: string, options: string[]) => mine(id, k, m + 3, asks, [{ name: 'A1', id: rp(id, k), at: at(m), filedAt: at(m), placed: true, kind: 'ask', from: 'ask', text: words, ask, options, askId: `ask-${id}` }])
const decision = (id: string, m: number, words: string, ask: string, options: string[]) => ({ state: 'needs', updatedAt: at(m), latest: ask, ask, askId: `ask-${id}`, needsAt: at(m), reply: words, replyAt: at(m), replyIs: 'reply', options: options.map((label, i) => ({ id: `o${i + 1}`, label })) })
const ASK = 'Cedar or pine for the bench?'

/** 12 Requests: 1 to 10 read, 11 unread, 12 a standing decision. */
function twelve(id: string, m0: number) {
  const t = (k: number) => m0 + 130 - k * 10
  const words = `Cedar costs more and lasts. Pine is in the shed.\n\n${long('Bench', 8)}`
  return {
    id, title: `Garden plan ${STAMP}`, titled: true, createdAt: at(t(0)), ...decision(id, t(12) - 3, words, ASK, ['Cedar', 'Pine']),
    messages: [
      ...Array.from({ length: 10 }, (_, i) => mine(id, i + 1, t(i + 1), `Plant bed ${i + 1}`, [answer(id, i + 1, t(i + 1) - 3, `Bed ${i + 1} is planted and watered.\n\n${long(`Bed ${i + 1}`, 4)}`, true)])),
      mine(id, 11, t(11), 'How is the hedge doing', [answer(id, 11, t(11) - 3, `The hedge is cut on both sides.\n\n${long('Hedge', 14)}`, false)]),
      asked(id, 12, t(12) - 3, 'We need a bench by the pond', words, ASK, ['Cedar', 'Pine']),
    ],
  }
}
const plain = (id: string, title: string, m: number, read = false) => ({
  id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(m + 5), updatedAt: at(m), latest: `${title} is seen to`,
  messages: [mine(id, 1, m + 4, `Look after ${title.toLowerCase()}`, [answer(id, 1, m, `${title} is seen to.\n\n${long(title, 6)}`, read)])],
})
const EDGE = 'Slate or oak for the edge?'
const edge = (id: string, m: number) => ({ id, title: `Path edge ${STAMP}`, titled: true, createdAt: at(m + 5), ...decision(id, m, 'Both are in stock.', EDGE, ['Slate', 'Oak']), messages: [asked(id, 1, m, 'The path needs an edge', 'Both are in stock.', EDGE, ['Slate', 'Oak'])] })
const bench = (id: string) => ({ id, title: `Bench by the pond ${STAMP}`, titled: true, state: 'pending', createdAt: at(80), updatedAt: at(30), messages: [mine(id, 1, 80, 'We need a bench by the pond', [])] })
const OAK = { state: 'needs', user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes', ask: ASK, reply: `**${ASK}** Cedar lasts, pine is in the shed.`, options: [{ id: 'a', label: 'Cedar', recommended: true, detail: 'Lasts twenty years' }, { id: 'b', label: 'Pine', detail: 'It is in the shed already' }] }
const FILL = ['Pond', 'Gate', 'Shed', 'Roses', 'Compost', 'Fence', 'Lawn', 'Greenhouse'], DONE = ['Tulips', 'Ferns', 'Mint']

type Lead = { task: string; sid: string }
const leads = new Map<string, Lead>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  const node = async (key: string, threads: unknown[]) => {
    const project = `Garden ${key} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig ${key}`, project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, threads)
    leads.set(key, { task, sid: await startNode(request, task) })
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
  for (const s of SIZES) {
    await node(`H${s.w}`, [twelve(hex(s, 0, 0), 100), ...FILL.map((f, i) => plain(hex(s, 0, i + 1), f, i < 3 ? 20 + i * 5 : 300 + i * 10))])
    await node(`E${s.w}`, [bench(hex(s, 1, 0))])
    for (const [g, way] of WAYS.entries()) await node(`G${way}${s.w}`, [plain(hex(s, 2 + g, 0), 'Pond pump', 30), plain(hex(s, 2 + g, 1), 'Garden gate', 60), edge(hex(s, 2 + g, 2), 90), ...DONE.map((d, i) => plain(hex(s, 2 + g, 16 + i), d, 15 + i * 12, true))])
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function openPane(page: Page, s: Size, lead: Lead): Promise<Locator> {
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(pane.locator('[data-testid="org-thread"], [data-testid="thread-time-item"]').first()).toBeVisible({ timeout: 60_000 })
  return pane
}
const cardOf = (pane: Locator, id: string) => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
const wordsStored = (request: APIRequestContext, task: string, id: string, words: string) => expect.poll(async () => {
  const { threads } = (await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }
  return threads.find((t) => t.id === id)?.messages.some((m) => m.text === words)
}, { timeout: 20_000 }).toBe(true)
/**
 * His pick is on the thread, by whatever route the page sent it: the option in his words, and the thread waits on him no more.
 * The walk waited for a PATCH, and a pick goes to the session as his words do (2026-12-26): what must hold is that it is kept.
 */
const pickStored = (request: APIRequestContext, task: string, id: string, label: string) => expect.poll(async () => {
  const { threads } = (await (await request.get(`/api/v1/tasks/${task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; state: string; messages: Array<{ text: string }> }> }
  const t = threads.find((x) => x.id === id)
  return { waits: t?.state === 'needs', kept: t?.messages.some((m) => m.text.includes(label)) }
}, { timeout: 20_000, message: `his pick "${label}" is kept` }).toEqual({ waits: false, kept: true })
/** The handled lines of a card and its Requests drawn as one line each, as drawn. */
const linesOf = (card: Locator) => card.evaluate((el) => {
  const drawn = (x: Element) => (x as HTMLElement).offsetParent !== null
  return {
    folds: [...el.querySelectorAll('[data-testid="org-request-fold"]')].filter(drawn).map((x) => ({ open: x.hasAttribute('data-open'), says: (x.querySelector('[data-testid="org-request-read"]') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').trim() ?? '' })),
    entries: [...el.querySelectorAll('[data-testid="org-thread-entry"]')].filter(drawn).map((x) => ({ n: x.getAttribute('data-n'), line: x.classList.contains('is-line') })),
  }
})
/** `sel` inside `root` read at each frame until it stood at one place for 30 frames: where it stands, and how far it went on the way. */
const rest = (root: Locator, sel: string) => root.evaluate((el, [sel]) => new Promise<{ top: number; range: number }>((done) => {
  let last = NaN, still = 0, min = Infinity, max = -Infinity
  const tick = () => {
    const top = el.querySelector(sel!)?.getBoundingClientRect().top ?? NaN
    if (Number.isFinite(top)) { min = Math.min(min, top); max = Math.max(max, top) }
    still = Math.abs(top - last) < 0.5 ? still + 1 : 0
    last = top
    if (still >= 30) done({ top, range: max - min })
    else requestAnimationFrame(tick)
  }
  tick()
}), [sel])

for (const s of SIZES) test(`a decision asked through the server stays whole and still at his pick, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`E${s.w}`)!, id = hex(s, 1, 0)
  await nodeSays(request, lead.task, id, OAK)
  const pane = await openPane(page, s, lead)
  await pane.getByTestId('org-threads-view-list').first().click()
  const card = cardOf(pane, id), pine = card.getByTestId('org-answer-option').filter({ hasText: 'Pine' }).first()
  await expect(pine).toBeVisible()
  // The question stands in a box of its own, and the Request it is the reply in waits for him with it: both say so, and that Request
  // is no line (2026-12-26, the user: a question he has not decided is never "Acknowledged").
  const box = '[data-kind="decision"]'
  await expect(card.locator(box)).toContainText('Needs you')
  await expect(card.locator('[data-request][data-n="1"] .org-request-title')).toContainText('Needs you')
  await expect(card, 'a decision that waits never says Acknowledged').not.toContainText('Acknowledged')
  const before = await linesOf(card), was = await rest(card, box)
  expect([before.folds.length, before.entries.filter((e) => e.line).length], 'in no line').toEqual([0, 0])
  await pine.click()
  await pickStored(request, lead.task, id, 'Pine')
  const after = await rest(card, box)
  expect(Math.abs(after.top - was.top), 'the decision stands still').toBeLessThan(STILL_PX)
  expect(after.range, 'and did on the way').toBeLessThan(STILL_PX)
  const pressed = await linesOf(card)
  expect([pressed.folds, pressed.entries.filter((e) => e.n === '1')], 'its Request folds or opens nothing at his pick').toEqual([[], before.entries.filter((e) => e.n === '1')])
})

for (const s of SIZES) for (const [g, way] of WAYS.entries()) test(`Time by ${way}: his words stay once, and once all is handled it says so, ${s.w}`, async ({ page, request }) => {
  const lead = leads.get(`G${way}${s.w}`)!, id = (n: number) => hex(s, 2 + g, n)
  const pane = await openPane(page, s, lead)
  const items = pane.locator(`[data-testid="${way === 'thread' ? 'org-thread' : 'thread-time-item'}"]:not([data-copy])`).filter({ visible: true })
  const item = (n: number) => pane.locator(`[data-testid="${way === 'thread' ? 'org-thread' : 'thread-time-item'}"][data-thread-id="${id(n)}"]:not([data-copy])`).first()
  const pick = async () => { await pane.getByTestId('org-threads-view-time').first().click(); await pane.getByTestId(`org-threads-time-${way}`).first().click() }
  const said = (words: string) => pane.getByText(words, { exact: true }).filter({ visible: true })
  await pick()
  await expect(items, 'what needs him alone').toHaveCount(3)

  const one = 'Oil the hinges too', two = 'And paint the latch'
  const reply = item(1).getByRole('button', { name: 'Reply', exact: true }).filter({ visible: true }).first()
  for (const words of [one, two]) {
    await reply.click()
    await expect(page.locator('textarea:focus')).toBeVisible()
    // Reply again leaves the words he sent before where they are, once.
    if (words === two) await expect(said(one), 'his sent words stay').toHaveCount(1)
    await page.keyboard.type(words)
    await page.keyboard.press('Enter')
    await wordsStored(request, lead.task, id(1), words)
    await expect(said(words)).toHaveCount(1)
  }

  await item(0).getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
  await expect(item(0)).toContainText('Acknowledged')
  await item(2).getByTestId('org-answer-option').filter({ hasText: 'Slate' }).first().click()
  await pickStored(request, lead.task, id(2), 'Slate')
  // No Clear all: the next visit of Time starts without what he handled. The card he typed in keeps its place for 2 s after his caret
  // left it (thread-reply-held.ts), and the walk is back sooner than that: a visit after it.
  await expect(async () => {
    await pane.getByTestId('org-threads-view-list').first().click()
    await expect(pane.getByTestId('org-threads-view-list').first()).toHaveAttribute('aria-checked', 'true')
    await pick()
    await expect(items, 'nothing drawn').toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 20_000 })
  await expect(pane.getByText('Nothing for you now')).toBeVisible()
  await expect(pane.getByRole('button', { name: /^\d+ WIP and Done$/ }).first()).toBeVisible()
})

for (const s of SIZES) test(`the key he presses stays under his pointer as lines open and fold, ${s.w}`, async ({ page }) => {
  const lead = leads.get(`H${s.w}`)!, id = hex(s, 0, 0)
  const pane = await openPane(page, s, lead)
  await pane.getByTestId('org-threads-view-list').first().click()
  const card = cardOf(pane, id)
  const LINE = '[data-testid="org-request-read"]', ALL = '[data-testid="org-request-all"]', THREE = '[data-testid="org-thread-entry"][data-n="3"]'
  await expect(card.locator(ALL).first()).toBeVisible()
  /** By his own wheel, till `sel` stands near `y`. */
  const wheelTo = async (sel: string, y: number) => {
    const b = (await pane.boundingBox())!
    await page.mouse.move(b.x + b.width / 2, Math.min(s.h - 60, b.y + b.height / 2))
    for (let i = 0; i < 40; i++) {
      const d = (await rest(card, sel)).top - y
      if (Math.abs(d) < 60) return
      await page.mouse.wheel(0, Math.max(-300, Math.min(300, d)))
    }
  }
  /** A press by the pointer alone, where the key stands: nothing scrolls for it. The key is read at each frame till it rests. */
  const pressStays = async (sel: string, what: string) => {
    const was = await rest(card, sel), b = (await card.locator(sel).first().boundingBox())!
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    const after = await rest(card, sel)
    expect(Math.abs(after.top - was.top), `${what}: the key stays`).toBeLessThan(STILL_PX)
    expect(after.range, `${what}: and did on the way`).toBeLessThan(STILL_PX)
  }
  const open = async () => (await linesOf(card)).folds.map((f) => f.open)
  await wheelTo(LINE, 350)
  await pressStays(LINE, 'the line opens')
  expect(await open()).toEqual([true])
  await wheelTo(`${THREE} button`, 420)
  await pressStays(`${THREE} button`, 'one Request of it opens')
  await expect(card.locator(THREE)).toContainText('Bed 3 is planted and watered.')
  await wheelTo(ALL, 350)
  if (/Collapse/.test(await card.locator(ALL).first().innerText())) await pressStays(ALL, 'Collapse all first')
  await pressStays(ALL, 'Expand all')
  await expect(card.locator(ALL).first()).toHaveText('Collapse all')
  expect((await linesOf(card)).entries.filter((e) => e.line), 'every Request drawn whole').toEqual([])
  await pressStays(ALL, 'Collapse all')
  await expect(card.locator(ALL).first()).toHaveText('Expand all')
  await pressStays(ALL, 'Expand all again')
  await wheelTo(LINE, 350)
  await pressStays(LINE, 'the line folds')
  expect(await open()).toEqual([false])

  // Words he has not sent in one of them, then the line closed over it: they stay in sight.
  await pressStays(LINE, 'the line opens again')
  if (await card.locator(THREE).evaluate((e) => e.classList.contains('is-line'))) { await wheelTo(`${THREE} button`, 420); await pressStays(`${THREE} button`, 'the Request opens again') }
  const field = card.locator(`${THREE} textarea`).filter({ visible: true }).first()
  await card.locator(THREE).getByRole('button', { name: 'Reply', exact: true }).first().click()
  await field.fill('A draft')
  await wheelTo(LINE, 300)
  await pressStays(LINE, 'the line closes over a draft')
  await expect(field).toHaveValue('A draft')
})
