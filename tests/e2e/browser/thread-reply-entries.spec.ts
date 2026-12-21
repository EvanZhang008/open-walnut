/**
 * The card is the conversation (experiment threads_reply_is_card, phase 2;
 * web/src/components/org/thread-reply-entries.tsx, src/core/org/thread-card-entries.ts): every
 * question of his whose answer he has not reacted to is drawn with its own answer whole, oldest
 * first, each with its own Acknowledge; no separate description over them; the conversation folds
 * only what is not drawn above ("Earlier").
 *
 *  1. Three questions typed apart, each answered by its own reply's part: three entries in order,
 *     the long one whole with no Show all (2026-12-04: an open card shows everything by itself), the
 *     description inside the last; "Acknowledge all · 3".
 *  2. One reply that spoke for two threads, filed as each thread's part: each card shows its own
 *     words, never the other's, and no "one reply to this and another thread".
 *  3. A thread waiting on his decision with an unread earlier answer: that answer has its own
 *     Acknowledge; the ask and its choices stay.
 *  4. The card above the chat draws the same entries.
 *  5. Acknowledge on the middle entry: it greys in place, then goes under Earlier, the others stay,
 *     nothing above it moves, the thread stays answered (also after a reload). Acknowledge all: the
 *     card greys in place, then leaves.
 * Every Acknowledge greys what it read in place (part of Threads, once threads_ack_stays): it leaves
 * when the list's timer runs out (letGo runs it out now), in the one close motion.
 *  6. Dark, and 800 wide.
 *  7. Ask, read, ask again (phase 2b): q1, a1, then q2 a minute after a1, a2, then q3, a3: three
 *     entries, Acknowledge on a1 leaves a2 and a3; the same exchanges stored before the mark read as
 *     before (only a3). A Follow up typed on a card with the switch on in the server's config is
 *     filed with the mark and writes no receipt on the answer above it (a real send).
 *  8. A holding part (phase 2b): q1 answered, q2 only on holding words (a part from a line still at
 *     work, `interim`) on a card the node still works on, shown as overdue: q2 drawn as still
 *     waiting with the holding words, no Acknowledge on the card at work. On a card the node calls
 *     answered (review round 3, M3) the held question still waits, drawn beside the answered one;
 *     the card is no finished one, and its Acknowledge reads the answer and leaves the card open
 *     with the held question. Seeded as the write side stores it
 *     (`answer: { text, at, part: true, interim: true }`).
 * 10. With the close motion: the answer he acknowledged alone greys in place; at the timer it fades
 *     where it stands and the rest of the card closes up; when the card is acknowledged too, the two
 *     leave together at the timer and only the card's close plays, the answer going with it.
 *  9. The card above the chat at 1440, 1100 and 800 wide and in a short top (review round 2, S2):
 *     no button cut at an edge, read once the top has settled at that size; a list with more below
 *     its end fades and offers Show all, and so does a list a short room hides whole; no
 *     word block faded over its first line, three lines of the answer clear in a full room
 *     (top-word-fade.ts), and the Earlier fold left to the "N earlier answers" line.
 *
 * Seeded: the part under each message of his is the write side's shape (a reply's part filed as the
 * answer under the messages it answered), written straight into the node's threads file before its
 * first read, until that side is merged. The switches are pinned on the page (page-flags.ts) and held
 * on in the server's config for the whole spec (server-flags.ts holdServerFlags): the server reads a
 * follow-up's reading-nothing mark only with the switch in force (review round 3, S3), so an
 * Acknowledge of what the page drew needs the same reading there. The marked follow-ups of case 7's
 * first thread are seeded in the shape that send writes.
 */
import fs from 'node:fs'
import { FOR_INFO_LABEL } from '../../../src/core/org/thread-group-label'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { CHROMIUM_SILENT } from './pw-silence'
import { contrastOf, removeTask, send, shotTo } from './thread-reply-card-helpers'
import { fadedOverFirstLine, topFades } from './top-word-fade'
import { afterRest } from './thread-close-motion-helpers'
import { endTimer } from './thread-leave-stay-helpers'
import { COVER_OPACITY } from '../../../web/src/components/org/close-motion'
import { machineQuiet } from './cpu-reference'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Gate entries ${STAMP}`
const shot = shotTo(`${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/replydesc/shots/phase2`)
const shot2 = shotTo(`${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/replydesc/shots/round2`)
const shotUi = shotTo(`${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/replydesc/shots/ui-fixes`)
const shotR1 = shotTo(`${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/unread-reply/r1`)
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_one_card']
/**
 * Held off on the page by name: the stack of boxes (threads_card_boxes) draws these cards another way, and
 * a spec that walks production's switches holds it on in the shared server's config meanwhile.
 */
const OFF = ['threads_card_boxes']
/** The switches the server reads for the marks and the Acknowledge, held on for the spec. */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true }
let releaseServer: RestoreServerFlags | undefined
const made: string[] = []
const lead = { task: '', sid: '' }
const T = { five: 'th-00000000e010', work: 'th-00000000e011', pre: 'th-00000000e012', note: 'th-00000000e013', three: 'th-00000000e001', gates: 'th-00000000e002', paint: 'th-00000000e003', needs: 'th-00000000e004', again: 'th-00000000e005', before: 'th-00000000e006', real: 'th-00000000e007', holding: 'th-00000000e008', heldDone: 'th-00000000e009', asked: 'th-00000000e014', ackedThen: 'th-00000000e015', workWords: 'th-00000000e016', motion: 'th-00000000e017', motionAll: 'th-00000000e018' }
const HOLD = 'Checking the farm shop\'s stock of latches now; back with it shortly.'
const R1 = 'The north gate and the barn gate need new hinges.'
const R2 = 'The farm shop has them; it delivers on Thursdays.'
const R3 = 'Ordered two hinges and a latch, for Thursday.'

const ROWS = Array.from({ length: 16 }, (_, i) => `| Gate ${i + 1} | ${i % 3 ? 'hinges fine' : 'new hinges'} | ${i % 2 ? 'north field' : 'south field'} |`).join('\n')
const A1 = 'Two gates need new hinges: the north gate and the gate by the barn. The others swing true.'
const A2 = 'The farm shop has the heavy hinges in stock and delivers on Thursdays; an order after Wednesday waits a week.'
const A3 = ['**Ordered:** ten heavy hinges and one latch, for Thursday.', '', 'Every gate as it stands:', '', '| Gate | State | Where |', '| --- | --- | --- |', ROWS, '', 'The latch is for the north field gate, which the wind opens.'].join('\n')
const GATES = 'Gates: the hinges are ordered for Thursday.'
const PAINT = 'Paint: both green tins came this morning, and the shop kept the receipt.'
const EARLY = 'The south field gates were found open on Monday; the hinges looked worn.'
/** UI fixes after the proof: five answers, a card at work with two answers and a held question, a card from before the switch, an earlier note. */
// The newest answer runs over several lines and its question wraps at 800: the top's short room must
// still show the answer's first lines clear of the fade (2026-12-03 review).
const FIVE = ['Two gates need new hinges.', 'The farm shop has them.', 'They deliver on Thursdays.', 'Ten hinges cost forty dollars.', 'Ordered for Thursday, with a latch. The shop packs ten heavy hinges and one spring latch in a single box, and the driver leaves it at the barn door when nobody is in. The hinges take the old screw holes on the north gate; the barn gate needs two new holes on its lower rail. The latch goes on the north field gate, which the wind opens, at the height of the top rail.']
const FIVE_ASKED = (i: number) => i === 4 ? 'Gate question 5: which hinges and which latch should we order for the north gate and the barn gate, and on which day will they arrive at the farm?' : `Gate question ${i + 1}?`
const OLD_SUMMARY = 'Looked at the gates; the order comes next.'
const NEWER = 'The hinges are ordered; the shop delivers Thursday morning.'
const EARLIER_NOTE = 'The barn gate was rehung on Monday.'
const HOLD2 = 'Asking the timber yard for a price now; back with it shortly.'
/** Words for him above a waiting line: the node asks which gate he means (over the bare cut, BARE_HOLD_MAX). */
const ASKED = 'There are two gates you might mean: the north gate by the barn, which needs new hinges, and the south gate by the road, which needs a latch. Which one first?'
/** Words for him above a working line, on his question of the shed paint. */
const SHED = 'The shed door takes two coats: the green from the farm shop covers in one if the old paint is sanded first. I am sanding it this afternoon and will paint tomorrow morning.'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 }, launchOptions: { args: CHROMIUM_SILENT, ignoreDefaultArgs: ['--hide-scrollbars'] } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const cardIn = (root: Locator | Page, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  // A project with open work has a lead to contact.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Hinges ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const m = (id: string, minAgo: number, text: string, answer?: [string, number]) => ({ id, at: at(minAgo), text, via: 'chat', ...(answer ? { answer: { text: answer[0], at: at(answer[1]) } } : {}) })
  const threads = [
    {
      // Typed apart before the first answer came; each answered by its own reply's part; the last part is the description.
      id: T.three, title: `Hinges for the gates ${STAMP}`, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(250),
      reply: A3, replyAt: at(250), replyIs: 'reply', latest: 'Result: hinges and a latch ordered', latest_at: at(250),
      messages: [m('tm-00000000e011', 300, 'Which gates need new hinges?', [A1, 290]), m('tm-00000000e012', 299, 'Where do we get them, and when?', [A2, 270]), m('tm-00000000e013', 298, 'Then order them, and a latch for the north gate.', [A3, 250])],
    },
    // One reply spoke for both: each thread's message carries its own part.
    { id: T.gates, title: `Gate order ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(180), reply: GATES, replyAt: at(180), replyIs: 'reply', messages: [m('tm-00000000e021', 200, 'Did the gate order go out?', [GATES, 180])] },
    { id: T.paint, title: `Fence paint ${STAMP}`, titled: true, state: 'answered', createdAt: at(199), updatedAt: at(180), reply: PAINT, replyAt: at(180), replyIs: 'reply', messages: [m('tm-00000000e031', 199, 'And did the paint come?', [PAINT, 180])] },
    {
      // Waiting on his decision, with an answer of before it he has not read.
      id: T.needs, title: `Barn roof ${STAMP}`, titled: true, state: 'needs', createdAt: at(150), updatedAt: at(100),
      ask: 'Repair the barn roof now or after the harvest?', reply: 'Repair now or after the harvest? I recommend now: two tiles are loose and rain is due.', replyAt: at(100),
      options: [{ id: 'op-now', label: 'Repair now', recommended: true }, { id: 'op-later', label: 'After the harvest' }],
      messages: [m('tm-00000000e041', 150, 'How bad is the barn roof?', [EARLY, 140])],
    },
    // Ask, read, ask again: each follow-up typed a minute or more after the answer above it, filed as reading nothing.
    {
      id: T.again, title: `Yard gate hinges ${STAMP}`, titled: true, state: 'answered', createdAt: at(120), updatedAt: at(112), reply: R3, replyAt: at(112), replyIs: 'reply',
      messages: [
        { ...m('tm-00000000e051', 120, 'Which yard gates need hinges?', [R1, 119]), readsNothing: true },
        { ...m('tm-00000000e052', 117, 'Where do we get them?', [R2, 116]), readsNothing: true },
        { ...m('tm-00000000e053', 113, 'Then order them, and a latch.', [R3, 112]), readsNothing: true },
      ],
    },
    // The same, as stored before the mark existed: each follow-up reads the answer above it, as before.
    {
      id: T.before, title: `Orchard gate hinges ${STAMP}`, titled: true, state: 'answered', createdAt: at(110), updatedAt: at(102), reply: R3, replyAt: at(102), replyIs: 'reply',
      messages: [m('tm-00000000e061', 110, 'Which orchard gates need hinges?', [R1, 109]), m('tm-00000000e062', 107, 'Where do we get them?', [R2, 106]), m('tm-00000000e063', 103, 'Then order them, and a latch.', [R3, 102])],
    },
    // One question answered; case 7 types the follow-up on it.
    // q1 answered by its part, q2 only on holding words: as the write side stores a part from a line at work.
    {
      id: T.holding, title: `Latch for the north gate ${STAMP}`, titled: true, state: 'working', createdAt: at(80), updatedAt: at(76), reply: HOLD, replyAt: at(76), replyIs: 'reply',
      messages: [
        { ...m('tm-00000000e081', 80, 'Which gates need a latch?', [R1, 79]), readsNothing: true, answer: { text: R1, at: at(79), part: true } },
        { ...m('tm-00000000e082', 77, 'Does the shop have one?'), readsNothing: true, answer: { text: HOLD, at: at(76), part: true, interim: true } },
      ],
    },
    // q1 held, then q2 answered and the card answered: q1's holding words are an earlier exchange (M1).
    {
      id: T.heldDone, title: `Hinge pins ${STAMP}`, titled: true, state: 'answered', createdAt: at(70), updatedAt: at(64), reply: R2, replyAt: at(64), replyIs: 'reply',
      messages: [
        { ...m('tm-00000000e091', 70, 'How long are the hinge pins?'), readsNothing: true, answer: { text: HOLD, at: at(69), part: true, interim: true } },
        { ...m('tm-00000000e092', 66, 'Where do we get them?'), readsNothing: true, answer: { text: R2, at: at(64), part: true } },
      ],
    },
    // Five questions, each with its own unread answer (U2: the card above the chat shows the newest first).
    {
      id: T.five, title: `Gate hardware ${STAMP}`, titled: true, state: 'answered', createdAt: at(60), updatedAt: at(50), reply: FIVE[4], replyAt: at(50), replyIs: 'reply',
      messages: FIVE.map((a, i) => ({ ...m(`tm-00000000e1${i}0`, 60 - i * 2, FIVE_ASKED(i)), readsNothing: true, answer: { text: a, at: at(59 - i * 2), part: true } })),
    },
    // A card at work: two answers he has not read and a third question on holding words (U1).
    {
      id: T.work, title: `Fence work ${STAMP}`, titled: true, state: 'working', createdAt: at(48), updatedAt: at(41), reply: HOLD2, replyAt: at(41), replyIs: 'reply',
      messages: [
        { ...m('tm-00000000e201', 48, 'Which posts for the fence?'), readsNothing: true, answer: { text: R1, at: at(47), part: true } },
        { ...m('tm-00000000e202', 46, 'How far apart?'), readsNothing: true, answer: { text: R2, at: at(45), part: true } },
        { ...m('tm-00000000e203', 42, 'Where do we buy them?'), readsNothing: true, answer: { text: HOLD2, at: at(41), part: true, interim: true } },
      ],
    },
    // Answered with words for him under a waiting line: his question still waits, the card is his to read.
    {
      id: T.asked, title: `Gate parts ${STAMP}`, titled: true, state: 'pending', createdAt: at(58), updatedAt: at(56), reply: ASKED, replyAt: at(56), replyIs: 'reply',
      messages: [{ ...m('tm-00000000e501', 58, 'Order the parts for the gate'), readsNothing: true, answer: { text: ASKED, at: at(56), part: true, interim: true } }],
    },
    // He acknowledged the card while it waited; the reply with words for him came after (review r1, S1).
    // Minutes ago, so the 10-minute rule (thread-ack.ts settleKnown) has not placed it by its test.
    {
      id: T.ackedThen, title: `Gate latch size ${STAMP}`, titled: true, state: 'pending', createdAt: at(3), updatedAt: at(1), reply: ASKED, replyAt: at(1), replyIs: 'reply', ackedAt: at(2),
      messages: [{ ...m('tm-00000000e601', 3, 'Which latch fits the gate?'), readsNothing: true, answer: { text: ASKED, at: at(1), part: true, interim: true } }],
    },
    // Words for him above a working line: the card reads Working.
    {
      id: T.workWords, title: `Shed paint ${STAMP}`, titled: true, state: 'working', createdAt: at(53), updatedAt: at(52), reply: SHED, replyAt: at(52), replyIs: 'reply',
      messages: [{ ...m('tm-00000000e701', 53, 'Paint the shed door green'), readsNothing: true, answer: { text: SHED, at: at(52), part: true, interim: true } }],
    },
    // Written before the switch: his question, a stored description written after it (unread), then
    // the whole answer, newer than the description (U3 a).
    { id: T.pre, title: `Gate order before ${STAMP}`, titled: true, state: 'answered', createdAt: at(40), updatedAt: at(34), reply: OLD_SUMMARY, replyAt: at(37), messages: [m('tm-00000000e301', 38, 'Is the order in?', [NEWER, 34])] },
    // A reply with its earlier note written into its end (U3 b).
    { id: T.note, title: `Gate order note ${STAMP}`, titled: true, state: 'answered', createdAt: at(32), updatedAt: at(30), reply: `${NEWER}\n\n**Earlier on this card:** ${EARLIER_NOTE}`, replyAt: at(30), messages: [m('tm-00000000e401', 31, 'And the barn gate?', [NEWER, 30])] },
    // With the close motion (case 10): three answers, the middle one acknowledged alone; two, the first alone, then the card.
    {
      id: T.motion, title: `Hinges for the sheds ${STAMP}`, titled: true, state: 'answered', createdAt: at(40), updatedAt: at(31), reply: R2, replyAt: at(31), replyIs: 'reply',
      messages: [m('tm-00000000e811', 40, 'Which sheds need new hinges?', [A1, 35]), m('tm-00000000e812', 39, 'Where do we get them?', [A2, 33]), m('tm-00000000e813', 38, 'And when can they come?', [R2, 31])],
    },
    {
      id: T.motionAll, title: `Latches for the sheds ${STAMP}`, titled: true, state: 'answered', createdAt: at(27), updatedAt: at(22), reply: R2, replyAt: at(22), replyIs: 'reply',
      messages: [m('tm-00000000e821', 27, 'Which sheds need latches?', [R1, 24]), m('tm-00000000e822', 26, 'Where do we get them?', [R2, 22])],
    },
    { id: T.real, title: `Field gate hinges ${STAMP}`, titled: true, state: 'answered', createdAt: at(90), updatedAt: at(89), reply: R1, replyAt: at(89), replyIs: 'reply', messages: [m('tm-00000000e071', 90, 'Which field gates need hinges?', [R1, 89])] },
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page, flags: readonly string[] = ON): Promise<Locator> {
  await isolateUiPrefs(page)
  // The close motion plays under automation only when the page asks for it (motion.ts).
  if (flags.includes('threads_close_motion')) await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, flags, OFF)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  return page.getByTestId('org-rail')
}

const entriesOf = (card: Locator) => card.getByTestId('org-thread-entry')
const entryOf = (card: Locator, id: string) => card.locator(`[data-testid="org-thread-entry"][data-entry="${id}"]`)
/** What his Acknowledge greyed in place leaves now: the list's timer run out (thread-leave-stay-helpers.ts endTimer). */
async function letGo(page: Page): Promise<void> {
  expect(await endTimer(page), 'something greyed waits for the timer').toBeGreaterThan(0)
}

/**
 * How the top's entries list shows its words, read twice three frames apart: `moving` while the
 * room or the read still changes, else `whole` (nothing below its end), `faded` (more below, marked
 * data-clipped so it fades there), `hidden` (a short room hides it whole) or `cut` (more below with
 * no mark: a hard cut, the bug the mark exists to prevent).
 */
function settledWords(top: Locator): Promise<string> {
  return top.evaluate(async (el) => {
    const read = () => {
      const list = el.querySelector<HTMLElement>('[data-testid="org-thread-entries"]')
      const room = el.closest<HTMLElement>('[data-room]')?.dataset.room ?? ''
      if (!list || !list.getClientRects().length) return `${room}:hidden`
      if (list.scrollHeight - list.clientHeight <= 1) return `${room}:whole`
      return `${room}:${list.dataset.clipped === 'true' ? 'faded' : 'cut'}`
    }
    const before = read()
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r))
    const after = read()
    return before === after ? after.split(':')[1]! : 'moving'
  })
}

test('three questions asked apart: three entries in order, each answer whole, the description inside the last', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  const rail = await openLead(page)
  const card = cardIn(rail, T.three)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(entriesOf(card)).toHaveCount(3)
  expect(await entriesOf(card).evaluateAll((els) => els.map((e) => e.getAttribute('data-entry')))).toEqual(['tm-00000000e011', 'tm-00000000e012', 'tm-00000000e013'])
  // His words, numbered, then the answer whole in its box.
  await expect(entriesOf(card).nth(0).getByTestId('org-thread-message')).toContainText('Which gates need new hinges?')
  await expect(entriesOf(card).nth(0).getByTestId('org-thread-reply')).toHaveText(A1)
  await expect(entriesOf(card).nth(1).getByTestId('org-thread-reply')).toHaveText(A2)
  // The long one whole, no Show all: an open card shows everything by itself (2026-12-04).
  const third = entriesOf(card).nth(2)
  await expect(third.getByTestId('org-thread-desc')).not.toHaveAttribute('data-text-fold')
  await expect(third.getByTestId('org-thread-desc-more')).toHaveCount(0)
  expect(await third.getByTestId('org-thread-desc').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  // No description apart: every box is an entry's, and nothing of the conversation is left to fold.
  await expect(card.getByTestId('org-thread-desc')).toHaveCount(3)
  await expect(card.locator('[data-testid="org-thread-desc"]:not([data-testid="org-thread-entry"] *)')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-history')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-unread-toggle')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-asked')).toHaveCount(0)
  // Each its own quiet Acknowledge; the card's own reads Acknowledge all.
  await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(3)
  await expect(card.getByTestId('org-thread-ack')).toHaveText('Acknowledge all · 3')
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'three-entries')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  const meta = entriesOf(card).nth(0).locator('.org-thread-entry-by')
  const dark = { meta: await contrastOf(meta), words: await contrastOf(entriesOf(card).nth(0).getByTestId('org-thread-reply').locator('p').first()) }
  console.log('dark contrast, entries', JSON.stringify(dark))
  expect(dark.meta).toBeGreaterThanOrEqual(4.5)
  expect(dark.words).toBeGreaterThanOrEqual(7)
  await shot(card, 'three-entries-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  expect(await contrastOf(meta)).toBeGreaterThanOrEqual(4.5)
  // 800 wide: the same entries, nothing over its neighbour.
  await page.setViewportSize({ width: 800, height: 900 })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await card.scrollIntoViewIfNeeded()
  const boxes = await entriesOf(card).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, right: r.right } }))
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 1)
  const cardRight = (await card.boundingBox())!
  for (const b of boxes) expect(b.right).toBeLessThanOrEqual(cardRight.x + cardRight.width + 1)
  await shot(card, 'three-entries-800')
  expect(errors).toEqual([])
})

test('one reply for two threads: each card its own part, no shared label', async ({ page }) => {
  const rail = await openLead(page)
  for (const [id, own, other] of [[T.gates, GATES, PAINT], [T.paint, PAINT, GATES]] as const) {
    const card = cardIn(rail, id)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(entriesOf(card)).toHaveCount(1)
    await expect(card.getByTestId('org-thread-reply')).toHaveText(own)
    await expect(card).not.toContainText(other)
    await expect(card).not.toContainText('one reply to this and another thread')
    // One entry: the card's own Acknowledge, as before.
    await expect(card.getByTestId('org-thread-entry-ack')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-ack')).toHaveText('Acknowledge')
  }
  await cardIn(rail, T.gates).scrollIntoViewIfNeeded()
  await shot(rail.locator('[data-testid="org-thread-list"], [data-testid="org-thread-groups"]').first(), 'two-threads-one-reply')
})

test('a decision with an unread earlier answer: that answer is acknowledged alone, the ask and its choices stay', async ({ page }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.needs)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(entriesOf(card)).toHaveCount(2)
  const first = entriesOf(card).nth(0)
  await expect(first.getByTestId('org-thread-reply')).toHaveText(EARLY)
  await expect(first.getByTestId('org-thread-entry-ack')).toHaveCount(1)
  // The question's own entry is answered by its choices, not acknowledged.
  await expect(entriesOf(card).nth(1).getByTestId('org-thread-entry-ack')).toHaveCount(0)
  // Its head says it asks him (phase 2b, point 4), never "update".
  await expect(entriesOf(card).nth(1).getByTestId('org-thread-entry-head')).toHaveText(/ asks$/)
  await expect(card.getByRole('button', { name: /Repair now/ })).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'decision-before')
  await first.getByTestId('org-thread-entry-ack').click()
  // It greys in place, "Acknowledged" where its Acknowledge was; the card is not greyed, its ask and choices stay live.
  const read = entryOf(card, 'tm-00000000e041')
  await expect(read).toHaveAttribute('data-ack-stay-box', '')
  await expect(read.getByRole('status')).toHaveText('Acknowledged')
  await expect(entriesOf(card)).toHaveCount(2)
  await expect(card).not.toHaveAttribute('data-ack-stay', '')
  await expect(card.getByRole('button', { name: /Repair now/ })).toBeEnabled()
  // The timer runs out: that answer goes under Earlier, the ask and its choices stay.
  await letGo(page)
  await expect(entriesOf(card)).toHaveCount(1)
  await expect(card).toHaveAttribute('data-state', 'needs')
  await expect(card.getByRole('button', { name: /Repair now/ })).toBeVisible()
  await expect(card.getByRole('button', { name: /After the harvest/ })).toBeVisible()
  await expect(card.getByTestId('org-thread-history')).toContainText('Earlier')
  await shot(card, 'decision-after')
})

test('the card above the chat draws the same entries', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...ON, 'top_thread'], OFF)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  if (await chip.isVisible().catch(() => false) && (await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 30_000 })
  for (let i = 0; i < 14 && (await top.getAttribute('data-thread-id')) !== T.five; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', T.five)
  const card = top.getByTestId('org-thread')
  // U2: compact, the newest unread entry alone, under one quiet line for the four others.
  await expect(entriesOf(card)).toHaveCount(1)
  await expect(entriesOf(card).nth(0)).toHaveAttribute('data-entry', 'tm-00000000e140')
  await expect(entriesOf(card).nth(0).getByTestId('org-thread-reply')).toHaveText(FIVE[4])
  const others = card.getByTestId('org-thread-earlier-answers')
  await expect(others).toHaveText('4 earlier answers')
  expect((await others.boundingBox())!.y).toBeLessThan((await entriesOf(card).nth(0).boundingBox())!.y)
  await card.scrollIntoViewIfNeeded()
  await shotUi(top, 'compact-top-five')
  // The list gives way inside the top, scrolling itself; the chat's room is kept.
  const fit = await top.evaluate((el) => ({ runsOver: el.scrollHeight > el.clientHeight + 1, list: getComputedStyle(el.querySelector('[data-testid="org-thread-entries"]')!).overflowY }))
  expect(fit.runsOver).toBe(false)
  expect(['auto', 'scroll']).toContain(fit.list)
  await shot(top, 'chat-top-entries')
  // Review round 2, S2: at each width no button is cut at an edge; a list with more below its end
  // fades there and the bar offers Show all.
  // A short top too (2026-12-03 review: the question took the list's room, the answer lay under the fade).
  for (const [width, height] of [[1440, 900], [1100, 900], [800, 900], [800, 760], [1100, 640]] as const) {
    await page.setViewportSize({ width, height })
    await expect(entriesOf(card)).toHaveCount(1)
    // Read once the top has settled at this size: it fits its room in the frame after a resize
    // (SessionActionStrip useTopRoom) and marks its cut blocks then (TopThread useClippedWords). A
    // read in between saw the old room's list run over and, a moment later, the new room hide it and
    // drop its mark (2026-12-05, red at 800 x 760 on a loaded host).
    let words = ''
    await expect.poll(async () => (words = await settledWords(top)), { message: `${width} x ${height}: the list's words cut with no fade` }).toMatch(/^(whole|faded|hidden)$/)
    // Words it holds and does not show whole (faded at the list's end, or the list hidden by a short room): the bar offers Show all.
    if (words !== 'whole') await expect(top.getByTestId('top-thread-whole')).toBeVisible()
    await expect.poll(() => top.evaluate((el) => {
      const cut: string[] = []
      for (const b of el.querySelectorAll<HTMLElement>('button')) {
        const r = b.getBoundingClientRect()
        if (!r.width || !r.height) continue
        let clip: DOMRect | null = el.getBoundingClientRect()
        for (let p = b.parentElement; p && p !== el; p = p.parentElement) {
          if (!/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowY)) continue
          // A block with more below its end fades there (data-clipped): its words never end in a hard cut.
          clip = p.dataset.clipped === 'true' ? null : p.getBoundingClientRect()
          break
        }
        if (!clip) continue
        const inside = r.top >= clip.top - 0.5 && r.bottom <= clip.bottom + 0.5 && r.left >= clip.left - 0.5 && r.right <= clip.right + 0.5
        const outside = r.bottom <= clip.top + 0.5 || r.top >= clip.bottom - 0.5
        if (!inside && !outside) cut.push(b.textContent?.trim() || b.getAttribute('aria-label') || b.className)
      }
      return cut
    }), { message: `${width} wide: a button cut at an edge` }).toEqual([])
    // No word block is faded over its first line; with the room in full, three lines of the answer read clear.
    await expect.poll(() => fadedOverFirstLine(top), { message: `${width} x ${height}: a block faded over its first line` }).toEqual([])
    const room = await panel.getByTestId('session-top').getAttribute('data-room')
    const reads = await topFades(top)
    if (process.env.WALNUT_TASK_DIR) fs.mkdirSync(`${process.env.WALNUT_TASK_DIR}/scratch/replydesc/shots/round2`, { recursive: true })
    if (process.env.WALNUT_TASK_DIR) fs.appendFileSync(`${process.env.WALNUT_TASK_DIR}/scratch/replydesc/shots/round2/fade-reads.jsonl`, `${JSON.stringify({ width, height, room, reads })}\n`)
    const entriesFade = reads.find((r) => r.block === 'org-thread-entries')
    if (entriesFade && room === 'full') expect(entriesFade.clearLines, `${width} x ${height}: answer lines above the fade`).toBeGreaterThanOrEqual(3)
    // Compact: the "N earlier answers" line opens the card whole, so the Earlier fold leaves it.
    await expect(card.getByTestId('org-thread-history')).toHaveCount(0)
    await shot2(top, `chat-top-entries-${width}x${height}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  // It opens like the card's other opening lines: the same disclosure, with its chevron.
  await expect(others).toHaveClass(/\bwn-disclosure\b/)
  await expect(others.locator('svg').first()).toBeVisible()
  // The line opens the card whole, its five entries in asking order.
  await others.click()
  const whole = page.locator(`[data-testid="org-thread"][data-thread-id="${T.five}"]:not([data-copy])`).filter({ hasNot: page.getByTestId('org-thread-earlier-answers') })
  await expect(whole.first()).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => entriesOf(whole.first()).evaluateAll((els) => els.map((e) => e.getAttribute('data-entry')))).toEqual(FIVE.map((_, i) => `tm-00000000e1${i}0`))
})

test('Acknowledge on the middle entry: it goes under Earlier, the others stay, nothing above moves; then Acknowledge all', async ({ page, request }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.three)
  await expect(entriesOf(card)).toHaveCount(3, { timeout: 30_000 })
  // Measured once the card's head is whole (its line drawn), not while it still settles.
  await expect(card.getByTestId('org-thread-tldr')).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  // In the card: the rail itself may scroll back when the card at its end grows shorter.
  const inCard = async () => Math.round((await entriesOf(card).nth(0).boundingBox())!.y - (await card.boundingBox())!.y)
  const firstAt = await inCard()
  await entriesOf(card).nth(1).getByTestId('org-thread-entry-ack').click()
  // It greys where it stands, nothing moves; at the timer it goes under Earlier.
  await expect(entryOf(card, 'tm-00000000e012')).toHaveAttribute('data-ack-stay-box', '')
  await expect(entriesOf(card)).toHaveCount(3)
  expect(await inCard()).toBe(firstAt)
  await letGo(page)
  await expect(entriesOf(card)).toHaveCount(2)
  expect(await entriesOf(card).evaluateAll((els) => els.map((e) => e.getAttribute('data-entry')))).toEqual(['tm-00000000e011', 'tm-00000000e013'])
  expect(await inCard()).toBe(firstAt)
  await expect(card).toHaveAttribute('data-state', 'answered')
  // Its line says it holds an answer he acknowledged (U6), so the gap in the numbers reads.
  await expect(card.getByTestId('org-thread-history')).toHaveText(/^Earlier · 1 message, 1 acknowledged$/)
  await expect(card.getByTestId('org-thread-ack')).toHaveText('Acknowledge all · 2')
  await shot(card, 'after-middle-ack')
  // The server has it: read again, the same.
  await expect.poll(async () => {
    const t = ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Array<{ id: string; closed?: unknown; messages: Array<{ id: string; readAt?: string }> }>).find((x) => x.id === T.three)!
    return { closed: !!t.closed, read: t.messages.filter((m) => m.readAt).map((m) => m.id) }
  }).toEqual({ closed: false, read: ['tm-00000000e012'] })
  // Earlier holds it, whole.
  await card.getByTestId('org-thread-history').click()
  await expect(card.getByTestId('org-thread-messages').locator('[data-message-id="tm-00000000e012"]')).toBeVisible()
  await expect(card.getByTestId('org-thread-messages')).toContainText('The farm shop has the heavy hinges in stock')
  await card.getByTestId('org-thread-history').click()
  // Acknowledge all: the card greys in place, then leaves at the timer; the thread closes as his Acknowledge always did.
  await card.getByTestId('org-thread-ack').click()
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await letGo(page)
  await expect(cardIn(rail, T.three)).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(async () => {
    const t = ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Array<{ id: string; closed?: { how: string }; ackedAt?: string }>).find((x) => x.id === T.three)
    return t ? (t.closed?.how ?? (t.ackedAt ? 'acked-at-work' : 'open')) : 'gone'
  }).not.toBe('open')
})

test('ask, read, ask again: every answer stays an entry until he acknowledges it; data from before the mark reads as before', async ({ page }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.again)
  await expect(entriesOf(card)).toHaveCount(3, { timeout: 30_000 })
  expect(await entriesOf(card).evaluateAll((els) => els.map((e) => e.getAttribute('data-entry')))).toEqual(['tm-00000000e051', 'tm-00000000e052', 'tm-00000000e053'])
  await expect(entriesOf(card).nth(0).getByTestId('org-thread-reply')).toHaveText(R1)
  await expect(entriesOf(card).nth(1).getByTestId('org-thread-reply')).toHaveText(R2)
  await expect(card.getByTestId('org-thread-ack')).toHaveText('Acknowledge all · 3')
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'ask-read-ask-again')
  // The same exchanges stored before the mark: each follow-up read the answer above it, so only a3.
  const before = cardIn(rail, T.before)
  await expect(entriesOf(before)).toHaveCount(1)
  await expect(entriesOf(before).nth(0)).toHaveAttribute('data-entry', 'tm-00000000e063')
  await expect(before.getByTestId('org-thread-history')).toHaveText(/^Earlier · 2 messages$/)
  await before.scrollIntoViewIfNeeded()
  await shot(before, 'stored-before-the-mark')
  // Acknowledge on a1: it greys in place and leaves at the timer; a2 and a3 stay.
  await entriesOf(card).nth(0).getByTestId('org-thread-entry-ack').click()
  await expect(entryOf(card, 'tm-00000000e051')).toHaveAttribute('data-ack-stay-box', '')
  await letGo(page)
  await expect(entriesOf(card)).toHaveCount(2)
  expect(await entriesOf(card).evaluateAll((els) => els.map((e) => e.getAttribute('data-entry')))).toEqual(['tm-00000000e052', 'tm-00000000e053'])
  await card.scrollIntoViewIfNeeded()
  await shot(card, 'ask-read-ask-again-after-a1')
})

test('a holding part is no answer: its question still waits on a card at work and on an answered card, whose Acknowledge puts it back to work', async ({ page }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.holding)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(entriesOf(card)).toHaveCount(1)
  await expect(entriesOf(card).nth(0)).toHaveAttribute('data-entry', 'tm-00000000e081')
  const hold = card.getByTestId('org-thread-entry-holding')
  await expect(hold).toHaveCount(1)
  await expect(hold.getByTestId('org-thread-message')).toContainText('Does the shop have one?')
  await expect(hold.getByTestId('org-thread-reply')).toHaveText(HOLD)
  await expect(hold).toContainText('working on it')
  // A card still at work: no Acknowledge of the card; the answer he has not read has its own (U1),
  // and the held question's row says it still waits.
  await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
  await expect(entriesOf(card).nth(0).getByTestId('org-thread-entry-ack')).toHaveCount(1)
  await expect(hold.getByTestId('org-thread-entry-waits')).toHaveText('Still waiting for its answer')
  await expect(card.getByTestId('org-thread-overdue')).toContainText('still waits')
  // Neither is folded under Earlier: both are drawn.
  await expect(card.getByTestId('org-thread-history')).toHaveCount(0)
  await card.scrollIntoViewIfNeeded()
  await shot2(card, 'holding-part-working')

  // The node calls it answered (review round 3, M3): the held question still waits beside the
  // answered one, the card is no finished one (its word is For your information, never Done), and its
  // Acknowledge reads the answer and puts it back to working: the node owes him.
  const done = cardIn(rail, T.heldDone)
  await expect(done).toBeVisible()
  await expect(entriesOf(done)).toHaveCount(1)
  await expect(entriesOf(done).nth(0)).toHaveAttribute('data-entry', 'tm-00000000e092')
  const held = done.getByTestId('org-thread-entry-holding')
  await expect(held).toHaveCount(1)
  await expect(held.getByTestId('org-thread-message')).toContainText('How long are the hinge pins?')
  await expect(held.getByTestId('org-thread-reply')).toHaveText(HOLD)
  await expect(done.getByTestId('org-thread-state')).toHaveAttribute('data-group', 'read')
  await expect(done.getByTestId('org-thread-state')).toContainText(FOR_INFO_LABEL)
  await expect(done.getByTestId('org-thread-state')).not.toContainText('Done')
  await expect(done.getByTestId('org-thread-ack')).toHaveText('Acknowledge')
  await done.scrollIntoViewIfNeeded()
  await shot2(done, 'holding-part-answered')
  await done.getByTestId('org-thread-ack').click()
  // It greys in place, as at his press, until the timer; the thread is worked on again at once.
  await expect(done).toHaveAttribute('data-ack-stay', '')
  await expect.poll(async () => { const x = ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Array<{ id: string; state: string; closed?: unknown }>).find((y) => y.id === T.heldDone); return x ? { state: x.state, closed: x.closed ?? null } : null }, { timeout: 15_000 }).toEqual({ state: 'working', closed: null })
  // At the timer it goes to Working (folded at first: every list groups by state), where it is read.
  await letGo(page)
  const working = rail.locator('[data-testid="org-thread-group"][data-group="working"]')
  await expect(working).toHaveCount(1, { timeout: 15_000 })
  if ((await working.getAttribute('data-open')) !== 'true') await working.getByTestId('org-thread-group-head').click()
  if (await done.getByTestId('org-thread-folded').count()) await done.getByTestId('org-thread-show').click()
  await expect(entriesOf(done)).toHaveCount(0, { timeout: 15_000 })
  await expect(done).toBeVisible()
  await expect(done.getByTestId('org-thread-entry-holding')).toHaveCount(1)
  // Nothing left to acknowledge but the held question: no Acknowledge, the card stays, worked on again.
  await expect(done.getByTestId('org-thread-ack')).toHaveCount(0)
  await expect(done.getByTestId('org-thread-state')).toHaveAttribute('data-group', 'working')
  await done.scrollIntoViewIfNeeded()
  await shot2(done, 'holding-part-answered-acknowledged')
})

test('after the proof: every unread answer reads on its own, the node is named once, what came before folds under the answer', async ({ page }) => {
  const rail = await openLead(page)
  // U1: a card at work with two unread answers and a held question.
  const work = cardIn(rail, T.work)
  // A card at work with answers he has not read is in his sight, never in the folded "in progress"
  // line, and its word stays Working (the unread-reply rule: thread-view.ts hasUnreadReply).
  await expect(work).toBeVisible({ timeout: 30_000 })
  await expect(work.getByTestId('org-thread-state')).toContainText('Working')
  await expect(entriesOf(work)).toHaveCount(2)
  await expect(work.getByTestId('org-thread-entry-ack')).toHaveCount(2)
  await expect(work.getByTestId('org-thread-ack')).toHaveCount(0)
  await expect(work.getByTestId('org-thread-entry-holding').getByTestId('org-thread-entry-waits')).toHaveText('Still waiting for its answer')
  // U4: no entry footer names the node; the card says who it is from.
  for (const f of await work.locator('.org-thread-entry-by').allTextContents()) expect(f).not.toContain(PROJECT)
  await work.scrollIntoViewIfNeeded()
  await shotUi(work, 'working-two-unread-held')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  await shotUi(work, 'working-two-unread-held-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  // U4: the entries' Acknowledge line up on one edge at each width.
  for (const width of [1440, 1100, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(async () => new Set(await work.getByTestId('org-thread-entry-ack').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().right)))).size, { message: `${width} wide` }).toBe(1)
    await work.scrollIntoViewIfNeeded()
    if (width !== 1440) await shotUi(work, `working-two-unread-held-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  // His Acknowledge of one answer reads it and changes nothing else: it greys in place, then leaves at the timer.
  await entriesOf(work).nth(0).getByTestId('org-thread-entry-ack').click()
  await expect(entryOf(work, 'tm-00000000e201')).toHaveAttribute('data-ack-stay-box', '')
  await letGo(page)
  await expect(entriesOf(work)).toHaveCount(1)
  await expect.poll(async () => {
    const x = ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Array<{ id: string; state: string; closed?: unknown; messages: Array<{ readAt?: string; answer?: { interim?: boolean } }> }>).find((y) => y.id === T.work)
    return x ? { state: x.state, closed: x.closed ?? null, read: x.messages.map((m) => !!m.readAt), held: !!x.messages[2]?.answer?.interim } : null
  }, { timeout: 15_000 }).toEqual({ state: 'working', closed: null, read: [true, false, false], held: true })

  // U3 a: a card written before the switch, its stored description older than the answer.
  const pre = cardIn(rail, T.pre)
  await expect(entriesOf(pre)).toHaveCount(1)
  await expect(entriesOf(pre).nth(0).getByTestId('org-thread-reply')).toHaveText(NEWER)
  const toggle = pre.getByTestId('org-thread-previous-toggle')
  await expect(toggle).toHaveText('Previous summary')
  await expect(pre.getByTestId('org-thread-previous-text')).toHaveCount(0)
  expect((await toggle.boundingBox())!.y).toBeGreaterThan((await pre.locator('.org-thread-entry-meta').first().boundingBox())!.y)
  await pre.scrollIntoViewIfNeeded()
  await shotUi(pre, 'before-switch-previous-folded')
  await toggle.click()
  await expect(pre.getByTestId('org-thread-previous-text')).toContainText(OLD_SUMMARY)
  await shotUi(pre, 'before-switch-previous-opened')

  // U3 b: a reply with its earlier note: folded under the answer's footer, never running on from it.
  const note = cardIn(rail, T.note)
  await expect(entriesOf(note)).toHaveCount(1)
  await expect(entriesOf(note).nth(0).getByTestId('org-thread-reply')).toHaveText(NEWER)
  await expect(note.getByTestId('org-thread-earlier')).toHaveCount(0)
  await note.scrollIntoViewIfNeeded()
  await shotUi(note, 'earlier-note-folded')
  await note.getByTestId('org-thread-previous-toggle').click()
  await expect(note.getByTestId('org-thread-earlier')).toHaveText(`Earlier on this card: ${EARLIER_NOTE}`)
  await shotUi(note, 'earlier-note-opened')
})

/** The held row's footer and its Acknowledge, as he reads them (review r1, U1 and U2). */
async function heldRowReads(card: Locator, word: 'Waiting' | 'Working') {
  await expect(card.getByTestId('org-thread-state')).toContainText(word)
  const held = card.getByTestId('org-thread-entry-holding')
  await expect(held.getByTestId('org-thread-entry-waits')).toHaveText('Still waiting for its answer')
  // The footer never says something the card's word does not: "working on it" only on a card at work.
  if (word === 'Waiting') await expect(held.locator('.org-thread-entry-by')).not.toContainText('working on it')
  else await expect(held.locator('.org-thread-entry-by')).toContainText('working on it')
  // The card has no Acknowledge of its own (a card at work or waiting), so the row's is the primary one, with its title.
  await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
  const ack = held.getByTestId('org-thread-entry-ack')
  await expect(ack).toHaveText('Acknowledge')
  await expect(ack).toHaveAttribute('data-primary', '')
  await expect(ack).toHaveAttribute('title', 'Mark this reply as read. The question stays open until its answer comes.')
  // On its own line, under the footer, which never wraps at any width.
  const page = card.page()
  for (const width of [1440, 1100, 800]) {
    await page.setViewportSize({ width, height: 900 })
    const by = held.locator('.org-thread-entry-by')
    const line = await by.evaluate((e) => parseFloat(getComputedStyle(e).lineHeight) || 16)
    await expect.poll(async () => (await by.boundingBox())!.height, { message: `${width} wide: the footer wraps` }).toBeLessThan(line * 1.5)
    expect((await ack.boundingBox())!.y, `${width} wide: the Acknowledge is under the footer`).toBeGreaterThanOrEqual((await by.boundingBox())!.y + (await by.boundingBox())!.height - 1)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('a reply with words for him under a waiting line: in his sight, its word Waiting; his Acknowledge reads it and the question still waits', async ({ page }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.asked)
  // Not in the folded Waiting line: drawn for him, still reading Waiting, never Needs you.
  await expect(card).toBeVisible({ timeout: 30_000 })
  const held = card.getByTestId('org-thread-entry-holding')
  await expect(held.getByTestId('org-thread-reply')).toHaveText(ASKED)
  await heldRowReads(card, 'Waiting')
  await card.scrollIntoViewIfNeeded()
  await shotUi(card, 'waiting-words-for-him')
  await shotR1(card, 'waiting-card')
  await shotR1(rail, 'waiting-rail')
  await shotR1(page.getByTestId('org-detail'), 'waiting-pane')
  for (const width of [1100, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await card.scrollIntoViewIfNeeded()
    await shotR1(card, `waiting-card-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await held.getByTestId('org-thread-entry-ack').click()
  // Read only: the held question stays, the thread still waits, and the card leaves his sight once
  // the greyed card's timer runs out (it greys in place first).
  await expect.poll(async () => {
    const x = ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Array<{ id: string; state: string; shown: boolean; messages: Array<{ readAt?: string; answer?: { interim?: boolean } }> }>).find((y) => y.id === T.asked)
    return x ? { state: x.state, shown: x.shown, read: !!x.messages[0]?.readAt, held: !!x.messages[0]?.answer?.interim } : null
  }, { timeout: 15_000 }).toEqual({ state: 'pending', shown: false, read: true, held: true })
  await expect(card, 'greyed in place until the timer').toBeVisible()
  await expect.poll(() => card.evaluate((el) => el.hasAttribute('data-ack-stay') || !!el.querySelector('[data-ack-stay-box]')), { timeout: 15_000 }).toBe(true)
  await letGo(page)
  await expect(card).toBeHidden({ timeout: 15_000 })
  await shotR1(rail, 'waiting-after-acknowledge-rail')
})

test('words for him under a working line: in his sight, its word Working, the footer says the node is on it', async ({ page }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.workWords)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-thread-entry-holding').getByTestId('org-thread-reply')).toHaveText(SHED)
  await heldRowReads(card, 'Working')
  await card.scrollIntoViewIfNeeded()
  await shotR1(card, 'working-card')
})

test('a reply after his Acknowledge of the card: drawn with its row and the row\'s Acknowledge, its word Waiting, never Acknowledged (review r1, S1)', async ({ page }) => {
  const rail = await openLead(page)
  const card = cardIn(rail, T.ackedThen)
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(card.getByTestId('org-thread-state')).not.toContainText('Acknowledged')
  await expect(card.getByTestId('org-thread-ack-line')).toHaveCount(0)
  await expect(card.getByTestId('org-thread-entry-holding').getByTestId('org-thread-reply')).toHaveText(ASKED)
  await heldRowReads(card, 'Waiting')
  await card.scrollIntoViewIfNeeded()
  await shotR1(card, 'acknowledged-then-reply-card')
})

test('a Follow up typed on the card reads the answer the card showed: that answer is read (a real send)', async ({ page, request }) => {
  // The server files his message by these (threads-store.ts fileThreadMessage): held, and put back as they were.
  const release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true })
  try {
    const rail = await openLead(page)
    const card = cardIn(rail, T.real)
    await expect(card).toBeVisible({ timeout: 30_000 })
    const follow = `Which latch fits the field gate ${STAMP}?`
    await card.getByTestId('org-thread-follow-input').fill(follow)
    await card.getByTestId('org-thread-follow-send').click()
    // His Follow up greys the card whole in place on a Threads list (every press stays, useAckStay.tsx).
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 20_000 })
    type Stored = { id: string; reactedAt?: string; known?: unknown; messages: Array<{ id: string; text: string; via: string; readAt?: string; readsNothing?: boolean }> }
    const stored = async () => ((await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Stored[]).find((x) => x.id === T.real)!
    await expect.poll(async () => (await stored()).messages.length, { timeout: 20_000 }).toBe(2)
    const t = await stored()
    // The mark is kept for the rest of the node; typed on its own card, live, it reads what the card showed
    // (reads-nothing.ts readsNothingOnItsThread): the answer above it, shown for well over its reading time.
    expect(t.messages[1]).toMatchObject({ text: follow, via: 'follow-up', readsNothing: true })
    expect(t.messages[0]!.readAt, 'the answer he replied under on its card is read').toBeTruthy()
  } finally {
    await release(request)
  }
})

const MOTION = [...ON, 'threads_close_motion', 'threads_leave_at_once']
interface EntryFrame { at: number; ghost: { top: number; bottom: number; opacity: number; drawn: number; over: boolean } | null; below: number | null; cards: number }
/**
 * Every frame from his press: the answer's copy on its way out (its opacity, and as drawn: times every
 * box around it; `over`: anything of the retired grey box drawn in it), the answer below it (`below`,
 * its data-entry), how many card copies.
 */
async function watchEntry(page: Page, below: string): Promise<void> {
  await page.evaluate((below) => {
    const rec = { t0: 0, frames: [] as EntryFrame[], stop: false }
    ;(window as unknown as { __en: typeof rec }).__en = rec
    document.addEventListener('click', (e) => { const now = performance.now(); if (!rec.t0) rec.t0 = e.timeStamp > 0 && e.timeStamp <= now ? e.timeStamp : now }, true)
    const tick = (ts: number) => {
      if (rec.stop) return
      const g = document.querySelector<HTMLElement>('[data-testid="thread-entry-leaving"]')
      const r = g?.getBoundingClientRect()
      let drawn = 1
      for (let n: Element | null = g ?? null; n; n = n.parentElement) drawn *= Number(getComputedStyle(n).opacity)
      const b = Array.from(document.querySelectorAll(`[data-entry="${below}"]`)).find((e) => !e.closest('[data-leaving]'))
      rec.frames.push({
        at: ts, ghost: g && r ? { top: r.top, bottom: r.bottom, opacity: Number(getComputedStyle(g).opacity), drawn, over: !!g.querySelector('.thread-leaving-fill') } : null,
        below: b ? b.getBoundingClientRect().top : null, cards: document.querySelectorAll('[data-testid="thread-leaving"]').length,
      })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, below)
}
interface InCardFrame { over: number; entry: number | null; card: number | null }
/**
 * Every frame of the card's copy (thread-leaving): how much of the retired grey box is drawn in it,
 * how opaque the answer's words are drawn (the answer that was on its way out) and the card's copy
 * itself, each its opacity times every box's around it.
 */
async function watchInCard(page: Page): Promise<void> {
  await page.evaluate(() => {
    const rec = { stop: false, frames: [] as InCardFrame[] }
    ;(window as unknown as { __ic: typeof rec }).__ic = rec
    const drawn = (el: Element | null) => { let o = el ? 1 : 0; for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return el ? o : null }
    const tick = () => {
      if (rec.stop) return
      const copy = document.querySelector('[data-testid="thread-leaving"]')
      if (copy) {
        const held = copy.querySelector('[data-leaving]')
        rec.frames.push({ over: copy.querySelectorAll('.thread-leaving-fill').length, entry: drawn(held?.firstElementChild ?? null), card: drawn(copy) })
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
const stopEntry = (page: Page) => page.evaluate(() => { const x = (window as unknown as { __en: { stop: boolean; t0: number; frames: EntryFrame[] } }).__en; x.stop = true; return x })
const STILLS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/ackhold/stills`

// The leave rule since 2026-12-07 (leave-motion.ts, close-motion.ts): no grey box and no hold. These two
// judged an answer held whole as a striped grey box for about 3 s until 2026-12-08; they judge the one
// fade where it stands now, and what they protected stays: its place, the answer below, the card kept.
// Since every Acknowledge greys in place (threads_ack_stays graduated), the fade plays when the list's
// timer lets the greyed answer go (letGo), timed from that moment.
test('with the close motion: the answer he acknowledged alone fades where it stands with nothing drawn over it, then the answer below takes its place; the card stays', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  const rows: Array<Record<string, unknown>> = []
  page.on('console', (msg) => { if (msg.text().includes('card left with the close motion')) void msg.args()[1]?.jsonValue().then((v) => rows.push(v as Record<string, unknown>), () => {}) })
  const rail = await openLead(page, MOTION)
  const card = cardIn(rail, T.motion)
  await expect(entriesOf(card)).toHaveCount(3, { timeout: 30_000 })
  await expect(entriesOf(card).nth(1).getByTestId('org-thread-entry-ack')).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  const mid = entriesOf(card).nth(1)
  const was = (await mid.boundingBox())!
  const firstWas = (await entriesOf(card).nth(0).boundingBox())!
  fs.mkdirSync(STILLS, { recursive: true })
  await card.screenshot({ path: `${STILLS}/entry-0-before.png` })
  const ack = mid.getByTestId('org-thread-entry-ack')
  await ack.hover()
  await ack.click()
  await page.mouse.move(4, 450)
  // It greys where it stands, no copy yet; the timer lets it go, and its leave is timed from then.
  await expect(entryOf(card, 'tm-00000000e812')).toHaveAttribute('data-ack-stay-box', '')
  await expect(page.getByTestId('thread-entry-leaving')).toHaveCount(0)
  await card.screenshot({ path: `${STILLS}/entry-1-greyed.png` })
  await watchEntry(page, 'tm-00000000e813')
  await page.evaluate(() => { (window as unknown as { __en: { t0: number } }).__en.t0 = performance.now() })
  await letGo(page)
  // Never held for a still: a fade held still lets the close's own clocks run on, so the answer below
  // would glide up under a copy held half faint (freezeMidFade); the motion is judged as it plays.
  const copy = page.getByTestId('thread-entry-leaving')
  await expect(copy).toHaveCount(0, { timeout: 10_000 })
  await afterRest(page, 27)
  const r = await stopEntry(page)
  // Read right after the measurement: the wall time below is judged only when the machine was quiet through it.
  const quiet = machineQuiet()
  await card.screenshot({ path: `${STILLS}/entry-3-after.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await card.screenshot({ path: `${STILLS}/entry-3-after-dark.png` })
  await page.emulateMedia({ colorScheme: 'light' })
  const since = (f: EntryFrame) => f.at - r.t0
  const out = r.frames.filter((f) => since(f) > 0 && f.ghost)
  // Its copy at once, in the answer's place and size.
  const first = out[0]
  expect(first, 'the answer\'s copy').toBeTruthy()
  // On a loaded machine a frame waits in the CPU queue (over 400 ms measured), so the wall time is judged on
  // a quiet one (cpu-reference.ts); the copy's place and size are judged always.
  if (quiet) expect(since(first!), 'within about 100 ms of the timer letting it go').toBeLessThan(200)
  expect(Math.abs(first!.ghost!.top - was.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(first!.ghost!.bottom - first!.ghost!.top - was.height)).toBeLessThanOrEqual(1)
  // Nothing drawn over it, and one fade where it stands: as drawn it only grows fainter until it is gone.
  expect(out.filter((f) => f.ghost!.over), 'nothing drawn over the copy (the grey box is retired)').toEqual([])
  let low = 1, rise = 0
  for (const f of out) { rise = Math.max(rise, f.ghost!.drawn - low); low = Math.min(low, f.ghost!.drawn) }
  expect(rise, 'it only grows fainter').toBeLessThanOrEqual(0.02)
  expect(low, 'it fades out').toBeLessThan(0.5)
  for (const f of out.filter((x) => x.ghost!.opacity > COVER_OPACITY)) expect(Math.abs(f.ghost!.top - first!.ghost!.top), `in its place at ${Math.round(since(f))} ms`).toBeLessThanOrEqual(1)
  // The answer below stays under the copy until the copy is faint (a redraw of the card's head may
  // move both), then takes its place; the card stays, with two answers.
  const under = r.frames.filter((x) => x.ghost && x.ghost.opacity > COVER_OPACITY && x.below !== null)
  expect(under.length).toBeGreaterThan(0)
  const gap0 = under[0]!.below! - under[0]!.ghost!.top
  for (const f of under) expect(Math.abs(f.below! - f.ghost!.top - gap0), `the answer below at ${Math.round(since(f))} ms`).toBeLessThanOrEqual(2)
  expect(r.frames.at(-1)!.below, 'the answer below still drawn').not.toBeNull()
  const firstNow = (await entriesOf(card).nth(0).boundingBox())!
  const belowNow = (await entriesOf(card).nth(1).boundingBox())!
  expect(Math.abs((belowNow.y - firstNow.y) - (was.y - firstWas.y)), 'the answer below where the one he read was').toBeLessThanOrEqual(2)
  expect(r.frames.every((f) => f.cards === 0), 'the card itself never leaves').toBe(true)
  await expect(entriesOf(card)).toHaveCount(2)
  await expect(card).toHaveAttribute('data-state', 'answered')
  await expect.poll(() => rows.find((x) => x.part === 'entry'), { timeout: 10_000 }).toMatchObject({ played: true, part: 'entry', threadId: T.motion, ended: 'done' })
  console.log('close motion, one answer', JSON.stringify({ copyAtMs: Math.round(since(first!)), faintest: +low.toFixed(2), row: rows.find((x) => x.part === 'entry') }))
  expect(errors).toEqual([])
})

test('with the close motion: the card acknowledged while its answer stands greyed leaves with it at the timer, only the card\'s close playing', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  const rail = await openLead(page, MOTION)
  const card = cardIn(rail, T.motionAll)
  await expect(entriesOf(card)).toHaveCount(2, { timeout: 30_000 })
  await card.scrollIntoViewIfNeeded()
  await entriesOf(card).nth(0).getByTestId('org-thread-entry-ack').click()
  await expect(entryOf(card, 'tm-00000000e821')).toHaveAttribute('data-ack-stay-box', '')
  // His Acknowledge of its last answer while the first stands greyed: the card greys as one, no box
  // greyed on its own in it, and nothing leaves before the timer.
  await entryOf(card, 'tm-00000000e822').getByTestId('org-thread-entry-ack').click()
  await expect(card).toHaveAttribute('data-ack-stay', '')
  await expect(card.locator('[data-ack-stay-box]')).toHaveCount(0)
  await expect(page.locator('[data-testid="thread-entry-leaving"], [data-testid="thread-leaving"]')).toHaveCount(0)
  await watchEntry(page, 'tm-00000000e822')
  await watchInCard(page)
  await letGo(page)
  await expect(cardIn(rail, T.motionAll)).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('thread-leaving')).toHaveCount(0, { timeout: 10_000 })
  await afterRest(page, 27)
  const r = await stopEntry(page)
  // One copy, the card's: the answer never leaves on its own beside it.
  expect(Math.max(...r.frames.map((f) => f.cards)), 'one card copy at most').toBe(1)
  expect(r.frames.filter((f) => f.ghost && f.cards === 0), 'no copy of the answer alone').toEqual([])
  await expect(page.locator('[data-leaving]:not([data-testid="thread-leaving"]):not([data-testid="thread-leaving"] *)')).toHaveCount(0)
  // While the card fades: nothing drawn over it in any frame; one close, so the card only grows
  // fainter and the answer's words, inside it, are never drawn brighter than the card around them.
  const allInCard = await page.evaluate(() => { const x = (window as unknown as { __ic: { stop: boolean; frames: InCardFrame[] } }).__ic; x.stop = true; return x.frames })
  console.log('card copy frames', JSON.stringify(allInCard.map((f) => [f.entry === null ? null : +f.entry.toFixed(2), f.card === null ? null : +f.card.toFixed(2), f.over])))
  expect(allInCard.length, 'frames of the card\'s copy').toBeGreaterThan(0)
  expect(allInCard.filter((f) => f.over > 0), 'nothing drawn over the card\'s copy (the grey box is retired)').toEqual([])
  let low = 1, rise = 0
  for (const f of allInCard) { if (f.card === null) continue; rise = Math.max(rise, f.card - low); low = Math.min(low, f.card) }
  expect(rise, 'the card only grows fainter').toBeLessThanOrEqual(0.02)
  for (const f of allInCard) if (f.entry !== null && f.card !== null) expect(f.entry, 'the answer\'s words never brighter than their card').toBeLessThanOrEqual(f.card + 0.02)
  expect(errors).toEqual([])
})
