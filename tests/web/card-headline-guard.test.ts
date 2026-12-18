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
import { describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, questionSaysTitle, sameWords, type CardDrawn } from '../../web/src/components/org/thread-tldr'
import { latestLine } from '../../web/src/components/org/thread-reply-card-model'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

interface Shape { name: string; title: string; ask?: string; opener?: string; reply?: string; latest?: string; state?: string; first?: string }

const LONG_OPENER = 'The strawberries on the south bed are turning red, and the blackbirds came twice this week. Last June they took half the crop in four days.'
const LONG_SUMMARY = 'Two nets fit the bed: a fine 2 cm mesh at 18 euros and a coarse 5 cm one at 9 euros. The fine one also keeps the thrushes off. I recommend the fine one.'
const SHAPES: Shape[] = [
  { name: 'his shape: title = ask, a long opener, a long summary', title: 'Should we net the strawberry bed before the blackbirds find it?', ask: 'Should we net the strawberry bed before the blackbirds find it?', opener: LONG_OPENER, reply: LONG_SUMMARY },
  { name: 'short', title: 'Net the beds?', ask: 'Net the beds?', opener: 'Birds are back.', reply: 'Nets cost 9 euros.' },
  // Invented CJK words: "net the strawberries?" and two short sentences about birds and cost.
  { name: 'CJK', title: '\u8981\u7ed9\u8349\u8393\u7f69\u7f51\u5417\uff1f', ask: '\u8981\u7ed9\u8349\u8393\u7f69\u7f51\u5417\uff1f', opener: '\u9e1f\u53c8\u6765\u4e86\u3002', reply: '\u7ec6\u7f51\u5341\u516b\u6b27\u3002\u7c97\u7f51\u4e5d\u6b27\u3002' },
  { name: 'no summary', title: 'Should we net the strawberry bed?', ask: 'Should we net the strawberry bed?', opener: LONG_OPENER },
  { name: 'no ask', title: 'Strawberry nets', opener: LONG_OPENER, reply: LONG_SUMMARY },
  // Threads he opened: titled with his question, his first message saying more (no opener of the node's).
  { name: 'opened by him, with its own latest', title: 'Do the tomato seedlings need more light?', state: 'answered', first: 'Do the tomato seedlings need more light? They look leggy.', reply: 'Moved them under the lamp. They get 14 hours now.', latest: 'Moved them under the grow lamp' },
  { name: 'opened by him, a summary', title: 'When do the leeks go out?', state: 'answered', first: 'When do the leeks go out? The tray is full.', reply: 'Plant the leeks out in early May. Water them in well.' },
  { name: 'opened by him, nothing but his message', title: 'Is the hose by the shed still split?', state: 'working', first: 'Is the hose by the shed still split? It sprayed the path on Sunday.' },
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
    expect(line, 'the head draws a line').toBeTruthy()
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

describe('a stale latest falls to the fallback, as the folded row reads it (review r1, 1)', () => {
  const base = { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in. They went in at 15 cm.', latest: 'Planting the second row', latest_at: '2026-12-18T08:00:00.000Z' }
  it('a latest written before the description is not the line; one written for it is', () => {
    const drawn = drawnOnNodeCard({ boxes: { decision: null, open: [{ text: base.reply }] } })
    expect(headTldrOf(base, { drawn, desc: { at: '2026-12-18T09:00:00.000Z' } })).toBe('The tulips are in.')
    expect(headTldrOf(base, { drawn, desc: { at: '2026-12-18T07:00:00.000Z' } })).toBe('Planting the second row')
    // No description time: it holds (latestLine's own rule).
    expect(headTldrOf(base, { drawn })).toBe('Planting the second row')
  })
  it('the head and the folded row ask the one rule: a latest is on both or on neither', () => {
    for (const at of ['2026-12-18T07:00:00.000Z', '2026-12-18T09:00:00.000Z', undefined]) {
      const desc = { text: base.reply, ...(at ? { at } : {}) }
      const folded = latestLine(base, desc)
      const head = headTldrOf(base, { drawn: drawnOnNodeCard({}), desc })
      expect(folded?.from === 'latest', `at ${at}`).toBe(head === base.latest)
    }
  })
})

describe('the line takes words no box draws before a box\'s sentence (stills review r1)', () => {
  it('a summary not drawn whole beats the decision box\'s first sentence', () => {
    const t = { title: 'Should we net the strawberry bed?', state: 'needs', ask: 'Should we net the strawberry bed?', reply: 'Two nets fit the bed. The fine one lasts longer.' }
    const drawn = drawnOnPopped({ decision: 'Fine mesh keeps the thrushes off. It costs 18 euros.' })
    expect(headTldrOf(t, { drawn })).toBe('Two nets fit the bed.')
  })
  it('with only box words left, a box\'s sentence is the line (never empty)', () => {
    const t = { title: 'Should we net the strawberry bed?', state: 'needs', ask: 'Should we net the strawberry bed?', reply: 'Two nets fit the bed. The fine one lasts longer.' }
    expect(headTldrOf(t, { drawn: drawnOnPopped({ decision: t.reply }) })).toBe('Two nets fit the bed.')
  })
})

describe('every folded row draws its line from the thread\'s data (amendment 05:10Z: 45 of his cards drew only the name)', () => {
  it('ThreadFoldedItem takes headTldrOf over a row that draws nothing, with the description\'s time, whatever folded it', () => {
    const src = read('web/src/components/org/thread-fold.tsx')
    expect(src).toMatch(/headTldrOf\(t, \{ drawn: drawnOnFoldedRow\(\), desc: /)
    expect(src).toContain('const latest = names ? tldr : given;')
    expect(src).toContain("{...(names ? { 'data-tldr': '' } : {})}")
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
  it('no summary, no latest: the first sentence of the newest reply on it', () => {
    const t = { title, state: 'answered', messages: [{ text: title, answer: { text: 'Yes, near the tap. A new washer fixes it.' } }, { text: 'Can you get one Saturday?', answer: { text: 'Bought two washers. One is on.' } }] }
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({}) })).toBe('Bought two washers.')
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
    expect(src).toMatch(/names && questionSaysTitle\(question, t\.title\) \? \{\} : \{ question:/)
    expect(src).not.toContain('questionRepeatsHead')
    // Its head and its folded row read the latest by one description (freshLatest).
    expect(src).toContain('drawn={headDrawn} desc={desc} />')
    expect(src).toContain('latestLine(t, desc)')
  })
  it('the node\'s own card: its decision boxes know the head names it, and its latest line is drawn neither twice nor as the title', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).toMatch(/<CardDecisionBoxes [^\n]*\{\.\.\.\(names \? \{ head: true \} : \{\}\)\}/)
    expect(src).toContain('!sameWords(headLatest.text, headLine) && !sameWords(headLatest.text, t.title)')
    expect(src).toContain('<CardHeadName t={t} drawn={headDrawn} desc={desc} />')
    expect(src).toContain('headTldrOf(t, { drawn: headDrawn, desc })')
    const dec = read('web/src/components/org/thread-card-decision.tsx')
    expect(dec).toContain('const repeats = (q: string | null | undefined): boolean => !!head && questionSaysTitle(q, t.title);')
    expect(dec).toContain('const ownQuestion = asked && !repeats(asked) ? words(asked) : undefined;')
    expect(dec).toContain('heldWords?.questionInTitle || repeats(held.ask) ? undefined : words(held.ask)')
    expect(dec).toMatch(/const heldAbove = !!heldWords\?\.questionInTitle \|\| repeats\(/)
  })
  it('the stale-latest rule is one function: the folded row\'s latestLine and the head\'s line both call freshLatest', () => {
    expect(read('web/src/components/org/thread-reply-card-model.ts')).toMatch(/export function latestLine[^\n]*\n\s*const own = freshLatest\(t, d\);/)
    expect(read('web/src/components/org/thread-tldr.ts')).toContain('freshLatest(t, desc)')
    expect(read('web/src/components/org/thread-tldr.ts')).not.toMatch(/latest_at\s*>=/)
  })
  it('a status word keeps its room after it: no rule takes its margin away', () => {
    const css = read('web/src/styles/thread-card-boxes.css')
    expect(css).toMatch(/\.org-conversation-status \{[^}]*margin-right: 8px/)
    expect(css).not.toMatch(/\.org-conversation-status:[a-z-]*(child|of-type)/)
  })
})
