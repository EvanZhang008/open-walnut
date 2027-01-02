/**
 * Every thread card of a finished reply in the chat says where it stands, and every standing draws a
 * foot (experiment threads_chat_cards; web/src/components/sessions/chat-thread-card.tsx,
 * chat-thread-card-model.ts partStandingOf and PART_FOOTS). Every row is one from before a turn's end wrote
 * down which replies it filed: its entries (`wrote`) name each thread and the time the turn filed there, no
 * ids, so a card is the one reply its thread stored at that very time. One reply holds seven parts, a later one one more:
 *
 *  - Herb spiral (ack): the part became the thread's summary: its Acknowledge in the chat; a press
 *    greys it without moving the card; after a reload it is still greyed "Acknowledged" and the store
 *    the Threads list draws reads its box as read.
 *  - Seed tray (read): an answer he read already: greyed "Read", no key.
 *  - Rain barrel (updated, a later card of it below): a newer update replaced the part 20 seconds later
 *    (the older words kept as the earlier note behind Earlier) and the later reply's card of the same
 *    thread is drawn below; its words differ, so it stays whole (chat-card-fold.ts, 2026-12-23):
 *    "Updated · Latest reply", which goes to that later card.
 *  - Grape vine (updated, no later card of it in this chat): the same newer update, its card whole:
 *    "Updated · Latest reply", which opens the thread.
 *  - Pond (updated): no box holds the words, a newer summary does, and no later card of it is in this
 *    chat: "Updated · Latest reply" opens the thread in the Threads list.
 *  - Compost (kept): its box is on a card the node closed, nothing to press, no read of his: the
 *    head's state word alone.
 *  - Mulch (kept): its thread stored no reply at that time and nothing newer: the head's state word, white, never read.
 *  Each foot is the same after a reload. At a 337 px column nothing in a foot overlaps or leaves its card.
 *  Each quiet line's card is white with an Acknowledge of its own (since 2026-12-14 every white card
 *  has one): the card's seen mark (src/core/org/card-seen.ts). A last reply holds the raised
 *  bed's part on a thread at work, whose words a newer summary replaced ("Working", "Updated · Latest
 *  reply"); his Acknowledge on it and on the grape vine's old card greys each in place, nothing moves,
 *  the thread is unchanged, a reload keeps both grey, and Undo brings each back white; walked at a
 *  337 px and an 800 px chat column, every card's top and height and every foot's height checked.
 *  A fifth reply holds amendment 2's shape (the hedge's `ack` card he replied to from the card, the
 *  answer to his reply filed since) and two light cards (leaf heap: "No action needed"; potting shed,
 *  replied to: "Replied"): no foot is empty, before and after a reload.
 *
 * The chat's rows are mocked (mock-session-harness.ts) over a real lead task whose threads file is
 * written before its first read, so the threads and the Acknowledge are the server's. Cards are a
 * Threads mode of the + menu ("On, as cards"), picked once the chat is open; with the modes experiment
 * off, as here, the row offers On and "On, as cards" alone.
 */
import fs from 'node:fs'
import { choseOn, LIGHT_RUN, saysThrough, throughSaid, throughWord, wholeAgain } from './card-look-run'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { markTopAtPress, movedSincePress, pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view'
import { GONE_TITLE, HELD_WORDS, LATEST_WORDS, MOVED_WORDS, OPEN_WORDS, READ_WORD, UPDATED_WORDS } from '../../../web/src/components/sessions/chat-thread-card-model'
import { REPLY_WORDS } from '../../../web/src/components/sessions/chat-card-reply-model'
import { NOTHING_WORD } from '../../../web/src/components/sessions/chat-thread-card-grey'
import { REPLIED_WORD } from '../../../web/src/components/org/stay-words'
import { onShownPage } from './shown-page-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card foot ${STAMP}`
const SHOTS = process.env.CHAT_CARD_FOOT_SHOTS ?? 'test-results/chat-card-foot-shots'
const made: string[] = []
const lead = { task: '' }
let releaseServer: RestoreServerFlags | null = null
const T = { herb: 'th-00000000cf01', seed: 'th-00000000cf02', rain: 'th-00000000cf03', mulch: 'th-00000000cf04', pond: 'th-00000000cf05', compost: 'th-00000000cf06', bean: 'th-00000000cf07', fig: 'th-00000000cf08', bed: 'th-00000000cf09', hedge: 'th-00000000cf0a', leaf: 'th-00000000cf0b', shed: 'th-00000000cf0c', vine: 'th-00000000cf0d', quince: 'th-00000000cff1', pear: 'th-00000000cff3', moss: 'th-00000000cff2' }
const FLAGS = ['threads_chat_cards', 'reply_thread_line', 'threads_layers', 'threads_card_boxes', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_ack_stays']

const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const REPLY_AT = at(20)
/** The summary was filed a moment after the row, as a real turn ends. */
const FILED_AT = new Date(Date.parse(REPLY_AT) + 1_300).toISOString()
const NEWER_AT = new Date(Date.parse(REPLY_AT) + 20_000).toISOString()
const ASK = `CF_ASK how is the garden? ${STAMP}`
const HERB = 'CF_HERB The herb spiral is built: thyme at the top, mint in a pot at the foot so it cannot spread.'
const SEED = 'CF_SEED The seed tray sprouted: twelve of sixteen cells show leaves.'
const RAIN = 'CF_RAIN The rain barrel is half full after the night.'
const RAIN_NEWER = 'CF_RAIN2 The rain barrel overflowed; I fitted a diverter.'
const VINE = 'CF_VINE The grape vine is pruned back to two buds a spur.'
const VINE_NEWER = 'CF_VINE2 The grape vine is pruned and tied to the wires.'
const MULCH = 'CF_MULCH The mulch is spread on the north beds.'
const POND = 'CF_POND The pond pump hums again after a clean.'
const POND_NEWER = 'CF_POND2 The pond pump stopped; a leaf blocked the intake.'
const COMPOST = 'CF_COMPOST The compost heap is turned and covered for the winter.'
const END = (id: string, latest: string) => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`
const PARTS: Array<[string, string]> = [[T.herb, HERB], [T.seed, SEED], [T.rain, RAIN], [T.vine, VINE], [T.pond, POND], [T.compost, COMPOST], [T.mulch, MULCH]]
const LATER_PARTS: Array<[string, string]> = [[T.rain, RAIN_NEWER]]
// Threads the chat does not hold as its own any more: one merged into the herb spiral's (a record
// that names a task, as a merge across the tree leaves), one moved to another task with its work.
const BEAN = 'CF_BEAN The bean poles lean; I tied them to the fence.'
const FIG = 'CF_FIG The fig is wrapped in fleece for the frost.'
// A thread the other task opened as its own, never this chat's, and an id no task holds.
const QUINCE_TITLE = 'Quince grafts'
const QUINCE = 'CF_QUINCE The quince is pruned; two grafts took.'
const MOSS = 'CF_MOSS The moss on the path is brushed off.'
// Another task's thread that waits on his decision.
const PEAR = 'CF_PEAR The pear can go in either bed. Once you pick, I dig the hole there.'
const AWAY_PARTS: Array<[string, string]> = [[T.bean, BEAN], [T.fig, FIG], [T.quince, QUINCE], [T.moss, MOSS], [T.pear, PEAR]]
const AWAY_AT = new Date(Date.parse(NEWER_AT) + 20_000).toISOString()
// The raised bed's thread is at work: its part (longer than bare holding words, so a full card) under a
// working line, its words replaced by a newer summary since.
const BED = 'CF_BED Still building the raised bed: the cedar boards are cut and the corners are screwed, and the liner goes in once the glue has set overnight. The soil comes on Saturday.'
const BED_NEWER = 'CF_BED2 The raised bed is lined; the soil is booked for Saturday morning.'
const BED_PARTS: Array<[string, string]> = [[T.bed, BED]]
const BED_AT = new Date(Date.parse(AWAY_AT) + 20_000).toISOString()
// Amendment 2's shape (a foot QA found empty): the hedge's part is its summary, unread (`ack`), and he
// replied to it from the card; the answer to his reply is filed since. Two light cards (bare working
// words): the leaf heap's, nothing of his on it, and the potting shed's, which he replied to.
const HEDGE = 'CF_HEDGE The hedge is trimmed along the lane; the clippings are bagged by the gate for the green bin.'
const LEAF = 'CF_LEAF Still raking the leaves.'
const SHED = 'CF_SHED Still sorting the potting shed.'
const LAST_PARTS: Array<[string, string]> = [[T.hedge, HEDGE], [T.leaf, LEAF], [T.shed, SHED]]
const LAST_AT = new Date(Date.parse(BED_AT) + 20_000).toISOString()
const HEDGE_FILED = new Date(Date.parse(LAST_AT) + 1_300).toISOString()
const HIS_AT = new Date(Date.parse(LAST_AT) + 60_000).toISOString()
const HIS_ANSWER_AT = new Date(Date.parse(LAST_AT) + 90_000).toISOString()
const WORKING = new Set([T.bed, T.leaf, T.shed])
/** The two light cards' lines say that they ask nothing of him; the raised bed's does not, so it stays whole. */
const NOTHING = new Set([T.leaf, T.shed])
const END_OF = (id: string) => (WORKING.has(id) ? `<walnut-card thread="${id}" state="working"${NOTHING.has(id) ? ' needs="nothing"' : ''} latest="At work"/>` : END(id, 'Garden news'))
const written = (parts: Array<[string, string]>) => parts.map(([id, words]) => [cardOpenLine(id), words, END_OF(id)].join('\n')).join('\n\n')
const replyRow = (parts: Array<[string, string]>, timestamp: string, msgId: string, filed = new Date(Date.parse(timestamp) + 1_300).toISOString()) => ({ role: 'assistant', text: parts.map(([, w]) => w).join('\n\n'), hidden: parts.map(([id]) => `${cardOpenLine(id)}\n${END_OF(id)}`).join('\n'), timestamp, msgId, wrote: parts.map(([id]) => ({ id, turnAt: id === T.seed ? timestamp : filed })) })
const WRITTEN: Record<string, string> = { 'cf-1': written(PARTS), 'cf-2': written(LATER_PARTS), 'cf-3': written(AWAY_PARTS), 'cf-4': written(BED_PARTS), 'cf-5': written(LAST_PARTS) }
const ROWS = [
  { role: 'user', text: ASK, timestamp: at(21), msgId: 'cf-u1' },
  replyRow(PARTS, REPLY_AT, 'cf-1'),
  { role: 'user', text: `CF_ASK2 and the rain barrel? ${STAMP}`, timestamp: new Date(Date.parse(NEWER_AT) - 2_000).toISOString(), msgId: 'cf-u2' },
  replyRow(LATER_PARTS, NEWER_AT, 'cf-2', NEWER_AT),
  { role: 'user', text: `CF_ASK3 and the beans and the fig? ${STAMP}`, timestamp: new Date(Date.parse(AWAY_AT) - 2_000).toISOString(), msgId: 'cf-u3' },
  replyRow(AWAY_PARTS, AWAY_AT, 'cf-3'),
  { role: 'user', text: `CF_ASK4 and the raised bed? ${STAMP}`, timestamp: new Date(Date.parse(BED_AT) - 2_000).toISOString(), msgId: 'cf-u4' },
  replyRow(BED_PARTS, BED_AT, 'cf-4'),
  { role: 'user', text: `CF_ASK5 and the hedge, the leaves and the shed? ${STAMP}`, timestamp: new Date(Date.parse(LAST_AT) - 2_000).toISOString(), msgId: 'cf-u5' },
  replyRow(LAST_PARTS, LAST_AT, 'cf-5'),
]

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, { threads_layers: true, threads_ack_stays: true })
  // His one message on a thread, answered and read long before this reply.
  const old = (id: string) => [{ id, at: at(60), text: 'How is it going?', via: 'chat', sid: MOCK_SESSION_ID, readAt: at(58), answer: { at: at(59), text: 'Started.', part: true, sid: MOCK_SESSION_ID } }]
  const base = (id: string, title: string) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: FILED_AT, by: 'agent' })
  // His Reply from a card: a Follow up filed on the thread naming the card's summary (`re`), as the card's Reply files it.
  const his = (id: string, words: string) => ({ id, at: HIS_AT, text: words, via: 'follow-up', re: 'description', sid: MOCK_SESSION_ID })
  const threads = [
    { ...base(T.herb, 'Herb spiral'), messages: old('tm-00000000cf11'), reply: HERB, replyAt: FILED_AT },
    { ...base(T.seed, 'Seed tray'), messages: [{ id: 'tm-00000000cf21', at: at(21), text: ASK, via: 'chat', sid: MOCK_SESSION_ID, readAt: at(10), answer: { at: REPLY_AT, text: SEED, part: true, sid: MOCK_SESSION_ID } }] },
    { ...base(T.rain, 'Rain barrel'), messages: old('tm-00000000cf31'), reply: RAIN_NEWER, replyAt: NEWER_AT, replyEarlier: RAIN, replyKey: replyKeyOf(RAIN_NEWER) },
    { ...base(T.vine, 'Grape vine'), messages: old('tm-00000000cfd1'), reply: VINE_NEWER, replyAt: NEWER_AT, replyEarlier: VINE, replyKey: replyKeyOf(VINE_NEWER) },
    { ...base(T.mulch, 'Mulch'), updatedAt: at(40), messages: old('tm-00000000cf41'), reply: 'CF_MULCH0 The mulch was ordered.', replyAt: at(40) },
    { ...base(T.pond, 'Pond'), updatedAt: at(5), messages: old('tm-00000000cf51'), reply: POND_NEWER, replyAt: at(5) },
    // Closed by the node, not by him: its box is on the card with nothing to press and no read of his.
    { ...base(T.compost, 'Compost'), messages: old('tm-00000000cf61'), reply: COMPOST, replyAt: FILED_AT, closed: { how: 'acked', at: at(10), by: 'agent' } },
    // A merged record (closed, no message) that names a task, though this chat reads the thread it went into.
    { ...base(T.bean, 'Bean poles'), messages: [], closed: { how: 'dropped', at: at(8), by: 'agent' }, mergedInto: { id: T.herb, title: `Herb spiral ${STAMP}`, at: at(8), by: 'agent', task: made[0], taskTitle: `Garden ${STAMP}` } },
    { ...base(T.fig, 'Fig tree'), messages: old('tm-00000000cf81'), closed: { how: 'dropped', at: at(8), by: 'node' }, movedTo: { task: made[0], title: `Garden ${STAMP}`, at: at(8), by: 'node', kind: 'work' } },
    { ...base(T.bed, 'Raised bed'), state: 'working', updatedAt: at(2), messages: old('tm-00000000cf91'), reply: BED_NEWER, replyAt: at(2) },
    // His Reply from the hedge's card (a Follow up naming its summary), and the answer filed to it since.
    { ...base(T.hedge, 'Hedge'), updatedAt: HIS_ANSWER_AT, messages: [...old('tm-00000000cfa1'), { ...his('tm-00000000cfa2', 'CF_HIS can the clippings go on the compost?'), answer: { at: HIS_ANSWER_AT, text: 'CF_HEDGE_ANSWER Only the soft green ones; the woody stems go in the green bin.', part: true, sid: MOCK_SESSION_ID } }], reply: HEDGE, replyAt: HEDGE_FILED },
    { ...base(T.leaf, 'Leaf heap'), state: 'working', messages: old('tm-00000000cfb1'), reply: LEAF, replyAt: HEDGE_FILED },
    { ...base(T.shed, 'Potting shed'), state: 'working', messages: [...old('tm-00000000cfc1'), his('tm-00000000cfc2', 'CF_HIS keep the clay pots')], reply: SHED, replyAt: HEDGE_FILED },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  await send(request, 'patch', `/api/tasks/${made[0]}`, { threads_on: true })
  writeLeadThreads(walnutHome, made[0], [
    { ...base(T.quince, QUINCE_TITLE), messages: old('tm-00000000cff1'), reply: QUINCE, replyAt: new Date(Date.parse(AWAY_AT) + 1_300).toISOString() },
    { ...base(T.pear, 'Pear tree'), messages: old('tm-00000000cff3'), state: 'needs', ask: 'Which bed for the pear?', options: [{ id: 'south', label: 'South bed' }, { id: 'east', label: 'East bed' }], needsAt: new Date(Date.parse(AWAY_AT) + 1_300).toISOString(), reply: PEAR, replyAt: new Date(Date.parse(AWAY_AT) + 1_300).toISOString(), user_kind: 'user_own', user_kind_why: 'It is his garden.' },
  ])
  writeLeadThreads(walnutHome, lead.task, threads)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (releaseServer) await releaseServer(request)
})

async function openChat(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockSession(page, ROWS, 'idle', undefined, { taskId: lead.task, project: PROJECT })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('raw') !== '1') return route.fallback()
    const messages = ROWS.map((r) => ({ ...r, ...(WRITTEN[r.msgId] ? { rawText: WRITTEN[r.msgId] } : {}) }))
    await route.fulfill({ json: { messages, cursor: ROWS.length, delta: false } })
  })
  const hist = await open(page)
  await waitForWs(page)
  await expect(hist).toContainText('CF_ASK', { timeout: 60_000 })
  const panel = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  // Cards are a Threads mode of the + menu, plain until picked.
  await pickCards(page, panel)
  if (await cardOf(hist, T.herb).count()) await wholeAgain(cardOf(hist, T.herb))
  return { hist, errors, panel }
}

const cardOf = (hist: Locator, id: string) => hist.locator(`[data-testid="chat-thread-card"][data-thread-id="${id}"]`)
const reply = (hist: Locator) => hist.locator('.session-msg', { hasText: 'CF_MULCH' })
/** The quiet line's words and link (its keys, the card's Reply, sit beside them: footLineOf). */
const lineOf = (card: Locator) => card.getByTestId('chat-thread-card-foot-line').locator('.chat-thread-card-foot-words')
const footLineOf = (card: Locator) => card.getByTestId('chat-thread-card-foot-line')
/** The quiet line says these words with a way on; the lighter card has no such line: its title is the way, and its keys are the same. */
const saysLine = async (card: Locator, words: string) => { if (!LIGHT_RUN) await expect(lineOf(card)).toHaveText(words) }
const FOOT = '.chat-thread-card-foot, .chat-lighter-foot'
/** The Threads list shows thread `id` focused (the title's own action). */
const focusedThread = (page: Page, id: string) => page.locator(onShownPage(`[data-testid="org-thread"][data-thread-id="${id}"][data-focused="true"]`)).first()

/** The quiet foot of each card with nothing to press: drawn, with its words and its link. */
async function quietFootsShown(hist: Locator): Promise<void> {
  const rain = cardOf(hist, T.rain).first(), vine = cardOf(hist, T.vine), pond = cardOf(hist, T.pond), compost = cardOf(hist, T.compost), mulch = cardOf(hist, T.mulch)
  await expect(vine).toHaveAttribute('data-foot', 'updated', { timeout: 30_000 })
  await expect(vine).not.toHaveAttribute('data-ack-stay-box', '')
  await saysLine(vine, `${UPDATED_WORDS} · ${LATEST_WORDS}`)
  // The rain barrel's older card, a later card of its thread with other words drawn below: whole, its words where he read them (chat-card-fold.ts).
  await expect(rain).toHaveAttribute('data-foot', 'updated')
  await expect(rain).not.toHaveAttribute('data-folded', /.+/)
  await expect(rain).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(rain.getByTestId('chat-thread-card-words')).toContainText('CF_RAIN ')
  await saysLine(rain, `${UPDATED_WORDS} · ${LATEST_WORDS}`)
  await expect(pond).toHaveAttribute('data-foot', 'updated')
  await saysLine(pond, `${UPDATED_WORDS} · ${LATEST_WORDS}`)
  await expect(compost).toHaveAttribute('data-foot', 'kept')
  // The head's state word, as the head says it, and no key.
  if (!LIGHT_RUN) {
    const word = (await compost.getByTestId('chat-thread-card-head').getByTestId('org-thread-state').innerText()).trim()
    expect(word.length).toBeGreaterThan(0)
    await expect(compost.getByTestId('chat-thread-card-line')).toHaveText(word)
  }
  await expect(compost.getByTestId('chat-thread-card-line-link')).toHaveCount(0)
  await expect(mulch).toHaveAttribute('data-foot', 'kept')
  await expect(mulch).not.toHaveAttribute('data-light', 'true')
  // White, each with the card's own Acknowledge (its seen mark), never a box's.
  for (const c of [vine, pond, compost, mulch]) {
    await expect(c).not.toHaveAttribute('data-ack-stay-box', '')
    await expect(c.getByTestId('chat-thread-card-ack')).toHaveCount(1)
    await expect((LIGHT_RUN ? c : footLineOf(c)).getByTestId('chat-thread-card-ack')).toHaveAttribute('data-seen-mark', '')
  }
  // Each quiet line has the card's Reply at its end (chat-card-reply.tsx), and nothing opened under it.
  for (const c of [vine, pond, compost, mulch]) {
    await expect((LIGHT_RUN ? c : footLineOf(c)).getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)
    await expect(c.getByTestId('chat-thread-card-reply-row')).toHaveCount(0)
  }
}

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  // The card itself, wherever the chat's scroll left it (a clip from an earlier box caught the cards
  // beside it once the chat settled), with the pointer off it so no hover or cursor covers its keys.
  await page.mouse.move(1, 1)
  await target.scrollIntoViewIfNeeded()
  // The chat may still be scrolling after a resize: shoot once the card's box held still for 300 ms.
  let last = '', still = 0
  for (let i = 0; i < 40 && still < 3; i++) {
    const b = JSON.stringify(await target.boundingBox())
    still = b === last ? still + 1 : 0
    last = b
    await page.waitForTimeout(100)
  }
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The store reads the herb summary as read: the entry it is read, or the card closed by his press. */
async function summaryRead(request: APIRequestContext): Promise<boolean> {
  const res = await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json() as { threads?: Array<{ id: string; closed?: unknown; entriesRead?: Record<string, unknown>; ackedAt?: string }> }
  const t = res.threads?.find((x) => x.id === T.herb)
  // With the daily switches: all there was to read on it, read at his press.
  return !!t && (!!t.closed || !!t.entriesRead?.description || !!t.ackedAt)
}

/** Each card's foot boxes lie inside the card, and no two of them overlap. */
async function footsFit(hist: Locator): Promise<string[]> {
  return hist.locator('[data-testid="chat-thread-card"]').evaluateAll((cards) => cards.flatMap((card) => {
    const c = card.getBoundingClientRect()
    const parts = Array.from(card.querySelectorAll(':is(.chat-thread-card-foot, .chat-lighter-foot), :is(.chat-thread-card-foot, .chat-lighter-foot) :is(button, [role="status"])'))
      .map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    const out: string[] = []
    for (const r of parts) if (r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.bottom > c.bottom + 0.5) out.push(`${(card as HTMLElement).dataset.threadId}: foot outside its card`)
    // What he sees: a greyed card's key keeps its room hidden under the stay's label (thread-ack-stay.css).
    const seen = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility === 'visible'
    const leaves = Array.from(card.querySelectorAll(':is(.chat-thread-card-foot, .chat-lighter-foot) :is(button, [role="status"])')).filter(seen).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i]!, b = leaves[j]!
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) out.push(`${(card as HTMLElement).dataset.threadId}: foot parts overlap`)
    }
    return out
  }))
}

const HELD_TEST = 'a card of another task\'s own thread says its name and state, and its title opens it here; only an id no task holds is an earlier thread'
test.beforeEach(async ({ page }, info) => {
  await pinPageFlags(page, info.title === HELD_TEST ? [...FLAGS, 'thread_id_links', 'threads_ref_cards', 'threads_one_card'] : FLAGS, ['top_thread'])
})

test('every card says where it stands; a press on the summary\'s card holds through a reload and reads its box in the Threads list', async ({ page, request }) => {
  const { hist, errors } = await openChat(page)
  const herb = cardOf(hist, T.herb), seed = cardOf(hist, T.seed)
  await expect(herb.getByTestId('chat-thread-card-ack')).toBeVisible({ timeout: 30_000 })
  await expect(herb).toHaveAttribute('data-foot', 'ack')
  await wholeAgain(seed)
  // Read already: greyed with the stay's label, nothing to press.
  await expect(seed).toHaveAttribute('data-ack-stay-box', '')
  await expect(saysThrough(seed)).toContainText(throughWord(READ_WORD))
  // The Reply on the Acknowledge's foot and on the greyed one, where he can press it.
  await expect(herb.getByTestId('chat-thread-card-reply')).toBeVisible()
  await expect(seed.getByTestId('chat-thread-card-reply')).toBeVisible()
  await expect(seed.getByTestId('chat-thread-card-reply')).toHaveCSS('pointer-events', 'auto')
  // No box to press and nothing read: each its quiet line, white, with the card's own Acknowledge.
  await quietFootsShown(hist)
  // The later reply's card of the rain barrel is its own, with its Acknowledge.
  await expect(cardOf(hist, T.rain).nth(1)).toHaveAttribute('data-foot', 'ack')
  const row = reply(hist)
  await shot(page, row, 'every-foot-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, row, 'every-foot-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  // His press greys it in place: the card's top does not move (read as the press lands); after a reload it is still greyed with its label.
  await markTopAtPress(herb)
  await herb.getByTestId('chat-thread-card-ack').click()
  await expect(herb).toHaveAttribute('data-ack-stay-box', '')
  await expect(herb).toHaveAttribute('data-foot', 'read', { timeout: 15_000 })
  expect(await movedSincePress(herb)).toBeLessThanOrEqual(1)
  await page.reload()
  await wholeAgain(herb)
  await expect(hist).toContainText('CF_HERB', { timeout: 60_000 })
  await expect(herb).toHaveAttribute('data-foot', 'read', { timeout: 30_000 })
  // His press also wrote the card's seen mark, sent with the box read at the press (never after its save),
  // so a reload right after the press keeps it and the card stays grey once newer words replace its box (review M1).
  await expect.poll(() => markedThreads(request)).toContain(T.herb)
  await expect(herb).toHaveAttribute('data-ack-stay-box', '')
  await expect(saysThrough(herb)).toContainText('Acknowledged')
  await expect(herb.getByTestId('chat-thread-card-reply')).toBeVisible()
  // The Threads list's box is read, by the store the list draws: his press may close the card, so it
  // leaves the open list; the store's own read of the box (entriesRead.description, or closed) is the proof.
  await expect.poll(() => summaryRead(request), { timeout: 15_000 }).toBe(true)
  // The quiet foots are the same after the reload.
  await quietFootsShown(hist)
  expect(errors).toEqual([])
})

test('Latest reply goes to the later card of the thread in this chat', async ({ page }) => {
  test.skip(LIGHT_RUN, 'the lighter card has no such line: its title opens the thread')
  const { hist, errors } = await openChat(page)
  await quietFootsShown(hist)
  // Rain barrel: a later card of the thread is in this chat: scrolled to, its title focused.
  const later = cardOf(hist, T.rain).nth(1)
  await cardOf(hist, T.rain).first().getByTestId('chat-thread-card-line-link').click()
  await expect(later.getByTestId('chat-thread-card-title')).toBeFocused()
  await expect(later).toBeInViewport()
  expect(errors).toEqual([])
})

test('Latest reply with no later card of the thread in this chat opens the thread', async ({ page }) => {
  test.skip(LIGHT_RUN, 'the lighter card has no such line: its title opens the thread')
  const { hist, errors } = await openChat(page)
  await expect(cardOf(hist, T.pond)).toHaveAttribute('data-foot', 'updated', { timeout: 30_000 })
  await cardOf(hist, T.pond).getByTestId('chat-thread-card-line-link').click()
  await expect(focusedThread(page, T.pond)).toBeVisible({ timeout: 15_000 })
  expect(errors).toEqual([])
})

test('a card of a thread merged into one this chat reads stands on that thread; one moved to another task says so, with the way there', async ({ page }) => {
  const { hist, errors } = await openChat(page)
  const bean = cardOf(hist, T.bean), fig = cardOf(hist, T.fig)
  // Merged into the herb spiral's thread, which this chat reads: its card follows it and has a foot as any card of it.
  await expect(bean).toHaveAttribute('data-now-id', T.herb, { timeout: 30_000 })
  await expect(bean.getByTestId('chat-thread-card-merged')).toBeVisible()
  await expect(bean).toHaveAttribute('data-foot', /.+/)
  await expect(bean.locator(FOOT)).toBeVisible()
  await expect(bean.getByTestId('chat-thread-card-reply')).toHaveText(REPLY_WORDS)
  // Moved with its work: the head says so, and the foot is the way there; no Reply for a thread not read here.
  await expect(fig.getByTestId(LIGHT_RUN ? 'chat-thread-card-says' : 'chat-thread-card-elsewhere')).toHaveText(MOVED_WORDS)
  await expect(fig).toHaveAttribute('data-foot', 'moved')
  await saysLine(fig, `${MOVED_WORDS} · ${OPEN_WORDS}`)
  await expect(fig.getByTestId('chat-thread-card-reply')).toHaveCount(0)
  expect(errors).toEqual([])
})

test(HELD_TEST, async ({ page, request }) => {
  const { hist, errors } = await openChat(page)
  const quince = cardOf(hist, T.quince), moss = cardOf(hist, T.moss)
  await expect(quince).toHaveAttribute('data-foot', 'held', { timeout: 30_000 })
  await expect(quince.getByTestId('chat-thread-card-title')).toHaveText(`${QUINCE_TITLE} ${STAMP}`)
  if (!LIGHT_RUN) await expect(quince.getByTestId('org-thread-state')).toHaveText(/\S/)
  await saysLine(quince, `${HELD_WORDS} \u00b7 ${OPEN_WORDS}`)
  await expect(quince.getByTestId('chat-thread-card-words')).toContainText('CF_QUINCE')
  // Its key is here too, on the line that says whose it is, and reads it where it is kept; the card stays where it stood.
  const key = quince.getByTestId('chat-thread-card-ack')
  await expect((LIGHT_RUN ? quince : lineOf(quince).locator('xpath=..')).getByTestId('chat-thread-card-ack')).toHaveCount(1)
  const stood = await quince.evaluate((c) => c.getBoundingClientRect().height)
  await key.click()
  await expect(saysThrough(quince)).toContainText('Acknowledged')
  await expect(quince).toHaveAttribute('data-ack-stay-box', '')
  // What he has done on it is asked of him no more, whatever else its thread holds.
  await expect(quince).not.toContainText('Need you')
  // Its last answer read closes the thread there (threads-store.ts ackLastIsClose), as the key in its own task does.
  // With the daily switches it is read, and stays open for what comes next.
  await expect.poll(async () => {
    const { closed, ackedAt } = ((await (await request.get(`/api/v1/tasks/${made[0]}/threads/${T.quince}`)).json()) as { thread: { closed?: { how?: string; by?: string }; ackedAt?: string } }).thread
    return { ...closed, read: !!ackedAt }
  }, { timeout: 15_000 }).toMatchObject(LIGHT_RUN ? { read: true } : { how: 'acked', by: 'human' })
  expect(Math.abs(await quince.evaluate((c) => c.getBoundingClientRect().height) - stood)).toBeLessThanOrEqual(1)
  // One that waits on his decision offers its choices here.
  const pear = cardOf(hist, T.pear)
  if (!LIGHT_RUN) await expect(pear.getByTestId('org-thread-state')).toHaveText(/decide|Needs you/i)
  await expect(pear.getByTestId('org-answer-option').filter({ visible: true })).toHaveCount(2)
  await expect(pear.getByTestId('chat-thread-card-ack')).toHaveCount(0)
  // One status, said once: the head's word is not its decision box's too.
  if (!LIGHT_RUN) {
    const word = (await pear.getByTestId('org-thread-state').innerText()).trim()
    expect((await pear.innerText()).split(word), word).toHaveLength(2)
  }
  const asked = await pear.evaluate((c) => c.getBoundingClientRect().height)
  await expect(moss).toHaveAttribute('data-foot', 'gone')
  await expect(moss.getByTestId('chat-thread-card-title')).toHaveText(GONE_TITLE)
  await expect(moss.getByTestId('chat-thread-card-title')).toBeDisabled()
  await expect(moss.getByTestId('chat-thread-card-words')).toContainText('CF_MOSS')
  await expect(hist).not.toContainText(/no longer kept/i)
  await hist.hover()
  await page.mouse.wheel(0, -200)
  await quince.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/held-and-gone.png` })
  const url = page.url()
  await quince.getByTestId('chat-thread-card-title').click()
  const here = hist.locator(`[data-testid="chat-thread-ref"][data-thread-ref="${T.quince}"]`)
  await expect(here.getByTestId('thread-ref-card')).toContainText(QUINCE_TITLE, { timeout: 20_000 })
  expect(page.url()).toBe(url)
  await page.screenshot({ path: `${SHOTS}/held-opened.png` })
  // What he chose is said on the card at his press, which moves nothing.
  const option = pear.getByTestId('org-answer-option').filter({ visible: true }).first()
  const label = (await option.innerText()).split('\n')[0]!.trim()
  await option.click()
  await choseOn(pear, label)
  expect(Math.abs(await pear.evaluate((c) => c.getBoundingClientRect().height) - asked), 'his choice changes no height').toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})

test('a card is drawn whole: no finished card is ever on the page without its foot, however late the chat\'s threads are read', async ({ page }) => {
  // Every commit of the page is looked at: a finished card (its part's end line came) with no foot row counts.
  await page.addInitScript(() => {
    const w = window as unknown as { __bareCards: number; __cardsSeen: number }
    w.__bareCards = 0
    w.__cardsSeen = 0
    const look = () => {
      for (const c of Array.from(document.querySelectorAll('[data-testid="chat-thread-card"][data-closed="true"]'))) {
        w.__cardsSeen++
        // A folded card (one row, chat-card-fold.ts) has no foot and no state by design: it is whole with its title, "Updated" and Latest reply.
        if (c.matches('[data-folded]')) {
          if (!c.querySelector('[data-testid="chat-thread-card-title"]') || !c.querySelector('[data-testid="chat-thread-card-fold-key"]') || !c.querySelector('[data-testid="chat-thread-card-line-link"]')) w.__bareCards++
        // A light card (one row, chat-thread-card-light.tsx) has no foot by design: it is whole with its state badge and its title.
        } else if (c.matches('[data-light="true"]')) {
          if (!c.querySelector('[data-testid="org-thread-state"]') || !c.querySelector('[data-testid="chat-thread-card-title"]')) w.__bareCards++
        // One he is through with is one row of the lighter look, and its decision has the foot's place there.
        // One that another task's thread asks him there says so by its dot until that decision is read: its foot is the decision's own.
        } else if (!c.querySelector('.chat-thread-card-foot, .chat-lighter-foot, .chat-lighter .thread-decision-only') && !c.matches('[data-handled="shut"], .thread-light[data-foot="held"]:has(.chat-lighter-dot)')) w.__bareCards++
      }
    }
    new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-closed', 'data-foot'] })
  })
  // The chat's threads read is held back, as on a slow server, until the replies as written have come.
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(`**/api/v1/tasks/${lead.task}/threads**`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await held
    await route.fallback()
  })
  const written = page.waitForResponse((r) => r.url().includes(`/api/sessions/${MOCK_SESSION_ID}/history`) && r.url().includes('raw=1'), { timeout: 120_000 })
  const { hist, errors } = await openChat(page)
  await written
  // The page takes the written replies in and draws again: three of its frames, not a timer.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))))
  // Still plain while its threads are not read: the words are there, and no card.
  await expect(hist).toContainText('CF_HERB')
  await expect(hist.getByTestId('chat-thread-card')).toHaveCount(0)
  release()
  await expect(cardOf(hist, T.mulch)).toHaveAttribute('data-foot', 'kept', { timeout: 30_000 })
  await expect(cardOf(hist, T.fig)).toHaveAttribute('data-foot', 'moved')
  const seen = await page.evaluate(() => { const w = window as unknown as { __bareCards: number; __cardsSeen: number }; return { bare: w.__bareCards, cards: w.__cardsSeen } })
  expect(seen.cards).toBeGreaterThan(0)
  expect(seen.bare).toBe(0)
  expect(errors).toEqual([])
})

test('at a 337 px column every foot fits its card and nothing overlaps', async ({ page }) => {
  const { hist, panel, errors } = await openChat(page)
  // The cards have their standing (the first test's press greyed the herb card, so wait on the mulch card's).
  await expect(cardOf(hist, T.mulch)).toHaveAttribute('data-foot', 'kept', { timeout: 30_000 })
  // The narrowest column the chat is drawn in.
  // Its width only: the panel keeps its height, so the reply stays in view for the still.
  await columnAt(panel, 337)
  expect(await footsFit(hist)).toEqual([])
  await reply(hist).scrollIntoViewIfNeeded()
  await shot(page, reply(hist), 'every-foot-narrow')
  expect(errors).toEqual([])
})

/**
 * The finished cards whose foot shows nothing he can read or press (amendment 2: a foot QA found
 * empty). A full card needs a visible Acknowledge, the greyed label, a quiet line's words, or its Reply
 * key, and an Acknowledge or the greyed label. A light card's foot is its row: it says its one quiet word
 * ("No action needed") or his Replied label, never nothing, and never draws an Acknowledge. A folded card
 * (chat-card-fold.ts) asks nothing: its row says "Updated" with its Latest reply, never an Acknowledge or a Reply.
 */
async function emptyFoots(hist: Locator): Promise<string[]> {
  return hist.locator('[data-testid="chat-thread-card"][data-closed="true"]').evaluateAll((cards, words) => cards.flatMap((card) => {
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.ownerDocument.defaultView!.getComputedStyle(el).visibility === 'visible' }
    const out: string[] = []
    const id = `${(card as HTMLElement).dataset.threadId} (${(card as HTMLElement).dataset.foot})`
    if ((card as HTMLElement).dataset.folded) {
      const key = Array.from(card.querySelectorAll('[data-testid="chat-thread-card-fold-key"]')).filter(shown).map((el) => (el.textContent ?? '').trim())
      if (!key.includes(words.updated)) out.push(`${id}: folded card does not say "${words.updated}"`)
      if (!Array.from(card.querySelectorAll('[data-testid="chat-thread-card-line-link"]')).some(shown)) out.push(`${id}: folded card with no Latest reply`)
      if (card.querySelector('[data-testid="chat-thread-card-ack"], [data-testid="chat-thread-card-reply"]')) out.push(`${id}: folded card that asks (an Acknowledge or a Reply)`)
      return out
    }
    if ((card as HTMLElement).dataset.light === 'true') {
      const end = card.querySelector('.chat-thread-card-light-end')
      const word = Array.from(end?.querySelectorAll('[data-testid="chat-thread-card-seen-word"]') ?? []).filter(shown).map((el) => (el.textContent ?? '').trim())
      const label = Array.from(end?.querySelectorAll('[data-testid="thread-ack-stay-label"]') ?? []).filter(shown).map((el) => (el.textContent ?? '').trim())
      if (!word.includes(words.nothing) && !label.some((l) => l.includes(words.replied))) out.push(`${id}: light card says neither "${words.nothing}" nor "${words.replied}"`)
      if (card.querySelector('[data-testid="chat-thread-card-ack"]')) out.push(`${id}: light card with an Acknowledge`)
      return out
    }
    // The lighter look: one he is through with, one row or opened again, says so in that row; a decision has the foot's place.
    if (card.matches('[data-handled]') || card.querySelector('.chat-lighter [data-decision-box]')) return out
    const foot = Array.from(card.querySelectorAll('.chat-thread-card-foot, .chat-lighter-foot'))
    const parts = foot.flatMap((f) => Array.from(f.querySelectorAll('[data-testid="chat-thread-card-ack"], [data-testid="thread-ack-stay-label"], [data-testid="chat-thread-card-line"], [data-testid="chat-thread-card-line-link"], [data-testid="chat-thread-card-says"], [data-testid="chat-thread-card-reply"]')))
    const ack = foot.flatMap((f) => Array.from(f.querySelectorAll('[data-testid="chat-thread-card-ack"], [data-testid="thread-ack-stay-label"], [data-testid="chat-thread-card-says"]'))).filter(shown)
    if (!parts.some(shown)) out.push(`${id}: empty foot`)
    // White with no Acknowledge, or grey with no word of how it was seen (a thread not read here, moved, another task's or gone, has neither: its way there).
    const away = ['moved', 'held', 'away', 'gone'].includes((card as HTMLElement).dataset.foot ?? '')
    if (!away && !ack.length) out.push(`${id}: no Acknowledge and no greyed label`)
    return out
  }), { nothing: NOTHING_WORD, replied: REPLIED_WORD, updated: UPDATED_WORDS })
}

/** Every card's top (from the first card's), its height and its foot's height, in the chat as drawn now. */
async function cardRects(hist: Locator): Promise<Array<{ id: string; top: number; height: number; foot: number }>> {
  return hist.locator('[data-testid="chat-thread-card"]').evaluateAll((cards) => {
    const first = cards[0]?.getBoundingClientRect().top ?? 0
    return cards.map((c) => {
      const r = c.getBoundingClientRect()
      const foot = Array.from(c.querySelectorAll('.chat-thread-card-foot, .chat-lighter-foot')).reduce((sum, f) => sum + f.getBoundingClientRect().height, 0)
      return { id: (c as HTMLElement).dataset.threadId ?? '', top: Math.round(r.top - first), height: Math.round(r.height), foot: Math.round(foot) }
    })
  })
}

/** The store's thread `id` as the Threads list reads it: what a seen mark must never change. */
async function storedThread(request: APIRequestContext, id: string): Promise<unknown> {
  const res = await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json() as { threads?: Array<{ id: string; state?: string; closed?: unknown; entriesRead?: unknown; messages?: unknown }> }
  const t = res.threads?.find((x) => x.id === id)
  return t && { state: t.state, closed: t.closed ?? null, entriesRead: t.entriesRead ?? null, messages: t.messages }
}

/** The threads of the card seen marks the server holds for the lead's chat, sorted. */
async function markedThreads(request: APIRequestContext): Promise<string[]> {
  return ((await (await request.get(`/api/v1/tasks/${lead.task}/card-seen`)).json()) as { marks: Array<{ thread: string }> }).marks.map((m) => m.thread).sort()
}

/** The chat column at `width` px (its height kept, so the replies stay in view). */
async function columnAt(panel: Locator, width: number): Promise<void> {
  await panel.evaluate((el, w) => { const s = (el as HTMLElement).style; s.width = `${w}px`; s.minWidth = `${w}px`; s.maxWidth = `${w}px` }, width)
  await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(width)
}

test('amendment 2: an `ack` card he replied to from the card, the answer to his reply filed since, and the light cards: no foot is empty, before and after a reload', async ({ page }) => {
  const { hist, errors } = await openChat(page)
  const hedge = cardOf(hist, T.hedge), leaf = cardOf(hist, T.leaf), shed = cardOf(hist, T.shed)
  await expect(hedge).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
  for (let i = 0; i < 2; i++) {
    // His Reply greyed the hedge's card in place: its label stands over the Acknowledge's room, the Reply stays live.
    await expect(hedge).not.toHaveAttribute('data-light', 'true')
    await expect(hedge).toHaveAttribute('data-ack-stay-box', '')
    await expect(saysThrough(hedge)).toBeVisible()
    await throughSaid(hedge, REPLIED_WORD)
    await expect(hedge.getByTestId('chat-thread-card-reply')).toHaveCSS('pointer-events', 'auto')
    // The light cards: grey from their end line, "No action needed", or his Replied label; never an Acknowledge.
    for (const c of [leaf, shed]) {
      await expect(c).toHaveAttribute('data-light', 'true')
      await expect(c).toHaveAttribute('data-ack-stay-box', '')
      await expect(c.getByTestId('chat-thread-card-ack')).toHaveCount(0)
    }
    await expect(leaf.getByTestId('chat-thread-card-seen-word')).toHaveText(NOTHING_WORD)
    await expect(shed.getByTestId('thread-ack-stay-label')).toContainText(REPLIED_WORD)
    await expect(shed.getByTestId('chat-thread-card-seen-word')).toHaveCount(0)
    expect(await emptyFoots(hist)).toEqual([])
    if (i === 0) {
      await shot(page, hedge, 'amendment2-hedge-replied')
      await page.reload()
      await wholeAgain(hedge)
      await expect(hist).toContainText('CF_HEDGE', { timeout: 60_000 })
      await expect(hedge).toHaveAttribute('data-foot', 'ack', { timeout: 30_000 })
    }
  }
  expect(errors).toEqual([])
})

/**
 * His Acknowledge on the grape vine's older card ("Updated · Latest reply") and on the raised bed's
 * white Working card, at a chat column `width` px wide: each greys alone in place, and nothing moves (no
 * card's top or height, no foot's height: at 337 px the label once wrapped the line and moved every card
 * below by 22 px); a reload keeps both grey, and Undo brings each back white, still in place.
 */
async function pressWalk(page: Page, request: APIRequestContext, width: number): Promise<void> {
  const { hist, panel, errors } = await openChat(page)
  const vine = cardOf(hist, T.vine), bed = cardOf(hist, T.bed), mulch = cardOf(hist, T.mulch)
  await expect(vine).toHaveAttribute('data-foot', 'updated', { timeout: 30_000 })
  await columnAt(panel, width)
  await expect(bed).toHaveAttribute('data-foot', 'updated')
  await expect(bed).not.toHaveAttribute('data-light', 'true')
  await saysLine(bed, `${UPDATED_WORDS} · ${LATEST_WORDS}`)
  await saysLine(vine, `${UPDATED_WORDS} · ${LATEST_WORDS}`)
  for (const c of [vine, bed]) {
    await expect(c).not.toHaveAttribute('data-ack-stay-box', '')
    await expect(c.getByTestId('chat-thread-card-ack')).toBeVisible()
  }
  const marksBefore = await markedThreads(request)
  const threadsBefore = { vine: await storedThread(request, T.vine), bed: await storedThread(request, T.bed) }
  await vine.scrollIntoViewIfNeeded()
  await shot(page, vine, `ackall-updated-white-${width}`)
  await bed.scrollIntoViewIfNeeded()
  await shot(page, bed, `ackall-working-white-${width}`)
  const before = await cardRects(hist)
  expect(await emptyFoots(hist)).toEqual([])
  expect(await footsFit(hist)).toEqual([])

  for (const c of [vine, bed]) {
    await c.scrollIntoViewIfNeeded()
    await markTopAtPress(c)
    await c.getByTestId('chat-thread-card-ack').click()
    await expect(c).toHaveAttribute('data-ack-stay-box', '')
    await expect(saysThrough(c)).toContainText('Acknowledged')
    // The line's words and link stay; the Reply key stays live.
    await saysLine(c, `${UPDATED_WORDS} · ${LATEST_WORDS}`)
    await expect(c.getByTestId('chat-thread-card-reply')).toHaveCSS('pointer-events', 'auto')
    expect(await movedSincePress(c)).toBeLessThanOrEqual(1)
    // Nothing moved: no card's top or height, no foot's height.
    expect(await cardRects(hist), `${width} px, after the press on ${await c.getAttribute('data-thread-id')}`).toEqual(before)
  }
  await shot(page, bed, `ackall-working-grey-${width}`)
  await vine.scrollIntoViewIfNeeded()
  await shot(page, vine, `ackall-updated-grey-${width}`)
  expect(await emptyFoots(hist)).toEqual([])
  expect(await footsFit(hist)).toEqual([])
  // No other card greyed.
  await expect(mulch).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(cardOf(hist, T.pond)).not.toHaveAttribute('data-ack-stay-box', '')
  // The marks are the server's; the threads are as they were (no close, no state, no read of a box).
  await expect.poll(() => markedThreads(request)).toEqual([...marksBefore, T.vine, T.bed].sort())
  expect({ vine: await storedThread(request, T.vine), bed: await storedThread(request, T.bed) }).toEqual(threadsBefore)

  await page.reload()
  await wholeAgain(vine)
  await expect(hist).toContainText('CF_BED', { timeout: 60_000 })
  await expect(vine).toHaveAttribute('data-foot', 'updated', { timeout: 30_000 })
  await columnAt(panel, width)
  for (const c of [vine, bed]) {
    await expect(c).toHaveAttribute('data-ack-stay-box', '', { timeout: 30_000 })
    await expect(saysThrough(c)).toContainText('Acknowledged')
  }
  await expect(mulch).not.toHaveAttribute('data-ack-stay-box', '')
  // The lighter look drew each as one row, opened here: that row stands over the card from now on.
  const now = LIGHT_RUN ? await cardRects(hist) : before
  expect(await cardRects(hist), `${width} px, grey after the reload`).toEqual(now)
  expect(await emptyFoots(hist)).toEqual([])
  // Undo brings each back white, with its Acknowledge, in place.
  for (const c of [vine, bed]) {
    await c.scrollIntoViewIfNeeded()
    await c.getByTestId('thread-ack-stay-undo').click()
    await expect(c).not.toHaveAttribute('data-ack-stay-box', '')
    await expect(c.getByTestId('chat-thread-card-ack')).toBeVisible()
    expect(await cardRects(hist), `${width} px, after the Undo on ${await c.getAttribute('data-thread-id')}`).toEqual(now)
  }
  await expect.poll(() => markedThreads(request)).toEqual(marksBefore)
  expect(await emptyFoots(hist)).toEqual([])
  expect(errors).toEqual([])
}

for (const width of [337, 800]) {
  test(`at a ${width} px column his Acknowledge on an older card and on a working card greys each alone in place, holds through a reload, and Undo brings it back white; nothing moves`, async ({ page, request }) => {
    await pressWalk(page, request, width)
  })
}
