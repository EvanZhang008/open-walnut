/**
 * A decision takes its place by time, like any other message (until 2026-12-29 the decision an agent opened a card with
 * stood last on the card, in a box with no time). The agent opens a card with the decision itself; it
 * writes again while the decision waits; the user answers in words of his own; he writes once more in that Request, and is answered. After each step the
 * decision is in a Request, over what came after it, and at none of them does it move on the screen; so it is once the page is
 * loaded again, By conversation, and on the lighter card. And of two Requests with a decision each, the one he answers is whole in an item of its own
 * By conversation, never his first words alone in the other's. There his Hide all puts what he picked in the line, and leaves a sentence nobody answered. Real server and real clicks; the CLI is the mock. Invented garden data.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeOpens, nodeSays, numberThreads, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { TIME_SERVER_ON } from './thread-time-helpers'
import { shot } from './thread-look-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { framesDrawn } from './thread-close-motion-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card']
const SERVER_ON = { ...TIME_SERVER_ON, ...Object.fromEntries(['threads_request_response', 'threads_reply_is_card', 'threads_reply_tag', 'threads_box_input', 'threads_answer_before_ask', 'threads_choice_reads_box'].map((k) => [k, true])) }
const LOOKS = [{ w: 1568, h: 995, light: false }, { w: 390, h: 844, light: false }, { w: 1568, h: 995, light: true }] as const
type Look = (typeof LOOKS)[number]
const nameOf = (l: Look) => `${l.w}${l.light ? '-lighter' : ''}`

type Lead = { task: string; sid: string }
const leads = new Map<string, Lead>(), made: string[] = []
let release: RestoreServerFlags | undefined, home = ''
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  home = (await discoverBrowserFixture(PORT)).walnutHome
  release = await holdServerFlags(request, home, SERVER_ON)
  for (const l of LOOKS) {
    const project = `Bench ${nameOf(l)} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Bench', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    leads.set(nameOf(l), { task, sid: await startNode(request, task) })
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

async function openPane(page: Page, l: { w: number; h: number; light: boolean }, { sid }: Lead): Promise<Locator> {
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: l.w, height: l.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...PAGE_ON, ...(l.light ? ['threads_light_card'] : [])], [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  // It comes back in the view he left it in: By conversation has items.
  const cards = pane.locator('[data-testid="org-thread"], [data-testid="thread-time-item"]'), group = pane.getByRole('button', { name: /^WIP/ }).first()
  await expect(cards.or(group).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 })
  if (!(await cards.first().isVisible())) await group.click()
  return pane
}
const ASKED = 'The old one stands in the way of the path. Which one goes?', SWEPT = 'The path is swept meanwhile.', TYPED = 'Ask the neighbour first', SHED = 'And is the shed dry?', DRY = 'The shed is dry since noon.'
const GOES = 'Which one goes?', ALL = [GOES, SWEPT, TYPED, SHED, DRY]
/** What of ALL stands on `on`, top to bottom, each with the number of the Request it is in; a decision in none: "none". */
const stands = (on: Locator) => on.evaluate((el, all) => {
  const at = new Map<string, { y: number; request: string }>()
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const p = walk.currentNode.parentElement!, words = all.find((w) => (walk.currentNode.textContent ?? '').includes(w))
    const r = p.getBoundingClientRect()
    if (words && !at.has(words) && r.height > 1 && p.closest('[data-testid="org-thread-boxes"]') && !p.closest('[data-testid="org-request-read"]')) at.set(words, { y: r.top, request: (p.closest('[data-request]') ? p.closest('[data-request]')!.getAttribute('data-n') ?? '0' : 'none') })
  }
  return [...at].sort((a, b) => a[1].y - b[1].y).map(([w, x]) => `${x.request}: ${w}`)
}, ALL)

for (const l of LOOKS) test(`a card opened with a decision: it stands in a Request, over what came after it, and never moves, ${nameOf(l)}`, async ({ page, request }) => {
  const lead = leads.get(nameOf(l))!, found: string[] = []
  const id = await nodeOpens(request, lead.task, { title: 'The old bench', text: ASKED, state: 'needs', options: [{ id: 'a', label: 'The old one' }, { id: 'b', label: 'The green one' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
  let pane = await openPane(page, l, lead)
  const card = () => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  const note = async (step: string, on = card()) => { await on.scrollIntoViewIfNeeded(); const now = await stands(on); found.push(`${step}: ${now.join(' | ')}`); await shot(page, on, `bytime-${nameOf(l)}-${step}`); return now }
  await expect(card().getByTestId('org-answer-option').first()).toBeVisible()
  // The lighter card keeps what comes while he reads behind one key.
  const news = async () => { if (l.light) await card().getByRole('button', { name: /new$/ }).first().click() }
  const steps: Array<[string, string[]]> = []
  // The room between a Request's name and the first row under it. 2026-12-29: 140 empty pixels over a decision that stands first.
  const gaps = () => card().locator('.org-thread-box > .org-request-title:not(:last-child)').evaluateAll((all) => all.map((title) => Math.round(title.nextElementSibling!.getBoundingClientRect().top - title.getBoundingClientRect().bottom)))
  steps.push(['1-waits', await note('1-waits')])
  const over = [await gaps()]
  const top = async () => (await card().getByTestId('org-answer-option').first().boundingBox())!.y
  const stood = await top()

  await nodeSays(request, lead.task, id, { state: 'answered', reply: SWEPT })
  await news()
  await expect(card()).toContainText(SWEPT)
  const drift = [Math.round(await top() - stood)]
  steps.push(['2-a-reply-while-it-waits', await note('2-a-reply-while-it-waits')])

  await card().locator('[data-kind="decision"] textarea').first().click()
  await page.keyboard.type(TYPED)
  const typedAt = await top()
  await page.keyboard.press('Enter')
  await expect(card().getByText(TYPED).filter({ visible: true }).first()).toBeVisible()
  drift.push(Math.round(await top() - typedAt))
  steps.push(['3-typed', await note('3-typed')])

  // On the lighter card his caret is in the next field already.
  if (!l.light) await card().getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
  await expect(page.locator('textarea:focus')).toBeVisible()
  await page.keyboard.type(SHED)
  await page.keyboard.press('Enter')
  await expect(card().getByText(SHED).filter({ visible: true }).first()).toBeVisible()
  // The card shows his words from the press on; an agent answers only what the thread holds, and each message has the time it came there.
  await expect.poll(async () => (await threadsOf(request, lead.task)).find((t) => t.id === id)?.messages.map((m) => m.text) ?? [], { message: 'his words are on the thread before they are answered', timeout: 30_000 }).toContain(SHED)
  await nodeSays(request, lead.task, id, { state: 'answered', reply: DRY })
  await news()
  await expect(card()).toContainText(DRY)
  steps.push(['4-his-words-and-the-answer', await note('4-his-words-and-the-answer')])

  pane = await openPane(page, l, lead)
  await expect(card()).toBeVisible()
  for (let i = 0; i < 6; i++) { const shut = card().locator('[data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-thread-box-line"]').first(); if (!(await shut.isVisible())) break; await shut.click() }
  steps.push(['5-loaded', await note('5-loaded')])
  over.push(await gaps())
  console.log(`BYTIME ${nameOf(l)} drift ${drift} over ${JSON.stringify(over)}\n${found.join('\n')}`)

  for (const [step, now] of steps) {
    expect(now.filter((x) => x.startsWith('none')), `${step}: in a Request`).toEqual([])
    // Words he has just sent stay in the field he typed them in till the card is drawn anew.
    if (step.startsWith('3-') || step.startsWith('4-')) continue
    expect(now.map((x) => ALL.indexOf(x.slice(x.indexOf(' ') + 1))), `${step}: by time`).toEqual(now.map((x) => ALL.indexOf(x.slice(x.indexOf(' ') + 1))).sort((a, b) => a - b))
  }
  // The lighter card parts a name from its first row by the 12 px it parts any two rows by.
  expect(over.flat().filter((px) => px > (l.light ? 12 : 4)), 'no empty room under a name').toEqual([])
  // The first sentence of a decision goes from the card's line into its words as a reply comes: the same room to a pixel.
  expect(drift.filter((px) => Math.abs(px) > 1), 'nothing he looks at moves').toEqual([])
})

// 2026-12-29: the test above has the card where it scrolled it, and the list may hold what is at its middle by scrolling. Here the list is at its top, as he
// opens it: nothing holds the choices there but the room over them. In the List and by time, in both looks, and a reply with a line for under the title too.
for (const light of [false, true]) for (const view of ['list', 'time'] as const) test(`his choices stand still in a list at its top as replies come, never moves, 390${light ? '-lighter' : ''} ${view}`, async ({ page, request }) => {
  const lead = leads.get('390')!
  // The card is the only one: it stands first.
  writeLeadThreads(home, lead.task, [])
  const id = await nodeOpens(request, lead.task, { title: `The old bench ${view}${light ? ' lighter' : ''}`, text: ASKED, state: 'needs', options: [{ id: 'a', label: 'The old one' }, { id: 'b', label: 'The green one' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
  const pane = await openPane(page, { w: 390, h: 844, light }, lead)
  await pane.getByTestId(`org-threads-view-${view}`).first().click()
  const option = pane.getByTestId('org-answer-option').filter({ visible: true }).first()
  await expect(option).toBeVisible()
  await framesDrawn(page, 6)
  const over = () => option.evaluate((el) => {
    let list = el.parentElement!
    while (list.parentElement && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
    const y = (e: Element) => Math.round(e.getBoundingClientRect().top * 10) / 10
    const parts = [...list.querySelectorAll('.org-thread-head, .org-request-title, .org-thread-decision-question, .org-thread-decision-words')].filter((e) => e.getBoundingClientRect().height > 0 && e.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    return { option: y(el), scrolled: list.scrollTop, parts: parts.map((e) => `${e.className} ${y(e)} h${Math.round(e.getBoundingClientRect().height * 10) / 10}`) }
  })
  const stood = await over(), seen = [`waits ${JSON.stringify(stood)}`], drift: number[] = []
  expect(stood.scrolled, 'the list is at its top').toBe(0)
  for (const [reply, more] of [[SWEPT, {}], ['The gate is oiled too.', { latest: 'The path and the gate are done.' }]] as const) {
    await nodeSays(request, lead.task, id, { state: 'answered', reply, ...more })
    const news = pane.getByRole('button', { name: /new$/ }).first()
    if (light) await news.click()
    await expect(pane).toContainText(reply)
    await framesDrawn(page, 6)
    const now = await over()
    seen.push(`${reply} ${JSON.stringify(now)}`)
    drift.push(Math.round((now.option - stood.option) * 10) / 10)
  }
  console.log(`STILL 390${light ? '-lighter' : ''} ${view} drift ${drift}\n${seen.join('\n')}`)
  await shot(page, pane, `still-390${light ? '-lighter' : ''}-${view}`)
  expect(drift.filter((px) => Math.abs(px) > 1), 'his choices move').toEqual([])
})

/** Two Requests of his with a decision each, both open: the first put again as kept when the second was asked. */
const BENCH = 'Which bench goes?', GATE = 'Which gate goes?', PAINTED = 'The gate is painted.', TWO = 'th-0d2c10000001'
const twoDecisions = (task: string) => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString(), by = `task:${task}`
  const said = (n: number, name: string, min: number, more: object) => ({ id: `rp-0d2c1000000${n}`, name, at: ago(min), filedAt: ago(min), placed: true, n: n + 3, by, ...more })
  const choices = (a: string, b: string) => ({ options: [a, b], choices: [{ id: 'a', label: a }, { id: 'b', label: b }] })
  const his = (n: number, round: string, min: number, text: string, asks: string, replies: object[]) => ({ id: `tm-0d2c1000000${n}`, at: ago(min), text, via: 'chat', by: 'human', ownAnswer: true, notLive: true, readsNothing: true, req: n, round, n, asks, replies })
  return { id: TWO, title: 'The garden', titled: true, state: 'needs', by: 'agent', tno: 90, nextN: 9, createdAt: ago(60), updatedAt: ago(20), reply: 'Both would fit.', replyAt: ago(20), ask: GATE, askId: 'ask-gate', needsAt: ago(20), options: choices('The oak one', 'The iron one').choices, user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes',
    messages: [
      his(1, 'A', 60, 'Please look at the path.', 'The path', [said(1, 'A1', 50, { kind: 'ask', from: 'ask', text: 'One stands in the way.', ask: BENCH, askId: 'ask-bench', ...choices('The old bench', 'The green bench'), undecided: true, keptOpen: ago(40) })]),
      his(2, 'B', 40, 'Please look at the gate.', 'The gate', [said(2, 'B1', 30, { kind: 'answer', from: 'summary', text: PAINTED, acted: { how: 'ack', at: ago(29) } }), said(3, 'B2', 20, { kind: 'ask', from: 'ask', text: 'Both would fit.', ask: GATE, askId: 'ask-gate', ...choices('The oak one', 'The iron one') })]),
    ] }
}
/** The list anew, By conversation. */
async function byConversation(page: Page, l: Look, lead: Lead): Promise<Locator> {
  const pane = await openPane(page, l, lead)
  await pane.getByTestId('org-threads-view-time').first().click()
  const way = pane.getByTestId('thread-time-way').first(), wide = pane.getByTestId('org-threads-time-conversation').first()
  await expect(way.or(wide).filter({ visible: true }).first()).toBeVisible()
  if (await wide.isVisible()) await wide.click()
  else { await way.click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
  await expect(pane.getByTestId('thread-time-item').first()).toBeVisible()
  return pane
}
for (const l of LOOKS) test(`two Requests with a decision each: By conversation the one he answered is whole in its own item, ${nameOf(l)}`, async ({ page, request }) => {
  const lead = leads.get(nameOf(l))!
  writeLeadThreads(home, lead.task, [twoDecisions(lead.task)])
  await numberThreads(request, lead.task, TWO)
  const conversations = () => byConversation(page, l, lead)
  let pane = await conversations()
  const items = () => pane.getByTestId('thread-time-item'), of = (request: 1 | 2) => pane.locator(`[data-testid="thread-time-item"][data-group$="/tm-0d2c1000000${request}"]`)
  await shot(page, pane, `byconv-${nameOf(l)}-1-both-wait`)
  await of(2).getByTestId('org-answer-option').filter({ hasText: 'The oak one' }).click()
  await expect.poll(async () => JSON.stringify(await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json())).toContain('"how":"choice"')
  await nodeSays(request, lead.task, TWO, { state: 'answered', reply: DRY })
  pane = await conversations()
  await expect(of(2)).toContainText(DRY)
  await shot(page, pane, `byconv-${nameOf(l)}-2-loaded-anew`)
  /** The Requests each item draws, by their number. An item is found by its Request: the lighter one's first line quotes the newest reply on its thread. */
  const drawn = () => items().evaluateAll((all) => all.map((el) => [...el.querySelectorAll('[data-request]')].map((r) => r.getAttribute('data-n'))))
  expect((await drawn()).map((x) => x.length), 'one Request an item').toEqual([1, 1])
  for (let i = 0; i < 6; i++) { const shut = of(2).locator('[data-testid="org-request-read"][aria-expanded="false"]').first(); if (!(await shut.isVisible())) break; await shut.click() }
  for (const words of ['Please look at the gate.', PAINTED, GATE, DRY]) await expect(of(2), words).toContainText(words)
  await expect(of(1)).toContainText(BENCH)
  await expect(of(1)).not.toContainText('Please look at the gate.')
  await shot(page, pane, `byconv-${nameOf(l)}-3-every-line-open`)
})

/** One Request of three sentences: one nobody answered (OILED), between ones he is through with, and a decision that waits under the last. */
const OILED = 'And is the gate oiled by now?', THREE = 'th-0d2c10000003'
const oneUnanswered = (task: string) => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString(), first = 'tm-0d2c10000041'
  const said = (n: number, min: number, more: object) => ({ id: `rp-0d2c1000004${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), placed: true, n, by: `task:${task}`, ...more })
  const read = (n: number, min: number, text: string) => said(n, min, { kind: 'answer', from: 'answer', text, acted: { how: 'ack', at: ago(min - 1) } })
  const his = (n: number, min: number, text: string, replies: object[]) => ({ id: `tm-0d2c1000004${n}`, at: ago(min), text, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, req: n, round: 'A', n, ...(n === 1 ? { asks: 'The path and the gate' } : { re: first, sameAs: first }), replies })
  const options = [{ id: 'a', label: 'The oak one' }, { id: 'b', label: 'The iron one' }]
  return { id: THREE, title: 'The garden', titled: true, state: 'needs', by: 'agent', tno: 91, nextN: 9, createdAt: ago(60), updatedAt: ago(20), reply: 'Both would fit.', replyAt: ago(20), ask: GATE, askId: 'ask-gate-three', needsAt: ago(20), options, user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes',
    messages: [his(1, 60, 'Please look at the path.', [read(1, 50, 'The path is swept.')]), his(2, 40, OILED, []), his(3, 30, 'Please look at the old gate.', [read(2, 25, PAINTED), said(3, 20, { kind: 'ask', from: 'ask', text: 'Both would fit.', ask: GATE, askId: 'ask-gate-three', options: options.map((o) => o.label), choices: options })])] }
}
for (const l of LOOKS.filter((x) => !x.light)) test(`By conversation his Hide all takes the decision he picked in, and the sentence nobody answered stands from that press on, ${nameOf(l)}`, async ({ page, request }) => {
  const lead = leads.get(nameOf(l))!
  writeLeadThreads(home, lead.task, [oneUnanswered(lead.task)])
  await numberThreads(request, lead.task, THREE)
  const pane = await byConversation(page, l, lead), item = pane.getByTestId('thread-time-item'), oiled = item.getByText(OILED).filter({ visible: true }), choices = item.getByTestId('org-answer-option').filter({ visible: true })
  await expect(choices).toHaveCount(2)
  await expect(oiled, 'in the line while the decision waits').toHaveCount(0)
  const unanswered = async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; status5?: { unanswered?: string[] } }> }).threads.find((t) => t.id === THREE)?.status5?.unanswered
  await choices.filter({ hasText: 'The oak one' }).click()
  await expect.poll(unanswered, 'the server says that it waits').toEqual(['tm-0d2c10000042'])
  await framesDrawn(page, 30)
  await expect(choices, 'nothing goes at his pick').toHaveCount(2)
  await shot(page, pane, `hideall-${nameOf(l)}-1-picked`)
  await item.getByTestId('thread-ack-stay-clear').filter({ visible: true }).first().click()
  await framesDrawn(page, 30)
  await shot(page, pane, `hideall-${nameOf(l)}-2-hidden`)
  await expect.soft(choices, 'the decision is in the line').toHaveCount(0)
  await expect.soft(oiled, 'his sentence stands').toHaveCount(1)
  const stood = (await item.first().boundingBox())!
  await framesDrawn(page, 180)
  expect((await item.first().boundingBox())!, 'and nothing comes out of the line later').toEqual(stood)
})

// 2026-12-29: the last row of the Request stood over all choices but the first, as if there were no other.
for (const l of LOOKS) test(`no row lies over a choice of a decision that waits, wherever he has scrolled to, ${nameOf(l)}`, async ({ page, request }) => {
  const lead = leads.get(nameOf(l))!
  const id = await nodeOpens(request, lead.task, { title: `Old pots ${nameOf(l)}`, state: 'needs', user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes', text: 'About eighty old pots stand behind the shed since spring, thirty of them broken.', options: ['All of them', 'Only the broken ones', 'None of them'].map((label) => ({ label })) })
  const pane = await openPane(page, l, lead), card = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`).first()
  const last = card.getByTestId('org-answer-option').last()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeVisible()
  await shot(page, card, `choices-${nameOf(l)}`)
  const over = () => card.evaluate(async (el) => {
    // Room above and below the card: its choices come up from under the list's lower edge, where the row would stand over them.
    const pads = [0, 1].map(() => Object.assign(document.createElement('div'), { style: 'height: 1600px; flex: none' }))
    el.before(pads[0]!); el.after(pads[1]!)
    let list = el.parentElement!
    while (list.scrollHeight <= list.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement!
    const found = new Set<string>()
    const frame = () => new Promise((r) => requestAnimationFrame(r))
    const at = () => el.querySelector('[data-testid="org-answer-option"]')!.getBoundingClientRect().top - list.getBoundingClientRect().bottom
    // The browser puts the list back by the room it was given above, a frame later: only then is it scrolled.
    await frame(); await frame()
    list.scrollTop += at()
    await frame(); await frame()
    if (Math.abs(at()) > 2) throw new Error(`the first choice stands ${at()} px from the list's lower edge`)
    for (let i = 0; i < 60; i++) {
      list.scrollTop += 6
      await frame()
      for (const o of el.querySelectorAll('[data-testid="org-answer-option"]')) {
        const r = o.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        if (hit?.closest('.org-thread-entry-meta')) found.add(o.textContent!)
      }
    }
    pads.forEach((p) => p.remove())
    return [...found]
  })
  expect(await over(), 'choices under the last row of their Request').toEqual([])
})
