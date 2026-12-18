/**
 * Every thread card starts with its name and one line under it (experiment
 * threads_conversation_status; web/src/components/org/thread-tldr.ts headTldrOf, questionRepeatsHead).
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
 * the card once (the decision box drops a question the head says); with `latest`, the line is it.
 * The browser half: tests/e2e/browser/thread-card-headline.spec.ts. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, questionRepeatsHead, sameWords, type CardDrawn } from '../../web/src/components/org/thread-tldr'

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
    // The title's words once on the card: the head's title; the decision box's question (the ask) only when the head says it not.
    if (decides && shape.ask) {
      const asksAgain = !questionRepeatsHead(shape.ask, shape.title, line)
      expect(asksAgain && sameWords(shape.ask, shape.title), 'the decision box draws the title again as its question').toBe(false)
    }
  })
  it('his shape: the summary\'s first sentence that is not the title (the rule of 2026-12-17 drew none)', () => {
    const his = SHAPES[0]!
    expect(headTldrOf(thread(his), { drawn: drawnOnPoppedCard({ ask: null, boxes: { decision: { text: his.reply }, open: [{ text: his.opener }] } }) })).toBe('Two nets fit the bed: a fine 2 cm mesh at 18 euros and a coarse 5 cm one at 9 euros.')
  })
  it('a decision question that is the head\'s line is not drawn again; one that says more is', () => {
    expect(questionRepeatsHead('Net the beds fine or coarse?', 'Berry nets', 'Net the beds fine or coarse?')).toBe(true)
    expect(questionRepeatsHead('Net the beds fine or coarse?', 'Net the beds fine or coarse?', null)).toBe(true)
    expect(questionRepeatsHead('Net the beds fine or coarse?', 'Berry nets', 'The birds came back.')).toBe(false)
  })
})

describe('the cards use the rule', () => {
  it('a thread of a task below: its decision box asks only what its head does not say', () => {
    const src = read('web/src/components/org/PoppedThreadCard.tsx')
    expect(src).toMatch(/names && questionRepeatsHead\(question, t\.title, headLine\) \? \{\} : \{ question:/)
    expect(src.indexOf('const headLine = names ? headTldrOf(t,')).toBeLessThan(src.indexOf('const decision: DecisionParts'))
  })
  it('the node\'s own card: its decision boxes get the head\'s line, and its latest line is not drawn twice', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).toMatch(/<CardDecisionBoxes [^\n]*\{\.\.\.\(names \? \{ head: \{ line: headLine \} \} : \{\}\)\}/)
    expect(src).toContain('!sameWords(headLatest.text, headLine)')
    const dec = read('web/src/components/org/thread-card-decision.tsx')
    expect(dec).toContain('const ownQuestion = asked && !repeats(asked) ? words(asked) : undefined;')
    expect(dec).toContain('heldWords?.questionInTitle || repeats(held.ask) ? undefined : words(held.ask)')
    expect(dec).toMatch(/const heldAbove = !!heldWords\?\.questionInTitle \|\| repeats\(/)
  })
  it('a status word keeps its room after it: no rule takes its margin away', () => {
    const css = read('web/src/styles/thread-card-boxes.css')
    expect(css).toMatch(/\.org-conversation-status \{[^}]*margin-right: 8px/)
    expect(css).not.toMatch(/\.org-conversation-status:[a-z-]*(child|of-type)/)
  })
})
