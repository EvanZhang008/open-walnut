/**
 * A decision he has not made stays on his card after a plain reply of the agent (src/core/org/undecided.ts): the agent asks,
 * then writes an ordinary answer marked answered, then done; the question and its choices wait on, through a reload too, and
 * his pick ends it. The agent alone ends one in three ways: void with its reason, on a card that stays or by a close, and
 * another question in its place, also by the card line of the very turn that asked the first. And a pick of his can be changed at
 * once, whatever else on the card he has not read (CHANGES). At 1568 and 390 px. Fake data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { LIGHT_RUN, bringNew, timeBy } from './card-look-run'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { moved, readsPlaces } from './goes-on-helpers'
import { wheelToMiddle } from './thread-light-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.STAYS_SHOTS ?? 'test-results/decision-stays'
const ON = [...PROD, 'threads_keys_below', 'threads_ack_clear', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_request_response', 'threads_answer_before_ask', 'threads_reply_is_card', 'threads_reply_tag', 'threads_reply_said', 'threads_ack_boxes', 'threads_node_closes_finished', 'threads_organize']
const WIDTHS = [1568, 390] as const
const DAYS = ['Saturday', 'Sunday']
/** The card he picks on, and one for each end that is the agent's. */
const CARDS = ['pick', 'void', 'close', 'next', 'line'] as const
type Which = (typeof CARDS)[number]
const NAMES: Record<Which, string> = { pick: 'Tulips', void: 'Crocus', close: 'Dahlia', next: 'Iris', line: 'Lily' }
const idOf = (w: number, c: Which = 'pick') => `th-0000000e${w === 390 ? 'b' : 'a'}00${CARDS.indexOf(c)}`
/** Each card asks its own: one he answered is not asked again word for word on another card. */
const qOf = (w: number, c: Which) => `Which day do we plant the ${NAMES[c].toLowerCase()} ${w === 390 ? 'in the pots' : 'by the wall'}?`
const KIND = { user_kind: 'user_own', user_kind_why: 'He plants them himself, on a day he is free' }
const now = Date.now(), ago = (m: number) => new Date(now - m * 60_000).toISOString()
const made: string[] = []
let lead = '', sid = '', release: RestoreServerFlags | undefined

/** His question, answered and read: the agent asks him on it in the walk. */
const card = (w: number, c: Which) => {
  const id = idOf(w, c), m = id.replace('th-', 'tm-')
  return { id, title: `${NAMES[c]} ${w} ${STAMP}`, titled: true, state: 'answered', reply: 'Three times their own height.', replyAt: ago(79), latest: 'Depth told', createdAt: ago(90), updatedAt: ago(70), by: `task:${lead}`,
    messages: [{ id: m, at: ago(80), text: 'How deep do the bulbs go?', asks: 'How deep the bulbs go', via: 'chat', req: CARDS.indexOf(c) + 1 + (w === 390 ? 10 : 0), round: 'A', readAt: ago(70), readsNothing: true, answer: { text: 'Three times their own height.', at: ago(79), part: true },
      replies: [{ name: 'A1', id: id.replace('th-', 'rp-'), at: ago(79), filedAt: ago(79), kind: 'answer', text: 'Three times their own height.', from: 'answer', acted: { how: 'ack', at: ago(70) } }] }] }
}

/** What else a card holds beside the decision he picks on: nothing, an answer or an update he has not read, or a second open decision (he picks on the newest, or on the older one). */
const CHANGES = ['alone', 'answer', 'update', 'two', 'older'] as const
type Change = (typeof CHANGES)[number]
const VIEWS = ['list', 'conversation'] as const
type View = (typeof VIEWS)[number]
const POTS = ['Zinc', 'Clay', 'Wood']
const changeId = (w: number, v: View, k: Change) => `th-0000000e${w === 390 ? 'd' : 'c'}${VIEWS.indexOf(v)}0${CHANGES.indexOf(k)}`
const changeQ = (w: number, v: View, k: Change) => `Which ${{ alone: 'tub', answer: 'trough', update: 'pail', two: 'crate', older: 'barrel' }[k]} for the ${v === 'list' ? 'thyme' : 'sage'}${w === 390 ? ' cuttings' : ''}?`
/** The changes stand in lists of their own, one a width and a view: the rows of the cards above stay in the part of their list that is drawn. */
const changeNodes = new Map<string, { lead: string; sid: string }>()
const changeCard = (lead: string, w: number, v: View, k: Change, i: number) => {
  const id = changeId(w, v, k), key = id.slice(3), two = k === 'two' || k === 'older'
  const said = (n: number, name: string, min: number, text: string, more: object) => ({ id: `rp-${key}${n}${name.slice(1)}`, name, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true, ...more })
  const his = (n: number, min: number, text: string, replies: object[]) => ({ id: `tm-${key}${n}`, at: ago(min), text, asks: text, via: 'chat', req: 100 + i * 3 + n, round: 'A', readsNothing: true, replies })
  const ask = { kind: 'ask', from: 'ask', ask: changeQ(w, v, k), options: POTS, by: `task:${lead}` }
  const other = { ...ask, ask: `Where does the ${k === 'older' ? 'hose' : 'rake'} hang${w === 390 ? ' now' : ''}${v === 'list' ? '' : ' then'}?`, options: ['By the door', 'In the shed'] }
  // Of two, the older one is kept open beside the one the thread waits on.
  const [first, last] = k === 'older' ? [ask, other] : [other, ask]
  // The older one has its choices in its Request while the agent is at work again with both kept open (KeptAnswer.tsx): its line, written
  // after the questions, is a message of the card as every line is, so it is never taken for the words a question was put with.
  const MULCH = 'The mulch is on its way.', line = k === 'older' ? 20 + i : 30 + i
  const waits = k === 'older' ? { state: 'working', reply: MULCH } : { state: 'needs', needsAt: ago(30 + i), ask: last.ask, askId: `ak-${key}2`, reply: `About it: ${last.ask}`, options: last.options.map((label, n) => ({ id: `o${n + 1}`, label })) }
  return { id, title: `Pots ${k}`, titled: true, createdAt: ago(200 + i), updatedAt: ago(line), by: `task:${lead}`, ...waits, replyAt: ago(line), latest: 'Pots', user_kind: KIND.user_kind, user_kind_why: KIND.user_kind_why,
    messages: [
      ...(k === 'alone' ? [] : [his(1, 190, 'How do the beds look?', [two
        ? said(1, 'A1', 120 + i, `About it: ${first.ask}`, { ...first, askId: `ak-${key}1`, undecided: true, keptOpen: ago(line) })
        : said(1, 'A1', 120 + i, 'The beds are dug over and the paths are swept.', k === 'update' ? { kind: 'update', from: 'summary' } : {})])]),
      his(2, 180, 'What do we plant the herbs in?', [said(2, 'A1', 30 + i, `About it: ${last.ask}`, { ...last, askId: `ak-${key}2`, ...(k === 'older' ? { undecided: true, keptOpen: ago(line) } : {}) }), ...(k === 'older' ? [said(2, 'A2', line, MULCH, { kind: 'update', from: 'summary' })] : [])]),
    ] }
}

/** A card with two open decisions, both answered while he looks: the newest on this card, or on another one that asks it too, then the older one here. */
const WAYS = ['here', 'there'] as const
type Way = (typeof WAYS)[number]
const bothId = (w: number, way: Way | 'other') => `th-0000000e${w === 390 ? 'f' : 'e'}00${[...WAYS, 'other'].indexOf(way)}`
const bothQ = (w: number, way: Way) => ({ newest: `Which tray for the ${way === 'here' ? 'basil' : 'mint'}${w === 390 ? ' cuttings' : ''}?`, older: `Where does the ${way === 'here' ? 'spade' : 'broom'} hang${w === 390 ? ' now' : ''}?` })
const bothNodes = new Map<number, { lead: string; sid: string }>()
const bothCards = (lead: string, w: number): object[] => {
  const as = (k: Change, id: string, way: Way, i: number): object => {
    const from = changeId(w, 'list', k), q = bothQ(w, way), swap: Array<[string, string]> = [[from.slice(3), id.slice(3)], [changeQ(w, 'list', k), q.newest], [`Where does the rake hang${w === 390 ? ' now' : ''}?`, q.older],
      // The other card asks the very decision of the one beside it: one decision by its id, never by its words.
      ...(id === bothId(w, 'other') ? [[`ak-${id.slice(3)}2`, `ak-${bothId(w, 'there').slice(3)}2`] as [string, string]] : [])]
    return JSON.parse(swap.reduce((s, [a, b]) => s.split(a).join(b), JSON.stringify(changeCard(lead, w, 'list', k, i)))) as object
  }
  // The other card asks the same decision: one by its id, never by its words.
  const sameId = (c: object): object => JSON.parse(JSON.stringify(c).split(`ak-${bothId(w, 'other').slice(3)}2`).join(`ak-${bothId(w, 'there').slice(3)}2`)) as object
  return [as('two', bothId(w, 'here'), 'here', 6), as('two', bothId(w, 'there'), 'there', 7), sameId(as('alone', bothId(w, 'other'), 'there', 8))]
}

/** Two open decisions on one card, one of them answered: which, how, and where he looks. By words in each view; a pick in By time (CHANGES has the others). */
const LOOKS = ['list', 'time', 'conversation'] as const, HOWS = ['words', 'option'] as const
const ONE_OF_TWO = (['older', 'two'] as const).flatMap((k) => LOOKS.flatMap((v) => HOWS.flatMap((how) => (how === 'words' || v === 'time' ? [{ k, v, how }] : []))))
const oneId = (w: number, i: number) => `th-0000000d${w === 390 ? 'd' : 'c'}00${i.toString(16)}`
const PLANTS = ['fennel', 'borage', 'chervil', 'lovage', 'savory', 'tansy', 'yarrow', 'comfrey']
const oneQ = (w: number, i: number) => ({ his: `Which pot for the ${PLANTS[i]}${w === 390 ? ' cuttings' : ''}?`, other: `Where does the ${PLANTS[i]} label go${w === 390 ? ' now' : ''}?` })
const oneNodes = new Map<number, { lead: string; sid: string }>()
const oneCard = (lead: string, w: number, i: number): object => {
  const { k } = ONE_OF_TWO[i]!, q = oneQ(w, i), swap: Array<[string, string]> = [[changeId(w, 'list', k).slice(3), oneId(w, i).slice(3)], [changeQ(w, 'list', k), q.his], [`Where does the ${k === 'older' ? 'hose' : 'rake'} hang${w === 390 ? ' now' : ''}?`, q.other], [`Pots ${k}`, `Pots ${PLANTS[i]}`]]
  return JSON.parse(swap.reduce((s, [a, b]) => s.split(a).join(b), JSON.stringify(changeCard(lead, w, 'list', k, i)))) as object
}

test.setTimeout(180_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(PORT)
  fs.mkdirSync(SHOTS, { recursive: true })
  release = await holdServerFlags(request, walnutHome, Object.fromEntries(ON.map((f) => [f, true])))
  const project = `Garden stays ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(walnutHome, lead, WIDTHS.flatMap((w) => CARDS.map((c) => card(w, c))))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  for (const w of WIDTHS) for (const v of VIEWS) {
    const at = `Pots ${w} ${v} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shelf ${at}`, project: at, source: 'local' })).task.id)
    const node = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: at })).task.id
    made.push(node)
    writeLeadThreads(walnutHome, node, CHANGES.map((k, i) => changeCard(node, w, v, k, i)))
    changeNodes.set(`${w}${v}`, { lead: node, sid: await startNode(request, node) })
    await send(request, 'patch', `/api/tasks/${node}`, { threads_only: true })
  }
  for (const w of WIDTHS) {
    const at = `Trays ${w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shelf ${at}`, project: at, source: 'local' })).task.id)
    const node = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: at })).task.id
    made.push(node)
    writeLeadThreads(walnutHome, node, bothCards(node, w))
    bothNodes.set(w, { lead: node, sid: await startNode(request, node) })
    await send(request, 'patch', `/api/tasks/${node}`, { threads_only: true })
  }
  for (const w of WIDTHS) {
    const at = `Labels ${w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shelf ${at}`, project: at, source: 'local' })).task.id)
    const node = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: at })).task.id
    made.push(node)
    writeLeadThreads(walnutHome, node, ONE_OF_TWO.map((_x, i) => oneCard(node, w, i)))
    oneNodes.set(w, { lead: node, sid: await startNode(request, node) })
    await send(request, 'patch', `/api/tasks/${node}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const at = (page: Page, w: number, c: Which): Locator => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view').locator(`[data-testid="org-thread"][data-thread-id="${idOf(w, c)}"]:not([data-copy])`)
/** The card, open. */
async function shown(page: Page, w: number, c: Which): Promise<Locator> {
  const l = at(page, w, c)
  // A card that asked later stands over it, open: the ones under it are drawn as the end of the list comes near.
  await expect(async () => { if (!(await l.count())) await page.getByTestId('threads-only-view').getByTestId('org-thread').last().scrollIntoViewIfNeeded(); expect(await l.count()).toBe(1) }).toPass({ timeout: 30_000 })
  const show = l.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await l.scrollIntoViewIfNeeded()
  return l
}
const choices = (c: Locator) => c.getByTestId('org-answer-option').and(c.page().locator(':visible'))
/** Those he can still press: a question that is over stands greyed where it was until he leaves. */
const pressable = (c: Locator) => choices(c).and(c.page().locator(':enabled'))
/** A write of the agent on its own card, as its thread_update sends it. */
async function agentWrites(request: APIRequestContext, w: number, c: Which, patch: object, code = 200): Promise<void> {
  const res = await request.patch(`/api/v1/tasks/${lead}/threads/${idOf(w, c)}`, { headers: { 'x-walnut-caller-sid': sid }, data: patch })
  expect(res.status(), await res.text()).toBe(code)
}
const asks = (request: APIRequestContext, w: number, c: Which, q = qOf(w, c), labels = DAYS) => agentWrites(request, w, c, { state: 'needs', ask: q, reply: q, options: labels.map((label) => ({ label })), ...KIND })
/** The id of the first question of that card. */
const firstAsked = async (request: APIRequestContext, w: number, c: Which): Promise<string> => {
  const { thread } = await (await request.get(`/api/v1/tasks/${lead}/threads/${idOf(w, c)}`)).json() as { thread: { opener?: { replies?: Array<{ ask?: string; askId?: string }> }; messages: Array<{ replies?: Array<{ ask?: string; askId?: string }> }> } }
  return [thread.opener, ...thread.messages].flatMap((m) => m?.replies ?? []).find((r) => r.ask === qOf(w, c))!.askId!
}
const says = async (request: APIRequestContext, w: number, c: Which) => {
  const { threads } = await (await request.get(`/api/v1/tasks/${lead}/threads`)).json() as { threads: Array<{ id: string; status5?: { thread: string } }> }
  return threads.find((x) => x.id === idOf(w, c))?.status5?.thread
}
async function start(page: Page, w: number): Promise<void> {
  await page.setViewportSize({ width: w, height: 900 })
  await isolateUiPrefs(page); await pinPageFlags(page, ON, []); await seedColumns(page, [sid])
  await loadHome(page)
}

for (const w of WIDTHS) {
  test(`${w}: a plain reply, answered and then done, leaves the question and its choices, a reload too, until he picks`, async ({ page, request }) => {
    await start(page, w)
    await asks(request, w, 'pick')
    let c = await shown(page, w, 'pick')
    const shot = (name: string) => c.screenshot({ path: `${SHOTS}/${w}-${name}.png` })
    const waits = async () => {
      await expect(c).toContainText(qOf(w, 'pick'))
      await expect(choices(c)).toHaveText(DAYS.map((d) => new RegExp(d)))
      expect(await says(request, w, 'pick')).toBe('decide')
    }
    await expect(choices(c)).toHaveCount(2, { timeout: 30_000 })
    await waits(); await shot('1-asked')
    await agentWrites(request, w, 'pick', { state: 'answered', reply: 'The soil came today, and it is dug in.' })
    await bringNew(page)
    await expect(c).toContainText('The soil came today', { timeout: 30_000 })
    await waits(); await shot('2-after-answered')
    await agentWrites(request, w, 'pick', { state: 'done', reply: 'The path beside the bed is swept.' })
    await bringNew(page)
    await expect(c).toContainText('The path beside the bed', { timeout: 30_000 })
    await waits(); await shot('3-after-done')
    await loadHome(page)
    c = await shown(page, w, 'pick')
    await waits(); await shot('4-reloaded')
    await choices(c).nth(1).click()
    await expect.poll(() => says(request, w, 'pick'), { timeout: 30_000 }).not.toBe('decide')
    // Greyed where it stands with his pick marked, and another one still his to press, the agent's words he has not read beside it.
    await expect(choices(c).and(page.locator('[data-chosen]'))).toHaveText(new RegExp(DAYS[1]!))
    await expect(pressable(c)).toHaveCount(DAYS.length)
    await shot('5-picked')
    // His pick answered: over one with no answer yet the same question goes on no other card, and the next test asks it on three.
    await agentWrites(request, w, 'pick', { state: 'answered', reply: 'The bulbs go in on the day you picked.' })
  })

  test(`${w}: the agent ends one by saying it is void and why, or by another question that names it`, async ({ page, request }) => {
    // Asked before he opens the page: cards that come while he reads wait behind "Show new cards".
    for (const c of ['void', 'close', 'next'] as const) await asks(request, w, c)
    await start(page, w)
    const shot = (c: Locator, name: string) => c.screenshot({ path: `${SHOTS}/${w}-${name}.png` })

    const isVoid = await shown(page, w, 'void')
    await expect(choices(isVoid)).toHaveCount(2, { timeout: 30_000 })
    // The door thread_update sends its `outdated` through.
    const flagged = await request.post('/api/v1/org/organize/outdated', { headers: { 'x-walnut-caller-sid': sid }, data: { node: lead, thread: idOf(w, 'void'), why: 'The bulbs were sold' } })
    expect(flagged.status(), await flagged.text()).toBe(200)
    await expect(pressable(isVoid)).toHaveCount(0, { timeout: 30_000 })
    await expect(isVoid.getByTestId('org-thread-outdated')).toContainText('The bulbs were sold')
    // Its reason stands in the question's own box, not only at the top of the card.
    await expect(isVoid.locator('[data-decision-box]')).toContainText('No longer asked: The bulbs were sold. Moved to')
    await isVoid.locator('[data-decision-box]').scrollIntoViewIfNeeded()
    await shot(isVoid, '6-void')

    const next = await shown(page, w, 'next')
    await expect(choices(next)).toHaveCount(2, { timeout: 30_000 })
    await asks(request, w, 'next', 'Red or white irises?', ['Red', 'White'])
    await bringNew(page)
    // Said to replace none, it stands beside the first, and each has its choices to press.
    await expect(pressable(next)).toHaveCount(4, { timeout: 30_000 })
    await shot(next, '7-both-questions')
    const first = await firstAsked(request, w, 'next')
    await agentWrites(request, w, 'next', { supersedes: [first] })
    await expect(pressable(next)).toHaveText([/Red/, /White/], { timeout: 30_000 })
    await shot(next, '7-new-question')

    const closed = await shown(page, w, 'close')
    await expect(choices(closed)).toHaveCount(2, { timeout: 30_000 })
    await agentWrites(request, w, 'close', { close: 'dropped' }, 409)
    await shot(closed, '8-close-without-a-reason-refused')
    await expect(pressable(closed)).toHaveCount(2)
    await agentWrites(request, w, 'close', { close: 'dropped', close_why: 'The dahlias froze' })
    await expect(pressable(at(page, w, 'close'))).toHaveCount(0, { timeout: 30_000 })
    await page.screenshot({ path: `${SHOTS}/${w}-9-closed-with-its-reason.png` })
    for (const [c, says5] of [['void', false], ['close', false], ['next', true]] as const) expect(await says(request, w, c) === 'decide', c).toBe(says5)

    // It is kept with the question: the agent writes on, its line at the top goes, and the page is drawn anew.
    await agentWrites(request, w, 'void', { state: 'answered', reply: 'The empty bed is raked.' })
    await loadHome(page)
    const later = await shown(page, w, 'void')
    await expect(later).toContainText('The empty bed is raked.', { timeout: 30_000 })
    await expect(later.getByTestId('org-thread-outdated')).toHaveCount(0)
    // The page drawn anew folds what is over into one line.
    await later.getByRole('button', { name: /^Acknowledged/ }).first().click()
    await expect(later.getByTestId('org-thread-taken-back')).toHaveText(/: The bulbs were sold$/)
    await expect(later).toContainText(qOf(w, 'void'))
    await later.getByTestId('org-thread-taken-back').scrollIntoViewIfNeeded()
    await shot(later, '10-void-later')
  })

  test(`${w}: one question waits and the line of that turn's reply asks another: both ask, a reload too, and the first is replaced once the agent names it`, async ({ page, request }) => {
    await asks(request, w, 'line')
    await start(page, w)
    let c = await shown(page, w, 'line')
    const shot = (name: string) => c.screenshot({ path: `${SHOTS}/${w}-${name}.png` })
    await expect(pressable(c)).toHaveText(DAYS.map((d) => new RegExp(d)), { timeout: 30_000 })
    await shot('11-one-waits')
    const WORDS = 'The watering can leaks at the seam.', NEXT = 'Mend the can or buy a new one?'
    await send(request, 'post', `/api/v1/sessions/${sid}/messages`, { text: `snapshot-clean-turn:${WORDS}\n\n<walnut-card thread="${idOf(w, 'line')}" needs="you" ask="${NEXT}" options="Mend it; Buy one" kind="${KIND.user_kind}" why="${KIND.user_kind_why}" latest="The can leaks"/>` })
    await bringNew(page)
    const asked = async (labels: string[]) => {
      await expect(pressable(c)).toHaveCount(labels.length, { timeout: 30_000 })
      expect((await pressable(c).allInnerTexts()).map((x) => labels.find((l) => x.includes(l))).sort()).toEqual([...labels].sort())
      await expect(c.getByText(WORDS, { exact: true }).and(page.locator(':visible'))).toHaveCount(1)
      expect(await says(request, w, 'line')).toBe('decide')
    }
    const NEW = ['Mend it', 'Buy one']
    await asked([...DAYS, ...NEW]); await shot('12-both-ask')
    await loadHome(page)
    c = await shown(page, w, 'line')
    await asked([...DAYS, ...NEW]); await shot('13-both-ask-reloaded')
    await agentWrites(request, w, 'line', { supersedes: [await firstAsked(request, w, 'line')] })
    await asked(NEW)
    await loadHome(page)
    c = await shown(page, w, 'line')
    await asked(NEW); await shot('13-second-asks-reloaded')
    // The first is over: it stands and says so, with nothing to press (the page draws no choices on a question that was replaced: request-decided.ts), in the fold of what is over, or in his Request folded whole.
    const over = c.getByRole('button', { name: /^Acknowledged/ }), request1 = c.getByText('How deep the bulbs go').first()
    if (!(await over.count())) await request1.click()
    if (await over.count()) await over.first().click()
    await expect(c).toContainText(qOf(w, 'line'))
    // "Replaced" where the second was asked under the same words of his, else only over (decision-ended.ts endedOf).
    await expect(c).toContainText(/Replaced by a newer question|No longer asked|A newer question on this card replaces it/)
    await expect(pressable(c)).toHaveText([/Mend it/, /Buy one/])
    await c.getByText(qOf(w, 'line')).first().scrollIntoViewIfNeeded()
    await shot('14-the-first-replaced')
  })
}

// 2026-12-27: with anything else unread on the card, the choices went dead at his pick until the page was drawn anew.
for (const w of WIDTHS) for (const v of VIEWS) for (const k of CHANGES) {
  test(`change ${w} ${v} ${k}: his pick can be changed at once, twice, and nothing moves`, async ({ page, request }) => {
    const id = changeId(w, v, k), q = changeQ(w, v, k), { lead, sid } = changeNodes.get(`${w}${v}`)!
    await page.setViewportSize({ width: w, height: 900 })
    await isolateUiPrefs(page); await pinPageFlags(page, [...ON, 'threads_time_view'], []); await seedColumns(page, [sid])
    await loadHome(page)
    const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
    let c: Locator
    if (v === 'conversation') {
      await pane.getByTestId('org-threads-view-time').click()
      await timeBy(pane, 'conversation')
      c = pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`).filter({ has: page.getByText(q) }).first()
      // The older ones are drawn as the end of the list comes near.
      await expect(async () => { if (!(await c.count())) await pane.getByTestId('thread-time-item').last().scrollIntoViewIfNeeded(); expect(await c.count()).toBe(1) }).toPass({ timeout: 60_000 })
    } else {
      c = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      await expect(c).toHaveCount(1, { timeout: 30_000 })
      const show = c.getByTestId('org-thread-show')
      if (await show.count()) await show.first().click()
    }
    const option = (label: string) => c.getByTestId('org-answer-option').filter({ hasText: label })
    await expect(option('Zinc')).toBeVisible({ timeout: 30_000 })
    // The list alone is scrolled, and he presses where the option is: scrolling an element into view also moves what is inside a box that hides its overflow.
    await expect(async () => {
      const off = await option('Zinc').evaluate((el) => {
        let list = el.parentElement
        while (list && !(/auto|scroll/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement
        const at = el.getBoundingClientRect(), was = list?.scrollTop ?? 0
        list?.scrollBy(0, at.top - innerHeight / 2)
        return Math.abs((list?.scrollTop ?? 0) - was)
      })
      expect(off, 'the list stands').toBeLessThan(2)
    }).toPass({ timeout: 30_000 })
    const press = async (label: string) => { const b = (await option(label).boundingBox())!; await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2) }
    const shot = async (name: string) => { await page.screenshot({ path: `${SHOTS}/change-${w}-${v}-${k}-${name}.png` }) }
    const tops = () => c.getByTestId('org-answer-option').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().top)))
    const was = await tops()
    await shot('0')
    const picked = async (label: string) => {
      await expect(option(label)).toHaveAttribute('data-chosen', 'true')
      for (const p of POTS) await expect(option(p), `${p} can be pressed once ${label} is picked`).toBeEnabled({ timeout: 10_000 })
      // A pixel is the rounding of a half one.
      const now = await tops()
      expect(now, 'no choice moved').toHaveLength(was.length)
      for (const [i, y] of now.entries()) expect(Math.abs(y - was[i]!), `no choice moved: ${was} to ${now}`).toBeLessThanOrEqual(1)
      await expect.poll(async () => {
        const { threads } = await (await request.get(`/api/v1/tasks/${lead}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: { pick?: { label: string } } }> }> }> }
        return threads.find((x) => x.id === id)?.messages.flatMap((m) => m.replies ?? []).filter((r) => r.ask === q).map((r) => r.acted?.pick?.label)
      }, { timeout: 15_000 }).toEqual([label])
    }
    await press('Zinc')
    await shot('1-picked')
    await picked('Zinc')
    await press('Clay')
    await picked('Clay')
    await press('Wood')
    await picked('Wood')
    await shot('2-changed')
  })
}

// 2026-12-27: with both answered the card was drawn from what the server says of it now, and the older question left it with its choices.
for (const w of WIDTHS) for (const way of WAYS) {
  test(`both ${w} ${way}: the older of two decisions stays where it asked with his pick, once both are answered`, async ({ page, request }) => {
    const { lead, sid } = bothNodes.get(w)!, q = bothQ(w, way)
    await page.setViewportSize({ width: w, height: 900 })
    await isolateUiPrefs(page); await pinPageFlags(page, ON, []); await seedColumns(page, [sid])
    await loadHome(page)
    const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
    const open = async (id: string): Promise<Locator> => {
      const c = pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
      await expect(c).toHaveCount(1, { timeout: 30_000 })
      const show = c.getByTestId('org-thread-show')
      if (await show.count()) await show.first().click()
      return c
    }
    const c = await open(bothId(w, way)), other = way === 'there' ? await open(bothId(w, 'other')) : c
    const option = (on: Locator, label: string) => on.getByTestId('org-answer-option').filter({ hasText: label })
    await expect(option(c, 'In the shed')).toBeVisible({ timeout: 30_000 })
    /** What he sees of the older question, and where on the card. */
    const older = () => c.evaluate((el, ask) => {
      const top = el.getBoundingClientRect().top, seen = (x: Element) => x.getClientRects().length > 0
      const options = [...el.querySelectorAll('[data-testid="org-answer-option"]')].filter((x) => seen(x) && /door|shed/.test(x.textContent ?? ''))
      const words = [...el.querySelectorAll('*')].filter((x) => seen(x) && !x.children.length && (x.textContent ?? '').includes(ask))
      return { height: Math.round(el.getBoundingClientRect().height), words: words.length, options: options.map((x) => Math.round(x.getBoundingClientRect().top - top)) }
    }, q.older)
    const served = async (id: string) => {
      const { threads } = await (await request.get(`/api/v1/tasks/${lead}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: { pick?: { label: string } } }> }> }> }
      return Object.fromEntries(threads.find((x) => x.id === id)?.messages.flatMap((m) => m.replies ?? []).filter((r) => r.ask).map((r) => [r.ask, r.acted?.pick?.label]) ?? [])
    }
    const shot = async (name: string) => { await c.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOTS}/both-${w}-${way}-${name}.png` }) }
    await shot('0')
    const was = await older()
    expect(was.options).toHaveLength(2)
    expect(was.words).toBeGreaterThan(0)
    await option(other, 'Clay').click()
    await expect(option(c, 'Clay')).toHaveAttribute('data-chosen', 'true', { timeout: 20_000 })
    await expect(option(c, 'In the shed')).toBeEnabled()
    await shot('1-newest')
    const before = await older()
    await option(c, 'In the shed').click()
    await expect(option(c, 'In the shed')).toHaveAttribute('data-chosen', 'true')
    await expect.poll(() => served(bothId(w, way)), { timeout: 20_000 }).toEqual({ [q.newest]: 'Clay', [q.older]: 'In the shed' })
    // The page has read that too: the card asks him nothing any more.
    // The lighter card says it nowhere but at a question that waits.
    if (LIGHT_RUN) await expect(c.getByText('Needs you').filter({ visible: true })).toHaveCount(0, { timeout: 20_000 })
    else await expect(c.getByTestId('org-thread-state').first()).not.toContainText('Needs you', { timeout: 20_000 })
    // Nor does the Request the older one stands in (2026-12-27: it said "Needs you" over his pick).
    await expect(c.getByTestId('org-conversation-status').filter({ hasText: 'Needs you', visible: true })).toHaveCount(0)
    await shot('2-both')
    const after = await older()
    expect(after.words, 'its question stands').toBe(was.words)
    await expect(option(c, 'In the shed')).toHaveAttribute('data-chosen', 'true')
    await expect(option(c, 'Clay')).toHaveAttribute('data-chosen', 'true')
    expect(after.options, 'its choices stand').toHaveLength(2)
    for (const [i, y] of after.options.entries()) expect(Math.abs(y - before.options[i]!), `no choice moved: ${before.options} to ${after.options}`).toBeLessThanOrEqual(1)
    expect(Math.abs(after.height - before.height), `the card keeps its height: ${before.height} to ${after.height}`).toBeLessThanOrEqual(1)
  })
}

for (const w of WIDTHS) for (const [i, { k, v, how }] of ONE_OF_TWO.entries()) {
  test(`one of two ${w} ${v} ${k} ${how}: his answer moves nothing on the card, also once it is filed`, async ({ page, request }) => {
    const { lead, sid } = oneNodes.get(w)!, id = oneId(w, i), q = oneQ(w, i)
    await page.setViewportSize({ width: w, height: 900 })
    await isolateUiPrefs(page); await pinPageFlags(page, [...ON, 'threads_time_view'], []); await seedColumns(page, [sid])
    await loadHome(page)
    const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
    if (v !== 'list') {
      await pane.getByTestId('org-threads-view-time').click()
      await timeBy(pane, v === 'time' ? 'thread' : 'conversation')
    }
    const c = v === 'conversation' ? pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id}"]`).filter({ has: page.getByText(q.his) }).first() : pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
    // The older ones are drawn as the end of the list comes near.
    await expect(async () => { if (!(await c.count())) await pane.locator('[data-testid="org-thread"], [data-testid="thread-time-item"]').last().scrollIntoViewIfNeeded(); expect(await c.count()).toBe(1) }).toPass({ timeout: 60_000 })
    const show = c.getByTestId('org-thread-show')
    if (v !== 'conversation' && await show.count()) await show.first().click()
    const zinc = c.getByTestId('org-answer-option').filter({ hasText: 'Zinc' })
    await expect(zinc).toBeVisible({ timeout: 30_000 })
    // By his wheel to the middle: with the list at its end the option lay behind the card's pinned name, which counts as in view, and the click itself scrolled the list.
    await wheelToMiddle(zinc)
    expect(await zinc.evaluate((x) => { const r = x.getBoundingClientRect(); return x.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }), 'the option is where he can press it').toBe(true)
    // Its own field stands under its options.
    const field = zinc.locator('xpath=ancestor::*[.//textarea][1]').locator('textarea').first()
    if (how === 'words') { await field.click(); await field.pressSequentially('The blue one by the door') }
    await page.screenshot({ path: `${SHOTS}/one-${w}-${v}-${k}-${how}-0.png` })
    await readsPlaces(page, `.main-page-session-column [data-thread-id="${id}"]`)
    if (how === 'words') await page.keyboard.press('Enter'); else await zinc.click()
    const served = async () => {
      const { threads } = await (await request.get(`/api/v1/tasks/${lead}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ replies?: Array<{ ask?: string; acted?: object }> }> }> }
      return threads.find((x) => x.id === id)?.messages.flatMap((m) => m.replies ?? []).filter((r) => r.acted).map((r) => r.ask)
    }
    await expect.poll(served, { timeout: 20_000 }).toEqual([q.his])
    // What the page draws once it has read that: the older one's row says how he answered; the decision's own box (on the lighter card the older one's too), that his words went, or that another option can be his pick.
    if (k === 'older' && !LIGHT_RUN) await expect(c.getByText(/Replied/).first()).toBeVisible({ timeout: 15_000 })
    else if (how === 'words') await expect(c.getByTestId('thread-stay-sent').first()).toHaveText('Sent', { timeout: 15_000 })
    else await expect(c.getByTestId('org-answer-option').filter({ hasText: 'Clay' })).toBeEnabled({ timeout: 15_000 })
    await page.screenshot({ path: `${SHOTS}/one-${w}-${v}-${k}-${how}-1.png` })
    expect(await moved(page), 'nothing moved').toEqual([])
  })
}
