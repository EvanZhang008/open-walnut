/**
 * Every thread card starts with its name and one line under it (experiment
 * threads_conversation_status; web/src/components/org/thread-tldr.ts headTldrOf, questionSaysTitle).
 * 2026-12-18, the user: a title and the line under it on each card, always, and the thread's own TLDR
 * (its maintained `latest`) shown whenever it has one. His card: a thread a task below opened, waiting
 * on his decision, its title its ask, a long opener and a long summary; the head drew no line, its
 * decision box drew the title again as its question, and its first box's status word was glued to
 * the words after it.
 *
 * Every card kind, as each card hands its words to its head: the node's own card (boxed, its own
 * decision; plain), a thread of a task below (boxed with its decision box; plain with its question
 * row), the chat card (full, light). Every surface draws one of these: the Threads page and a task's
 * own Threads tab (SessionThreadsPane) both draw OrgThreads, whose cards are ThreadCard and
 * PoppedThreadCard; the chat draws its chat card. Shapes: his, short, CJK (as \u escapes), no summary,
 * no ask, with its own latest. For each: the head has a line, not the title; the title's words are on
 * the card once (the decision box drops a question its title says, and only that: review r1 of
 * 2026-12-18, the head's line is one plain cut line and never stands in for it); with a `latest` written
 * for the current description, the line is it, and a stale one falls to the fallback as the folded row
 * does (freshLatest).
 * The browser half: tests/e2e/browser/thread-card-headline.spec.ts. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, questionSaysTitle, sameWords, type CardDrawn } from '../../web/src/components/org/thread-tldr'
import { freshLatest } from '../../web/src/components/org/thread-reply-card-model'
import { threadGroupOf } from '../../src/core/org/thread-groups'
import { setDoneKindRead } from '../../src/core/org/thread-done-kind'
import { WENT_MAX, wentWordsOf } from '../../src/core/org/thread-went-words'
import type { OrgThread } from '../../src/core/org/threads-model'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

interface Shape { name: string; title: string; ask?: string; opener?: string; reply?: string; latest?: string; state?: string; first?: string; /** No words of the thread's own but its title (2026-12-19: no line from a message). */ none?: true }

const LONG_OPENER = 'The strawberries on the south bed are turning red, and the blackbirds came twice this week. Last June they took half the crop in four days.'
const LONG_SUMMARY = 'Two nets fit the bed: a fine 2 cm mesh at 18 euros and a coarse 5 cm one at 9 euros. The fine one also keeps the thrushes off. I recommend the fine one.'
const SHAPES: Shape[] = [
  { name: 'his shape: title = ask, a long opener, a long summary', title: 'Should we net the strawberry bed before the blackbirds find it?', ask: 'Should we net the strawberry bed before the blackbirds find it?', opener: LONG_OPENER, reply: LONG_SUMMARY },
  { name: 'short', title: 'Net the beds?', ask: 'Net the beds?', opener: 'Birds are back.', reply: 'Nets cost 9 euros.' },
  // Invented CJK words: "net the strawberries?" and two short sentences about birds and cost.
  { name: 'CJK', title: '\u8981\u7ed9\u8349\u8393\u7f69\u7f51\u5417\uff1f', ask: '\u8981\u7ed9\u8349\u8393\u7f69\u7f51\u5417\uff1f', opener: '\u9e1f\u53c8\u6765\u4e86\u3002', reply: '\u7ec6\u7f51\u5341\u516b\u6b27\u3002\u7c97\u7f51\u4e5d\u6b27\u3002' },
  { name: 'no summary', title: 'Should we net the strawberry bed?', ask: 'Should we net the strawberry bed?', opener: LONG_OPENER, none: true },
  { name: 'no ask', title: 'Strawberry nets', opener: LONG_OPENER, reply: LONG_SUMMARY },
  // Threads he opened: titled with his question, his first message saying more (no opener of the node's).
  { name: 'opened by him, with its own latest', title: 'Do the tomato seedlings need more light?', state: 'answered', first: 'Do the tomato seedlings need more light? They look leggy.', reply: 'Moved them under the lamp. They get 14 hours now.', latest: 'Moved them under the grow lamp' },
  { name: 'opened by him, a summary', title: 'When do the leeks go out?', state: 'answered', first: 'When do the leeks go out? The tray is full.', reply: 'Plant the leeks out in early May. Water them in well.' },
  { name: 'opened by him, nothing but his message', title: 'Is the hose by the shed still split?', state: 'working', first: 'Is the hose by the shed still split? It sprayed the path on Sunday.', none: true },
  { name: 'its own latest', title: 'Should we net the strawberry bed?', ask: 'Should we net the strawberry bed?', opener: LONG_OPENER, reply: LONG_SUMMARY, latest: 'Waiting on your pick of the net' },
]

interface Kind { kind: string; decides: boolean; drawn: (s: Shape) => CardDrawn; ask?: (s: Shape) => string | undefined }
/** Each card kind's drawn list, made as that card makes it (OrgThreads.tsx, PoppedThreadCard.tsx, chat-thread-card.tsx). */
const KINDS: Kind[] = [
  // The node's own card, boxed, waiting on his decision: its opener a box, its decision box holding the summary.
  { kind: 'node card, boxed decision', decides: true, drawn: (s) => drawnOnNodeCard({ boxes: { decision: { text: s.reply }, open: [{ text: s.opener }] }, decision: { summary: s.reply } }) },
  { kind: 'node card, plain', decides: false, drawn: (s) => drawnOnNodeCard({ body: s.reply }) },
  // A thread of a task below, boxed with its decision box: its question row is not drawn (the box says its question).
  { kind: 'popped card, boxed decision', decides: true, drawn: (s) => drawnOnPoppedCard({ ask: null, boxes: { decision: { text: s.reply }, open: [{ text: s.opener }] } }) },
  { kind: 'popped card, plain with its question row', decides: false, drawn: (s) => drawnOnPoppedCard({ ask: s.ask ?? '', detail: s.reply }) },
  { kind: 'chat card, full', decides: false, drawn: (s) => drawnOnChatCard({ words: s.reply }) },
  { kind: 'chat card, light', decides: false, drawn: () => drawnOnChatCard({ words: null }) },
  // A folded row (by its word, a read card, a closed one, by his \u00d7, a merged record): it draws nothing, its line is the thread's data (amendment 05:10Z).
  { kind: 'folded row', decides: false, drawn: () => drawnOnFoldedRow() },
]

const thread = (s: Shape) => ({ title: s.title, state: s.state ?? 'needs', ...(s.first ? { messages: [{ text: s.first }] } : {}), ...(s.ask ? { ask: s.ask } : {}), ...(s.reply ? { reply: s.reply } : {}), ...(s.opener ? { opener: { text: s.opener } } : {}), ...(s.latest ? { latest: s.latest } : {}) })
const CASES = KINDS.flatMap((k) => SHAPES.map((s) => ({ ...k, shape: s, label: `${k.kind}, ${s.name}` })))

describe('every card head: its title and a line under it', () => {
  it.each(CASES)('$label', ({ shape, drawn, decides }) => {
    const t = thread(shape)
    const d = drawn(shape)
    const line = headTldrOf(t, { drawn: d })
    // 2026-12-19: a thread whose words besides its title are only its messages (an opener, his message) draws no line.
    if (shape.none) expect(line, 'no line cut out of a message').toBe(null)
    else expect(line, 'the head draws a line').toBeTruthy()
    expect(sameWords(line, shape.title), `"${line}" is the title again`).toBe(false)
    if (shape.latest) expect(line).toBe(shape.latest)
    // The title's words once on the card: the head's title; the decision box's question (the ask) only when the title says it not.
    if (decides && shape.ask) {
      const asksAgain = !questionSaysTitle(shape.ask, shape.title)
      expect(asksAgain && sameWords(shape.ask, shape.title), 'the decision box draws the title again as its question').toBe(false)
    }
  })
  it('his shape: the summary\'s first sentence that is not the title (the rule of 2026-12-17 drew none)', () => {
    const his = SHAPES[0]!
    expect(headTldrOf(thread(his), { drawn: drawnOnPoppedCard({ ask: null, boxes: { decision: { text: his.reply }, open: [{ text: his.opener }] } }) })).toBe('Two nets fit the bed: a fine 2 cm mesh at 18 euros and a coarse 5 cm one at 9 euros.')
  })
  it('a decision question is dropped only when its title says it, never for the head\'s line (review r1, 2)', () => {
    expect(questionSaysTitle('Net the beds fine or coarse?', 'Net the beds fine or coarse?')).toBe(true)
    expect(questionSaysTitle('Should we net the beds fine or coarse?', 'Net the beds fine or coarse')).toBe(true)
    // The head's line is this very question (no latest): the box keeps its question whole, its links with it.
    const t = { title: 'Berry nets', state: 'needs', ask: 'Net the beds [fine or coarse](https://example.com/nets)?' }
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: {} }) })).toBe('Net the beds [fine or coarse](https://example.com/nets)?')
    expect(questionSaysTitle(t.ask, t.title)).toBe(false)
  })
})

describe('a held ask drawn by its ask card is not the head\'s line again (2026-12-20, top-thread-one-ask.spec.ts)', () => {
  it('the ask card draws the question and its background apart: the head line is neither while another is left', () => {
    const ask = 'Which net goes over the berry beds?'
    const t = { title: 'Berry nets', state: 'needs', ask, description: 'Fine mesh keeps the blackbirds off the strawberries.' }
    const joined = `${ask}\n\nThe blackbirds came twice this week.`
    // As one joined text only, the question alone was not found whole, so the head said it again.
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({ held: joined }) })).toBe(ask)
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({ held: [joined, ask, 'The blackbirds came twice this week.'] }) })).toBe('Fine mesh keeps the blackbirds off the strawberries.')
  })
})

describe('a stale latest falls to the fallback, as the folded row reads it (review r1, 1)', () => {
  const base = { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in. They went in at 15 cm.', latest: 'Planting the second row', latest_at: '2026-12-18T08:00:00.000Z' }
  it('a latest written before the description is not the line; one written for it is', () => {
    const drawn = drawnOnNodeCard({ boxes: { decision: null, open: [{ text: base.reply }] } })
    expect(headTldrOf(base, { drawn, desc: { at: '2026-12-18T09:00:00.000Z' } })).toBe('The tulips are in.')
    expect(headTldrOf(base, { drawn, desc: { at: '2026-12-18T07:00:00.000Z' } })).toBe('Planting the second row')
    // No description time: it holds (freshLatest's own rule).
    expect(headTldrOf(base, { drawn })).toBe('Planting the second row')
  })
  it('the head and the folded row ask the one rule: a latest is on both or on neither', () => {
    for (const at of ['2026-12-18T07:00:00.000Z', '2026-12-18T09:00:00.000Z', undefined]) {
      const desc = { text: base.reply, ...(at ? { at } : {}) }
      const folded = freshLatest(base, desc)
      const head = headTldrOf(base, { drawn: drawnOnNodeCard({}), desc })
      expect(folded === base.latest, `at ${at}`).toBe(head === base.latest)
    }
  })
})

describe('a folded row and its open card say the same line without a latest', () => {
  it('his shape on a thread of a task below: the decision box\'s words first, folded or open', () => {
    const t = { title: 'Should we net the strawberry bed?', state: 'needs', ask: 'Should we net the strawberry bed?', reply: 'Two nets fit the bed. The fine one lasts longer.', opener: { text: 'The strawberries are turning red. The blackbirds came twice.' } }
    const open = headTldrOf(t, { drawn: drawnOnPopped({ decision: t.reply }) })
    expect(open).toBe('Two nets fit the bed.')
    expect(headTldrOf(t, { drawn: drawnOnFoldedRow() })).toBe(open)
  })
})

describe('every folded row draws its line from the thread\'s data (amendment 05:10Z: 45 of his cards drew only the name)', () => {
  it('ThreadFoldedItem takes headTldrOf over a row that draws nothing, with the description\'s time, whatever folded it', () => {
    const src = read('web/src/components/org/thread-fold.tsx')
    // It draws nothing but skips the open card's Description sentences, as that card's head does (review of 2026-12-18).
    expect(src).toMatch(/headTldrOf\(t, \{ drawn: drawnOnFoldedRow\(description, boxWords\), desc: /)
    expect(src).toMatch(/const latest = useMemo\(\(\) => headTldrOf\(t, /)
    expect(src).toContain('<span data-testid="org-thread-latest" data-tldr="">{latest}</span>')
    // Its callers with a description hand its time (freshLatest): the node's own card and a thread of a task below.
    expect(read('web/src/components/org/OrgThreads.tsx')).toMatch(/<ThreadFoldedItem [^\n]*desc=\{desc\}/)
    expect(read('web/src/components/org/PoppedThreadCard.tsx')).toMatch(/<ThreadFoldedItem [^\n]*desc=\{desc\}/)
  })
  it('a closed thread with a summary and no latest: its folded row has a line', () => {
    const t = { title: 'Did the garlic go in?', state: 'answered', reply: 'The garlic is in, two rows by the gate. It went in on Tuesday.', messages: [{ text: 'Did the garlic go in? Before the frost, I hope.' }] }
    expect(headTldrOf(t, { drawn: drawnOnFoldedRow() })).toBe('The garlic is in, two rows by the gate.')
  })
})

describe('his own messages in a box are drawn words too', () => {
  it('a thread he opened, with a summary: the summary\'s sentence, not the rest of his own message', () => {
    const t = { title: 'When do the leeks go out?', state: 'answered', reply: 'Plant the leeks out in early May. Water them in well.', messages: [{ text: 'When do the leeks go out? The tray is full.' }] }
    const drawn = drawnOnNodeCard({ boxes: { decision: null, open: [{ text: t.reply, messages: t.messages }] } })
    expect(headTldrOf(t, { drawn })).toBe('Plant the leeks out in early May.')
  })
})

describe('a thread whose title is his first message (review r1, 4)', () => {
  const title = 'Is the hose by the shed still split?'
  it('no summary, no latest: no line (2026-12-19: never a sentence cut out of a reply)', () => {
    const t = { title, state: 'answered', messages: [{ text: title, answer: { text: 'Yes, near the tap. A new washer fixes it.' } }, { text: 'Can you get one Saturday?', answer: { text: 'Bought two washers. One is on.' } }] }
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({}) })).toBe(null)
  })
  it('his message alone and nothing else: no line (the thread has no words but its title)', () => {
    expect(headTldrOf({ title, state: 'working', messages: [{ text: title }] }, { drawn: drawnOnNodeCard({}) })).toBe(null)
  })
})

/** A thread of a task below with its decision box holding these words (its question row not drawn). */
function drawnOnPopped({ decision }: { decision: string }): CardDrawn {
  return drawnOnPoppedCard({ ask: null, boxes: { decision: { text: decision }, open: [] } })
}

describe('the cards use the rule', () => {
  it('a thread of a task below: its decision box drops only a question its title says', () => {
    const src = read('web/src/components/org/PoppedThreadCard.tsx')
    expect(src).toMatch(/\.\.\.\(questionSaysTitle\(question, t\.title\) \? \{\} : \{ question:/)
    expect(src).not.toContain('questionRepeatsHead')
    // Its head and its folded row read the latest by one description (freshLatest).
    expect(src).toContain('drawn={headDrawn} desc={desc} line={headLine} />')
    expect(src).toContain('<ThreadFoldedItem t={t} badge={badge} onShow={fold.show} desc={desc}')
  })
  it('the node\'s own card: its decision boxes drop a question its title says, and no latest line is drawn beside the head\'s', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).not.toMatch(/\bheadLatest\b|<ThreadLatest\b/)
    expect(src).toContain('<CardHeadName t={t} drawn={headDrawn} desc={desc} hold={fold.nameHeld} line={headLine} />')
    // The line the head draws, held as it holds it (useHeadLine, review r1 of 2026-12-19), the one the latest line is compared with.
    expect(src).toContain('const headLine = useHeadLine(t, { drawn: headDrawn, desc, hold: fold.nameHeld });')
    const dec = read('web/src/components/org/thread-card-decision.tsx')
    expect(dec).toContain('const repeats = (q: string | null | undefined): boolean => questionSaysTitle(q, t.title);')
    expect(dec).toContain('const ownQuestion = asked && !repeats(asked) ? words(asked) : undefined;')
    expect(dec).toContain('heldWords?.questionInTitle || repeats(held.ask) ? undefined : words(held.ask)')
    expect(dec).toMatch(/const heldAbove = !!heldWords\?\.questionInTitle \|\| repeats\(/)
  })
  it('the stale-latest rule is one function: freshLatest, which the head\'s line calls', () => {
    expect(read('web/src/components/org/thread-reply-card-model.ts')).toMatch(/export function freshLatest[^\n]*\n[^\n]*\n\s*return own && \(!t\.latest_at \|\| !d\?\.at \|\| t\.latest_at >= d\.at\)/)
    expect(read('web/src/components/org/thread-tldr.ts')).toContain('freshLatest(t, desc)')
    expect(read('web/src/components/org/thread-tldr.ts')).not.toMatch(/latest_at\s*>=/)
  })
  it('a status word keeps its room after it: no rule takes its margin away', () => {
    const css = read('web/src/styles/thread-card-boxes.css')
    expect(css).toMatch(/\.org-conversation-status \{[^}]*margin-right: 8px/)
    expect(css).not.toMatch(/\.org-conversation-status:[a-z-]*(child|of-type)/)
  })
})

/**
 * Every group and row kind of the cards he reads after the work (2026-12-18, QA on his data: 44 cards
 * of the Closed, Archived, Done and For your information groups drew their name and nothing else). His
 * threads there: the words are only his first message (the title) and an answer. Rows that keep no
 * words of their own (a merge's record, a move's pointer, the closed copy a hand-off leaves) read the
 * thread they went into (`went`, src/core/org/thread-went-words.ts), each row kind as its card draws it.
 */
describe('every after-work group and row kind: a line that is not the title, or none with no words of its own', () => {
  const DAY = 24 * 3600_000
  const NOW = Date.parse('2026-12-18T12:00:00.000Z')
  const ago = (ms: number) => new Date(NOW - ms).toISOString()
  const TITLE = 'Should the dahlia tubers come up before the frost?'
  const ANSWER = 'Lift them this weekend. Dry them for a week, then store them in sand.'
  // One sentence whose password starts five characters before the server's cut (WENT_MAX).
  const PANEL = 'so the fan panel signs in with the password '
  // FAKE_PASSWORD is invented test data, never a real secret.
  const FAKE_PASSWORD = 'fake-Tr0ub4dor&3'
  const PAST_CUT = 'The seed trays by the window dry out in the sun, '.repeat(8).slice(0, WENT_MAX - 5 - PANEL.length) + PANEL + FAKE_PASSWORD
  const words = { messages: [{ id: 'tm-1', at: ago(3 * DAY), text: TITLE, via: 'chat', answer: { at: ago(3 * DAY), text: ANSWER } }] }
  // Its thread lends no words: only his message and an answer there (2026-12-19: no message's words on a head line).
  const went = {}
  // Its words with a summary of the node's own words: the summary's first sentence is the line (2026-12-19: never the
  // answer's; review r1: a summary that IS the answer filed again is no line either, tests/web/card-head-no-raw-reply-guard.test.ts).
  const SUMMARY = 'Lifted and drying in the shed. Twelve tubers in all.'
  const summed = { reply: SUMMARY, replyAt: ago(3 * DAY) }
  const wentSummed = { went: { reply: SUMMARY, reply_at: ago(3 * DAY) } }
  const closed = (at: number, more: Record<string, unknown> = {}) => ({ closed: { how: 'acked', at: ago(at), by: 'human', ...more } })
  const pointer = { messages: [], ...closed(2 * 3600_000, { how: 'dropped', by: 'agent' }), movedTo: { task: 'task-crew', title: 'Dahlia crew', at: ago(2 * 3600_000), by: 'agent', kind: 'hand' } }
  const merged = { messages: [], ...closed(2 * 3600_000, { how: 'dropped' }), mergedInto: { id: 'th-into', title: 'Dahlias', at: ago(2 * 3600_000), by: 'human' } }
  const base = { id: 'th-dahlia', title: TITLE, state: 'answered', createdAt: ago(3 * DAY), updatedAt: ago(3 * DAY) }
  /** Each group's thread, and the group the list draws it in (core/org/thread-groups.ts). */
  const GROUPS: Array<{ group: string; t: Record<string, unknown> }> = [
    { group: 'read', t: { ...base, ...words } },
    { group: 'finished', t: { ...base, ...words, ...closed(2 * 3600_000, { by: 'task:crew', why: 'The tubers are up and stored.' }) } },
    { group: 'done', t: { ...base, ...words, ...closed(2 * 3600_000) } },
    { group: 'archived', t: { ...base, ...words, ...closed(2 * DAY) } },
    { group: 'done', t: { ...base, ...pointer, ...went } },
    { group: 'done', t: { ...base, ...merged, ...went } },
    { group: 'archived', t: { ...base, ...merged, ...closed(2 * DAY, { how: 'dropped' }), ...went } },
    { group: 'read', t: { ...base, ...words, ...summed } },
    { group: 'done', t: { ...base, ...words, ...summed, ...closed(2 * 3600_000) } },
    { group: 'archived', t: { ...base, ...words, ...summed, ...closed(2 * DAY) } },
    { group: 'done', t: { ...base, ...pointer, ...wentSummed } },
    { group: 'done', t: { ...base, ...merged, ...wentSummed } },
  ]
  /** Each row kind a group draws its threads in (thread-fold.tsx ThreadFoldedItem, OrgThreads ThreadCard, MergedThreadRow). */
  const ROWS: Array<{ row: string; drawn: () => CardDrawn }> = [
    { row: 'folded row', drawn: () => drawnOnFoldedRow() },
    { row: 'open card, boxed', drawn: () => drawnOnNodeCard({ boxes: { decision: null, open: [] } }) },
    { row: 'open card, plain', drawn: () => drawnOnNodeCard({}) },
    { row: 'merged record row', drawn: () => drawnOnFoldedRow() },
  ]
  const summary = (t: Record<string, unknown>) => !!t.reply || !!(t.went as { reply?: string } | undefined)?.reply
  const kind = (t: Record<string, unknown>) => `${t.mergedInto ? 'merged record' : t.movedTo ? 'closed copy (pointer)' : 'with its words'}${summary(t) ? ' and a summary' : ''}`
  const CASES = GROUPS.flatMap((g) => ROWS.map((r) => ({ ...g, ...r, label: `${g.group}, ${kind(g.t)}, ${r.row}` })))

  beforeAll(() => setDoneKindRead(() => ({ counts: true, group: true })))
  afterAll(() => setDoneKindRead(() => ({ counts: false, group: false })))

  it.each(CASES)('$label', ({ group, t, drawn }) => {
    const listed = !t.closed
    expect(threadGroupOf(t as never, listed, NOW), 'the thread is in the group named').toBe(group)
    const line = headTldrOf(t as never, { drawn: drawn() })
    // 2026-12-19 (QA: 10 closed cards read a reply word for word under the title): the answer is no line; the summary is.
    expect(line).toBe(summary(t) ? 'Lifted and drying in the shed.' : null)
  })
  it('a record whose thread has no words but its title, or none sent: no line', () => {
    expect(headTldrOf({ ...base, ...merged } as never, { drawn: drawnOnFoldedRow() })).toBe(null)
    expect(headTldrOf({ ...base, ...pointer, went: { reply_at: ago(DAY) } } as never, { drawn: drawnOnFoldedRow() })).toBe(null)
  })
  it('a record reads the latest of the thread it went into, by that thread\'s description time', () => {
    const t = { ...base, ...merged, went: { latest: 'Tubers drying in the shed', latest_at: ago(DAY), reply: 'Lifted all twelve.', reply_at: ago(2 * DAY) } }
    expect(headTldrOf(t as never, { drawn: drawnOnFoldedRow() })).toBe('Tubers drying in the shed')
    expect(headTldrOf({ ...t, went: { ...t.went, reply_at: ago(0) } } as never, { drawn: drawnOnFoldedRow() })).toBe('Lifted all twelve.')
  })
  it('an ask it no longer waits on is its line when nothing else is (the card draws it as its summary)', () => {
    expect(headTldrOf({ title: 'Dahlias', state: 'answered', ask: 'Lift the dahlias this weekend?', messages: [] }, { drawn: drawnOnFoldedRow() })).toBe('Lift the dahlias this weekend?')
    // An ask that is its title: no words but the title.
    expect(headTldrOf({ title: TITLE, state: 'answered', ask: TITLE, messages: [] }, { drawn: drawnOnFoldedRow() })).toBe(null)
  })
  /**
   * Review r1 of 2026-12-18: the server squashed the lines of `went` and cut it before the credential rule
   * (line based) could drop a line that is only a code, and a cut halved a password the rule then no
   * longer knew. The record's line is the line the thread it went into draws itself, code and key out.
   */
  it.each([
    { name: 'an answer whose code is on a line of its own', answer: 'Padlock for the shed\n4839' },
    { name: 'a description whose code is on a line of its own', reply: 'Padlock for the shed\n4839\nOil the hasp in spring.' },
    { name: 'a long answer with a password across the cut', answer: PAST_CUT },
    { name: 'a long description with a password across the cut', reply: PAST_CUT },
    { name: 'a plain answer', answer: ANSWER },
  ])('a record reads the line its thread draws: $name', ({ answer, reply }) => {
    const into = { id: 'th-into', title: TITLE, state: 'answered', createdAt: ago(3 * DAY), updatedAt: ago(3 * DAY), ...(reply ? { reply, replyAt: ago(DAY) } : {}), messages: [{ id: 'tm-1', at: ago(3 * DAY), text: TITLE, via: 'chat', ...(answer ? { answer: { at: ago(3 * DAY), text: answer } } : {}) }] } as unknown as OrgThread
    const own = headTldrOf(into as never, { drawn: drawnOnFoldedRow(), desc: reply ? { at: ago(DAY) } : null })
    const record = { ...base, ...merged, went: wentWordsOf(into)! }
    // An answer alone draws no line (2026-12-19); a description does.
    if (reply) expect(own, 'the thread draws a line').toBeTruthy()
    else expect(own).toBe(null)
    expect(headTldrOf(record as never, { drawn: drawnOnFoldedRow() })).toBe(own)
    expect(JSON.stringify(record.went)).not.toMatch(/4839|Tr0ub/)
  })
  it('the rows draw it: the merged record row its head line, the list route its `went`', () => {
    const row = read('web/src/components/org/MergedThreadRow.tsx')
    expect(row).toContain('<CardHeadName t={t} drawn={drawnOnFoldedRow()} />')
    expect(read('web/src/components/org/thread-tldr.ts')).toContain('const went = wentThread(given);')
    expect(read('src/web/routes/org-threads-v1.ts')).toContain("...(went.has(t.id) ? { went: went.get(t.id) } : {}),")
  })
})

/** The title once per card (2026-12-18, QA: 2 cards drew their title twice): no row names it again. */
describe('no row of a card says its title again', () => {
  it('a question row of a thread of a task below, a moved-to line and a merged-into link whose words are the title', () => {
    expect(read('web/src/components/org/PoppedThreadCard.tsx')).toContain('const askRow = questionSaysTitle(ownAsk, t.title) ? \'\' : ownAsk;')
    expect(read('web/src/components/org/OrgThreads.tsx')).toContain("Moved to {sameWords(t.movedTo.title, t.title) ? 'the task of the same name' : t.movedTo.title}")
    expect(read('web/src/components/org/MergedThreadRow.tsx')).toContain("const intoName = sameWords(into.title, t.title) ? 'the thread of the same name' : into.title;")
  })
})
