/**
 * A list read at its very end keeps its place to the pixel while a part of a card comes or goes in one step with another of its
 * height (an empty Reply that closes, his sent words in its place). In WebKit it did not: a rule of the page styled the list, a size
 * container, again; the list was laid out once without the new part, the end moved up by its height and the scroll with it. On a
 * press the card went from under his finger and his pick was lost. Here every kind of part the page draws in the list is taken out
 * and put back in one step, so a rule that does it for any of them fails: css-has-invalidation-ratchet.test.ts, shape 4.
 * The List, the Time views, the Card view and a chat with cards. The engine is the point: `walnut-dev webkit`, as well as Chromium.
 */
import { expect, test, type APIRequestContext } from '@playwright/test'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { beforeAnySend } from './sent-row-time'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { answerTaskList } from './task-list-stub'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
/** The older question, which the card keeps open, and the newer one, the card's own. */
const SHELF = { n: 1, ask: 'The top shelf or the low one?', options: ['Top', 'Low'], pick: 'Top' }, POTS = { n: 2, ask: 'May I throw away the cracked pots?', options: ['Yes', 'No'], pick: 'Yes' }
type Q = typeof SHELF
const made: string[] = []
let release: RestoreServerFlags | undefined, home = '', n = 0

/** A card with both questions: under one message of his, or each under its own. */
function threadOf(id: string, one: boolean) {
  const k = id.slice(3), open = { undecided: true, keptOpen: at(18) }
  const asked = (q: Q, over = {}) => ({ name: one ? `A${q.n}` : 'A1', id: `rp-${k}${q.n}`, at: at(20 - q.n), filedAt: at(20 - q.n), placed: true, kind: 'ask', from: 'ask', text: `About it: ${q.ask}`, ask: q.ask, options: q.options, askId: `ask-${k}${q.n}`, ...over })
  const mine = (i: number, text: string, replies: object[]) => ({ id: `tm-${k}${i}`, at: at(30 - i), text, via: 'chat', req: i, round: String.fromCharCode(64 + i), readsNothing: true, replies })
  return { id, title: `Pots ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(40), updatedAt: at(8), latest: 'The pots', state: 'needs', ask: POTS.ask, askId: `ask-${k}2`, needsAt: at(18), reply: `About it: ${POTS.ask}`, replyAt: at(18), options: POTS.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay',
    messages: one ? [mine(1, 'what about the pots', [asked(SHELF, open), asked(POTS)])] : [mine(1, 'which shelf is for the blue ones', [asked(SHELF, open)]), mine(2, 'and the cracked ones', [asked(POTS)])] }
}
async function leadWith(request: APIRequestContext, ids: readonly string[], one: boolean) {
  const project = `Pots ${++n} ${STAMP}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Sort the pots', project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  writeLeadThreads(home, lead, ids.map((id) => threadOf(id, one)))
  return { lead, project }
}

test.describe.configure({ timeout: 300_000 })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  home = walnutHome
  release = await holdServerFlags(request, walnutHome, LIVE_THREADS_FLAGS)
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

/**
 * Each kind of element in the list (its tag and first class), out and in again with the list at its end: what moved it, and by how much.
 * Left out, for no rule of ours does it: a part that is or holds a size container (WebKit lays a new container out empty first), and what
 * stands right in a container that an `:empty` rule asks about.
 */
const MOVES = (root: Element) => {
  let box: Element = root
  while (!(box.scrollHeight > box.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(box).overflowY))) { if (!box.parentElement) return { kinds: 0, containers: 0, moved: ['no list that scrolls'] }; box = box.parentElement }
  const kinds = new Map<string, Element>(), moved: string[] = []
  const sized = (e: Element | null) => !!e && getComputedStyle(e).containerType !== 'normal'
  const all = [...box.querySelectorAll('*')], containers = all.filter(sized)
  for (const el of all) {
    if (el.getBoundingClientRect().height <= 1 || containers.some((c) => el.contains(c)) || (sized(el.parentElement) && el.parentElement!.matches('.ask-card-answer'))) continue
    kinds.set(`${el.tagName.toLowerCase()}.${el.classList[0] ?? ''}`, el)
  }
  for (const [kind, el] of kinds) {
    box.scrollTop = box.scrollHeight
    const was = box.scrollTop, next = el.nextSibling, parent = el.parentNode!
    parent.removeChild(el)
    parent.insertBefore(el, next)
    el.getBoundingClientRect()
    if (Math.abs(box.scrollTop - was) >= 1) moved.push(`${kind} ${box.scrollTop - was}`)
  }
  return { kinds: kinds.size, containers: containers.length, moved }
}

for (const light of [true, false]) test(`${light ? 'lighter cards' : 'cards of today'}: no part that comes or goes moves a list at its end`, async ({ page, request }) => {
  const ids = [0, 1, 2, 3].map((i) => `th-00000e${light ? 1 : 2}0000${i}`), { lead } = await leadWith(request, ids, false), sid = await startNode(request, lead)
  await send(request, 'patch', `/api/tasks/${lead}`, { threads_only: true })
  await page.setViewportSize({ width: 1568, height: 620 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: light }); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  for (const view of ['list', 'thread', 'conversation', 'card'] as const) await test.step(view, async () => {
    await pane.getByTestId(view === 'thread' || view === 'conversation' ? 'org-threads-view-time' : `org-threads-view-${view}`).click()
    if (view === 'thread' || view === 'conversation') await pane.getByTestId(`org-threads-time-${view}`).click()
    const last = pane.getByTestId('org-answer-option').filter({ visible: true }).last()
    await expect(last).toBeVisible({ timeout: 60_000 })
    // A Reply open and empty: its field is one of the parts.
    await pane.getByTestId('org-thread-box-reply').filter({ visible: true }).last().click()
    const { kinds, containers, moved } = await last.evaluate(MOVES)
    console.log('PLACE', test.info().project.name, light, view, kinds, containers, JSON.stringify(moved))
    expect(kinds, 'parts tried').toBeGreaterThan(20)
    expect(containers, 'size containers in the list').toBeGreaterThan(0)
    expect.soft(moved, view).toEqual([])
  })
})

for (const light of [true, false]) test(`${light ? 'lighter cards' : 'cards of today'}: no part that comes or goes moves a chat with cards at its end`, async ({ page, request }) => {
  const ids = [0, 1, 2].map((i) => `th-00000f${light ? 1 : 2}0000${i}`), { lead, project } = await leadWith(request, ids, true)
  const said = 'About it: the pots.', endOf = (id: string) => `<walnut-card thread="${id}" state="needs" ask="${POTS.ask}" options="Yes; No" latest="The pots"/>`
  const rows = [{ role: 'user', msgId: 'le-0', timestamp: beforeAnySend(at(29)), text: 'what about the pots' },
    ...ids.map((id, i) => ({ role: 'assistant', msgId: `le-${i + 1}`, timestamp: at(17 - i), text: said, hidden: `${cardOpenLine(id)}\n${endOf(id)}`, wrote: [{ id, title: 'Pots', replies: [`rp-${id.slice(3)}2`] }] }))]
  await page.setViewportSize({ width: 1568, height: 620 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, { ...dailyPageFlags(), top_thread: true, threads_ref_cards: true, threads_chat_cards: true, reply_thread_line: true, threads_light_card: light })
  await mockSession(page, rows, 'idle', undefined, { taskId: lead, project }, { 'session:send': {} })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, (route) => (new URL(route.request().url()).searchParams.get('raw') !== '1' ? route.fallback() : route.fulfill({ json: { messages: rows.map((r) => ('hidden' in r ? { ...r, rawText: [cardOpenLine(r.wrote[0]!.id), said, endOf(r.wrote[0]!.id)].join('\n') } : r)), cursor: rows.length, delta: false } })))
  const { tasks } = (await (await request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }
  await answerTaskList(page, () => tasks.map((t) => (t.id === lead ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
  const hist = await open(page), panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await waitForWs(page)
  await pickCards(page, panel)
  const last = hist.locator('[data-testid="chat-thread-card"] [data-testid="org-answer-option"]').filter({ visible: true }).last()
  await expect(last).toBeVisible({ timeout: 60_000 })
  const { kinds, containers, moved } = await last.evaluate(MOVES)
  console.log('PLACE', test.info().project.name, light, 'chat', kinds, containers, JSON.stringify(moved))
  expect(kinds, 'parts tried').toBeGreaterThan(20)
  expect(moved).toEqual([])
})
