/**
 * Each question of the user's on a thread is one white card, a Request with its Responses (experiment
 * threads_request_response: web/src/components/org/RequestCard.tsx, request-runs.ts), on a node's
 * Threads-only view at 1280 and 390 px, the switches at their production defaults plus this one.
 * Real server, real browser clicks, invented greenhouse threads:
 *
 *  0. Every word written to the user stands under its own Request, whatever it was marked.
 *  0. One column at every width: the Request and its plain line, the user's words, each Response, a time under each.
 *  1. A question asked twice is one card with both times it was asked, each with its own Response; one with no answer
 *     says so; the card's key counts the cards.
 *  2. One Acknowledge reads a card, its Undo gives it back, and nothing moves.
 *  3. What the user is done with is one line in its place, never behind Load earlier: a press opens it where it stands, and
 *     Expand all opens every one. Two or more of them side by side are one line for all ("Acknowledged", "Requests 1 to 2" at its end), each a line
 *     of its own under it once that is opened. It folds when the user comes back from elsewhere in Walnut, never at the press.
 *  4. One answer filed under two questions is said once and read once.
 *  6. The switch off: one box per message, as before.
 *  7. No Request says WIP (the thread's head does); it says Acknowledged when the user acted on the newest words under it, or on a full answer elsewhere on the
 *     thread that covers it; one covered by an unread answer stays in view till that answer is read.
 *  8. A decision the user made keeps its options as they were while it waited, each with its description and the recommended one marked,
 *     greyed, the chosen one named: at the press and after a reload, as tall as before. Asked as agents ask (the thread's PATCH, a letter).
 *  9. Sixty messages read by one press: the card's own field stays where it stands, and Clear all with its Undo changes no line.
 *
 * Stills of each step: test-results/request-response/<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { withCssColor } from './css-color'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { looksThrough } from './thread-light-helpers'
import { noLongerWaits, stillWaits } from './thread-look-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Greenhouse requests ${STAMP}`
const STILLS = process.env.REQUEST_STILLS ?? 'test-results/request-response'
const SWITCH = 'threads_request_response'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true, letters_as_threads: true }
const WIDTHS = [1280, 390] as const
type Width = (typeof WIDTHS)[number]
const TAG: Record<Width, string> = { 1280: 'a', 390: 'b' }
const HEATER = 1
const threadId = (w: Width, n: number) => `th-0000000e${TAG[w]}0${n.toString(16)}0`
const msg = (w: Width, card: number, n: number) => `tm-0000000e${TAG[w]}${card.toString(16)}0${n}`

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

/** The height of the card and of each block in it, by name, so a press that moves one says which. */
const blocksOf = (card: Locator) => card.evaluate((el) => [el, ...el.querySelectorAll(':scope > *, .org-thread-boxes > *, [data-request] > *, .org-request-asked > *, .org-request-foot')].map((x) => `${x.classList[0] ?? x.tagName} ${Math.round(x.getBoundingClientRect().height)}`))

/** One message of his and the answer to it, stored as the store writes it, its Request titled (`asks`); `only`: the answer kept as a reply alone. */
function asked(id: string, req: number, minAgo: number, text: string, answer: string | null, more: Record<string, unknown> = {}, { read = false, only = false } = {}) {
  const when = at(minAgo - 4)
  const acted = read ? { acted: { how: 'ack', at: at(minAgo - 5) } } : {}
  return {
    id, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true, ...(more.sameAs ? {} : { asks: `Matter ${req}` }), ...(read ? { readAt: at(minAgo - 5) } : {}),
    ...(answer ? { ...(only ? {} : { answer: { text: answer, at: when, part: true } }), replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: when, filedAt: when, kind: 'answer', text: answer, from: only ? 'summary' : 'answer', placed: true, ...acted }] } : {}), ...more,
  }
}
const heater = (w: Width) => ({
  id: threadId(w, HEATER), title: `The greenhouse heater stops at night ${STAMP}`, titled: true, state: 'working', createdAt: at(90), updatedAt: at(5),
  latest: 'Cause found, the pump now starts ten minutes later',
  messages: [
    asked(msg(w, 1, 1), 1, 80, 'that heater went off again in the middle of the night, what is going on', 'At 2 AM the pump and the heater start together, draw more than the switch allows, and it cuts out.', { asks: 'Why does the heater stop at night?' }, { read: true }),
    asked(msg(w, 1, 2), 2, 70, 'so can the pump come on a bit later then, not together with it', 'Yes. The pump now starts at 2:10, so the two never start together.', { asks: 'Can the pump start later?', followsTo: msg(w, 1, 1) }),
    asked(msg(w, 1, 3), 3, 58, 'it was off for so long last night, did the flowers freeze', 'No. The coldest it got was 9 degrees, and these are hurt only below 5.', { asks: 'Did the flowers freeze?' }),
    asked(msg(w, 1, 4), 4, 25, 'wait I did not get that, so why does it stop', 'One switch carries 3000 watts. The heater takes 2000 and the pump 1500 as it starts: 3500 together, so it cuts out.', { asks: 'Why does the heater stop?', sameAs: msg(w, 1, 1) }),
    asked(msg(w, 1, 5), 5, 10, 'should we just swap in a bigger switch', null, { asks: 'Should we fit a bigger switch?' }),
  ],
})
/** Acknowledged messages whose answers the thread keeps only as replies, and one still to read: each must show its Response on the card. */
const OLD = 2
const seedlings = (w: Width) => ({
  id: threadId(w, OLD), title: `Moving the seedlings ${STAMP}`, titled: true, state: 'answered', createdAt: at(6000), updatedAt: at(20), latest: 'They go out on Saturday',
  messages: [
    asked(msg(w, 2, 1), 1, 6000, `Moving the seedlings ${STAMP}`, 'On Saturday morning, after the last cold night.', { asks: `Moving the seedlings ${STAMP} this week` }, { read: true, only: true }),
    // Answered again an hour later: the thread keeps that one beside the first, under the same message.
    ((m) => ({ ...m, replies: [...m.replies!, { ...m.replies![0]!, name: 'A2', id: `${m.replies![0]!.id}b`, at: at(90), filedAt: at(90), text: 'Warm enough already: they go out with the rest.', from: 'summary' }] }))(asked(msg(w, 2, 2), 2, 150, 'and the peppers', 'A week later, they want warmer soil.', {}, { read: true })),
    asked(msg(w, 2, 3), 3, 40, 'who carries the trays', 'Two of us, twelve trays each.', {}),
  ],
})

/** Two of his messages with another between them, answered once (the thread files the answer under both), and one joined to the first by mistake. */
const ONCE = 3
const BOTH = 'Water both beds at dusk, ten minutes each.'
const watering = () => {
  const m = (n: number) => msg(1280, ONCE, n)
  const one = (x: Record<string, unknown>) => ({ ...x, answer: { text: BOTH, at: at(30), part: true }, replies: [] })
  return {
    id: threadId(1280, ONCE), title: `Watering the beds ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(20), latest: 'Both beds at dusk',
    messages: [
      one(asked(m(1), 1, 80, 'when do I water the north bed', BOTH, { asks: 'When is the north bed watered?' })),
      asked(m(2), 2, 70, 'is the hose long enough', 'Yes, by two metres.', { asks: 'Is the hose long enough?' }),
      one(asked(m(3), 3, 60, 'and the south bed', BOTH, { asks: 'When is the south bed watered?' })),
      asked(m(4), 4, 50, 'does the hose leak', 'No, it was checked today.', { asks: 'Does the hose leak?', sameAs: m(2) }),
    ],
  }
}

/** A decision he made: the thread keeps what it asked beside the words that explained it, and his choice after them. */
const CHOSE = 8
const chosen = () => {
  const m = (n: number) => msg(1280, CHOSE, n)
  const q = asked(m(1), 1, 80, 'the shed roof leaks again', 'A patch lasts one winter and costs 40 euros. A new sheet lasts ten years and costs 300.', { asks: 'What do we do about the leaking roof?' }, { read: true })
  return {
    id: threadId(1280, CHOSE), title: `The shed roof ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(20), latest: 'The new sheet is ordered',
    messages: [
      { ...q, answer: undefined, replies: [{ ...q.replies![0]!, kind: 'ask', from: 'ask', ask: 'Patch the roof or replace the sheet?', options: ['Replace the sheet', 'Patch it'], askId: 'ask-roof', acted: { how: 'choice', at: at(70) } }] },
      { id: m(2), at: at(70), text: 'Replace the sheet', via: 'chat', readsNothing: true, answers: { ask_id: 'ask-roof' }, reactsTo: { req: 1 } },
      asked(m(3), 2, 30, 'when does it come', 'On Friday morning.', { asks: 'When does the new sheet come?' }),
    ],
  }
}

/** A follow-up at the end of a long thread whose first question he has read. */
const LAMPS = 4
const lamps = (w: Width) => ({
  id: threadId(w, LAMPS), title: `The grow lamps ${STAMP}`, titled: true, state: 'answered', createdAt: at(900), updatedAt: at(3), latest: 'On at six, off at ten',
  messages: [
    asked(msg(w, LAMPS, 1), 1, 800, 'which lamps do we need', 'Two of 60 watts, one over each bench.', { asks: 'Which lamps do we need?' }, { read: true }),
    ...[2, 3, 4, 5].map((n) => asked(msg(w, LAMPS, n), n, 100 - n * 10, `what about bench ${n}`, Array.from({ length: 6 }, (_, i) => `Bench ${n}, point ${i + 1}: the lamp hangs 40 cm over the leaves and is moved up as they grow.`).join('\n\n'), { asks: `What does bench ${n} need?` })),
    asked(msg(w, LAMPS, 6), 6, 8, 'and when are those two on', 'From six in the morning to ten at night.', { asks: 'When are the lamps on?', followsTo: msg(w, LAMPS, 1) }),
  ],
})

/** Messages of his with no answer of their own: 1 he heard ("on it", acknowledged), 2 the answer to 3 covers, 4 the one to 5, not read yet; 6 nobody answered. */
const HEARD = 7
const barrel = (w: Width) => {
  const m = (n: number) => msg(w, HEARD, n)
  const onIt = (x: ReturnType<typeof asked>, minAgo: number, acted?: number) => ({
    ...x, answer: { text: 'On it.', at: at(minAgo), interim: true, part: true },
    replies: [{ name: 'A1', id: x.id.replace('tm-', 'rp-'), at: at(minAgo), filedAt: at(minAgo), kind: 'update', told: true, text: 'On it.', from: 'answer', placed: true, acted: acted ? { how: 'ack', at: at(acted) } : { how: 'told', at: at(minAgo) } }],
  })
  return {
    id: threadId(w, HEARD), title: `The rain barrel ${STAMP}`, titled: true, state: 'pending', createdAt: at(300), updatedAt: at(8), latest: 'The barrel is up, the lid is on order',
    messages: [
      onIt(asked(m(1), 1, 200, 'set the barrel on bricks', null, { asks: 'Set the barrel on bricks' }), 199, 190),
      asked(m(2), 2, 180, 'and turn the tap to the path', null, { asks: 'Turn the tap to the path' }),
      asked(m(3), 3, 170, 'is all of that done', 'The barrel stands on bricks and its tap faces the path.', { asks: 'Is all of that done?' }, { read: true }),
      onIt(asked(m(4), 4, 60, 'it needs a lid', null, { asks: 'It needs a lid' }), 59),
      asked(m(5), 5, 50, 'what about the leaves in it', 'A lid with a net keeps them out; it comes on Friday.', { asks: 'What about the leaves?' }),
      asked(m(6), 6, 8, 'can it feed the drip hose', null, { asks: 'Can it feed the drip hose?' }),
    ],
  }
}

/**
 * Two questions in a row, each answered while the node was still at work (so marked "on it"), news in between, and one
 * last answer the store filed under both; the first of the two was read, with its message, before the news came in.
 */
const PUMP = 6
/** Where each card's cases are played: one lead holds both, and each asks a question of its own. */
const PLACE: Record<Width, string> = { 1280: 'long', 390: 'small' }
/** A decision that waits on him; `news`: with something he has not read over it. Each asks its own question, but the twins (2 and 3): they ask one decision, under one id. */
const VENT = 9
const vent = (w: Width, news: boolean, twin?: 2 | 3) => {
  const n = twin ?? (news ? 0 : 1), of = `the ${PLACE[w]} ${twin ? 'cellar' : news ? 'porch' : 'roof'}`
  const decision = `ask-vent-${w}-${twin ? 2 : n}`
  const id = threadId(w, VENT).replace(/0$/, `${n}`), m = msg(w, VENT, n + 1), when = at(10), ask = `Order the vent for ${of} now, or on Monday?`
  const words = 'Please decide: the shop has one today for 90 euros, or a better one on Monday.', labels = ['Order it now', 'Wait until Monday']
  const said = (name: string, minAgo: number, more: object) => ({ name, id: `rp-0000000e${TAG[w]}9${'abcd'[n]}${name.slice(1)}`, at: at(minAgo), filedAt: at(minAgo), placed: true, ...more })
  return {
    id, title: `The vent for ${of} ${twin ? `asked ${twin === 2 ? 'first' : 'again'} ` : ''}${STAMP}`, titled: true, state: 'needs', createdAt: at(90), updatedAt: when, latest: 'Which vent, and when',
    ask, askId: decision, needsAt: when, reply: words, replyAt: when, replyIs: 'reply', options: labels.map((label, i) => ({ id: `o${i + 1}`, label, ...(i ? {} : { recommended: true }) })),
    messages: [{ ...asked(m, 1, 60, `${of} needs a vent that opens by itself`, null, { asks: `Which vent for ${of}?` }), replies: [
      ...(news ? [said('A1', 40, { kind: 'update', from: 'summary', text: 'The first order is written.' })] : []),
      said(news ? 'A2' : 'A1', 10, { kind: 'ask', from: 'ask', text: words, ask, options: labels, askId: decision }),
    ] }],
  }
}
/** Two Requests he is done with over one with eleven messages in it, five of them read, and long words enough that no list shows it whole. */
const LOG = 11
const log = (w: Width) => {
  const m = (n: number) => msg(w, LOG, n)
  const done = (n: number, minAgo: number, text: string, asks: string, answer: string) => asked(m(n), n, minAgo, text, answer, { asks }, { read: true })
  const said: Array<[number, string, 'ack' | 'told' | null]> = [
    [290, 'The heater and the pump start together at 2 AM.', 'ack'], [270, 'The pump now starts ten minutes later.', null], [250, 'The timer is set for tonight.', 'ack'],
    [230, `The first night went well.\n\n${Array.from({ length: 24 }, (_, i) => `- ${i}:00, ${12 + (i % 5)} degrees`).join('\n')}`, null], [210, 'Looking at the log now.', 'told'],
    [190, 'The log says the pump ran for 40 minutes and not 20.', null], [170, 'A filter was full. It is clean now.', null], [150, 'The filter is on the monthly list now.', 'ack'],
    [90, 'A bigger switch is ordered as you said.', 'ack'], [60, 'It comes on Tuesday.', null], [30, 'The shop has one today, so it goes in this afternoon.', null],
  ]
  const replies = said.map(([minAgo, text, how], i) => ({ name: `E${i + 1}`, id: `rp-0000000e${TAG[w]}8e${i.toString(16)}`, at: at(minAgo), filedAt: at(minAgo), kind: i === said.length - 1 ? 'answer' : 'update', text, from: i === said.length - 1 ? 'answer' : 'summary', placed: true, ...(how === 'told' ? { told: true } : {}), ...(how ? { acted: { how, at: at(20) } } : {}) }))
  return {
    id: threadId(w, LOG), title: `The heater log ${STAMP}`, titled: true, state: 'answered', createdAt: at(500), updatedAt: at(5), latest: 'The switch goes in this afternoon',
    messages: [
      done(1, 490, 'set the barrel on bricks', 'Set the barrel on bricks', 'It stands on four of them.'), done(2, 450, 'did the seedlings get moved', 'Are the seedlings on the bench?', 'They are, since Saturday.'),
      // Each reply under his sentence it came after, as the store files it: one placed under the first answers nothing of the second.
      { ...asked(m(3), 3, 300, 'that heater went off again, what is going on', null, { asks: 'Why does the heater stop at night?' }), replies: replies.slice(0, 8) },
      { ...asked(m(4), 3, 120, 'yes, order the bigger switch', null), answer: { at: at(30), text: said[10]![1], part: true }, replies: replies.slice(8) },
    ],
  }
}
const pump = (w: Width) => {
  const m = (n: number) => msg(w, PUMP, n)
  const reply = (name: string, minAgo: number, kind: string, from: string, text: string, more: object = {}) => ({ name, id: `rp-0000000e${TAG[w]}6${name.toLowerCase().charCodeAt(0)}${name.slice(1)}`, at: at(minAgo), filedAt: at(minAgo), kind, text, from, placed: true, ...more })
  const last = { at: at(20), text: 'The new pump runs, and the old one stays as a spare. Both switch over by themselves.', part: true }
  return {
    id: threadId(w, PUMP), title: `The pump that switches over ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), latest: 'The new pump runs',
    messages: [
      { ...asked(m(1), 1, 60, 'does it switch over by itself', null, { asks: 'Does the spare pump start by itself?' }), answer: last, replies: [reply('A1', 55, 'working', 'answer', 'It does: the float falls, and the spare starts within a minute.', { said: true })] },
      { ...asked(m(2), 2, 50, 'and who tells me when it did', null, { asks: 'Who tells him it switched?' }), answer: last, replies: [
        reply('B1', 45, 'working', 'answer', 'The controller sends one mail when the spare starts.', { said: true }),
        reply('B2', 40, 'update', 'summary', 'The float is wired.'), reply('B3', 35, 'update', 'summary', 'The mail is tested.'),
        reply('B4', 20, 'answer', 'answer', last.text, { for: [1], replaces: 'A1' })] },
    ],
  }
}

/** Four messages of his that ask one thing, and one answer longer than the list under the last of them. */
const LABELS = 10
const labels = (w: Width) => {
  const m = (n: number) => msg(w, LABELS, n)
  const long = Array.from({ length: 30 }, (_, i) => `Row ${i + 1}: the label says the bed, the seed and the day it was sown, in capital letters.`).join('\n\n')
  return {
    id: threadId(w, LABELS), title: `Codes on the labels ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(20), latest: 'All codes on one page',
    messages: [
      asked(m(1), 1, 80, 'which codes stand on the labels', null, { asks: 'Which codes stand on the labels?' }),
      asked(m(2), 2, 79, 'and what does K3 mean', null, { sameAs: m(1) }),
      asked(m(3), 3, 78, 'I mean capital letters, a fixed list', null, { sameAs: m(1) }),
      asked(m(4), 4, 77, 'can you put them all on one page', long, { sameAs: m(1) }),
    ],
  }
}

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
/** A step that finds nothing to act on says so soon, never at the end of the test's own time. */
test.use({ actionTimeout: 15_000 })

/** Two questions with answers to read, and one in the second Request that nobody answered. */
const BELL = 12
const bell = (w: Width) => ({
  id: threadId(w, BELL), title: `The old alarm ${STAMP}`, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(5), latest: 'One night still to watch',
  messages: [
    asked(msg(w, BELL, 1), 1, 200, 'did the flowers freeze', 'No, the coldest it got was 9 degrees.', { asks: 'Did the flowers freeze?' }),
    asked(msg(w, BELL, 2), 2, 60, 'can I turn the old alarm off now', 'Not yet, wait for one more night.', { asks: 'Can the old alarm go off?' }),
    asked(msg(w, BELL, 3), 2, 5, 'ok and who hears the bell', null, { asks: 'Can the old alarm go off?' }),
  ],
})
const STAKES = 13
const stakeAsk = (w: Width) => `How do we stake the ${PLACE[w]} pear tree?`
/** One with a description that wraps on a phone, the recommended one, and one with none. */
const STAKE_OPTIONS = [
  { id: 'two', label: 'Two stakes', detail: 'One on each side with a soft tie, so the trunk can still move a little and grows strong', recommended: true },
  { id: 'one', label: 'One stake', detail: 'Quicker, and it rubs the bark' },
  { id: 'none', label: 'Leave it' },
]
const stakes = (w: Width) => ({
  id: threadId(w, STAKES), title: `The pear tree leans ${STAMP}`, titled: true, state: 'working', createdAt: at(90), updatedAt: at(50), latest: 'Looking at the tree',
  messages: [asked(msg(w, STAKES, 1), 1, 60, 'the pear tree leans, can we do something', null, { asks: 'What do we do about the pear tree?' })],
})
/** Sixty messages he has not read, in three Requests or in one; the first starts with three he had read before he came. */
const PILES = { 'three requests': 14, 'one request': 15 } as const
const pile = (w: Width, PILE: number) => ({
  id: threadId(w, PILE), title: `The orchard round ${STAMP}`, titled: true, state: 'answered', createdAt: at(900), updatedAt: at(5), latest: 'Every tree is looked at',
  messages: (PILE === 14 ? [1, 2, 3] : [1]).map((n) => {
    const many = PILE === 14 ? 20 : 60, read = n === 1 ? 3 : 0, last = many + read - 1, when = (i: number) => at((PILE === 14 ? 800 - n * 200 : 600) - i * 5)
    const said = (i: number) => `Row ${n}, tree ${i + 1}: the bark is sound and the tie is loose enough.`
    return { ...asked(msg(w, PILE, n), n, 800 - n * 200 + 2, `walk row ${n} and tell me about each tree`, null, { asks: `How is row ${n} of the orchard?` }), answer: { at: when(last), text: said(last), part: true },
      replies: Array.from({ length: many + read }, (_, i) => ({ name: `P${i + 1}`, id: `rp-0000000e${TAG[w]}${PILE.toString(16)}${n}${i.toString(16).padStart(2, '0')}`, at: when(i), filedAt: when(i), kind: i === last ? 'answer' : 'update', text: said(i), from: i === last ? 'answer' : 'summary', placed: true, ...(i < read ? { acted: { how: 'ack', at: at(20) } } : {}) })) }
  }),
})
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Greenhouse ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  writeLeadThreads(walnutHome, lead.task, [...WIDTHS.flatMap((w) => [heater(w), seedlings(w), lamps(w), barrel(w), pump(w), log(w), vent(w, true), vent(w, false), vent(w, false, 2), vent(w, false, 3), labels(w), bell(w), stakes(w), ...Object.values(PILES).map((n) => pile(w, n))]), watering(), chosen()])
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  // Asked the way an agent asks: by its session, through the route its thread_update calls, and by a letter.
  const agent = { 'x-walnut-caller-sid': lead.sid }
  for (const w of WIDTHS) {
    const asks = await request.patch(`/api/v1/tasks/${lead.task}/threads/${threadId(w, STAKES)}`, { headers: agent, data: {
      state: 'needs', ask: stakeAsk(w), reply: 'The young pear leans to the east, and the wind picks up next week.', options: STAKE_OPTIONS, user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes',
    } })
    expect(asks.ok(), await asks.text()).toBe(true)
    const letter = await request.post('/api/v1/human-inbox', { headers: agent, data: {
      subject: `Net the cherries (${w}) ${STAMP}?`, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'The birds are back and the first cherries turn red.',
      actions: [{ id: 'net', label: 'Net the whole tree', description: 'Two hours of work, and no bird gets in', recommended: true }, { id: 'share', label: 'Share them', description: 'No work, and about half are left' }],
    } })
    expect(letter.status(), await letter.text()).toBe(201)
  }
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openCard(page: Page, width: number, id: string, on = true, more: readonly string[] = []): Promise<Locator> {
  await page.setViewportSize({ width, height: 1000 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, on ? [...PAGE_ON, SWITCH, ...more] : PAGE_ON, on ? [] : [SWITCH])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
    // Its cards draw after the press: looked for first, or the next group is pressed too.
    await card.first().waitFor({ timeout: 2_000 }).catch(() => undefined)
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
/** The one line of the handled Requests that stand side by side. */
const runLine = (card: Locator) => card.locator('.org-thread-boxes > [data-testid="org-request-fold"]')
/** He opens each such line: its Requests stand after it, each the line it is. */
async function openRuns(card: Locator): Promise<void> {
  const shut = card.locator('.org-thread-boxes > [data-testid="org-request-fold"]:not([data-open])').getByTestId('org-request-read')
  for (let i = 0; i < 6 && await shut.count(); i++) await shut.first().click()
  await expect(shut).toHaveCount(0)
}
/** What he is done with is folded when he comes back: opened as he opens it, a line of several first, until `shown` shows. */
async function openTo(card: Locator, shown: Locator): Promise<void> {
  for (let i = 0; i < 6 && !(await shown.isVisible()); i++) {
    const shut = card.locator('[data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-thread-box-line"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
}
const cardN = (card: Locator, n: number) => card.locator(`[data-request][data-n="${n}"]`)
async function still(page: Page, card: Locator, name: string, width: number): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  // From its first line: scrolled, the pinned head covers the line under it.
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const b = (await card.boundingBox())!
  const view = page.viewportSize()!
  const x = Math.max(0, b.x - 8), y = Math.max(0, b.y - 8)
  await page.screenshot({ path: `${STILLS}/${name}-${width}.png`, clip: { x, y, width: Math.min(1280, view.width - x, b.width + 16), height: Math.max(1, Math.min(view.height, b.y + b.height + 8) - y) }, animations: 'disabled' })
}
/** Every part of a card's requests that runs past its edge or lies on another, read from the card's start: further down a Request's pinned name stands over its words. */
const faults = (card: Locator) => card.evaluate((el) => {
  const out: string[] = []
  let list = el.parentElement!
  while (list.parentElement && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
  const was = list.scrollTop
  el.scrollIntoView({ block: 'start' })
  for (const box of Array.from(el.querySelectorAll('[data-request]'))) {
    const b = box.getBoundingClientRect()
    const parts = Array.from(box.querySelectorAll('.org-request-head, .org-request-meta, .org-thread-bubble, .org-request-words'))
    const said = (x: Element) => (x.textContent ?? '').slice(0, 30)
    for (const p of parts) { const r = p.getBoundingClientRect(); if (r.left < b.left || r.right > b.right) out.push(`"${said(p)}" is outside its card`) }
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      const p = parts[i]!.getBoundingClientRect(), q = parts[j]!.getBoundingClientRect()
      if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) out.push(`"${said(parts[i]!)}" lies on "${said(parts[j]!)}"`)
    }
  }
  list.scrollTop = was
  return out
})

/** Until the element has stood at one place for 30 drawn frames in a row: counted in frames, so a slow page takes longer and is judged the same. */
const atRest = (l: Locator) => l.evaluate((el) => new Promise<void>((done) => {
  let was = NaN, same = 0
  const look = () => {
    const top = el.getBoundingClientRect().top
    same = top === was ? same + 1 : 0
    was = top
    if (same >= 30) done(); else requestAnimationFrame(look)
  }
  look()
}))

for (const w of WIDTHS) {
  test(`each question is one card with its responses (${w})`, async ({ page }) => {
    const card = await openCard(page, w, threadId(w, HEATER))
    await expect(card.locator('[data-request]')).toHaveCount(4)
    const first = cardN(card, 1)
    // The one nobody answered yet stands whole: the last he said stays in sight till it is answered.
    await expect(cardN(card, 4)).not.toHaveAttribute('data-folded', '')
    await stillWaits(cardN(card, 4))
    await expect(first.getByTestId('org-request-asks')).toHaveText('Why does the heater stop at night?')
    // The first time he asked and the answer he read are one line, which he opens; the second and the one he has not read stand whole.
    const said = first.locator('.org-request-said'), answers = first.getByTestId('org-request-response')
    await expect(said).toHaveCount(1)
    await expect(answers).toHaveText([/One switch carries 3000 watts/])
    await first.getByTestId('org-request-read').click()
    await expect(said).toHaveCount(2)
    await expect(answers).toHaveText([/the pump and the heater start together/, /One switch carries/])
    await expect(first.getByTestId('org-thread-entry-ack')).toHaveCount(1)
    await stillWaits(cardN(card, 4))
    await expect(cardN(card, 4)).not.toHaveAttribute('data-grey', '')
    await looksThrough(card)
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 3 requests')
    // Each Request that stands open has its own field, and the card none under the last one's.
    await expect(cardN(card, 4).getByTestId('org-thread-box-reply').getByRole('textbox')).toBeVisible()
    await expect(card.locator('.is-card-field')).toHaveCount(0)
    expect(await faults(card)).toEqual([])
    // As in a chat, at every width: each Response has the whole width of the card, his words end at its right edge with room at the left, and their time is in their bubble.
    const edges = (of: string) => card.locator(`[data-request] ${of}`).evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(), b = el.closest('[data-request]')!.getBoundingClientRect(); return { left: Math.round(r.left - b.left), right: Math.round(b.right - r.right) } }))
    const words = await edges('.org-request-words'), his = await edges('.org-request-said .session-msg-user')
    expect([...new Set(words.map((e) => `${e.left},${e.right}`))]).toHaveLength(1)
    expect([...new Set(his.map((e) => e.right))]).toEqual([words[0]!.right])
    for (const e of his) expect(e.left).toBeGreaterThan(words[0]!.left + 30)
    await expect(card.locator('.org-request-said .session-msg-user > .org-request-when')).toHaveCount(his.length)
    await still(page, card, '1-card', w)

    // A press inside the list may scroll it first: where the cards stand is read from the first one's top.
    // One press reads the card; its Undo gives it back; nothing moves.
    const top = async () => (await cardN(card, 2).evaluate((el) => el.getBoundingClientRect().top)) - (await first.evaluate((el) => el.getBoundingClientRect().top))
    const before = await top()
    // The next thread's card stands under this one: it moves by what this one grows or shrinks.
    const tall = () => blocksOf(card)
    const whole = await tall()
    await first.getByTestId('org-thread-entry-ack').click()
    await expect(first).toHaveAttribute('data-ack-stay-box', '')
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 2 requests')
    expect(Math.abs((await top()) - before)).toBeLessThan(1)
    expect(await tall(), 'the next thread as he presses').toEqual(whole)
    await still(page, card, '2-acknowledged', w)
    await first.getByRole('button', { name: /undo/i }).click()
    await expect(card.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 3 requests')
    await atRest(cardN(card, 2))
    expect(Math.abs((await top()) - before), 'the next card stays where it was as his Undo gives this one back').toBeLessThan(1)
    expect(await tall(), 'the next thread as his Undo gives it back').toEqual(whole)
    await still(page, card, '2b-undone', w)
    await card.getByTestId('org-thread-ack-all').click()
    await expect(cardN(card, 3).getByTestId('org-thread-entry-ack')).toBeHidden()
    // The one still waiting for its Response is not greyed with them: it is white and says so.
    await expect(cardN(card, 4)).toHaveAttribute('data-waits', '')
    await stillWaits(cardN(card, 4))
    const ground = (n: number) => cardN(card, n).evaluate(withCssColor((toRgba) => (el: Element) => { let b: Element | null = el; while (b && toRgba(getComputedStyle(b).backgroundColor)[3] === 0) b = b.parentElement; return b ? toRgba(getComputedStyle(b).backgroundColor) : [] }))
    expect(await ground(4)).toEqual([255, 255, 255, 1])
    expect(await ground(3)).not.toEqual([255, 255, 255, 1])
    await still(page, card, '3-all-acknowledged', w)
  })

  test(`every word written to him stands under its own Request, two Requests on two cards (${w})`, async ({ page }) => {
    const card = await openCard(page, w, threadId(w, PUMP))
    await expect(card.locator('[data-request]')).toHaveCount(2)
    const words = (n: number) => cardN(card, n).locator('.org-request-words').allInnerTexts()
    // Words that only told how the work goes ask nothing: one line in their place, and a press shows them.
    await cardN(card, 1).getByTestId('org-thread-box-line').click()
    if (await cardN(card, 1).getByTestId('org-request-read').count()) await cardN(card, 1).getByTestId('org-request-read').click()
    // The last answer is for both, and stands with the second, and the first says nothing of it.
    expect((await words(1)).map((x) => x.trim())).toEqual(['It does: the float falls, and the spare starts within a minute.'])
    expect((await words(2)).map((x) => x.trim())).toEqual(['The float is wired.', 'The mail is tested.', 'The new pump runs, and the old one stays as a spare. Both switch over by themselves.'])
    await cardN(card, 2).getByTestId('org-request-read').click()
    await expect(cardN(card, 2)).toContainText('The controller sends one mail when the spare starts.')
    expect(await faults(card)).toEqual([])
    await still(page, card, '7-every-word', w)
    // The key for the three he has not read is there once all three were on his screen.
    await looksThrough(card)
    const tall = () => blocksOf(card)
    const whole = await tall()
    await cardN(card, 2).getByTestId('org-thread-entry-ack').click()
    await expect(card.getByRole('button', { name: /undo/i }).first()).toBeVisible()
    await atRest(cardN(card, 2))
    expect(await tall(), 'his press moves nothing').toEqual(whole)
    await expect(cardN(card, 2)).toContainText('The float is wired.')
  })

  test(`what he is done with is one line in its place, and folds when he comes back (${w})`, async ({ page }) => {
    const card = await openCard(page, w, threadId(w, OLD))
    const view = page.locator('.main-page-session-column').getByTestId('threads-only-view')
    await expect(card.getByTestId('org-thread-history')).toHaveCount(0)
    // The two he is done with are one line for both, and a press opens it where it stands.
    await expect(runLine(card)).toHaveCount(1)
    await expect(runLine(card)).toHaveText('Acknowledged')
    await expect(card.locator('[data-request]')).toHaveCount(1)
    const lineTop = () => runLine(card).evaluate((el) => el.getBoundingClientRect().top)
    const lineAt = await lineTop()
    await openRuns(card)
    expect(Math.abs((await lineTop()) - lineAt), 'the line opens where it stands').toBeLessThan(1)
    await expect(card.locator('[data-request]')).toHaveCount(3)
    for (const n of [1, 2]) await expect(cardN(card, n)).toHaveAttribute('data-folded', '')
    await expect(cardN(card, 1)).toContainText(`Moving the seedlings ${STAMP}`)
    await still(page, card, '4-folded', w)
    const top = (n: number) => cardN(card, n).evaluate((el) => el.getBoundingClientRect().top)
    const at1 = await top(1)
    await cardN(card, 1).getByTestId('org-thread-box-line').click()
    await expect(cardN(card, 1)).toContainText('On Saturday morning')
    expect(Math.abs((await top(1)) - at1), 'it opens where it stands').toBeLessThan(1)
    await cardN(card, 1).getByTestId('org-thread-box-less').click()
    await expect(cardN(card, 1)).toHaveAttribute('data-folded', '')
    await card.getByTestId('org-request-all').click()
    await expect(card.getByTestId('org-request-all')).toHaveText('Collapse all')
    await expect(cardN(card, 2).getByTestId('org-request-response')).toHaveText([/they want warmer soil/, /Warm enough already/])
    expect(await faults(card)).toEqual([])
    await still(page, card, '4-expanded', w)
    await card.getByTestId('org-request-all').click()
    await expect(card.locator('[data-request]'), 'all in the one line again').toHaveCount(1)

    // His press greys and moves nothing; another app and back, the same.
    const tall = () => blocksOf(card)
    const whole = await tall()
    await cardN(card, 3).getByTestId('org-thread-entry-ack').click()
    const undo = card.getByRole('button', { name: /undo/i }).first()
    await expect(undo).toBeVisible()
    await atRest(undo)
    expect(await tall()).toEqual(whole)
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
    await atRest(undo)
    await expect(cardN(card, 3)).not.toHaveAttribute('data-folded', '')
    // Elsewhere in Walnut and back: nothing on the card asks him, so it is under Done, as after a reload; what he sees of the next card stands where it stood.
    const next = card.locator('xpath=following-sibling::li[@data-testid="org-thread"][1]')
    const beside = w > 700 ? await next.getAttribute('data-thread-id') : null
    const stands = view.locator(`[data-testid="org-thread"][data-thread-id="${beside}"]:not([data-copy])`)
    const top0 = beside ? (await stands.boundingBox())!.y : 0
    if (w > 700) {
      await page.getByRole('link', { name: 'Settings', exact: true }).first().click()
      // Home stays drawn, moved out of the window (utils/home-away.ts).
      await expect(page.locator('.main-page-wrapper-hidden')).toBeAttached()
      await page.getByRole('link', { name: 'Home', exact: true }).first().click()
      await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(0)
      await atRest(stands)
      expect(Math.abs((await stands.boundingBox())!.y - top0), 'the next card he looks at').toBeLessThan(2)
      // He opens Done, and the card in it.
      const done = view.locator('[data-testid="org-thread-group"][data-group="done"]')
      if (await done.getByTestId('org-thread-group-head').getAttribute('aria-expanded') === 'false') await done.getByTestId('org-thread-group-head').click()
      await expect(done.locator(`[data-testid="org-thread"][data-thread-id="${threadId(w, OLD)}"]`), 'under Done').toHaveCount(1)
      await card.getByTestId('org-thread-show').first().click()
    } else {
      await page.locator('.phone-topbar').getByRole('button', { name: 'Back' }).click()
      await expect(view).toBeHidden()
      // On a phone the page is drawn anew when he comes back to it.
      await openCard(page, w, threadId(w, OLD))
    }
    await expect(runLine(card), 'all he is done with, one line').toHaveText('Acknowledged')
    await expect(card.locator('[data-request]')).toHaveCount(0)
    await openRuns(card)
    await expect(cardN(card, 3)).toHaveAttribute('data-folded', '')
    await still(page, card, '4-came-back', w)
  })
}

test('one answer to two questions is said once and read once', async ({ page }) => {
  const card = await openCard(page, 1280, threadId(1280, ONCE))
  await expect(card.locator('[data-request]')).toHaveCount(3)
  // The first question's answer stands in the third: with nothing of its own to read, it is one line.
  await cardN(card, 1).getByTestId('org-thread-box-line').click()
  await expect(card.getByText(BOTH)).toHaveCount(1)
  // In the order he asked, though the first was answered last.
  expect(await card.locator('[data-request]').evaluateAll((els) => els.map((el) => el.getAttribute('data-n')))).toEqual(['1', '2', '3'])
  await expect(cardN(card, 1)).not.toContainText(/Answered with/)
  await expect(card).not.toContainText('No reply of its own')
  await expect(cardN(card, 1).getByTestId('org-thread-entry-ack')).toHaveCount(0)
  await looksThrough(card)
  await expect(card.getByTestId('org-thread-ack-all')).toHaveText('Acknowledge 2 requests')
  await still(page, card, '5-answered-once', 1280)

  await expect(cardN(card, 2).getByTestId('org-request-asked')).toHaveCount(2)

  // One press on Request 3 reads the answer for both.
  await cardN(card, 3).getByTestId('org-thread-entry-ack').click()
  await expect(cardN(card, 3)).toHaveAttribute('data-ack-stay-box', '')
  await expect(cardN(card, 1)).toHaveAttribute('data-grey', '')
  await expect(cardN(card, 1)).not.toContainText('Needs you')
  const anew = await openCard(page, 1280, threadId(1280, ONCE))
  await expect(anew.locator('[data-request]:not([data-folded])')).toHaveCount(1)
  await expect(cardN(anew, 2)).not.toHaveAttribute('data-folded', '')
})

test('a decision he made still says what it decided, over the words that explained it', async ({ page }) => {
  const card = await openCard(page, 1280, threadId(1280, CHOSE))
  await openRuns(card)
  await cardN(card, 1).getByTestId('org-thread-box-line').click()
  await expect(cardN(card, 1).getByTestId('org-thread-decided-question')).toHaveText('Patch the roof or replace the sheet?')
  await expect(cardN(card, 1)).toContainText('A patch lasts one winter')
  await cardN(card, 1).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await still(page, cardN(card, 1), '8-decided', 1280)
})

test('the switch off: one box per message, no Request', async ({ page }) => {
  const card = await openCard(page, 1280, threadId(1280, HEATER), false)
  await expect(card.locator('[data-request]')).toHaveCount(0)
  await expect(card).not.toContainText('Request 1')
})

for (const w of WIDTHS) {
  test(`a question he has handled says Acknowledged, one still owed says no word, never WIP (${w})`, async ({ page }) => {
    const word = (card: Locator, n: number) => cardN(card, n).locator('.org-conversation-status')
    const card = await openCard(page, w, threadId(w, HEARD))
    // The four he is done with are one line; each stands in its place under it.
    await expect(runLine(card)).toHaveText('Acknowledged')
    await openRuns(card)
    // Done with, one line; the one to read and the one still owed, whole.
    expect(await card.locator('[data-request]').evaluateAll((els) => els.map((el) => `${el.getAttribute('data-n')}${el.hasAttribute('data-folded') ? '' : ' whole'}`))).toEqual(['1', '2', '3', '4', '5 whole', '6 whole'])
    // Request 4 only heard how the work goes: nothing for him to read, so Acknowledged.
    for (const n of [1, 3, 4]) await expect(cardN(card, n).getByTestId('org-thread-box-line'), `Request ${n}`).toContainText(/Acknowledged$/)
    // Nothing was said to him in Request 2 and it waits for nothing: no word (2026-12-26: "Acknowledged" stood over nothing).
    await expect(cardN(card, 2).getByTestId('org-thread-box-line')).not.toContainText('Acknowledged')
    await expect(cardN(card, 2)).not.toContainText('No reply')
    await expect(word(card, 6)).toHaveCount(0)
    await stillWaits(cardN(card, 6))
    await expect(cardN(card, 5).getByTestId('org-request-state')).toHaveText('Needs you')
    await expect(cardN(card, 5).getByTestId('org-thread-entry-ack')).toBeVisible()
    await still(page, card, '8-handled', w)

    await cardN(card, 5).getByTestId('org-thread-entry-ack').click()
    await expect(cardN(card, 5)).toHaveAttribute('data-ack-stay-box', '')
    const anew = await openCard(page, w, threadId(w, HEARD))
    await openRuns(anew)
    await expect(anew.locator('[data-request]:not([data-folded])')).toHaveCount(1)
    await expect(cardN(anew, 6)).not.toHaveAttribute('data-folded', '')
    await expect(cardN(anew, 4).getByTestId('org-thread-box-line')).toContainText(/Acknowledged$/)
  })
}

for (const w of WIDTHS) {
  test(`Acknowledge comes only once the answer it acknowledges shows (${w})`, async ({ page }) => {
    const card = await openCard(page, w, threadId(w, LABELS))
    const box = card.locator('[data-request]')
    await expect(box).toHaveCount(1)
    // At every place of the list from his first message down: the key in sight means words of the answer in sight over it.
    const seen = await box.evaluate(async (el) => {
      const list = (() => { for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return n; throw new Error('no list') })()
      const frame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
      const view = list.getBoundingClientRect()
      list.scrollTop += el.getBoundingClientRect().top - (view.bottom - 60)
      const out: { key: boolean; answer: number }[] = []
      for (let i = 0; i < 160 && list.scrollTop < list.scrollHeight - list.clientHeight - 1; i++) {
        await frame()
        const key = el.querySelector('[data-testid="org-thread-entry-ack"]')!.getBoundingClientRect()
        const row = el.querySelector('.org-thread-entry-meta')!.getBoundingClientRect()
        const words = [...el.querySelectorAll('[data-testid="org-thread-reply"]')].pop()!.getBoundingClientRect()
        out.push({ key: key.bottom <= view.bottom && !!document.elementFromPoint(key.x + key.width / 2, key.y + key.height / 2)?.closest('[data-testid="org-thread-entry-ack"]'), answer: Math.round(Math.min(row.top, view.bottom) - words.top) })
        list.scrollTop += 24
      }
      return out
    })
    expect(seen.filter((x) => x.key && x.answer < 20), 'the key over his own words alone').toEqual([])
    const first = seen.findIndex((x) => x.key)
    expect(first, 'it comes with the words, at their end').toBeGreaterThan(0)
    await still(page, card, '9-key-with-answer', w)
  })
}

for (const w of WIDTHS) {
  test(`Reply on a message longer than the list opens its field in sight, never under the card's own (${w})`, async ({ page }) => {
    const card = await openCard(page, w, threadId(w, LABELS))
    const box = card.locator('[data-request]')
    await expect(box).toHaveCount(1)
    // The end of the message stands right on the card's pinned last rows: the field opens whole inside the list and behind
    // them, where the browser's own scroll into view leaves it (2026-12-25, a window 2504 wide).
    await box.evaluate((el) => {
      let list = el.parentElement!
      while (!/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement!
      const foot = parseFloat(getComputedStyle(el.closest('[data-testid="org-thread"]')!).getPropertyValue('--keys-foot')) || 0
      list.scrollTop += el.getBoundingClientRect().bottom - (list.getBoundingClientRect().bottom - foot)
    })
    await box.getByTestId('org-thread-box-reply').last().click()
    const field = box.locator('textarea')
    await expect(field).toBeFocused()
    await page.keyboard.type('Which bed is row 22?')
    await expect(field).toHaveValue('Which bed is row 22?')
    // What he types is what he sees: the top one at the field's first and last line, all of it in the list.
    const seen = () => field.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [r.top + 4, r.bottom - 4].map((y) => document.elementFromPoint(r.x + r.width / 2, y) === el)
    })
    await expect.poll(seen, { message: 'his field is over everything' }).toEqual([true, true])
    await still(page, card, '10-reply-in-sight', w)
  })
}

for (const w of WIDTHS) {
  test(`eleven messages of one Request: each is read by itself, and what he read stays read (${w})`, async ({ page }) => {
    test.setTimeout(420_000)
    const open = async () => { const card = await openCard(page, w, threadId(w, LOG)); return { card, box: cardN(card, 3), keys: cardN(card, 3).getByTestId('org-response-ack') } }
    const { card, box, keys } = await open()
    await openRuns(card)
    for (const n of [1, 2]) await expect(cardN(card, n)).toHaveAttribute('data-folded', '')
    await expect(keys).toHaveCount(6)
    // One line for all he is done with in it, wherever it stood between the messages he has not read.
    await expect(box.getByTestId('org-request-read')).toHaveText('Acknowledged')
    await looksThrough(card)
    await expect(box.getByTestId('org-thread-entry-ack')).toHaveText('Acknowledge all 6')
    await noLongerWaits(box)
    expect(await faults(card)).toEqual([])
    await still(page, card, '10-eleven', w)

    // "Needs you" in the card's head goes to the first message that does, from the end of the card.
    await box.getByTestId('org-request-response').last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const firstUnread = box.locator('[data-needs-him]').first()
    await expect(firstUnread).not.toBeInViewport()
    await card.getByTestId('org-thread-state').first().click()
    await expect(firstUnread).toBeInViewport({ ratio: 0.95 })
    await atRest(firstUnread)
    const under = await firstUnread.evaluate((el) => el.getBoundingClientRect().top - el.closest('[data-request]')!.querySelector('.org-request-title')!.getBoundingClientRect().bottom)
    expect(under, 'clear of the names pinned over it').toBeGreaterThan(-1)
    await expect(card.getByTestId('org-thread-boxes')).toBeVisible()

    // Reply under a card longer than the list: the field he opens is in sight and takes his words.
    await box.locator('.org-thread-box-end').getByTestId('org-thread-box-reply').click()
    const field = box.locator('textarea')
    await expect(field).toBeInViewport({ ratio: 0.95 })
    await page.keyboard.type('and the pump?')
    await expect(field).toHaveValue('and the pump?')
    expect(await field.evaluate((el) => { const r = el.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('textarea') }), 'nothing lies over it').toBe(true)
    await still(page, card, '10-reply', w)
    await field.fill('')
    await page.keyboard.press('Escape')

    // One press: that one alone, and nothing moves.
    const second = box.locator('[data-each]').filter({ hasText: 'The first night went well' })
    const places = () => box.locator('[data-testid="org-request-response"]').evaluateAll((els) => { const top = els[0]!.getBoundingClientRect().top; return els.map((el) => Math.round(el.getBoundingClientRect().top - top)) })
    const before = await places()
    await second.getByTestId('org-response-ack').click()
    await expect(second).toHaveAttribute('data-read', '')
    await expect(keys).toHaveCount(5)
    await expect(box.getByTestId('org-thread-entry-ack')).toHaveText('Acknowledge all 5')
    // A slip is taken back where he pressed, after the server has it too.
    await second.getByRole('button', { name: /undo/i }).click()
    await expect(keys).toHaveCount(6)
    expect(await places()).toEqual(before)
    await second.getByTestId('org-response-ack').click()
    await expect(keys).toHaveCount(5)
    await expect(second.getByRole('button', { name: /undo/i })).toBeVisible()
    // The others beside it can be pressed at once.
    for (const k of await keys.all()) await expect(k).toBeEnabled()
    expect(await places()).toEqual(before)
    await still(page, card, '10-one-read', w)

    let now = await open()
    await expect(now.keys).toHaveCount(5)
    await expect(now.box).not.toContainText('The first night went well')
    if (w > 700) {
      // The rest in one press, once each of them was on his screen: the key reads none he has not had there.
      await looksThrough(now.box)
      await expect(now.box.getByTestId('org-thread-entry-ack')).toHaveText('Acknowledge all 5')
      await now.box.getByTestId('org-thread-entry-ack').click()
      await expect(now.keys).toHaveCount(0)
    } else {
      // The rest one by one: the last of them has the Request's own key.
      for (let left = 5; left > 1; left--) { await now.keys.first().click(); await expect(now.box.locator('[data-needs-him]')).toHaveCount(left - 1) }
      await now.box.getByTestId('org-thread-entry-ack').click()
    }
    await expect(now.box.locator('[data-needs-him]')).toHaveCount(0)
    // He is done with it: his own press folds it, by its name.
    await expect(now.box.getByTestId('org-thread-box-less')).toBeVisible()
    // Pressed where its name is pinned, at the end of its words: the name stays there, and the list where he was.
    const name = now.box.locator('.org-request-title'), top = async () => Math.round((await name.boundingBox())!.y)
    await now.box.getByTestId('org-request-response').last().evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await atRest(name)
    const pinned = await top()
    await now.box.getByTestId('org-thread-box-less').click()
    await expect(now.box).toHaveAttribute('data-folded', '')
    await atRest(name)
    expect(Math.abs(await top() - pinned), `its name where he pressed it (${pinned})`).toBeLessThanOrEqual(2)
    now = await open()
    await openRuns(now.card)
    for (const n of [1, 2, 3]) await expect(cardN(now.card, n)).toHaveAttribute('data-folded', '')
    await expect(now.card.getByTestId('org-thread-state').first()).not.toHaveText('Needs you')
    await still(page, now.card, '10-all-read', w)
  })
}

for (const w of WIDTHS) {
  test(`a decision he made shows what he picked, and his pick reads the news over it (${w})`, async ({ page }) => {
    for (const news of [false, true]) {
      const id = vent(w, news).id
      let card = await openCard(page, w, id)
      await expect(card.getByTestId('org-thread-options').locator('button')).toHaveCount(2)
      const update = card.locator('[data-needs-him]').filter({ hasText: 'The first order is written.' })
      await expect(update.getByRole('button', { name: 'Acknowledge' })).toHaveCount(news ? 1 : 0)
      await still(page, card, `11-asks${news ? '-news' : ''}`, w)
      await card.getByTestId('org-thread-options').getByRole('button', { name: 'Wait until Monday' }).click()
      await expect(card.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
      await expect.poll(async () => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Array<{ id: string; state: string }> }).threads.find((x) => x.id === id)?.state).not.toBe('needs')
      card = await openCard(page, w, id)
      const made = card.getByTestId('org-thread-decided-options')
      await openTo(card, made)
      await expect(made).toHaveCount(1)
      await expect(made.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
      await still(page, card, `11-picked${news ? '-news' : ''}`, w)
      await expect(card.locator('[data-needs-him]')).toHaveCount(0)
      await expect(card.getByTestId('org-thread-state').first()).not.toHaveText('Needs you')
    }
  })
}

// 2026-12-27: his answer ends every card that asks the same decision, by its id (core/org/answered-there.ts). The other card keeps its
// question and what it offered, his pick marked, and says where he answered; back on the page it is one line, opened by a press.
for (const w of WIDTHS) {
  test(`a decision he answered on another card keeps its question and its options, his pick marked (${w})`, async ({ page }) => {
    const [here, there] = [vent(w, false, 2), vent(w, false, 3)]
    const card = await openCard(page, w, here.id)
    const other = page.locator(`[data-testid="threads-only-view"] [data-testid="org-thread"][data-thread-id="${there.id}"]:not([data-copy])`)
    await expect(other.getByTestId('org-thread-options').locator('button')).toHaveCount(2)
    // Both in his sight: what he is done with folds only while he does not see it (request-folds.tsx).
    await page.setViewportSize({ width: w, height: 1800 })
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await expect(other).toBeInViewport({ ratio: 0.9 })
    await card.getByTestId('org-thread-options').getByRole('button', { name: 'Wait until Monday' }).click()
    await expect(card.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
    await expect.poll(async () => (await threadsNow(page)).find((x) => x.id === there.id)?.state).not.toBe('needs')
    const same = async (options: Locator, name: string) => {
      await expect(other).toContainText(there.ask)
      await expect(options).toHaveCount(1)
      await expect(options.locator('button')).toHaveText(['Order it now', 'Wait until Monday'])
      await expect(options.locator('[data-chosen="true"]')).toHaveText('Wait until Monday')
      await still(page, other, name, w)
    }
    // Under his eyes it stays as it stood, greyed; drawn anew it is the kept answer.
    await same(other.getByTestId('org-thread-options'), '12-twin-live')
    const made = other.getByTestId('org-thread-decided-options')

    await openCard(page, w, there.id)
    // The line says no more than that he is through with it; his choice is said where the decision stands, once he opens it.
    await expect(other.getByTestId('org-thread-box-line')).toContainText(/Acknowledged$/)
    await still(page, other, '12-twin-line', w)
    await openTo(other, made)
    await same(made, '12-twin-open')
    await expect(other, 'where he answered').toContainText(`You answered this on "${here.title}"`)
  })
}

/** Each option row as drawn: its label, what stands beside it, whether it is marked, and its height. */
const optionRows = (options: Locator) => options.locator('[data-testid="org-answer-option"]').evaluateAll((els) => els.map((el) => {
  const said = (pseudo: string) => { const c = getComputedStyle(el, pseudo).content; return c === 'none' || c === 'normal' ? '' : c.replace(/^"|"$/g, '') }
  return { label: el.textContent, detail: said('::before'), mark: said('::after'), picked: el.hasAttribute('data-chosen'), off: el.hasAttribute('disabled'), height: Math.round(el.getBoundingClientRect().height * 10) / 10 }
}))
const threadsNow = async (page: Page) => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads`)).json()) as { threads: Array<{ id: string; title: string; state: string }> }).threads
for (const [w, screen] of [[1280, 1440], [390, 390]] as const) {
  for (const [of, name] of [['its thread', 'One stake'], ['a letter', 'Share them'], ['its recommended option', 'Two stakes']] as const) {
    test(`a decision he made keeps what each option said (${of}, ${screen})`, async ({ page }) => {
      const letter = of === 'a letter', again = of === 'its recommended option'
      const id = letter ? (await threadsNow(page)).find((t) => t.title.startsWith(`Net the cherries (${w})`))!.id : threadId(w, STAKES)
      if (again) {
        const asks = await page.request.patch(`/api/v1/tasks/${lead.task}/threads/${id}`, { headers: { 'x-walnut-caller-sid': lead.sid }, data: { state: 'needs', ask: `And how do we stake the ${PLACE[w]} plum tree?`, reply: 'The plum beside it leans too.', options: STAKE_OPTIONS, user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes' } })
        expect(asks.ok(), await asks.text()).toBe(true)
      }
      let card = await openCard(page, screen, id)
      const live = card.locator('[data-decision-box] .org-answer-options')
      await expect(live.getByTestId('org-answer-option').first()).toBeEnabled()
      const asked = await optionRows(live)
      expect(asked[0]!.mark).toBe('Recommended')
      expect(asked.map((r) => r.detail).filter(Boolean)).toHaveLength(2)
      await still(page, card, `13-${of.replace(/ /g, '-')}-1-live`, screen)
      await live.getByTestId('org-answer-option').filter({ hasText: name }).click({ timeout: 10_000 })
      await expect(live.locator('[data-chosen="true"]')).toHaveText(name)
      const pressed = await optionRows(live)
      expect(pressed.map(({ label, detail, mark, height }) => ({ label, detail, mark, height })), 'his pick is marked, and nothing in the rows moves at his press').toEqual(asked.map(({ label, detail, mark, height }) => ({ label, detail, mark: label !== name ? mark : mark ? `${mark}, your pick` : 'Your pick', height })))
      await still(page, card, `13-${of.replace(/ /g, '-')}-2-picked`, screen)
      await expect.poll(async () => (await threadsNow(page)).find((x) => x.id === id)?.state).not.toBe('needs')

      card = await openCard(page, screen, id)
      const made = card.getByTestId('org-thread-decided-options').last()
      await openTo(card, made)
      await expect(made).toBeVisible()
      const rows = await optionRows(made)
      await still(page, card, `13-${of.replace(/ /g, '-')}-3-reloaded`, screen)
      console.log(`option rows ${of} ${screen}: live ${asked.map((r) => r.height)} pressed ${pressed.map((r) => r.height)} reloaded ${rows.map((r) => r.height)}`)
      expect(rows.map((r) => [r.label, r.detail]), 'each option still says what it said').toEqual(asked.map((r) => [r.label, r.detail]))
      // Another option is still his while the agent has written nothing since; a letter's answer stands.
      expect(rows.every((r) => r.off)).toBe(letter)
      const others = (list: typeof rows) => list.filter((r) => r.label !== name).map((r) => r.height)
      expect(others(rows), 'as tall as while it waited').toEqual(others(asked))
      // The picked one says "Your pick" too: where a narrow row has no room for it, its description takes one more line.
      const more = rows.find((r) => r.picked)!.height - asked.find((r) => r.label === name)!.height
      expect(more).toBeGreaterThanOrEqual(0)
      expect(more).toBeLessThanOrEqual(screen === 390 ? 18 : 0)
      const marks = again ? ['Recommended, your pick', '', ''] : letter ? ['Recommended', 'Your pick'] : ['Recommended', 'Your pick', '']
      expect(rows.map((r) => r.mark)).toEqual(marks)
      expect(rows.filter((r) => r.picked).map((r) => r.label)).toEqual([name])
    })
  }
}

for (const w of WIDTHS) {
  test(`Acknowledge all reads only what has an answer: the question nobody answered stays, and the card is not Done (${w})`, async ({ page }) => {
    const card = await openCard(page, w, threadId(w, BELL))
    const last = cardN(card, 2), head = card.getByTestId('org-thread-state').first()
    await stillWaits(last)
    await card.getByTestId('org-thread-ack-all').click()
    await expect(card.locator('[data-needs-him]')).toHaveCount(0)
    await expect(head).toHaveText('WIP')
    // The rest is grey, the Request that still waits is white and says so, and its head claims nothing.
    await expect(cardN(card, 1)).not.toHaveAttribute('data-waits', '')
    await expect(last).toHaveAttribute('data-waits', '')
    await stillWaits(last)
    expect(await last.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)')
    await still(page, card, '12-ack-all-one-unanswered', w)
    const anew = await openCard(page, w, threadId(w, BELL))
    await expect(anew.getByTestId('org-thread-state').first()).toHaveText('WIP')
    await stillWaits(cardN(anew, 2))
    await still(page, anew, '12-after-reload', w)
  })
}

for (const w of WIDTHS) for (const [kind, n] of Object.entries(PILES)) {
  // 2026-12-26: at 1568 the field shrank to its microphone and arrow under the keys, and the card grew 102 px; after the Undo of Clear all the line of three stood open.
  test(`Acknowledge all on sixty messages of ${kind} leaves the card's field where it stood, and the Undo of Hide all leaves its line a line (${w === 1280 ? 1568 : w})`, async ({ page }) => {
    const card = await openCard(page, w === 1280 ? 1568 : w, threadId(w, n), true, ['threads_organize', 'threads_compact', 'threads_ack_clear'])
    const line = cardN(card, 1).getByTestId('org-request-read'), field = card.locator('[data-request] .reply-open').last()
    await expect(line).toHaveCount(1)
    await expect(line).toHaveAttribute('aria-expanded', 'false')
    const all = n === PILES['three requests'] ? card.getByTestId('org-thread-ack-all') : cardN(card, 1).getByTestId('org-thread-entry-ack')
    await looksThrough(card)
    await all.scrollIntoViewIfNeeded()
    await atRest(field)
    /** The field from the card's own corner, how tall the card is, and each part of it, so a part that grew is named. */
    const stands = async () => ({ parts: await blocksOf(card), ...await card.evaluate((el) => { const c = el.getBoundingClientRect(), f = [...el.querySelectorAll('[data-request] .reply-open')].at(-1)!.getBoundingClientRect(); return { left: Math.round(f.left - c.left), tall: Math.round(c.height) } }) })
    const before = await stands()
    const wrote = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(threadId(w, n)))
    await all.click()
    expect((await wrote).ok()).toBe(true)
    await expect(card).toHaveAttribute('data-ack-stay', '')
    const undo = card.getByRole('button', { name: 'Undo', exact: true }).first()
    await expect(undo).toBeVisible()
    await atRest(field)
    await page.screenshot({ path: `${STILLS}/pile-${n}-pressed-${w}.png` })
    expect(await stands(), 'nothing moves at his press').toEqual(before)
    // Whatever else stands in the place of the keys: the hidden words of a thread his press closed, and more keys.
    const more = await card.evaluateHandle((el) => {
      const row = el.querySelector('.thread-ack-stay-label.is-start')?.parentElement
      return ['span.org-thread-closed', 'button.btn', 'button.btn'].flatMap((k) => { const x = document.createElement(k.split('.')[0]!); x.className = k.split('.')[1]!; x.textContent = 'You acknowledged this and it is finished, with the orchard round of every row. '.repeat(3); row?.append(x); return row ? [x] : [] })
    })
    await atRest(field)
    expect(await stands(), 'nor for any words or keys beside it').toEqual(before)
    await more.evaluate((xs) => xs.forEach((x) => x.remove()))

    const list = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`), menu = page.getByTestId('thread-organize-menu')
    const organize = async (row: string) => { await list.getByTestId('thread-organize-key').click(); await menu.getByTestId(row).click(); await page.keyboard.press('Escape') }
    await organize('thread-organize-clear-all')
    await expect(card).toHaveCount(0)
    await organize('thread-organize-clear-undo')
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await expect(line, 'the line he had is a line again').toHaveAttribute('aria-expanded', 'false')
    await atRest(field)
    await still(page, card, `pile-${n}-undone`, w)
    expect(await stands(), 'the card is as tall as before Hide all').toEqual(before)
  })
}
