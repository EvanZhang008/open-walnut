/**
 * The card above a chat takes at most half of the height he sees between the panel's header and its
 * composer (more would push what he reads
 * out of the window, and a decision with several options and a field of its own took more). One rule for every
 * card there: few options, many, long words, a card with every row at once, boxed and plain, in a wide
 * chat (1568 x 900), a narrow column of the same window, a short window (1280 x 700), a small one
 * (800 x 600) and a phone (390 x 844).
 *
 *   1. The top is at most half of what he sees, and nothing of it runs over the chat.
 *   2. Options with no room for all scroll inside the card: at least one is whole, the last one in
 *      sight is cut under a fade (more below reads at a glance), the wheel reaches the last one.
 *   3. The field for his own answer and the card's keys stand in the card, under no other box,
 *      whatever the options' scroll.
 *   4. The card keeps its height, and its field its place, while he scrolls the options, types several
 *      lines, or an answer comes.
 *   5. The newest answer of the chat under it keeps at least three lines in sight.
 *   6. What it leaves out is told: another open decision by the bar's key, options with no room for half of
 *      the next one by their count, a question that is the card's title in two lines before its words.
 *   8. A long answer opened by Show all is read to its last line in one scroller, in the same half.
 *   9. What a decision said before it was put again opens inside the block of its words: nothing around them moves.
 *  12. With the arrows from a short card to a long one, a card that has its room within the half stands whole, its Acknowledge too.
 *  13. Another decision that waits on the same card is told by the bar's key, one press from it, on the card and in the one row.
 *  11. A long answer opened on a card that asks nothing has the room its head and last row do not need, its Reply and Acknowledge whole.
 *  10. The words of what he is asked are never drawn away: in a low window (1280 x 640) and on a phone, Threads on and off, on the
 *      card and on the one that floats, the question, its words, each option and the field are reached by scrolling, two lines of the words in
 *      sight; where the half has no room for that (800 x 600) the card scrolls as one, its first option and its field held at its end.
 *   7. The card that floats from the top's one row (cards mode) goes by the same half (web/src/components/actions/top-half.ts).
 *  14. A task with Threads off, a tick list or a single choice, a letter beside it or none: every option and the field in the card, in reach.
 *  15. The floating card, open and untouched, moves by nothing.
 *  16. Every decision has its Acknowledge in sight in every room, in one line with its field where the room folds the box's last row. A real
 *      press on each option, on Send and on Acknowledge does what it says, Threads on and off, and a letter beside it still waits.
 *  17. With the eye of watched threads beside its name, a title whole in sight says of none of its words that there is more, and a cut one does.
 *  18. Where the card scrolls as one, the rows held at its end stand solid over its words once he answered too, by what is painted.
 *  19. In every room the first option, the field and Acknowledge stand in the card with no scroll, each clear of the others, however long the title or the
 *      question over them: that is held to whole lines and says there is more, and no line of words is cut through.
 *  20. Words he sent stand in his field in whole lines: two lines all of them, more with Show all.
 * Every page runs the switches of daily use (page-flags.ts dailyPageFlags).
 * Real: the fixture server, a mock CLI session, the threads routes. TOP_HALF_SHOTS=<dir> writes pictures.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { pickCards, pickMode } from './chat-cards-mode-helpers'
import { loadHome, presetPanelMode, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { LIGHT_RUN } from './light-run'
import { dailyPageFlags, pinPageFlags } from './page-flags'
import { holdPanelCountLock } from './panel-count-lock'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send } from './thread-reply-card-helpers'
import { ASK_OPTIONS_MAX as MOST } from '../../../src/core/ask-choice-count'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden half ${STAMP}`
const LEAD = `Garden lead ${STAMP}`
const SHOTS = process.env.TOP_HALF_SHOTS
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card', 'threads_modes', 'threads_layers', 'brief_off', 'threads_card_boxes', 'top_thread', 'threads_ack_stays', 'chat_glass_edges']
/** What every page here runs: the switches of daily use, `more` on beside them. */
const daily = (more: readonly string[] = []) => dailyPageFlags([...ON, ...more])
const made: string[] = []
// The server opens the thread of a report's ask by its own flags.
let release: RestoreServerFlags | null = null
const lead = { task: '', sid: '', chip: '', name: LEAD }
/** A second lead, its cards in the order he pages them: a short answer, long ones, two decisions on one card, a decision put again under long words. */
const pages = { task: '', sid: '', name: `Garden pages ${STAMP}` }
/** Two other chats of Home, so the lead's column is a narrow one of three. */
const beside: string[] = []
/** Tasks whose report asks with a tick list, a thread holding the ask: one with Threads on, one with them off. */
const ticks = { on: '', off: '', offlong: '', offone: '' }
/** A question of about 230 characters, held by a thread of a task with Threads off, and one of about 400 on the lead's card. */
const ASK_230 = 'Which of the bulbs do we put in the front bed by the gate, given the shade of the old hedge, the wet corner under the pump, the narrow path the children take in the morning and the two weeks we have left before the frost comes'
const ASK_400 = 'Which of the ways do we take to bring the water, the compost and the gravel down to the lower beds before the rain sets in, given the soft ground by the pond, the narrow gate the hired truck does not pass, the old pipe that leaks at both ends, the slope between the well and the shed, the path of old bricks that is slow to dry, and the two people we have for one day only in the last week of the month?'
const LONG_ASK = 'th-00000000d020'

const CARDS = { two: 'th-00000000d001', five: 'th-00000000d002', many: 'th-00000000d003', long: 'th-00000000d004', all: 'th-00000000d005', told: 'th-00000000d006' } as const
type Card = keyof typeof CARDS
const NAMES = Object.keys(CARDS) as Card[]
const COUNT: Record<Card, number> = { two: 2, five: 5, many: MOST, long: MOST, all: 4, told: 0 }

const SIZES = {
  wide: { width: 1568, height: 900, panels: '1' },
  narrow: { width: 1568, height: 900, panels: '3' },
  short: { width: 1280, height: 700, panels: '1' },
  small: { width: 800, height: 600, panels: '1' },
  phone: { width: 390, height: 844, panels: '1' },
} as const
/** 1280 x 700 at 125% zoom. */
const ZOOMED = { width: 1024, height: 560 }
/** A card whose question is its title, with no question drawn under it. */
const TITLED = 'th-00000000d007'
/** One whose question is a title of about 800 characters. */
const TITLE_800 = 'th-00000000d022'
/** Decisions with a long answer over their options: its length in characters. */
const LONG_ANSWER = { 'th-00000000d008': 3_800, 'th-00000000d009': 16_000 } as const
/** A long answer on a card that asks nothing: Reply and Acknowledge are its keys. */
const LONG_TOLD = 'th-00000000d021'
const LAST_LINE = 'This is the last line of the garden report.'
/** Decisions put again after he said something else, so the letter they were first about is behind "Earlier version": how many options each has. */
const PUT_AGAIN = { 'th-00000000d010': 2, 'th-00000000d011': 5 } as const
const AGAIN = 'Yes, it is back in the shed.', LETTER_END = 'With kind regards from the garden.'
type Size = keyof typeof SIZES
/** The second lead's: answers of 2 to 60 sentences, then a card that asks two things, then one put again. */
const PAGED = [1, 20, 20, 3, 4, 5].map((n, k) => ({ id: `th-00000000e00${k}`, n }))
const TWICE = 'th-00000000e010', AGAIN_LONG = 'th-00000000e011'
const FIRST_ASK = 'Gravel or bark for the lower path?', SECOND_ASK = 'Which net goes over the ferns?'
/** The looks and the switches of his own page. */
const HIS = ['threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'reply_thread_line', 'threads_ack_clear', 'threads_ack_every_card', 'threads_requests', 'threads_request_response']

const WHY = 'Hornbeam keeps its leaves through winter and takes hard pruning; beech is slower and dearer; privet is the cheapest and needs cutting three times a year. '
/** The chat's own newest answer: longer than the room under any card here. */
const SAID = `The beds stand as they stood on Monday. ${WHY.repeat(9)}`
const option = (n: number, label: string, detail?: string) => ({ id: `o${n}`, label, ...(detail ? { detail } : {}), ...(n === 0 ? { recommended: true } : {}) })

test.describe.configure({ mode: 'default' })
test.setTimeout(420_000)
// It sets how many panels a page shows, one value the fixture's specs share.
holdPanelCountLock('test')

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  lead.chip = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Fence posts ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(lead.chip)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: LEAD, project: PROJECT, source: 'local' })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const asked = (id: string, n: number, title: string, ask: string | null, reply: string, options: unknown[], extra: Record<string, unknown> = {}, earlier: unknown[] = []) => ({
    id, title, titled: true, state: 'needs', ...(ask ? { ask } : {}), reply, replyAt: at(10 + n), options, createdAt: at(200 - n), updatedAt: at(10 + n),
    messages: [...earlier, { id: `tm-00000000d${n}09`, at: at(60 + n), text: 'What do we plant along the fence?', via: 'chat' }], ...extra,
  })
  const threads = [
    asked(CARDS.two, 1, `Which hedge along the north fence? ${STAMP}`, null, 'Both are in stock this week.', [option(0, 'Hornbeam'), option(1, 'Beech')]),
    asked(CARDS.five, 2, `Path edging for the herb bed ${STAMP}`, 'Which edging do we lay along the herb bed?', `The path is laid on Friday. ${WHY}`,
      ['Brick', 'Slate', 'Oak board', 'Steel strip', 'Box hedge'].map((l, k) => option(k, l, `Edging ${k + 1} of five, ready this week`))),
    asked(CARDS.many, 3, `Plants for the long border ${STAMP}`, 'Which plant leads the long border this spring?', WHY.repeat(5),
      Array.from({ length: MOST }, (_v, k) => option(k, `Border plan ${k + 1}`, `Plan ${k + 1} flowers from May to September and needs two people for a day`))),
    asked(CARDS.long, 4, `Water for the greenhouse and the lower beds through the dry weeks ${STAMP}`, 'Which way do we bring water to the greenhouse and the lower beds through the dry weeks, given the pump, the old pipe and the slope between them?', WHY.repeat(6),
      Array.from({ length: MOST }, (_v, k) => option(k, `Lay pipe route ${k + 1} from the old well, past the shed, to the lower beds`, `Route ${k + 1} takes three days, crosses the gravel path once and leaves the lawn as it is, with a tap at either end`))),
    asked(CARDS.all, 5, `Which gate goes at the end of the drive, and who fits it before the planting starts in the lower field ${STAMP}`, 'Which gate do we order?', WHY.repeat(3),
      ['Oak', 'Larch', 'Steel', 'None for now'].map((l, k) => option(k, l, `Gate ${k + 1}, two weeks to deliver`)),
      { tasks: [lead.chip], movedFrom: { task: lead.chip, title: 'Fence crew', at: at(60), by: 'node', kind: 'work', why: 'the garden holds the drive' } },
      [{ id: 'tm-00000000d501', at: at(150), text: 'Is the drive clear?', via: 'chat', readsNothing: true, answer: { text: 'Yes, it was cleared this morning.', at: at(149), part: true } }]),
    asked(TITLED, 7, `Which of the two ways do we take to bring the compost and the gravel down to the lower beds before the rain sets in, given the soft ground by the pond, the narrow gate and the hired truck ${STAMP}?`, null, WHY.repeat(6),
      ['By the lane', 'Over the lawn', 'Through the yard', 'By hand', 'Wait for frost'].map((l, k) => option(k, l, `Way ${k + 1}, half a day`))),
    asked(LONG_ASK, 20, `Front of the house ${STAMP}`, ASK_400, `${WHY.repeat(6)}${LAST_LINE}`, ['By the lane', 'Over the lawn', 'Through the yard', 'By hand', 'Wait for frost'].map((l, k) => option(k, l, `Way ${k + 1}, half a day`))),
    asked(TITLE_800, 22, `${'Which of the many ways do we take to bring the compost, the gravel and the long larch boards down to the lower beds before the rain sets in, given the soft ground by the pond and the narrow gate? '.repeat(4).trim()} ${STAMP}?`, null, WHY.repeat(2), ['By the lane', 'Over the lawn'].map((l, k) => option(k, l))),
    ...Object.entries(LONG_ANSWER).map(([id, chars], k) => asked(id, 8 + k, `Garden report of ${chars} letters ${STAMP}`, 'Which part do we start with?',
      `${Array.from({ length: Math.ceil(chars / WHY.length) }, (_v, n) => `${n + 1}. ${WHY}`).join('\n\n').slice(0, chars - LAST_LINE.length - 2)}\n\n${LAST_LINE}`,
      ['The hedge', 'The path', 'The gate', 'The beds', 'The pond'].map((l, n) => option(n, l, `Part ${n + 1}`)))),
    ...Object.entries(PUT_AGAIN).map(([id, count], k) => {
      const ask = 'Do we send this note to the garden club?', askId = `ask-00000000d01${k}`, options = ['Send it', 'Not yet', 'Shorter', 'Next week', 'Ask me again'].slice(0, count).map((l, n) => option(n, l))
      const put = (n: number, minAgo: number, text: string) => ({ id: `rp-00000000d${k}${n}1`, name: 'A1', at: at(minAgo), filedAt: at(minAgo), placed: true, kind: 'ask', from: 'ask', ask, askId, options: options.map((o) => o.label), text })
      return asked(id, 11 + k, `Note to the garden club, ${count} ways ${STAMP}`, ask, AGAIN, options, { askId, messages: [
        { id: `tm-00000000d${k}11`, at: at(180), text: 'Write to the garden club about the hedge.', via: 'chat', readsNothing: true, replies: [put(1, 170, `Dear members. ${WHY.repeat(5)}\n\n${LETTER_END}`)] },
        { id: `tm-00000000d${k}12`, at: at(60), text: 'Is the ladder back?', via: 'chat', readsNothing: true, replies: [put(2, 21 + k, AGAIN)] },
      ] })
    }),
    { id: LONG_TOLD, title: `Garden report, no question ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(41),
      messages: [{ id: 'tm-00000000d211', at: at(52), text: 'How does the garden stand?', via: 'chat', readsNothing: true, answer: { text: `${Array.from({ length: 24 }, (_v, n) => `${n + 1}. ${WHY}`).join('\n\n')}\n\n${LAST_LINE}`, at: at(51), part: true } }] },
    { id: CARDS.told, title: `Compost for the beds ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(40),
      messages: [{ id: 'tm-00000000d601', at: at(50), text: 'How is the compost?', via: 'chat', readsNothing: true, answer: { text: WHY.repeat(8), at: at(49), part: true } }] },
  ]
  const letterCard = (id: string, n: number, count: number, now: string) => {
    const ask = 'Do we send this note to the garden club?', askId = `ask-${id.slice(3)}`, options = ['Send it', 'Not yet', 'Shorter', 'Next week', 'Ask me again'].slice(0, count).map((l, k) => option(k, l))
    const put = (k: number, minAgo: number, text: string) => ({ id: `rp-${id.slice(3, -1)}${k}`, name: 'A1', at: at(minAgo), filedAt: at(minAgo), placed: true, kind: 'ask', from: 'ask', ask, askId, options: options.map((o) => o.label), text })
    return asked(id, n, `Note to the garden club, ${count} ways ${STAMP}`, ask, now, options, { askId, messages: [
      { id: `tm-${id.slice(3, -1)}8`, at: at(180), text: 'Write to the garden club about the hedge.', via: 'chat', readsNothing: true, replies: [put(1, 170, `Dear members. ${WHY.repeat(5)}\n\n${LETTER_END}`)] },
      { id: `tm-${id.slice(3, -1)}9`, at: at(60), text: 'Is the ladder back?', via: 'chat', readsNothing: true, replies: [put(2, 10 + n, now)] },
    ] })
  }
  const question = (n: number, minAgo: number, ask: string, options: string[], left = false) => ({ id: `rp-00000000e10${n}`, name: 'A1', at: at(minAgo), filedAt: at(minAgo), placed: true, kind: 'ask', from: 'ask', text: left ? 'Gravel drains, bark is softer.' : 'Either is fine this week.', ask, askId: `ask-00000000e10${n}`, options, choices: options.map((label, k) => ({ id: `o${k + 1}`, label })), ...(left ? { undecided: true, keptOpen: at(minAgo - 4) } : {}) })
  const paged = [
    ...PAGED.map(({ id, n }, k) => ({ id, title: `Bed ${k + 1} this week ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(11 + k),
      messages: [{ id: `tm-${id.slice(3)}`, at: at(60 + k), text: `How does bed ${k + 1} stand?`, via: 'chat', answer: { text: n === 1 ? 'It stands well.' : Array.from({ length: n }, (_v, i) => `${i + 1}. ${WHY}`).join('\n\n'), at: at(11 + k) } }] })),
    // The older question was left open by the agent's next answer (undecided.ts), the newer one is the card's own.
    asked(TWICE, 20, `Path and ferns ${STAMP}`, SECOND_ASK, 'Either is fine this week.', [option(0, 'The green net'), option(1, 'The black net')], { askId: 'ask-00000000e102', needsAt: at(30), messages: [
      { id: 'tm-00000000e101', at: at(90), text: 'How is the path?', via: 'chat', readsNothing: true, replies: [question(1, 80, FIRST_ASK, ['Gravel', 'Bark'], true)] },
      { id: 'tm-00000000e102', at: at(60), text: 'And the ferns?', via: 'chat', readsNothing: true, replies: [question(2, 30, SECOND_ASK, ['The green net', 'The black net'])] },
    ] }),
    letterCard(AGAIN_LONG, 21, 5, WHY.repeat(6)),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  pages.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: pages.name, project: PROJECT, source: 'local' })).task.id
  made.push(pages.task)
  fs.writeFileSync(`${walnutHome}/org/threads/${pages.task}.json`, JSON.stringify({ version: 1, taskId: pages.task, threads: paged }))
  await send(request, 'patch', `/api/tasks/${pages.task}`, { threads_on: true })
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `snapshot-clean-turn:${SAID}`, taskId: pages.task })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_on: true })
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: `snapshot-clean-turn:${SAID}`, taskId: lead.task })
  const sidOf = async (task: string) => (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''
  for (const title of ['Tool shed', 'Seed trays']) {
    const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${title} ${STAMP}`, project: PROJECT, source: 'local' })).task.id
    made.push(id)
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: id })
    let sid = ''
    await expect.poll(async () => (sid = await sidOf(id)), { timeout: 90_000 }).not.toBe('')
    beside.push(sid)
  }
  // A tick list his answer is picked from and sent: a report's ask, held by a thread.
  release = await holdServerFlags(request, walnutHome, { ask_threads: true, action_needed_everywhere: true })
  for (const kind of ['on', 'off', 'offlong', 'offone'] as const) {
    ticks[kind] = (await bulbs(request, fixtureRoot, `Bulbs ${kind} ${STAMP}`, { on: kind === 'on', single: kind === 'offone', long: kind === 'offlong' })).sid
  }
  for (const l of [lead, pages]) await expect.poll(async () => (l.sid = await sidOf(l.task)), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made) await removeTask(request, id)
})

/** A task whose report asks him which bulbs to plant: a tick list, or a `single` choice, with Threads `on` or off; `long`: a long question under long words. */
async function bulbs(request: APIRequestContext, fixtureRoot: string, title: string, { on, single, long = false }: { on: boolean; single: boolean; long?: boolean }): Promise<{ id: string; sid: string; name: string }> {
  const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id
  made.push(id)
  await send(request, 'patch', `/api/tasks/${id}`, { threads_on: on })
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // Its turn ends first, so its own turn-end report cannot overwrite the ask below.
  await expect.poll(async () => JSON.stringify(await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()), { timeout: 90_000 }).toContain('Started.')
  // The report of that turn is stored a while after its words: one that lands after the ask below takes the ask away.
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${id}`)).json()).task?.status_report?.state ?? '') as string, { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${id}`, { phase: 'NEED_ACTION' })
  await send(request, 'put', `/api/v1/tasks/${id}/report`, {
    state: 'needs', ask: long ? `${ASK_230} ${STAMP}?` : `Which bulbs go in the front bed ${STAMP}?`, ask_more: long ? `${WHY.repeat(6)}${LAST_LINE}` : WHY.repeat(4), ask_kind: single ? 'single' : 'multi',
    ask_options: ['Snowdrops', 'Crocuses', 'Daffodils', 'Tulips', 'Alliums'].map((label, k) => ({ label, detail: `Bulb ${k + 1}, in the shed` })),
    user_kind: 'user_own', user_kind_why: 'It is his own garden.',
  })
  await expect.poll(async () => (await waitsOn(request, id)).some((a) => a.kind === 'ask' && !!a.threadId), { timeout: 60_000 }).toBe(true)
  return { id, sid, name: title }
}

/** What of a task waits on him, as the server says it. */
const waitsOn = async (request: APIRequestContext, id: string): Promise<Array<{ kind: string; threadId?: string }>> => (await (await request.get(`/api/tasks/${id}`)).json()).task?.user_status?.actions ?? []

async function openTop(page: Page, size: Size, boxed: boolean, more: readonly string[] = [], who: { sid: string; name: string } = lead, own = true): Promise<{ panel: Locator; top: Locator }> {
  const { width, height, panels } = SIZES[size]
  await page.setViewportSize({ width, height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, daily(more), boxed ? [] : ['threads_card_boxes'])
  await seedColumns(page, size === 'narrow' ? [who.sid, ...beside] : [who.sid])
  if (size !== 'phone') await presetPanelMode(page, panels)
  let panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${who.sid}"]`)
  if (size === 'phone') {
    await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
    await page.waitForLoadState('load')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    await page.getByRole('button', { name: new RegExp(`^${who.name}`) }).first().click()
    panel = page.locator(`.session-panel.is-phone-layer[data-session-id="${who.sid}"]`)
  } else await loadHome(page)
  // A task with Threads off has no top of its own: its card stands in the strip.
  const top = panel.getByTestId(own ? 'top-thread' : 'session-top')
  if (own) await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 60_000 })
  return { panel, top }
}

/** Page to `id` with the card's own arrows, then turn to the chat: the card stands at its own height. */
async function pageTo(page: Page, panel: Locator, top: Locator, id: string): Promise<void> {
  for (const dir of ['top-thread-next', 'top-thread-prev'] as const) {
    for (let i = 0; i < 20 && (await top.getAttribute('data-thread-id')) !== id; i++) {
      const step = top.getByTestId(dir)
      if (await step.isDisabled()) break
      const pos = (await top.getByTestId('top-thread-pos').textContent()) ?? ''
      await step.click()
      await expect(top.getByTestId('top-thread-pos')).not.toHaveText(pos)
    }
  }
  await expect(top).toHaveAttribute('data-thread-id', id)
  // A wheel of his over the chat, down to its end: while he pages the top keeps the height it had (top-held-height.ts).
  const composer = (await panel.locator('.session-panel-input').boundingBox())!
  await page.mouse.move(composer.x + composer.width / 2, composer.y - 40)
  await page.mouse.wheel(0, 4000)
  await expect(panel.getByTestId('session-top')).not.toHaveAttribute('data-held', '')
  await settled(panel)
}

/** Five lines of his own words in the card's field. */
async function typeLines(page: Page, field: Locator): Promise<void> {
  await field.click()
  await page.keyboard.type('One line')
  for (let i = 0; i < 4; i++) { await page.keyboard.press('Shift+Enter'); await page.keyboard.type(`line ${i + 2}`) }
}

/** The decision came in new words: drawn as they come, on both looks (top-stays.ts). */
async function newWords(top: Locator, words: string): Promise<void> {
  await expect(top.locator('.top-thread-list')).toContainText(words)
}

/** In a light run (light-run.ts) a letter is a thread, so the bar pages to it; else it is an item the bar says "1 more waits on you" of. Paged to, the letter is drawn by `said`, and back. */
async function letterPage(room: Locator, panel: Locator, said: string, mine: string): Promise<void> {
  const at = room.getByTestId('top-thread')
  await expect(at).toHaveAttribute('data-count', '2', { timeout: 60_000 })
  const to = async (words: string) => { for (const dir of ['top-thread-next', 'top-thread-prev'] as const) if (!(await at.textContent())!.includes(words) && await room.getByTestId(dir).isEnabled()) await room.getByTestId(dir).click(); await expect(at).toContainText(words); await settled(panel) }
  await to(said)
  const l = await look(panel)
  expect.soft(l.height, 'the letter: at most half').toBeLessThanOrEqual(l.seen / 2 + 1)
  expect.soft(l.faults, 'the letter').toEqual([])
  await to(mine)
}

/** Two equal reads in a row of the top's height and of where the chat stands, further apart than the chat's own wait before it follows its end (SessionChatHistory debouncedScroll, 250 ms). */
async function settled(panel: Locator): Promise<void> {
  let last = ''
  await expect.poll(async () => {
    const h = await panel.evaluate((el) => `${el.querySelector('[data-testid="session-top"]')!.getBoundingClientRect().height} ${[...el.querySelectorAll('.session-history p')].pop()?.getBoundingClientRect().bottom ?? ''}`)
    const same = h === last
    last = h
    return same
  }, { intervals: [350] }).toBe(true)
}

interface Look {
  /** What he sees between the header and the composer, the top's height in it, and its level. */
  seen: number; height: number; room: string; column: number
  /** The options: drawn, whole in sight, cut at the end of their block; whether their block scrolls, and fades. */
  options: number; whole: number; cut: number; scrolls: boolean; fades: boolean
  /** How many more there are, where the block says it. */
  count: string
  /** The words' block of a decision, how much of it shows. */
  words: number
  /** The answer of a card that asks nothing: how much of it shows. */
  answer: number
  /** Where the field stands. */
  field: number
  /** Where the first option starts, and where the chat's newest words end. */
  first: number; said: number
  /** Whole lines of the chat's newest answer in sight, between the card and the composer. */
  lines: number
  faults: string[]
}

function look(panel: Locator): Promise<Look> {
  return panel.evaluate((el) => {
    const room = el.querySelector<HTMLElement>('[data-testid="session-top"]')!
    const body = room.parentElement!
    const header = el.querySelector<HTMLElement>(':scope > .session-panel-header')
    const composer = el.querySelector<HTMLElement>('.session-panel-input')
    // While he types the top keeps its height and the card may stand taller, over the chat (data-held): its own end counts.
    const own = room.getBoundingClientRect(), held = room.hasAttribute('data-held')
    const end = held ? Math.max(own.bottom, room.querySelector('.top-thread')!.getBoundingClientRect().bottom) : own.bottom
    const t = { top: own.top, bottom: end, height: end - own.top }
    const from = Math.max(body.getBoundingClientRect().top, header?.getBoundingClientRect().bottom ?? 0)
    const to = Math.min(composer?.getBoundingClientRect().top ?? Infinity, body.getBoundingClientRect().bottom)
    const faults: string[] = []
    const shown = (x: Element) => x.getClientRects().length > 0 && getComputedStyle(x).visibility !== 'hidden'
    if (!held && room.scrollHeight - room.clientHeight > 1) faults.push(`the top runs ${room.scrollHeight - room.clientHeight} px over the chat`)
    const reach = (x: HTMLElement, name: string) => {
      const r = x.getBoundingClientRect()
      if (r.top < t.top - 1 || r.bottom > t.bottom + 1) { faults.push(`${name}: out of the card (${Math.round(r.top)}..${Math.round(r.bottom)} in ${Math.round(t.top)}..${Math.round(t.bottom)})`); return }
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (!hit || !(x.contains(hit) || hit.contains(x))) faults.push(`${name}: covered by ${(hit as HTMLElement | null)?.className ?? 'nothing'}`)
    }
    // Its rows stand inside its own frame, the padding under them kept; where the card itself is the scroller, they scroll in it.
    const frame = room.querySelector<HTMLElement>('.top-thread-list > .org-thread')
    if (frame && !room.hasAttribute('data-one')) for (const row of frame.children) if (shown(row) && row.getBoundingClientRect().height > 0 && row.getBoundingClientRect().bottom > frame.getBoundingClientRect().bottom - 4) faults.push(`${row.className} runs to the card's edge`)
    const field = [...room.querySelectorAll<HTMLElement>('.top-thread textarea')].filter(shown)[0]
    if (field) reach(field, 'the field')
    for (const key of room.querySelectorAll<HTMLElement>('[data-testid="org-thread-snooze"], [data-testid="org-thread-ack"], [data-testid="org-thread-decision-ack"], [data-testid="top-thread-hide"], [data-testid="top-thread-next"]')) if (shown(key)) reach(key, key.dataset.testid!)
    // A decision with a field has its Acknowledge, beside that field where the room folds the box's last row.
    const box = [...room.querySelectorAll<HTMLElement>('.org-thread-box[data-kind="decision"]')].filter(shown)[0], ack = box?.querySelector<HTMLElement>('[data-testid="org-thread-decision-ack"]'), his = box && [...box.querySelectorAll<HTMLElement>('textarea')].filter(shown)[0]
    if (his && !(ack && shown(ack))) faults.push('no Acknowledge')
    else if (his && ack && /^(lean|min|box)$/.test(room.dataset.room ?? '')) {
      const f = his.getBoundingClientRect(), k = ack.getBoundingClientRect(), mid = k.top + k.height / 2
      if (mid < f.top || mid > f.bottom) faults.push(`Acknowledge stands ${Math.round(mid - (f.top + f.height / 2))} px off the line of its field`)
      if (k.left < f.right && k.right > f.left) faults.push('Acknowledge lies over the field')
    }
    const options = [...room.querySelectorAll<HTMLElement>('[data-testid="org-answer-option"]')].filter(shown)
    const block = options[0]?.closest<HTMLElement>('.org-answer-options')
    const scrolls = !!block && block.scrollHeight > block.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(block).overflowY)
    const b = scrolls ? block!.getBoundingClientRect() : t
    let whole = 0, cut = 0
    for (const o of options) {
      const r = o.getBoundingClientRect()
      if (r.top >= b.top - 1 && r.bottom <= b.bottom + 1) whole++
      else if (r.top < b.bottom - 6 && r.bottom > b.bottom) cut++
    }
    const mask = block ? getComputedStyle(block).maskImage || getComputedStyle(block).getPropertyValue('-webkit-mask-image') : 'none'
    const words = [...room.querySelectorAll<HTMLElement>('.org-thread-decision-words, .top-thread-list > .org-thread > .org-thread-summary')].filter(shown)[0]
    // The chat's own newest words: each drawn line's box, whole between the card's end and the composer.
    const said = [...el.querySelectorAll<HTMLElement>('.session-history p')].filter((p) => shown(p) && p.textContent!.includes('The beds stand')).pop()
    const range = document.createRange()
    if (said) range.selectNodeContents(said)
    const lines = new Set((said ? [...range.getClientRects()] : []).filter((r) => r.top >= t.bottom - 1 && r.bottom <= to + 1).map((r) => Math.round(r.top))).size
    // A reply of the card, through every box that clips it.
    const reply = [...room.querySelectorAll<HTMLElement>('.top-thread [data-testid="org-thread-desc"]')].filter(shown).pop()
    let a0 = reply?.getBoundingClientRect().top ?? 0, a1 = reply?.getBoundingClientRect().bottom ?? 0
    for (let p = reply?.parentElement; p && p !== room.parentElement; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const c = p.getBoundingClientRect(); a0 = Math.max(a0, c.top); a1 = Math.min(a1, c.bottom) }
    return {
      seen: Math.round(to - from), lines, answer: Math.max(0, Math.round(a1 - a0)), first: Math.round(options[0]?.getBoundingClientRect().top ?? -1), said: Math.round(said?.getBoundingClientRect().bottom ?? -1), height: Math.round(t.height * 10) / 10, room: `${room.dataset.room}${room.hasAttribute('data-one') ? '+one' : ''}`, column: Math.round(el.getBoundingClientRect().width),
      count: block?.dataset.below ?? '', options: options.length, whole, cut, scrolls, fades: mask !== 'none', words: Math.round(words?.getBoundingClientRect().height ?? 0), field: Math.round(field?.getBoundingClientRect().top ?? -1), faults,
    }
  })
}

for (const size of Object.keys(SIZES) as Size[]) {
  for (const boxed of [true, false]) {
    test(`${size}, ${boxed ? 'boxed' : 'plain'} cards: at most half of what he sees, the options scroll, the field and the keys stay`, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      const { panel, top } = await openTop(page, size, boxed)
      const looks: Record<string, Look> = {}
      for (const name of NAMES) {
        await pageTo(page, panel, top, CARDS[name])
        const l = (looks[name] = await look(panel))
        if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await panel.screenshot({ path: `${SHOTS}/${size}-${boxed ? 'boxed' : 'plain'}-${name}.png` }) }
        const it = `${size} ${name}`
        // 1. At most half.
        expect.soft(l.height, `${it}: at most half of the ${l.seen} px he sees`).toBeLessThanOrEqual(l.seen / 2 + 1)
        // 5. The chat's newest answer.
        expect.soft(l.lines, `${it}: lines of the chat's newest answer in sight`).toBeGreaterThanOrEqual(3)
        // 3. The field and the keys.
        expect.soft(l.faults, it).toEqual([])
        expect.soft(l.options, `${it}: every option is in the card`).toBe(COUNT[name])
        if (!COUNT[name]) {
          // Its words are what it is there for: two lines of its answer at least.
          expect.soft(l.answer, `${it}: its answer in sight`).toBeGreaterThanOrEqual(36)
          continue
        }
        // 2. The options: all whole, or they scroll and say so.
        if (!l.scrolls) {
          expect.soft(l.whole, `${it}: every option whole`).toBe(COUNT[name])
          // He types several lines: the card may take them, up to the half; its options and the chat's words stand where they stood.
          const free = top.locator('textarea').first()
          await typeLines(page, free)
          await settled(panel)
          const typed = await look(panel)
          expect.soft(typed.height, `${it}: typing, at most half`).toBeLessThanOrEqual(typed.seen / 2 + 1)
          expect.soft([typed.room, typed.options, typed.first, typed.faults], `${it}: typing folds and moves nothing`).toEqual([l.room, l.options, l.first, []])
          expect.soft(Math.abs(typed.said - l.said), `${it}: typing leaves the chat's words where they stood`).toBeLessThanOrEqual(1)
          await free.fill('')
          await settled(panel)
          expect.soft(Math.abs((await look(panel)).said - l.said), `${it}: emptied, the chat's words still stand`).toBeLessThanOrEqual(1)
          continue
        }
        // One option alone taller than what is left (long words in a narrow or a low window): part of it, and it scrolls.
        if (name !== 'long' || size === 'wide') expect.soft(l.whole, `${it}: an option whole in sight`).toBeGreaterThanOrEqual(1)
        expect.soft([l.cut === 1 || l.count === `${COUNT[name] - 1} more`, l.fades], `${it}: the next one is cut under a fade, or counted`).toEqual([true, true])
        const block = top.locator('.org-answer-options').first()
        await block.hover()
        await page.mouse.wheel(0, 4000)
        // The end of the last one: whole, or as much as the block holds.
        await expect.poll(() => block.evaluate((b) => Math.round(b.scrollHeight - b.clientHeight - b.scrollTop))).toBeLessThanOrEqual(1)
        await settled(panel)
        const low = await look(panel)
        expect.soft([low.height, low.field, low.fades], `${it}: scrolled to its end, the card and its field stand still, no fade`).toEqual([l.height, l.field, false])
        expect.soft(low.faults, `${it}, scrolled`).toEqual([])
        // 4. He types several lines: the card keeps its height, the options where he scrolled them stay in reach.
        const field = top.locator('textarea').first()
        await typeLines(page, field)
        await settled(panel)
        const typed = await look(panel)
        expect.soft(Math.abs(typed.height - l.height), `${it}: typing keeps the card's height`).toBeLessThanOrEqual(1)
        expect.soft([typed.room, typed.options, typed.first, typed.faults], `${it}: typing folds and moves nothing`).toEqual([l.room, l.options, low.first, []])
        expect.soft(Math.abs(typed.said - low.said), `${it}: typing leaves the chat's words where they stood`).toBeLessThanOrEqual(1)
        if (SHOTS && name === 'many') await panel.screenshot({ path: `${SHOTS}/${size}-${boxed ? 'boxed' : 'plain'}-${name}-typed.png` })
        await field.fill('')
        await settled(panel)
        expect.soft(Math.abs((await look(panel)).said - low.said), `${it}: emptied, the chat's words still stand`).toBeLessThanOrEqual(1)
      }
      if (SHOTS) fs.writeFileSync(`${SHOTS}/${size}-${boxed ? 'boxed' : 'plain'}.json`, JSON.stringify(looks, null, 1))
      console.log(`[top-half] ${size} ${boxed ? 'boxed' : 'plain'}: ${NAMES.map((n) => `${n} ${looks[n]!.height}/${looks[n]!.seen} ${looks[n]!.room} opts ${looks[n]!.whole}+${looks[n]!.cut}/${looks[n]!.options} words ${looks[n]!.words || looks[n]!.answer} chat ${looks[n]!.lines}`).join(' | ')} (column ${looks.two!.column})`)
      expect(errors).toEqual([])
    })
  }
}

for (const size of ['phone', 'short', 'small'] as const) test(`${size}: a question that is the card's title has two lines before its words have any`, async ({ page }) => {
  const { panel, top } = await openTop(page, size, true)
  await pageTo(page, panel, top, TITLED)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-titled.png` })
  const l = await look(panel)
  const title = await top.locator('.top-thread-list .org-thread-title').first().evaluate((t) => ({ lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)), cut: t.scrollHeight > t.clientHeight + 1 || t.scrollWidth > t.clientWidth + 1 }))
  console.log(`[top-half] titled ${size}: ${l.height}/${l.seen} ${l.room} title ${JSON.stringify(title)} opts ${l.whole}+${l.cut} words ${l.words}`)
  expect(title.lines >= 2 || !title.cut).toBe(true)
  expect(l.height).toBeLessThanOrEqual(l.seen / 2 + 1)
  expect(l.whole).toBeGreaterThanOrEqual(1)
  expect(l.lines).toBeGreaterThanOrEqual(3)
  expect(l.faults).toEqual([])
})

for (const size of ['wide', 'phone'] as const) for (const [id, chars] of Object.entries(LONG_ANSWER)) test(`${size}: an answer of ${chars} characters, Show all pressed once, is read to its last line in one scroller`, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, size, true)
  await pageTo(page, panel, top, id)
  const more = top.getByTestId('org-thread-desc-more')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-answer-${chars}.png` })
  const l = await look(panel)
  /** The scrollers his words are in, inside the card: how tall each stands, and how far the last one is from its end. */
  const scrollers = () => top.getByTestId('org-thread-desc').last().evaluate((d) => {
    const all: Array<{ height: number; left: number; x: number; y: number }> = []
    for (let p: HTMLElement | null = d as HTMLElement; p && !p.matches('.session-top'); p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1) { const b = p.getBoundingClientRect(); all.push({ height: p.clientHeight, left: Math.round(p.scrollHeight - p.clientHeight - p.scrollTop), x: b.left + b.width / 2, y: b.top + b.height / 2 }) }
    return all
  })
  const at = await scrollers()
  console.log(`[top-half] answer ${size} ${chars}: ${l.height}/${l.seen} ${l.room} opts ${l.whole}+${l.cut} scrollers ${JSON.stringify(at)}`)
  expect(at).toHaveLength(1)
  expect(l.height).toBeLessThanOrEqual(l.seen / 2 + 1)
  expect([l.whole >= 1, l.faults]).toEqual([true, []])
  // The middle of what he sees of it: the middle of the whole answer is out of sight.
  await page.mouse.move(at[0]!.x, at[0]!.y)
  await page.mouse.wheel(0, 60_000)
  await expect.poll(async () => (await scrollers())[0]!.left).toBeLessThanOrEqual(1)
  await expect(top.getByText(LAST_LINE)).toBeInViewport({ ratio: 1 })
  const end = await look(panel)
  expect([end.height, end.field, end.faults]).toEqual([l.height, l.field, []])
  // Cut again, it starts at its first line.
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await settled(panel)
  await expect(top.getByText('1. Hornbeam').or(top.getByText(WHY.slice(0, 40))).first()).toBeInViewport()
  expect((await look(panel)).height).toBeLessThanOrEqual(l.seen / 2 + 1)
  expect(errors).toEqual([])
})

for (const size of ['wide', 'phone'] as const) for (const [id, count] of Object.entries(PUT_AGAIN)) test(`${size}: a decision put again with ${count} options, its earlier version opens in the block of its words, the line where he pressed it`, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, size, true)
  await pageTo(page, panel, top, id)
  const line = top.getByTestId('org-thread-versions-toggle'), now = top.getByText(AGAIN), words = top.locator('.org-thread-decision-words')
  // The key's own inset (4 px at its start) is outside the block.
  await expect(line).toBeInViewport({ ratio: 0.85 })
  const before = await look(panel), key = (await line.boundingBox())!, stood = key.y
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-again-${count}.png` })
  // His own press: the test's click would bring the line into view first.
  await page.mouse.click(key.x + key.width / 2, key.y + key.height / 2)
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-again-${count}-open.png` })
  const open = await look(panel)
  console.log(`[top-half] again ${size} ${count}: ${before.height} ${before.room} words ${before.words} -> ${open.height}/${open.seen} ${open.room} words ${open.words} opts ${open.whole}+${open.cut}`)
  // On a phone the lighter card has the question under the words, so they have less room: the block goes up by the lines over it, to what he opened.
  const moved = (await line.boundingBox())!.y - stood
  if (LIGHT_RUN && size === 'phone') { expect(moved, 'the line goes up, never down').toBeLessThanOrEqual(1) } else {
    expect(Math.abs(moved), 'the line stays where he pressed it').toBeLessThanOrEqual(1)
    await expect(now).toBeInViewport({ ratio: 1 })
  }
  // He sees at once that it opened: the first words of the letter.
  const starts = await words.evaluate((w) => w.getBoundingClientRect().bottom - w.querySelector('[data-testid="org-thread-version"] p')!.getBoundingClientRect().top)
  expect(starts, 'the letter starts in sight').toBeGreaterThanOrEqual(16)
  expect(open.height).toBeLessThanOrEqual(open.seen / 2 + 1)
  expect([open.room, open.options, open.whole >= 1, open.faults]).toEqual([before.room, count, true, []])
  expect(open.words).toBeGreaterThanOrEqual(before.words)
  // One block scrolls, to the letter's last line and back to the words he decides on.
  const boxes = await words.evaluate((w) => [w as HTMLElement, ...w.querySelectorAll<HTMLElement>('*')].filter((x) => /auto|scroll/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight + 1).length)
  expect(boxes).toBe(1)
  const at = (await words.boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  await page.mouse.wheel(0, 20_000)
  await expect(top.getByText(LETTER_END)).toBeInViewport({ ratio: 1 })
  const end = await look(panel)
  expect([end.height, end.field, end.first]).toEqual([open.height, open.field, open.first])
  await page.mouse.wheel(0, -20_000)
  await expect(now).toBeInViewport({ ratio: 1 })
  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  await settled(panel)
  const shut = await look(panel)
  expect([shut.height, shut.room, shut.field]).toEqual([before.height, before.room, before.field])
  expect(errors).toEqual([])
})

for (const size of ['short', 'small'] as const) test(`${size}: what comes onto a card he is reading, and his own pick, leave it as tall as it was, its options where he scrolled them`, async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // With Clear all on the card he answered stays on show; without it the top goes on to the next one.
  const { panel, top } = await openTop(page, size, true, ['threads_ack_clear'])
  const id = CARDS[size === 'short' ? 'five' : 'all']
  await pageTo(page, panel, top, id)
  const block = top.locator('.org-answer-options').first()
  const before = await look(panel)
  expect(before.scrolls).toBe(true)
  await block.hover()
  await page.mouse.wheel(0, 60)
  await expect.poll(() => block.evaluate((b) => b.scrollTop)).toBeGreaterThan(30)
  const at = await block.evaluate((b) => b.scrollTop)

  // The decision in new words (a plain reply is a message of its own), longer than its room, while he reads the options.
  await nodeSays(request, lead.task, id, { decision: 'same', reply: `The slate came in this morning. ${WHY.repeat(4)}` })
  await newWords(top, 'The slate came in this morning')
  await settled(panel)
  const after = await look(panel)
  expect([after.height, after.faults]).toEqual([before.height, []])
  expect(after.field).toBe(before.field)
  expect(await block.evaluate((b) => b.scrollTop)).toBe(at)

  // The same while he types.
  const field = top.locator('textarea').first()
  await field.click()
  await page.keyboard.type('Slate, I think')
  await nodeSays(request, lead.task, id, { decision: 'same', reply: `The oak is late. ${WHY.repeat(3)}` })
  await newWords(top, 'The oak is late')
  await settled(panel)
  const typed = await look(panel)
  expect([typed.height, typed.room, typed.faults]).toEqual([before.height, after.room, []])
  await expect(field).toHaveValue('Slate, I think')
  await expect(field).toBeFocused()
  await field.fill('')

  // His pick of the last option, which he scrolled to: greyed where it stands, at the same height.
  await block.hover()
  await page.mouse.wheel(0, 4000)
  await expect.poll(() => block.evaluate((b) => Math.round(b.scrollHeight - b.clientHeight - b.scrollTop))).toBeLessThanOrEqual(1)
  const pick = top.getByTestId('org-answer-option').last()
  const stood = (await pick.boundingBox())!.y
  await pick.click()
  const card = top.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
  await expect(card.locator('[data-chosen]')).toBeVisible()
  await settled(panel)
  const picked = await look(panel)
  expect(Math.abs(picked.height - before.height)).toBeLessThanOrEqual(1)
  expect(picked.faults.filter((f) => /over the chat|edge/.test(f))).toEqual([])
  await expect(card.locator('[data-chosen]')).toBeInViewport({ ratio: 0.95 })
  // It stands where he pressed it.
  expect(Math.abs((await card.locator('[data-chosen]').first().boundingBox())!.y - stood)).toBeLessThanOrEqual(1)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-boxed-picked.png` })
  expect(errors).toEqual([])
})

for (const kind of ['on', 'off'] as const) {
  test(`a tick list held by a thread, Threads ${kind}: its boxes scroll, its Send and its field stay`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.setViewportSize(SIZES.short)
    await isolateUiPrefs(page)
    await pinPageFlags(page, daily(['ask_threads', 'action_needed_everywhere']))
    await seedColumns(page, [ticks[kind]])
    await presetPanelMode(page, '1')
    await loadHome(page)
    const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ticks[kind]}"]`)
    const room = panel.getByTestId('session-top')
    await expect(room.getByTestId('org-answer-check')).toHaveCount(5, { timeout: 60_000 })
    await settled(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/short-ticks-${kind}.png` })
    const l = await look(panel)
    console.log(`[top-half] ticks ${kind}: ${l.height}/${l.seen} ${l.room} words ${l.words}`)
    expect(l.height).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect(l.faults).toEqual([])
    const block = room.locator('.org-answer-options').first()
    expect(await block.evaluate((b) => b.scrollHeight - b.clientHeight)).toBeGreaterThan(4)
    const sendKey = room.getByTestId('org-answer-send-picked')
    const at = (await sendKey.boundingBox())!
    expect(at.y + at.height).toBeLessThanOrEqual((await room.boundingBox())!.y + l.height + 1)
    // He ticks the last one, scrolled to: Send counts it and has not moved.
    await block.hover()
    await page.mouse.wheel(0, 4000)
    await room.getByTestId('org-answer-check').last().click()
    await expect(sendKey).toHaveText('Send 1')
    expect((await sendKey.boundingBox())!.y).toBe(at.y)
    expect((await look(panel)).height).toBe(l.height)
    expect(errors).toEqual([])
  })
}

for (const kind of ['off', 'on'] as const) test(`a letter waiting beside a tick list, Threads ${kind}: with no room for both the bar says one more waits, and brings it`, async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const subject = `Sign the seed order ${kind} ${STAMP}?`
  const letter = await request.post('/api/v1/human-inbox', {
    data: { subject, type: 'action_required', markdown: 'The seeds ship on Friday.', actions: [{ id: 'sign', label: 'Sign it' }, { id: 'wait', label: 'Wait a week' }], user_kind: 'user_own', user_kind_why: 'Only he can sign it.', same_ask_reason: 'It asks about the seed order, not the bulbs' },
    headers: { 'x-walnut-caller-sid': ticks[kind] },
  })
  expect(letter.ok(), await letter.text()).toBe(true)
  const letterId = ((await letter.json()) as { id: string }).id
  try {
    await page.setViewportSize(SIZES.short)
    await isolateUiPrefs(page)
    await pinPageFlags(page, daily(['ask_threads', 'action_needed_everywhere']))
    await seedColumns(page, [ticks[kind]])
    await presetPanelMode(page, '1')
    await loadHome(page)
    const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ticks[kind]}"]`)
    const room = panel.getByTestId('session-top')
    const strip = room.getByTestId('session-action-needed')
    if (LIGHT_RUN && kind === 'on') {
      await letterPage(room, panel, 'The seeds ship on Friday.', `Which bulbs go in the front bed ${STAMP}?`)
      await expect(room.getByTestId('org-answer-check')).toHaveCount(5)
      const l = await look(panel)
      expect(l.height).toBeLessThanOrEqual(l.seen / 2 + 1)
      expect(l.faults).toEqual([])
      return
    }
    await expect(room.getByTestId('org-answer-check')).toHaveCount(5, { timeout: 60_000 })
    await expect(strip).toContainText(subject, { timeout: 60_000 })
    await settled(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/short-letter-${kind}.png` })
    const l = await look(panel)
    console.log(`[top-half] letter ${kind}: ${l.height}/${l.seen} ${l.room} opts ${l.whole}+${l.cut} words ${l.words}`)
    expect(l.height).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect(l.faults).toEqual([])
    await expect(strip).toBeHidden()
    const key = room.getByTestId('action-strip-key')
    await expect(key).toHaveText('1 more waits on you')
    await expect(key).toBeInViewport({ ratio: 1 })
    // His press brings the letter whole, the tick list one line under it; Show turns them back.
    await key.click()
    await expect(strip.getByRole('button', { name: 'Sign it' })).toBeInViewport({ ratio: 1 })
    await settled(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/short-letter-${kind}-turned.png` })
    const turned = await look(panel)
    expect(turned.height).toBeLessThanOrEqual(turned.seen / 2 + 1)
    await expect(room.getByTestId('org-answer-check')).toHaveCount(0)
    const line = kind === 'off' ? room.getByTestId('action-strip-line') : room.getByTestId('top-thread')
    await expect(line).toContainText(`Which bulbs go in the front bed ${STAMP}?`)
    await line.getByRole('button', { name: /Show/ }).click()
    await expect(room.getByTestId('org-answer-check')).toHaveCount(5)
    await expect(key).toBeVisible()
    await settled(panel)
    expect((await look(panel)).height).toBe(l.height)
  } finally {
    await request.post(`/api/v1/human-inbox/${letterId}/archive`, { data: { archived: true } })
  }
  expect(errors).toEqual([])
})

test('1280 x 700 at 125%: where not half of the next option shows, the options say how many more there are', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, 'short', true)
  await page.setViewportSize(ZOOMED)
  // Cards no test above answers.
  for (const [name, id, count] of [['many', CARDS.many, MOST], ['titled', TITLED, 5], ['two', CARDS.two, 2]] as const) {
    await pageTo(page, panel, top, id)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/zoomed-${name}.png` })
    const l = await look(panel)
    expect.soft(l.height, name).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect.soft(l.faults, name).toEqual([])
    const block = top.locator('.org-answer-options').first()
    /** How much of the second option shows, as part of its height, and what the block says of the rest. */
    const read = () => block.evaluate((b) => {
      const [, next] = [...b.querySelectorAll('[data-testid="org-answer-option"]')].map((o) => o.getBoundingClientRect())
      const count = getComputedStyle(b, '::after').content
      return { next: (b.getBoundingClientRect().bottom - next!.top) / next!.height, count: /more/.test(count) ? count.replace(/"/g, '') : '', height: b.getBoundingClientRect().height, spills: b.scrollWidth > b.clientWidth }
    })
    const at = await read()
    console.log(`[top-half] zoomed ${name}: ${l.height}/${l.seen} ${l.room} opts ${l.whole}+${l.cut} next ${at.next.toFixed(2)} "${at.count}"`)
    expect.soft(at.next >= 0.5 || at.count === `${count - 1} more`, `${name}: ${JSON.stringify(at)}`).toBe(true)
    expect.soft(at.spills, name).toBe(false)
    await block.hover()
    await page.mouse.wheel(0, 4000)
    await expect.poll(() => block.evaluate((b) => Math.round(b.scrollHeight - b.clientHeight - b.scrollTop))).toBeLessThanOrEqual(1)
    const end = await read()
    expect.soft([end.count, end.height], `${name}: at its last option`).toEqual(['', at.height])
  }
  expect(errors).toEqual([])
})

test('a new question on the card is fitted anew, and one he is typing under keeps its height, with his words', async ({ page, request }) => {
  const { panel, top } = await openTop(page, 'short', true)
  await pageTo(page, panel, top, CARDS.long)
  const before = await look(panel)
  expect([before.room, before.scrolls]).toEqual(['lean', true])
  // His pointer on the card holds it as it stands (org/on-card.ts).
  await panel.locator('.session-history').first().hover()
  await nodeSays(request, lead.task, CARDS.long, { ask: 'Which day suits the well?', reply: 'Two days are free. The pump is here on both.', options: ['Tuesday', 'Thursday'] })
  await newWords(top, 'Which day suits the well?')
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/short-new-question.png` })
  const after = await look(panel)
  // The lighter card's rows are taller: one stands whole and the other is a scroll away.
  if (LIGHT_RUN) expect([after.options, after.whole >= 1, after.scrolls || after.whole === 2, after.faults]).toEqual([2, true, true, []])
  else expect([after.options, after.whole, after.faults]).toEqual([2, 2, []])
  // Its words show whole: the level the long one was squeezed to had two lines of them.
  await expect(top.getByText('The pump is here on both.')).toBeInViewport({ ratio: 1 })

  await pageTo(page, panel, top, CARDS.many)
  const many = await look(panel)
  const field = top.locator('textarea').first()
  await field.click()
  await page.keyboard.type('Plan 2, I think')
  await nodeSays(request, lead.task, CARDS.many, { ask: 'Which week do we plant?', reply: 'Both weeks are dry.', options: ['The first', 'The second'] })
  // It waits: the card, its field and his caret stay as they stand, the key in sight.
  await expect(top.getByTestId('top-thread-more-asked')).toContainText('1 more waits on you', { timeout: 30_000 })
  await settled(panel)
  const typed = await look(panel)
  // The question he writes under is over, so it has no Acknowledge. With requests and responses on, as a light run has them, both questions wait.
  expect([many.room, typed.room, typed.faults]).toEqual(['lean', 'lean', LIGHT_RUN ? [] : ['no Acknowledge']])
  expect(typed.height).toBeLessThanOrEqual(many.height + 1)
  await expect(top.getByTestId('top-thread-more-asked')).toBeInViewport({ ratio: 1 })
  await expect(field).toHaveValue('Plan 2, I think')
  await expect(field).toBeFocused()
  // He goes on to it: what he typed is for the question before it, and is no answer to the new one.
  await top.getByTestId('top-thread-hide').click()
  await top.getByTestId('top-thread-show').click()
  await expect(top.locator('.top-thread-list')).toContainText('Which week do we plant?')
  await settled(panel)
  await expect(top.getByText('Which week do we plant?')).toBeInViewport({ ratio: 1 })
  await expect(top.locator('.org-thread-box-choices textarea')).toHaveValue('')
})

for (const size of ['wide', 'short', 'small'] as const) test(`${size}: the card that floats from the one row above the chat takes at most half too, its options scroll and its field stays`, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, size, true, ['threads_ref_cards', 'threads_chat_cards', 'reply_thread_line', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status'])
  await pickCards(page, panel)
  try {
    await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
    // A decision with more options than any half holds, which no test above answers.
    while ((await top.getAttribute('data-thread-id')) !== TITLED && await top.getByTestId('top-thread-next').isEnabled()) await top.getByTestId('top-thread-next').click()
    while ((await top.getAttribute('data-thread-id')) !== TITLED && await top.getByTestId('top-thread-prev').isEnabled()) await top.getByTestId('top-thread-prev').click()
    await expect(top).toHaveAttribute('data-thread-id', TITLED)
    await top.getByTestId('top-thread-row-title').click()
    const float = page.getByTestId('top-thread-float')
    await expect(float).toBeVisible()
    const block = float.locator('.org-answer-options').first(), field = float.locator('textarea').last()
    await settled(panel)
    // The lighter card says less over its choices: where all of them stand in the float, none of them scrolls.
    const scrolls = !LIGHT_RUN || await block.evaluate((b) => b.scrollHeight - b.clientHeight > 4)
    if (scrolls) await expect.poll(() => block.evaluate((b) => b.scrollHeight - b.clientHeight)).toBeGreaterThan(4)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size}-float.png` })
    const { seen } = await look(panel)
    const box = (await float.boundingBox())!
    const state = () => float.evaluate((f) => {
      const b = f.querySelector('.org-answer-options')!.getBoundingClientRect()
      const foot = [...f.querySelectorAll('textarea')].pop()!.getBoundingClientRect()
      return { whole: [...f.querySelectorAll('[data-testid="org-answer-option"]')].map((o) => o.getBoundingClientRect()).filter((r) => r.top >= b.top - 1 && r.bottom <= b.bottom + 1).length, hit: !!document.elementFromPoint(foot.left + 40, foot.top + foot.height / 2)?.closest('textarea'), field: foot.top }
    })
    const at = await state()
    console.log(`[top-half] float ${size}: ${box.height}/${seen} whole ${at.whole}`)
    expect(box.height).toBeLessThanOrEqual(seen / 2 + 1)
    expect([at.whole >= 1, at.hit]).toEqual([true, true])
    await expect(field).toBeInViewport({ ratio: 1 })
    await block.hover()
    // As far as they go: past their end the card itself scrolls on.
    await page.mouse.wheel(0, await block.evaluate((b) => b.scrollHeight - b.clientHeight))
    await expect.poll(() => block.evaluate((b) => Math.round(b.scrollHeight - b.clientHeight - b.scrollTop))).toBeLessThanOrEqual(1)
    const end = await state()
    expect([end.whole >= 1, end.hit, end.field]).toEqual([true, true, at.field])
    await page.keyboard.press('Escape')
  } finally {
    await pickMode(page, panel, 'on')
  }
  expect(errors).toEqual([])
})

/** Brings the end of `el` into view as his scroll would, and says what keeps it from being read: a block that cuts it and does not scroll, or something over it. */
const reachEnd = (el: Locator): Promise<string> => el.evaluate((node) => {
  const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  let last: Text | null = null
  for (let t = texts.nextNode() as Text | null; t; t = texts.nextNode() as Text | null) if (t.data.trim() && t.parentElement!.getClientRects().length) last = t
  const at = () => { if (!last) return (node as HTMLElement).getBoundingClientRect(); const r = document.createRange(); r.setStart(last, last.data.trimEnd().length - 1); r.setEnd(last, last.data.trimEnd().length); return r.getBoundingClientRect() }
  if (!(node as HTMLElement).getClientRects().length) return 'not drawn'
  for (let p: HTMLElement | null = last?.parentElement ?? (node as HTMLElement); p && !p.matches('.session-panel, body'); p = p.parentElement) {
    const css = getComputedStyle(p), r = at(), b = p.getBoundingClientRect()
    if (css.overflowY === 'visible') continue
    const inside = r.bottom <= b.bottom + 1 && r.top >= b.top - 1
    if (!/auto|scroll/.test(css.overflowY)) { if (inside) continue; return `cut by ${p.className}` }
    if (!inside) p.scrollTop += r.bottom > b.bottom ? r.bottom - b.bottom + 2 : r.top - b.top - 2
    // What stands pinned at the scroller's end covers its last lines.
    for (let n = 0; n < 12; n++) { const c = at(), hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2); if (!hit || node.contains(hit) || hit.contains(node)) break; const was = p.scrollTop; p.scrollTop += 24; if (p.scrollTop === was) break }
    const now = at()
    if (now.bottom > b.bottom + 2 || now.top < b.top - 2) return `${p.className} does not scroll to it: ${Math.round(now.top)}..${Math.round(now.bottom)} in ${Math.round(b.top)}..${Math.round(b.bottom)}, at ${Math.round(p.scrollTop)} of ${p.scrollHeight - p.clientHeight}`
  }
  const r = at(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return hit && (node.contains(hit) || hit.contains(node)) ? '' : `covered by ${(hit as HTMLElement | null)?.className ?? 'nothing'}`
})

/** Two lines of the words at least, then every word, every option and the field reached by scrolling, on the card in `root`. */
async function allReached(root: Locator, options: number, name: string): Promise<void> {
  const words = root.locator('.org-thread-decision-words').first()
  const seen = await words.evaluate((w) => { const d = w.querySelector('[data-testid="org-thread-desc"]') ?? w; return { height: w.clientHeight, two: Math.min(2 * parseFloat(getComputedStyle(d).lineHeight), w.scrollHeight) } }).catch(() => ({ height: 0, two: 1 }))
  expect.soft(seen.height, `${name}: two lines of its words`).toBeGreaterThanOrEqual(seen.two - 1)
  const question = root.locator('.org-thread-decision-question')
  expect.soft(await reachEnd((await question.count()) ? question.first() : root.locator('.org-thread-title').first()), `${name}: the end of the question`).toBe('')
  expect.soft(await reachEnd(words), `${name}: the last word`).toBe('')
  const all = root.locator('[data-testid="org-answer-option"], [data-testid="org-answer-check"]')
  expect.soft(await all.count(), `${name}: its options`).toBe(options)
  // On the lighter card the choices are the end of the card that floats: there, its pinned name lies over none of them.
  if (LIGHT_RUN) await root.evaluate((r) => { r.scrollTop = r.scrollHeight })
  for (let i = 0; i < options; i++) expect.soft(await reachEnd(all.nth(i)), `${name}: option ${i + 1}`).toBe('')
  const field = root.locator('textarea').last()
  await field.evaluate((f) => f.scrollIntoView({ block: 'nearest' }))
  await expect.soft(field, `${name}: the field`).toBeInViewport({ ratio: 0.95 })
}

const LOW = { width: 1280, height: 640 }
for (const size of ['short', 'phone'] as const) test(`${size === 'short' ? '1280 x 640' : 'phone'}: every word of a long question and a long answer is reached, two lines of the words in sight, and typing moves nothing`, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, size, true)
  if (size === 'short') await page.setViewportSize(LOW)
  for (const id of [LONG_ASK, ...Object.keys(LONG_ANSWER), TITLED]) {
    await pageTo(page, panel, top, id)
    const l = await look(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/low-${size}-${id}.png` })
    console.log(`[top-half] low ${size} ${id}: ${l.height}/${l.seen} ${l.room} opts ${l.whole}+${l.cut} words ${l.words}`)
    expect.soft(l.height, id).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect.soft(l.faults, id).toEqual([])
    const cuts = await cutSaysSo(top, `${size} ${id}`)
    if (id === LONG_ASK && size === 'phone') expect(cuts, 'a long question is cut on a phone').toBeGreaterThan(0)
    const field = top.locator('textarea').last()
    await typeLines(page, field)
    await settled(panel)
    const typed = await look(panel)
    expect.soft([typed.room, typed.first, typed.words, typed.faults], `${id}: typing moves nothing`).toEqual([l.room, l.first, l.words, []])
    expect.soft(typed.height, `${id}: typing`).toBeLessThanOrEqual(Math.max(l.height, l.seen / 2) + 1)
    await field.fill('')
    await field.blur()
    await settled(panel)
    await allReached(top, 5, `${size} ${id}`)
  }
  expect(errors).toEqual([])
})

for (const size of ['short', 'phone'] as const) test(`${size === 'short' ? '1280 x 640' : 'phone'}, Threads off: a question of 230 characters opens whole in its place, with a letter waiting beside it its words keep two lines`, async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const letter = async () => {
    const sent = await request.post('/api/v1/human-inbox', {
      data: { subject: `Sign the bulb order ${size} ${STAMP}?`, type: 'action_required', markdown: 'The bulbs ship on Friday.', actions: [{ id: 'sign', label: 'Sign it' }, { id: 'wait', label: 'Wait a week' }], user_kind: 'user_own', user_kind_why: 'Only he can sign it.', same_ask_reason: 'It asks about the order, not the bed' },
      headers: { 'x-walnut-caller-sid': ticks.offlong },
    })
    expect(sent.ok(), await sent.text()).toBe(true)
    return ((await sent.json()) as { id: string }).id
  }
  await page.setViewportSize(size === 'short' ? LOW : SIZES.phone)
  await isolateUiPrefs(page)
  await pinPageFlags(page, daily(['ask_threads', 'action_needed_everywhere']))
  await seedColumns(page, [ticks.offlong])
  let panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ticks.offlong}"]`)
  if (size === 'phone') {
    await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
    await page.waitForLoadState('load')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    await page.getByRole('button', { name: new RegExp(`^Bulbs offlong ${STAMP}`) }).first().click()
    panel = page.locator(`.session-panel.is-phone-layer[data-session-id="${ticks.offlong}"]`)
  } else { await presetPanelMode(page, '1'); await loadHome(page) }
  const room = panel.getByTestId('session-top'), asks = room.getByTestId('org-thread-decision-question'), key = room.getByTestId('thread-ask-whole')
  await expect(room.getByTestId('org-answer-check')).toHaveCount(5, { timeout: 60_000 })
  await settled(panel)
  const check = async (name: string) => {
    const l = await look(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/off-${size}-${name}.png` })
    console.log(`[top-half] off ${size} ${name}: ${l.height}/${l.seen} ${l.room} words ${l.words}`)
    expect.soft(l.height, name).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect.soft(l.faults, name).toEqual([])
    await cutSaysSo(room, `off ${size} ${name}`)
    await allReached(room.getByTestId('thread-ask-card'), 5, `off ${size} ${name}`)
  }
  // The words he is asked, to the last one: a title is cut at 120 characters, so the question stands on a line of its own.
  await expect(asks).toContainText(`the two weeks we have left before the frost comes ${STAMP}?`)
  await check('alone')
  const cut = (await asks.boundingBox())!.height
  const id = await letter()
  try {
    await expect(room.getByTestId('action-strip-key')).toHaveText('1 more waits on you', { timeout: 60_000 })
    await settled(panel)
    await check('letter')
    if (size === 'phone') {
      await expect(key).toHaveText('Show all')
      await key.click()
      await expect(key).toHaveText('Show less')
      await settled(panel)
      expect((await asks.boundingBox())!.height).toBeGreaterThan(cut)
      await expect(room.locator('.is-renamed-here')).toHaveCount(0)
      await check('whole')
      await key.click()
      await settled(panel)
      expect((await asks.boundingBox())!.height).toBe(cut)
    }
  } finally {
    await request.post(`/api/v1/human-inbox/${id}/archive`, { data: { archived: true } })
  }
  expect(errors).toEqual([])
})

for (const size of ['short', 'phone'] as const) test(`${size === 'short' ? '1280 x 640' : 'phone'}: the card that floats keeps two lines of its words too, every word and option reached`, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, size, true, ['threads_ref_cards', 'threads_chat_cards', 'reply_thread_line', 'threads_keys_below', 'threads_box_input', 'threads_conversation_status'])
  if (size === 'short') await page.setViewportSize(LOW)
  await pickCards(page, panel)
  try {
    await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
    const float = page.getByTestId('top-thread-float')
    for (const id of [LONG_ASK, ...Object.keys(LONG_ANSWER), 'th-00000000d011', TITLED]) {
      for (const dir of ['top-thread-next', 'top-thread-prev'] as const) while ((await top.getAttribute('data-thread-id')) !== id && await top.getByTestId(dir).isEnabled()) await top.getByTestId(dir).click()
      await expect(top).toHaveAttribute('data-thread-id', id)
      if (!(await float.isVisible())) await top.getByTestId('top-thread-row-title').click()
      await expect(float).toBeVisible()
      await expect(float.locator('.org-answer-options').first()).toBeVisible()
      await settled(panel)
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/low-float-${size}-${id}.png` })
      const { seen } = await look(panel), box = (await float.boundingBox())!
      const words = await float.locator('.org-thread-decision-words').first().evaluate((w) => w.clientHeight)
      const field = await float.evaluate((f) => { const r = [...f.querySelectorAll('textarea')].pop()!.getBoundingClientRect(); return Math.round(f.getBoundingClientRect().bottom - r.bottom) })
      console.log(`[top-half] low float ${size} ${id}: ${box.height}/${seen} tight ${await float.getAttribute('data-tight')} words ${words} under the field ${field}`)
      expect.soft(box.height, id).toBeLessThanOrEqual(seen / 2 + 1)
      // One option alone in sight is never read as the only one: half of the next shows, or the block says how many more, inside its own edge.
      const more = await float.locator('.org-answer-options').first().evaluate((b) => {
        const next = b.querySelectorAll('[data-testid="org-answer-option"]')[1]!.getBoundingClientRect(), end = b.getBoundingClientRect().bottom
        return { half: end - next.top >= Math.min(next.height, 44) / 2 - 1, count: b.getAttribute('data-below'), strip: parseFloat(getComputedStyle(b).paddingInlineEnd) }
      })
      expect.soft(more.half || (more.count === '4 more' && more.strip >= 60), `${id}: ${JSON.stringify(more)}`).toBe(true)
      expect.soft(field, `${id}: the field stands in the card`).toBeGreaterThanOrEqual(0)
      await allReached(float, 5, `float ${size} ${id}`)
      await page.keyboard.press('Escape')
      await expect(float).toBeHidden()
    }
  } finally {
    await pickMode(page, panel, 'on')
  }
  expect(errors).toEqual([])
})

/** The least of a long answer in sight once he opened it, on a card with Reply and Acknowledge (82 px of 357 and 68 of 338 on a phone were too few). */
const READ = { wide: 150, narrow: 150, short: 80, small: 40, phone: 110 } as const
for (const size of Object.keys(SIZES) as Size[]) for (const light of [false, true]) test(`${size}${light ? ', the lighter card on' : ''}: a long answer opened on a card that asks nothing has the room its head and last row do not need, its Reply and Acknowledge whole at its end`, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { panel, top } = await openTop(page, size, true, ['threads_keys_below', 'threads_box_input', 'threads_conversation_status', 'reply_thread_line', 'threads_ack_clear', ...(light ? ['threads_light_card'] : [])])
  await pageTo(page, panel, top, LONG_TOLD)
  const more = top.getByTestId('org-thread-desc-more')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}${light ? '-light' : ''}-told-open.png` })
  const l = await look(panel)
  /** What of the answer is in sight: inside every box that scrolls, over what is pinned at the card's end. */
  const reads = await top.evaluate((el) => {
    const d = [...el.querySelectorAll<HTMLElement>('.top-thread-list [data-testid="org-thread-desc"]')].pop()!, field = [...el.querySelectorAll<HTMLElement>('.top-thread-list :is(textarea, [data-testid="org-thread-box-reply"])')].pop()!
    let a = d.getBoundingClientRect().top, b = Math.min(d.getBoundingClientRect().bottom, field.getBoundingClientRect().top)
    for (let p = d.parentElement; p && !p.matches('.session-top'); p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const c = p.getBoundingClientRect(); a = Math.max(a, c.top); b = Math.min(b, c.bottom) }
    return Math.round(b - a)
  })
  console.log(`[top-half] told open ${size}${light ? ' light' : ''}: ${l.height}/${l.seen} ${l.room} words ${reads}`)
  expect.soft(reads, 'the words in sight').toBeGreaterThanOrEqual(READ[size])
  expect.soft(l.height).toBeLessThanOrEqual(l.seen / 2 + 1)
  expect.soft(l.faults).toEqual([])

  // He types: nothing moves, and the line under his field says where his words go clear of the card's tools.
  // On the lighter card his field stands as a key till he presses it, at the end of the words, as in the list: he scrolls to it.
  const field = top.locator('.top-thread-list').locator('textarea, [data-testid="org-thread-box-reply"]').filter({ visible: true }).last(), at = async () => [await field.evaluate((f) => (f.closest('.wn-input') ?? f.querySelector('.wn-input') ?? f).getBoundingClientRect().y), (await look(panel)).height, await top.locator('.top-thread-list [data-testid="org-thread-desc"]').last().evaluate((d) => Math.round(d.getBoundingClientRect().top))]
  await field.scrollIntoViewIfNeeded()
  // To the very end, as he does: with its last pixel under the edge the field came up by that pixel as his caret went into it.
  if (LIGHT_RUN) await field.evaluate((f) => { const box = f.closest('.org-thread-boxes-ground'); if (box) box.scrollTop = box.scrollHeight })
  await settled(panel)
  const stood = await at()
  await field.click()
  await page.keyboard.type('Good, thank you')
  await settled(panel)
  expect.soft(await at(), 'typing moves nothing').toEqual(stood)
  const note = await top.evaluate((el) => {
    const n = el.querySelector<HTMLElement>('.top-thread-list .is-card-field > .org-thread-field-target'), t = el.querySelector<HTMLElement>('.top-thread-list .org-thread-actions .ask-card-tools')
    if (!n || !t || !t.getClientRects().length) return ''
    const a = n.getBoundingClientRect(), b = t.getBoundingClientRect(), key = Math.min(...[...t.children].map((k) => k.getBoundingClientRect().left)), card = el.querySelector('.top-thread-list > .org-thread')!.getBoundingClientRect()
    return a.right > key && a.bottom > b.top && a.top < b.bottom ? `the note ${Math.round(a.left)}..${Math.round(a.right)} runs under the tools at ${Math.round(key)}` : a.bottom > card.bottom ? 'the note runs out of the card' : ''
  })
  expect.soft(note).toBe('')
  await top.locator('.top-thread-list textarea').filter({ visible: true }).last().fill('')

  // The end of what he reads: both keys whole, nothing over them.
  const words = (await top.locator('.top-thread-list [data-testid="org-thread-desc"]').last().evaluate((d) => { let p = d.parentElement!; while (!(/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1)) p = p.parentElement!; const r = p.getBoundingClientRect(); return [r.left + r.width / 2, r.top + 20] }))
  await page.mouse.move(words[0]!, words[1]!)
  await page.mouse.wheel(0, 60_000)
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}${light ? '-light' : ''}-told-end.png` })
  // In a Request of the lighter card his field stands open under the words' own Acknowledge.
  for (const key of LIGHT_RUN ? ['.wn-input', '.org-request-foot-end .org-request-seat'] : ['[data-testid="org-thread-box-reply"]', '[data-testid="org-thread-entry-ack"]']) {
    const cut = await top.locator(`.top-thread-list ${key}`).filter({ visible: true }).last().evaluate((k) => {
      const r = k.getBoundingClientRect()
      let a = r.top, b = r.bottom
      for (let p = k.parentElement; p && !p.matches('.session-top'); p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const c = p.getBoundingClientRect(); a = Math.max(a, c.top); b = Math.min(b, c.bottom) }
      const at = (y: number) => k.contains(document.elementFromPoint(r.left + r.width / 2, y))
      return { px: Math.round((r.height - (b - a)) * 10) / 10, top: at(r.top + 2), bottom: at(r.bottom - 2) }
    })
    expect.soft(cut, `${key}, whole`).toEqual({ px: 0, top: true, bottom: true })
  }
  expect(errors).toEqual([])
})

/** How much of the key is cut by the boxes that clip it (px), and whether the block it stands in fades there. */
const cutOf = (key: Locator) => key.evaluate((k) => {
  const r = k.getBoundingClientRect()
  let a = r.top, b = r.bottom, fades = false
  for (let p = k.parentElement; p && !p.matches('.session-top'); p = p.parentElement) {
    if (getComputedStyle(p).overflowY !== 'visible') { const c = p.getBoundingClientRect(); a = Math.max(a, c.top); b = Math.min(b, c.bottom) }
    fades ||= getComputedStyle(p).maskImage !== 'none' && p.getBoundingClientRect().bottom - r.bottom < 20
  }
  return { px: Math.round((r.height - Math.max(0, b - a)) * 10) / 10, fades }
})
/** The card as it stands: the top's height, the card's own, and what its answer's block still lacks. */
const stands = (panel: Locator) => panel.getByTestId('session-top').evaluate((el) => {
  const card = el.querySelector<HTMLElement>('.top-thread')!, block = el.querySelector<HTMLElement>('.top-thread-list .org-thread-boxes-ground')
  return { top: el.getBoundingClientRect().height, card: card.getBoundingClientRect().height, lacks: block ? block.scrollHeight - block.clientHeight : 0, room: `${el.dataset.room}/${el.dataset.share}`, held: el.hasAttribute('data-held') }
})

for (const [size, view] of [['wide', { width: 1568, height: 900 }], ['wide', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) for (const light of [false, true]) test(`${view.width}${light ? ', the lighter card on' : ''}: with the arrows from a short card to a long one, each card that has its room in the half stands whole, its Acknowledge too`, async ({ page }) => {
  const { panel, top } = await openTop(page, size, true, [...HIS, ...(light ? ['threads_light_card'] : [])], pages)
  await page.setViewportSize(view)
  await expect(top).toHaveAttribute('data-thread-id', PAGED[0]!.id)
  await settled(panel)
  // What the top holds over its card, on the first one: no top is held yet.
  const { seen } = await look(panel), said: string[] = [], one = await stands(panel), bar = one.top - one.card
  for (const [k, { id }] of PAGED.entries()) {
    if (k) await top.getByTestId('top-thread-next').click()
    await expect(top).toHaveAttribute('data-thread-id', id)
    await settled(panel)
    const at = await stands(panel), key = top.locator(`.top-thread-list ${LIGHT_RUN ? '.org-request-foot-end .org-request-seat' : '[data-testid="org-thread-entry-ack"]'}`).last()
    const cut = await key.count() ? await cutOf(key) : null
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${view.width}${light ? '-light' : ''}-paged-${k + 1}.png` })
    said.push(`${k + 1}: ${at.card} of ${seen / 2} in ${at.top} ${at.room}, lacks ${at.lacks}, ack ${JSON.stringify(cut)}`)
    expect.soft(at.card, `card ${k + 1}: at most half`).toBeLessThanOrEqual(seen / 2 + 1)
    // All of it would stand in the half: then all of it does.
    if (bar + at.card + at.lacks <= seen / 2) expect.soft([at.lacks <= 1, cut], `card ${k + 1}: whole`).toEqual([true, { px: 0, fades: false }])
    if (k) expect.soft(at.held, `card ${k + 1}: the chat under it stands as he pages`).toBe(true)
  }
  console.log(`[top-half] paged ${view.width}${light ? ' light' : ''}: ${said.join(' | ')}`)
})

for (const size of ['wide', 'short', 'phone'] as const) for (const id of [...Object.keys(PUT_AGAIN), AGAIN_LONG]) test(`${size}: the earlier version of ${id} begins in sight where he pressed for it`, async ({ page }) => {
  const { panel, top } = await openTop(page, size, true, HIS, id === AGAIN_LONG ? pages : lead)
  await pageTo(page, panel, top, id)
  const line = top.getByTestId('org-thread-versions-toggle')
  await expect(line).toBeVisible()
  // As he does: the words scroll till the line under them is in sight.
  const words = (await top.locator('.org-thread-decision-words').boundingBox())!
  await page.mouse.move(words.x + words.width / 2, words.y + words.height / 2)
  for (let i = 0; i < 40 && (await cutOf(line)).px > 1; i++) { await page.mouse.wheel(0, 40); await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))) }
  await settled(panel)
  const before = await look(panel), key = (await line.boundingBox())!
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-${id}-pressed.png` })
  await page.mouse.click(key.x + key.width / 2, key.y + key.height / 2)
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}-${id}-opened.png` })
  const open = await look(panel)
  /** The first line of what it said before: how much of it is in sight. */
  const first = await top.locator('[data-testid="org-thread-version"] p').first().evaluate((p) => {
    const line = parseFloat(getComputedStyle(p).lineHeight), r = p.getBoundingClientRect()
    let a = r.top, b = Math.min(r.bottom, r.top + line)
    for (let q = p.parentElement; q && !q.matches('.session-top'); q = q.parentElement) if (getComputedStyle(q).overflowY !== 'visible') { const c = q.getBoundingClientRect(); a = Math.max(a, c.top); b = Math.min(b, c.bottom) }
    const x = r.left + 12, y = (Math.min(r.bottom, r.top + line) + r.top) / 2
    return { line, seen: Math.max(0, b - a), hit: p.contains(document.elementFromPoint(x, y)) }
  })
  console.log(`[top-half] earlier ${size} ${id}: ${before.height} ${before.room} words ${before.words} -> ${open.height}/${open.seen} ${open.room} words ${open.words}, first line ${JSON.stringify(first)}, the line he pressed ${Math.round(key.y)} -> ${Math.round((await line.boundingBox())!.y)}, field ${before.field} -> ${open.field}`)
  expect.soft([first.seen >= first.line - 1, first.hit], 'its first line, whole').toEqual([true, true])
  expect.soft((await line.boundingBox())!.y, 'the line he pressed goes up at most').toBeLessThanOrEqual(key.y + 1)
  expect.soft(open.height).toBeLessThanOrEqual(open.seen / 2 + 1)
  expect.soft(open.faults).toEqual([])
})

// The one row last: the mode it picks is kept for the task.
for (const row of [false, true]) for (const size of ['wide', 'short', 'phone'] as const) test(`${size}${row ? ', the one row' : ''}: of two decisions on one card the bar tells of the one it does not show, one press from it`, async ({ page }) => {
  const { panel, top } = await openTop(page, size, true, [...HIS, ...(row ? ['threads_ref_cards', 'threads_chat_cards'] : [])], pages)
  if (row) { await pickCards(page, panel); await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 }) }
  while ((await top.getAttribute('data-thread-id')) !== TWICE) await top.getByTestId('top-thread-next').click()
  if (!row) {
    await settled(panel)
    await expect(top.locator('.top-thread-list')).toContainText(SECOND_ASK)
    await expect(top.locator('.top-thread-list')).not.toContainText(FIRST_ASK)
  }
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}${row ? '-row' : ''}-twice.png` })
  const more = top.getByTestId('top-thread-more-asked')
  await expect(more).toBeInViewport({ ratio: 1 })
  await expect(more).toHaveAccessibleName('1 more waits on you')
  if (!row) expect(await more.evaluate((k) => { const w = k.querySelector('.top-thread-elsewhere-words')!; return w.scrollWidth - w.clientWidth }), 'its words whole').toBeLessThanOrEqual(1)
  await more.click()
  const whole = page.locator(`.org-threads [data-testid="org-thread"][data-thread-id="${TWICE}"]:not([data-copy])`)
  for (const ask of [FIRST_ASK, SECOND_ASK]) await expect(whole.getByText(ask).filter({ visible: true }).first()).toBeVisible()
  // The one he was told of, its question under the card's pinned name and its choices with it, never the one he had before him.
  const told = whole.getByText(FIRST_ASK).filter({ visible: true }).first()
  await expect(told, 'the one he was told of is in sight').toBeInViewport({ ratio: 1 })
  await expect(whole.getByRole('button', { name: 'Gravel' }), 'and what he can pick').toBeInViewport({ ratio: 1 })
  await expect.poll(() => told.evaluate((q) => { const r = q.getBoundingClientRect(); return !!document.elementFromPoint(r.left + 4, r.top + 4)?.closest('[data-testid="org-thread"]') && q.contains(document.elementFromPoint(r.left + 4, r.top + 4)) }), 'under nothing pinned over it').toBe(true)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size}${row ? '-row' : ''}-twice-whole.png` })
})

test('phone: after a pick of a long option, "Hide all" stands whole in the card', async ({ page }) => {
  test.skip(LIGHT_RUN, 'The lighter card says his pick by the check in its row, and has no such key')
  const { panel, top } = await openTop(page, 'phone', true, HIS)
  await pageTo(page, panel, top, CARDS.long)
  await top.getByTestId('org-answer-option').first().click()
  await expect(top.locator('[data-chosen]').first()).toBeVisible()
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/phone-picked-long.png` })
  const key = top.getByTestId('thread-ack-stay-clear')
  await expect(key).toBeInViewport({ ratio: 1 })
  expect(await key.evaluate((k) => k.closest('.org-thread')!.getBoundingClientRect().right - k.getBoundingClientRect().right), 'inside the card').toBeGreaterThanOrEqual(0)
})

/** Threads off in daily use: the title and one line, no option and no field, though all of them were in the page. */
for (const light of [false, true]) for (const [size, kind] of [['wide', 'off'], ['wide', 'offone'], ['short', 'off'], ['phone', 'off'], ['phone', 'offone']] as const) test(`${size}${light ? ', the lighter card' : ''}: a ${kind === 'off' ? 'tick list' : 'single choice'}, Threads off, alone and beside a waiting letter: every option is in the card and in reach`, async ({ page, request }) => {
  const { panel, top: room } = await openTop(page, size, true, ['ask_threads', 'action_needed_everywhere', ...(light ? ['threads_light_card'] : [])], { sid: ticks[kind], name: `Bulbs ${kind} ${STAMP}` }, false)
  const card = room.getByTestId('thread-ask-card'), options = room.getByTestId(kind === 'off' ? 'org-answer-check' : 'org-answer-option')
  await expect(options).toHaveCount(5, { timeout: 60_000 })
  const check = async (name: string) => {
    await settled(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/${size}${light ? '-light' : ''}-${kind}-${name}.png` })
    const l = await look(panel)
    console.log(`[top-half] threads off ${size}${light ? ' light' : ''} ${kind} ${name}: ${l.height}/${l.seen} ${l.room} words ${l.words}`)
    expect(l.height, name).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect(l.faults, name).toEqual([])
    // Really in sight as it stands: in the window, under no other box, and drawn.
    for (const key of [options.first(), card.locator('textarea').last(), ...(kind === 'off' ? [room.getByTestId('org-answer-send-picked')] : [])]) {
      await expect(key, name).toBeInViewport({ ratio: 0.9 })
      expect(await key.evaluate((k) => { const r = k.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return k.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !!at && (k.contains(at) || at.contains(k)) }), name).toBe(true)
    }
    // One option alone in sight is never read as the only one, what came over the card after he touched it too: half of the next shows, or their count.
    await expect.poll(() => card.locator('.org-answer-options').first().evaluate((b, id) => {
      const next = b.querySelectorAll(`[data-testid="${id}"]`)[1]!.getBoundingClientRect()
      return b.getBoundingClientRect().bottom - next.top >= Math.min(next.height, 44) / 2 - 1 || /more/.test(getComputedStyle(b, '::after').content)
    }, kind === 'off' ? 'org-answer-check' : 'org-answer-option'), `${name}: that more options follow`).toBe(true)
    await allReached(card, 5, name)
    // Back at its start, as he first saw it, for the next look.
    await options.first().evaluate((o) => { o.closest('.org-answer-options')!.scrollTop = 0 })
    // Nothing of the card lies over the chat's words.
    expect(await card.evaluate((c) => c.getBoundingClientRect().bottom - c.closest('[data-testid="session-top"]')!.getBoundingClientRect().bottom), name).toBeLessThanOrEqual(1)
  }
  await check('alone')
  const letter = await request.post('/api/v1/human-inbox', {
    data: { subject: `Take the meadow seed mix ${size} ${kind} ${light} ${STAMP}?`, type: 'action_required', markdown: 'The mix has clover in it.', actions: [{ id: 'take', label: 'Take it' }, { id: 'wait', label: 'Wait a week' }], user_kind: 'user_own', user_kind_why: 'Only he can sign it.', same_ask_reason: 'It asks about a seed mix, not about the bulbs.' },
    headers: { 'x-walnut-caller-sid': ticks[kind] },
  })
  expect(letter.ok(), await letter.text()).toBe(true)
  const letterId = ((await letter.json()) as { id: string }).id
  try {
    await expect(room.getByTestId('action-strip-key')).toHaveText('1 more waits on you', { timeout: 60_000 })
    await check('letter')
  } finally {
    await request.post(`/api/v1/human-inbox/${letterId}/archive`, { data: { archived: true } })
  }
})

/** A question held to a few lines ends in an ellipsis where it is cut, at its own right end and in its own height, and in none at its last line. */
async function cutSaysSo(top: Locator, name: string): Promise<number> {
  const read = (end: boolean) => top.locator('.org-thread-title, .org-thread-decision-question, .ask-card-question').evaluateAll((qs, toEnd) => qs.filter((q) => q.getClientRects().length && /auto|scroll/.test(getComputedStyle(q).overflowY) && q.scrollHeight > q.clientHeight + 1).map((q) => {
    q.scrollTop = toEnd ? q.scrollHeight : 0
    q.dispatchEvent(new Event('scroll'))
    const cs = getComputedStyle(q, '::after')
    return { says: cs.content, height: q.getBoundingClientRect().height, lines: q.clientHeight / parseFloat(getComputedStyle(q).lineHeight) }
  }), end)
  const cut = await read(false)
  expect.soft(cut.map((c) => c.says), `${name}: a cut question says there is more`).toEqual(cut.map(() => '"\u2026"'))
  for (const c of cut) expect.soft(Math.abs(c.lines - Math.round(c.lines)), `${name}: cut between two lines`).toBeLessThan(0.1)
  const ends = await read(true)
  expect.soft(ends.map((c) => [c.says, c.height]), `${name}: at its last line it says none, as tall`).toEqual(cut.map((c) => ['none', c.height]))
  await read(false)
  return cut.length
}

/** Each card once with its Acknowledge and once with his choice; with Threads on the choice itself is the walk of the other cards here. */
const PRESSED = [
  ...(['wide', 'short', 'phone'] as const).flatMap((size) => [true, false].flatMap((single) => (['ack', 'pick'] as const).map((end) => ({ size, single, end, on: false })))),
  ...(['wide', 'short', 'phone'] as const).flatMap((size) => [true, false].map((single) => ({ size, single, end: 'ack' as const, on: true }))),
]
const PRESSABLE = '.org-answer-options :is(button, input):not(:disabled):not([aria-disabled="true"])'
for (const { size, single, end, on } of PRESSED) test(`${size}, Threads ${on ? 'on' : 'off'}: of a ${single ? 'single choice' : 'tick list'} with a letter beside it every part takes a real press, and ${end === 'ack' ? 'Acknowledge' : single ? 'an option' : 'Send'} closes only that decision`, async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const name = `${size}-${on ? 'on' : 'off'}-${single ? 'single' : 'ticks'}-${end}`
  const his = await bulbs(request, fixtureRoot, `Bulbs ${name} ${STAMP}`, { on, single })
  const { panel } = await openTop(page, size, true, ['ask_threads', 'action_needed_everywhere'], his, on)
  // The card's own: a letter folded under the bar is in the page too, with its own keys.
  const room = panel.getByTestId('session-top'), card = room.locator('.top-thread-list'), options = card.getByTestId(single ? 'org-answer-option' : 'org-answer-check'), ack = card.getByTestId('org-thread-decision-ack')
  const shot = async (part: string) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await panel.screenshot({ path: `${SHOTS}/press-${name}-${part}.png` }) } }
  /** What takes a press at the middle of `x`, once it is scrolled into sight: itself, or what lies over it. */
  const over = async (x: Locator, from = 0.5) => {
    await x.scrollIntoViewIfNeeded()
    return x.evaluate((el, f) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + Math.min(r.width * f, 12 + r.width * f), r.top + r.height / 2); return at && (el.contains(at) || at.contains(el)) ? '' : `under ${(at as HTMLElement | null)?.className || at?.tagName || 'nothing'}` }, from)
  }
  const stands = async (part: string) => {
    await settled(panel)
    await shot(part)
    const l = await look(panel)
    console.log(`[top-half] press ${name} ${part}: ${l.height}/${l.seen} ${l.room} words ${l.words}`)
    expect.soft(l.height, `${part}: at most half`).toBeLessThanOrEqual(l.seen / 2 + 1)
    expect.soft(l.faults, part).toEqual([])
    await expect(options, part).toHaveCount(5)
    // The first option stands whole as it opens: in the window, in its block's scroll and in the card's.
    expect.soft(await options.first().evaluate((o) => {
      const r = o.getBoundingClientRect(), clips = [o.closest('.org-answer-options'), o.closest('.top-thread-list > .org-thread')].filter((c): c is Element => !!c).map((c) => c.getBoundingClientRect())
      return r.height > 0 && r.top >= Math.max(0, ...clips.map((c) => c.top)) - 1 && r.bottom <= Math.min(innerHeight, ...clips.map((c) => c.bottom)) + 1
    }), `${part}: the first option whole in sight`).toBe(true)
    await expect(ack, part).toHaveCount(1)
    await expect.soft(ack, `${part}: Acknowledge in sight as it opens`).toBeInViewport({ ratio: 1 })
    for (let i = 0; i < 5; i++) expect.soft(await over(options.nth(i)), `${part}: option ${i + 1}`).toBe('')
    // Where he starts to type, at its left, as well as its middle: never under the keys.
    expect.soft(await over(card.locator('.org-thread-box[data-kind="decision"] textarea').first(), 0), `${part}: the start of the field`).toBe('')
    for (const [what, x] of [['Acknowledge', ack], ['the field', card.locator('.org-thread-box[data-kind="decision"] textarea').first()], ...(single ? [] : [['Send', card.getByTestId('org-answer-send-picked')] as const])] as const) expect.soft(await over(x), `${part}: ${what}`).toBe('')
  }
  await expect(options).toHaveCount(5, { timeout: 60_000 })
  await stands('alone')
  // Back at the start of the options, as the card opens: the look above scrolled them to their last.
  await options.first().evaluate((o) => { o.closest('.org-answer-options')!.scrollTop = 0 })
  const letter = await request.post('/api/v1/human-inbox', {
    data: { subject: `Take the clover seed ${name} ${STAMP}?`, type: 'action_required', markdown: 'The bag holds two kilos.', actions: [{ id: 'take', label: 'Take it' }, { id: 'wait', label: 'Wait a week' }], user_kind: 'user_own', user_kind_why: 'Only he can sign it.', same_ask_reason: 'It asks about clover seed, not about the bulbs.' },
    headers: { 'x-walnut-caller-sid': his.sid },
  })
  expect(letter.ok(), await letter.text()).toBe(true)
  const letterId = ((await letter.json()) as { id: string }).id
  try {
    // The bar names it where the room has no place for both, and brings it whole; Show turns the decision back.
    const key = room.getByTestId('action-strip-key'), take = room.getByRole('button', { name: 'Take it' })
    const pages = LIGHT_RUN && on
    if (pages) await letterPage(room, panel, 'The bag holds two kilos.', 'Snowdrops')
    else await expect(key.or(take).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 })
    await stands('letter')
    if (!pages && !(await take.isVisible())) {
      await expect(key).toHaveText('1 more waits on you')
      await key.click()
      await expect(take).toBeInViewport({ ratio: 1 })
      expect.soft(await over(take), 'the letter: Take it').toBe('')
      await shot('turned')
      await (on ? room.getByTestId('top-thread') : room.getByTestId('action-strip-line')).getByRole('button', { name: /Show/ }).click()
      await expect(options).toHaveCount(5)
      await settled(panel)
    }
    if (end === 'ack') {
      // Undo while it waits takes it back: the key is his again, and the ask still waits. The card leaves the top at the press, so its
      // Undo stands where the top draws it then: in the strip's line of what he answered, or the one toast (ack-undo-toast.ts).
      const tall = (await look(panel)).height
      await ack.click()
      const undo = room.getByRole('button', { name: 'Undo', exact: true }).or(page.locator('.notification-toast').getByRole('button', { name: 'Undo', exact: true })).filter({ visible: true }).first()
      await expect(undo, 'its Undo while it waits').toBeVisible({ timeout: 5_000 })
      await shot('undo')
      if (on) {
        // Greyed where it stood: every option still read, none to press, and what he did said once.
        await expect.soft(options.filter({ visible: true }), 'the options while it waits').toHaveCount(5)
        await expect.soft(card.locator(PRESSABLE).filter({ visible: true }), 'no option to press').toHaveCount(0)
        await expect.soft((LIGHT_RUN ? card.locator('.org-request-did') : card.getByText('Acknowledged', { exact: true })).filter({ visible: true }), 'said once').toHaveCount(1)
        expect.soft(Math.abs((await look(panel)).height - tall), 'as tall as before the press').toBeLessThanOrEqual(1)
      }
      await undo.click()
      await expect(ack).toBeVisible()
      expect((await waitsOn(request, his.id)).some((a) => a.kind === 'ask'), 'Undo keeps the ask').toBe(true)
      // Pressed again as a hand does: a click on the same place within half a second of the first press is that press's double (ack-grace.ts).
      await expect(async () => {
        if (await ack.isVisible()) await ack.click({ timeout: 1_000 })
        await expect(ack).toBeHidden({ timeout: 1_000 })
      }).toPass({ timeout: 15_000 })
    }
    else if (single) await options.last().click()
    else {
      for (let i = 0; i < 5; i++) await options.nth(i).click()
      await expect(card.getByTestId('org-answer-send-picked')).toHaveText('Send 5')
      await card.getByTestId('org-answer-send-picked').click()
    }
    await shot('pressed')
    // An Acknowledge waits 10 s for its Undo before it is sent.
    await expect.poll(async () => (await waitsOn(request, his.id)).filter((a) => a.kind === 'ask').length, { timeout: 60_000 }).toBe(0)
    // The letter still waits, and is what the top now brings him.
    const letters = async () => (LIGHT_RUN && on ? ((await (await request.get(`/api/v1/tasks/${his.id}/threads`)).json()) as { threads: Array<{ letter?: unknown; state: string }> }).threads.filter((t) => !!t.letter && t.state === 'needs') : await waitsOn(request, his.id)).length
    expect(await letters(), 'the letter still waits').toBe(1)
    // With Threads on the closed decision stays greyed in its place until he leaves: its options are still read, and none takes a press.
    if (!on) await expect(options.filter({ visible: true })).toHaveCount(0)
    await expect(card.locator(PRESSABLE).filter({ visible: true })).toHaveCount(0)
    await shot('after')
  } finally {
    await request.post(`/api/v1/human-inbox/${letterId}/archive`, { data: { archived: true } })
  }
  expect(errors).toEqual([])
})

/** The floating card in daily use: its options went 56 px up and down, 59 to 130 times in 7 s, with nobody touching it. */
for (const size of ['wide', 'short', 'phone'] as const) test(`${size}: the card that floats stands still once open, however long its words and its name`, async ({ page }) => {
  const { panel, top } = await openTop(page, size, true)
  await pickCards(page, panel)
  try {
    await expect(top).toHaveAttribute('data-form', 'row', { timeout: 30_000 })
    const float = page.getByTestId('top-thread-float')
    // Decisions no test above answers.
    for (const id of [CARDS.many, TITLED, ...Object.keys(LONG_ANSWER), 'th-00000000d011', LONG_ASK]) {
      for (const dir of ['top-thread-next', 'top-thread-prev'] as const) while ((await top.getAttribute('data-thread-id')) !== id && await top.getByTestId(dir).isEnabled()) await top.getByTestId(dir).click()
      await expect(top).toHaveAttribute('data-thread-id', id)
      if (!(await float.isVisible())) await top.getByTestId('top-thread-row-title').click()
      const option = float.getByTestId('org-answer-option').first()
      await expect(option).toBeVisible()
      // Every frame of 3 s from half a second on: where the first option, the field and the card's end stand, and the fit.
      const seen = await float.evaluate(async (f) => {
        await new Promise((r) => setTimeout(r, 500))
        const at = () => [f.querySelector('[data-testid="org-answer-option"]')!.getBoundingClientRect().top, [...f.querySelectorAll('textarea')].pop()!.getBoundingClientRect().top, f.getBoundingClientRect().bottom].map((v) => Math.round(v * 10) / 10).join(' ') + ` tight ${f.getAttribute('data-tight') ?? 0}`
        const all: string[] = [], end = performance.now() + 3_000
        while (performance.now() < end) { const now = at(); if (all.at(-1) !== now) all.push(now); await new Promise((r) => requestAnimationFrame(r)) }
        return all
      })
      console.log(`[top-half] still ${size} ${id}: ${seen.length} places ${seen.slice(0, 4).join(' | ')}`)
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/still-${size}-${id}.png` })
      expect.soft(seen, id).toHaveLength(1)
      await page.keyboard.press('Escape')
      await expect(float).toBeHidden()
    }
  } finally {
    await pickMode(page, panel, 'on')
  }
})

for (const size of ['wide', 'small', 'phone'] as const) test(`${size}: a title whole in sight says nothing of more with the eye beside it, and a cut one does`, async ({ page }) => {
  test.skip(LIGHT_RUN, 'Watching is in the lighter card\'s menu: no eye stands on its name')
  const { panel, top } = await openTop(page, size, true, ['threads_watch_bar'])
  for (const id of [CARDS.two, TITLED]) {
    await pageTo(page, panel, top, id)
    const title = top.locator('.org-thread-title').first()
    await expect(title.locator('.thread-watch-key'), 'the eye is on it').toHaveCount(1)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/title-eye-${size}-${id}.png` })
    const said = await title.evaluate((q) => ({ says: getComputedStyle(q, '::after').content, under: q.querySelector('.org-thread-title-words')!.getBoundingClientRect().bottom - q.getBoundingClientRect().bottom }))
    expect(said.says, `${id}: ${Math.round(said.under)} px of its words are under it`).toBe(said.under > 9 ? '"\u2026"' : 'none')
    if (id === CARDS.two) expect(said.under, 'one line, whole').toBeLessThan(4)
    if (id === TITLED && size === 'phone') expect(said.under, 'and this one is cut').toBeGreaterThan(9)
  }
})

/** How many px differ between two pictures of one place. */
async function differ(page: Page, one: Buffer, other: Buffer): Promise<number> {
  return page.evaluate(async ([a, b]) => {
    const px = async (src: string) => { const i = new Image(); i.src = `data:image/png;base64,${src}`; await i.decode(); const c = Object.assign(document.createElement('canvas'), { width: i.width, height: i.height }).getContext('2d')!; c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data }
    const [x, y] = [await px(a!), await px(b!)]
    let n = 0
    for (let k = 0; k < x.length; k += 4) if (Math.abs(x[k]! - y[k]!) + Math.abs(x[k + 1]! - y[k + 1]!) + Math.abs(x[k + 2]! - y[k + 2]!) > 6) n++
    return n
  }, [one.toString('base64'), other.toString('base64')])
}

/** How many px of the card's field change once its row is drawn over everything: none, or something lies on it. */
async function overField(page: Page, top: Locator): Promise<number> {
  const row = top.locator('.top-thread-list .org-thread-box-choices').filter({ visible: true }).first(), box = (await row.locator('.wn-input').filter({ visible: true }).first().boundingBox())!
  const shot = () => page.screenshot({ clip: { x: box.x + 20, y: box.y, width: 120, height: box.height }, animations: 'disabled', caret: 'hide' })
  const asIs = await shot()
  const raised = await page.addStyleTag({ content: '.top-thread-list .org-thread-box-choices { z-index: 99 !important; }' })
  const onTop = await shot()
  await raised.evaluate((s) => (s as unknown as HTMLStyleElement).remove())
  return differ(page, asIs, onTop)
}

for (const size of ['small', 'short', 'phone'] as const) for (const looks of ['plain', 'his'] as const) test(`${size}, ${looks} looks: a title of 800 letters, one of three lines and a long question leave the choices in sight, and no line is cut through`, async ({ page }) => {
  const { panel, top } = await openTop(page, size, true, looks === 'his' ? HIS : [])
  // Cards no case before it answers: one he answered is off the list.
  for (const id of [TITLE_800, TITLED, LONG_ASK]) {
    await pageTo(page, panel, top, id)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/choices-${size}-${looks}-${id.slice(-3)}.png` })
    const name = `${size} ${looks} ${id}`, l = await look(panel)
    expect.soft(l.height, `${name}: at most half`).toBeLessThanOrEqual(l.seen / 2 + 1)
    const s = await top.locator('.top-thread-list > .org-thread').evaluate((card) => {
      const seen = (sel: string) => [...card.querySelectorAll<HTMLElement>(sel)].find((e) => e.offsetHeight > 0)
      const r = (e: Element) => e.getBoundingClientRect(), c = r(card), block = seen('.org-answer-options')!, option = seen('.org-answer-options [data-testid="org-answer-option"]')!, field = seen('.wn-input')!, ack = seen('[data-testid="org-thread-decision-ack"]')!
      const row = seen('.org-thread-box-choices')!, lead = card.closest('[data-one]') ? parseFloat(getComputedStyle(row).getPropertyValue('--one-lead')) || 0 : 0
      const optionEnd = Math.min(r(option).bottom, r(block).bottom), rowTop = r(row).top - lead
      // The lines of the words over the held rows that their ground cuts through, by how much of each shows.
      const cut: string[] = []
      if (card.closest('[data-one]')) for (const w of card.querySelectorAll<HTMLElement>('.org-thread-title-words, .org-thread-title, .org-thread-decision-question, .org-thread-decision-words')) {
        const own = getComputedStyle(w).overflowY === 'visible' ? Infinity : r(w).bottom, all = document.createRange()
        all.selectNodeContents(w)
        for (const q of all.getClientRects()) { const end = Math.min(own, rowTop); if (q.height > 8 && q.height < 40 && q.top + 4 < end && q.bottom - 4 > end) cut.push(`${w.className}: ${Math.round(end - q.top)} of ${Math.round(q.height)}`) }
      }
      return { option: Math.round(optionEnd - r(option).top), over: Math.round(c.top - r(option).top), field: Math.round(c.bottom - r(field).bottom), ack: Math.round(c.bottom - r(ack).bottom), apart: Math.round(r(ack).top - optionEnd), beside: r(ack).left >= r(option).right, line: Math.round(Math.abs((r(ack).top + r(ack).bottom - r(field).top - r(field).bottom) / 2)), cut }
    })
    console.log(`[top-half] choices ${name}: ${l.room} ${l.height}/${l.seen} ${JSON.stringify(s)}`)
    expect.soft(s.option, `${name}: the first option shows its words`).toBeGreaterThanOrEqual(26)
    expect.soft(s.over, `${name}: from its top`).toBeLessThanOrEqual(0)
    expect.soft(Math.min(s.field, s.ack), `${name}: the field and Acknowledge are in the card`).toBeGreaterThanOrEqual(0)
    expect.soft(s.beside || s.apart >= 0, `${name}: Acknowledge is clear of the option (${s.apart} px)`).toBe(true)
    expect.soft(s.cut, `${name}: no line is cut through`).toEqual([])
    await cutSaysSo(top, name)
    expect.soft(await overField(page, top), `${name}: nothing is painted over the field`).toBe(0)
  }
})

for (const single of [true, false]) test(`phone: words of two lines he sent on a ${single ? 'single choice' : 'tick list'} stand whole in his field, more of them end in a whole line and Show all`, async ({ page, request }) => {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  for (const [n, words] of ['Crocuses, but only by the path', `Crocuses first. ${WHY}`].entries()) {
    const his = await bulbs(request, fixtureRoot, `Bulbs sent ${single} ${n} ${STAMP}`, { on: true, single })
    const { panel, top } = await openTop(page, 'phone', true, [...HIS, 'ask_threads', 'action_needed_everywhere'], his)
    const field = top.locator('.top-thread-list textarea').filter({ visible: true }).first()
    await field.click()
    await page.keyboard.type(words)
    await page.keyboard.press('Enter')
    await expect(top.getByTestId('thread-stay-sent').filter({ visible: true }).first()).toHaveText('Sent', { timeout: 30_000 })
    await settled(panel)
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/sent-${single ? 'single' : 'ticks'}-${n}.png` })
    const said = top.getByTestId('thread-stay-said').filter({ visible: true }).first()
    const lines = await said.evaluate((el) => {
      const r = document.createRange(), box = el.getBoundingClientRect()
      r.selectNodeContents(el)
      const tops = [...new Map([...r.getClientRects()].map((q) => [Math.round(q.top), q])).values()]
      return { all: tops.length, whole: tops.filter((q) => q.bottom <= box.bottom + 1 && q.top >= box.top - 1).length, cut: tops.filter((q) => q.top + 3 < box.bottom && q.bottom > box.bottom + 1).length }
    })
    console.log(`[top-half] sent ${single} ${n}: ${JSON.stringify(lines)}`)
    expect.soft(lines.cut, 'no line is cut through').toBe(0)
    const all = top.getByRole('button', { name: 'Show all', exact: true }).and(page.getByTestId('org-sent-whole'))
    // The lighter card's row has its number at the left and his Acknowledge at the right: the same words take a line more there.
    if (n === 0) { const drawn = LIGHT_RUN ? 3 : 2; expect.soft(lines, 'every line').toMatchObject({ all: drawn, whole: drawn }); await expect.soft(all).toHaveCount(0) }
    else {
      expect.soft(lines.all).toBeGreaterThan(2)
      await expect(all, 'the rest is a press away').toBeInViewport({ ratio: 0.99 })
      await all.click()
      await expect.poll(() => said.evaluate((el) => el.scrollHeight - el.clientHeight), 'and then whole').toBeLessThanOrEqual(1)
    }
  }
})

/** How many px of the rows held at the end of the card that is one scroller change when the words under them are not drawn: none, or they show through. */
async function through(page: Page, card: Locator): Promise<number> {
  const row = card.locator('.org-thread-box-choices').first()
  if (LIGHT_RUN && !await card.evaluate((c) => c.closest('.session-top')!.hasAttribute('data-one'))) return 0
  expect(await row.evaluate((r) => getComputedStyle(r).position), 'its answer row is held').toBe('sticky')
  const box = (await row.boundingBox())!, clip = { x: box.x, y: box.y, width: box.width, height: box.height }
  // Never the ring of the key he pressed, or a caret: they come and go by themselves.
  await page.mouse.move(2, 2)
  const shot = () => page.screenshot({ clip, animations: 'disabled', caret: 'hide' })
  const withThem = await shot()
  const off = await page.addStyleTag({ content: '.top-thread-list :is(.org-thread-decision-question, .org-thread-decision-words) { opacity: 0 !important; }' })
  const without = await shot()
  await off.evaluate((s) => (s as unknown as HTMLStyleElement).remove())
  return differ(page, withThem, without)
}

/** The question of a task's own report is a card greyed whole by his Acknowledge, its answer row hidden till Undo goes; the others grey their box. A card of its own each. */
const ANSWERED_SMALL = [['Acknowledge', 'a choice in a report'], ['Acknowledge', 'a tick list in a report'], ['Acknowledge', LONG_ASK], ['a pick', 'th-00000000d008']] as const
for (const [how, mine] of ANSWERED_SMALL) test(`small: answered by ${how} the words of ${mine} lie under its options and keys, never through them, while Undo stands and after`, async ({ page, request }) => {
  const report = !mine.startsWith('th-')
  const his = report ? await bulbs(request, (await discoverBrowserFixture(TEST_PORT)).fixtureRoot, `Bulbs of ${mine} ${STAMP}`, { on: true, single: mine === 'a choice in a report' }) : lead
  // With Clear all on the card he answered stays on show.
  const { panel, top } = await openTop(page, 'small', true, ['threads_ack_clear', ...(report ? ['ask_threads', 'action_needed_everywhere'] : [])], his)
  const card = report ? top.getByTestId('org-thread').first() : top.locator(`[data-testid="org-thread"][data-thread-id="${mine}"]`)
  if (report) await settled(panel)
  else await pageTo(page, panel, top, mine)
  // The lighter card's rows are lower there: the one of two options has its room with no scroll, and nothing to lie over.
  if (!LIGHT_RUN) await expect(panel.getByTestId('session-top'), 'the card scrolls as one').toHaveAttribute('data-one', '')
  const tall = (await look(panel)).height
  expect(await through(page, card), 'before he answers').toBe(0)
  if (how === 'Acknowledge') await card.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).first().click()
  else await card.getByTestId('org-answer-option').first().click()
  // On the lighter card his pick is the row with the check.
  await expect((how !== 'Acknowledge' && LIGHT_RUN ? card.locator('.light-option.is-picked') : card.getByText(how === 'Acknowledge' ? 'Acknowledged' : /^Chose /)).filter({ visible: true }).first()).toBeVisible()
  const undo = card.getByRole('button', { name: 'Undo', exact: true })
  if (how === 'Acknowledge') await expect(undo).toBeVisible()
  await settled(panel)
  if (SHOTS) await panel.screenshot({ path: `${SHOTS}/small-answered-${mine.replaceAll(' ', '-')}.png` })
  expect(await through(page, card), 'just answered').toBe(0)
  if (how === 'Acknowledge') { await expect(undo).toHaveCount(0, { timeout: 30_000 }); expect(await through(page, card), 'his Undo gone').toBe(0) }
  expect(Math.abs((await look(panel)).height - tall)).toBeLessThanOrEqual(1)
})
