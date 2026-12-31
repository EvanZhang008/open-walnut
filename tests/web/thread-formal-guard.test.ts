/**
 * A thread card reads as a formal thread (experiment threads_conversation_status): like a task it
 * has a title, a TLDR and a Description that can start folded, and below them the conversation cards
 * run from oldest to newest, with a way to load earlier ones. A bold title, one small grey line and
 * a few old boxes are not enough.
 *
 * The model half (web/src/components/org/thread-description.ts): over every card kind's boxes (an
 * opened FYI with several old boxes, a task-opened card waiting on a decision with a long opener and
 * a summary, a card whose summary answers a user message, an unread summary, a closed copy) the
 * Description's words are never also a box, and with the thread's own `description` field they are
 * those words. The drawing half, read from the source, on every surface (the Threads page and a task's
 * own Threads tab draw OrgThreads' ThreadCard and PoppedThreadCard, both through ThreadCardBoxes; the
 * chat draws its chat card): one TLDR line in body text and no grey latest line beside it, the
 * Description folded by default, Load earlier above the open boxes. The browser half, folded and
 * read-fold cards too: tests/e2e/browser/thread-card-formal.spec.ts. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CardBox, CardBoxes } from '../../src/core/org/thread-card-boxes'
import { cardDescriptionOf, chatDescriptionOf, describedBoxes, isSummaryBox, ownDescriptionOf, withDescription } from '../../web/src/components/org/thread-description'
import { timeLineOf } from '../../web/src/components/org/thread-card-boxes-model'
import { drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, sameWords, type HeadThread } from '../../web/src/components/org/thread-tldr'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const box = (key: string, kind: CardBox['kind'], text: string, at: string, extra: Partial<CardBox> = {}): CardBox => ({ key, ackId: key, kind, messages: [], text, at, ack: null, ...extra })
const SUMMARY = 'Three kinds go in the cold frame: two cherry and one plum. The frame gets the lid at night until May.'
const his = (n: number) => box(`tm-00000000f00${n}`, 'answer', `Answer ${n} about the frame.`, `2026-12-0${n}T08:00:00.000Z`, { messages: [{ id: `tm-00000000f00${n}`, at: `2026-12-0${n}T07:00:00.000Z`, text: `Question ${n}?` }] as CardBox['messages'] })

interface Kind { name: string; t: object; boxes: CardBoxes; description: string | null }
const KINDS: Kind[] = [
  // His opened FYI, several old boxes behind Earlier, the summary he read among them: no description,
  // no row; the summary stays behind Earlier (2026-12-19: the row never shows reply words).
  { name: 'his opened FYI with three old boxes, the summary read', t: {}, boxes: { decision: null, open: [his(4)], earlier: [his(1), his(2), his(3), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }, description: null },
  // The summary is news he has not read: its own open box with its Acknowledge, no Description.
  { name: 'a summary he has not read', t: {}, boxes: { decision: null, open: [his(1), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z', { ack: { id: 'description', at: '2026-12-05T08:00:00.000Z' } })], earlier: [] }, description: null },
  // The summary is the answer to his message: it stays in that answer's box.
  { name: 'a summary that answers his message', t: {}, boxes: { decision: null, open: [{ ...his(1), text: SUMMARY }], earlier: [] }, description: null },
  // A task-opened card waiting on his decision: the decision took the summary as its words.
  { name: 'task-opened, waiting on his decision, the decision holds the summary', t: {}, boxes: { decision: box('decision', 'decision', SUMMARY, '2026-12-05T09:00:00.000Z'), open: [box('opener', 'opener', 'The strawberries are turning red. '.repeat(6), '2026-12-05T07:00:00.000Z')], earlier: [] }, description: null },
  // The same with the thread's own description field (a later change adds it): those words, the boxes as they are.
  { name: 'task-opened, waiting on his decision, its own description', t: { description: '  Nets for the strawberry bed before the birds come.  ' }, boxes: { decision: box('decision', 'decision', SUMMARY, '2026-12-05T09:00:00.000Z'), open: [box('opener', 'opener', 'The strawberries are turning red.', '2026-12-05T07:00:00.000Z')], earlier: [] }, description: 'Nets for the strawberry bed before the birds come.' },
  // Opened explicitly: its description is its opener's words too. The row is always there (2026-12-18).
  { name: 'opened with a description that is its unread opener', t: { description: 'Sow the broad beans under the fleece.' }, boxes: { decision: null, open: [box('opener', 'opener', 'Sow the broad beans  under the fleece.', '2026-12-05T07:00:00.000Z', { ack: { id: 'opener', at: '2026-12-05T07:00:00.000Z' } })], earlier: [] }, description: 'Sow the broad beans under the fleece.' },
  { name: 'opened with a description that is its read opener', t: { description: 'Sow the broad beans under the fleece.' }, boxes: { decision: null, open: [his(2)], earlier: [box('opener', 'opener', 'Sow the broad beans under the fleece.', '2026-12-05T07:00:00.000Z')] }, description: 'Sow the broad beans under the fleece.' },
  // A closed copy whose every box he read, no description (QA 2026-12-19: rows of 1390 and 833 characters of
  // the summary): no row, the summary stays behind Earlier.
  { name: 'a closed copy, all read', t: { closed: { how: 'acked' } }, boxes: { decision: null, open: [], earlier: [his(1), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }, description: null },
  // An earlier update a newer summary replaced is history, never the Description.
  { name: 'an earlier update only', t: {}, boxes: { decision: null, open: [], earlier: [box('note', 'update', 'The old plan was one cherry kind.', '', { history: true })] }, description: null },
]

const texts = (b: CardBoxes) => [b.decision?.text, ...b.open.map((x) => x.text), ...b.earlier.map((x) => x.text)].filter((x): x is string => !!x)

describe('the Description row: its words, never a box too', () => {
  it.each(KINDS)('$name', ({ t, boxes, description }) => {
    const out = describedBoxes(t, boxes)
    expect(out.description?.text ?? null).toBe(description)
    if (out.description) {
      // Nothing read twice: the words it draws are no box's words, open or behind Earlier.
      // Only the thread's own field (2026-12-19).
      expect(out.description.from).toBe('description')
      expect(out.description.text).toBe(ownDescriptionOf(t))
    } else {
      expect(out.boxes).toBe(boxes)
    }
    // The open boxes, their Acknowledge and the decision are never touched.
    expect(out.boxes.open).toBe(boxes.open)
    expect(out.boxes.decision).toBe(boxes.decision)
  })
  // A Description says what the request is and why, so a summary or a reply never stands in for it.
  it('a thread with no description draws no row on any card kind, its summary still once in a box', () => {
    for (const k of KINDS.filter((x) => !ownDescriptionOf(x.t))) {
      expect(cardDescriptionOf(k.t), k.name).toBeNull()
      const out = describedBoxes(k.t, k.boxes)
      expect(out, k.name).toEqual({ description: null, boxes: k.boxes })
      const had = texts(k.boxes).filter((x) => x.trim() === SUMMARY).length
      expect(texts(out.boxes).filter((x) => x.trim() === SUMMARY).length, k.name).toBe(had)
    }
    // A read summary stays behind Earlier, as its box.
    const read: CardBoxes = { decision: null, open: [], earlier: [box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }
    expect(describedBoxes({}, read).boxes.earlier.filter(isSummaryBox)).toHaveLength(1)
    // The chat card too: its summary is never its row.
    expect(chatDescriptionOf({}, 'Lid on tonight.')).toBeNull()
    expect(chatDescriptionOf({}, null)).toBeNull()
  })
  it('the chat card: its thread\'s description, unless the card says those words', () => {
    expect(chatDescriptionOf({ description: 'Cold frame plan.' }, SUMMARY)).toEqual({ text: 'Cold frame plan.', from: 'description' })
    // The chat card has no box to take out (review of 2026-12-18): when its own words already are the
    // thread's description (an explicit open's opener), a row would read them twice on opening, so none.
    expect(chatDescriptionOf({ description: 'Cold frame plan.' }, 'Cold frame plan.')).toBeNull()
    expect(chatDescriptionOf({ description: 'Cold frame plan.' }, 'Done. Cold  frame plan.')).toBeNull()
    expect(chatDescriptionOf({ description: 'Cold frame plan.' }, 'Lid on tonight.')).toEqual({ text: 'Cold frame plan.', from: 'description' })
    expect(chatDescriptionOf({}, 'Lid on tonight.')).toBeNull()
  })
})

describe('a thread with its own description always has its Description row (2026-12-18, his explicitly opened threads showed none)', () => {
  const OWN = 'Sow the broad beans under the fleece.'
  const t = { description: OWN }
  it('said by a read opener box behind Earlier: the row, and that box leaves the conversations', () => {
    const opener = box('opener', 'opener', 'Sow the broad beans  under the fleece.', '2026-12-05T07:00:00.000Z')
    const boxes: CardBoxes = { decision: null, open: [his(2)], earlier: [his(1), opener] }
    const out = describedBoxes(t, boxes)
    expect(out.description).toEqual({ text: OWN, from: 'description' })
    expect(out.boxes.earlier).toEqual([his(1)])
    expect(out.boxes.open).toBe(boxes.open)
  })
  it('said by an unread opener box (its own Acknowledge): the row, and the box stays', () => {
    const opener = box('opener', 'opener', OWN, '2026-12-05T07:00:00.000Z', { ack: { id: 'opener', at: '2026-12-05T07:00:00.000Z' } })
    const boxes: CardBoxes = { decision: null, open: [opener], earlier: [] }
    const out = describedBoxes(t, boxes)
    expect(out.description).toEqual({ text: OWN, from: 'description' })
    expect(out.boxes).toBe(boxes)
  })
  it('said by a box behind Earlier marked new, a box being written, his own answer, or the decision: the row, every box kept', () => {
    for (const boxes of [
      { decision: null, open: [], earlier: [box('note', 'update', OWN, '', { history: true, unread: true })] },
      { decision: null, open: [], earlier: [box('opener', 'opener', OWN, '', { live: true })] },
      { decision: null, open: [], earlier: [{ ...his(1), text: OWN }] },
      { decision: box('decision', 'decision', OWN, '2026-12-05T09:00:00.000Z'), open: [], earlier: [] },
    ] as CardBoxes[]) {
      const out = describedBoxes(t, boxes)
      expect(out.description?.text).toBe(OWN)
      expect(out.boxes).toBe(boxes)
    }
  })
  it('no description: no row', () => {
    const boxes: CardBoxes = { decision: null, open: [his(2)], earlier: [box('opener', 'opener', OWN, '2026-12-05T07:00:00.000Z')] }
    expect(describedBoxes({}, boxes)).toEqual({ description: null, boxes })
  })
  it('the head still has its TLDR when the opener is the description and no latest is stored', () => {
    const opened = { title: 'Broad beans', description: OWN, opener: { text: OWN } }
    const boxes: CardBoxes = { decision: null, open: [], earlier: [box('opener', 'opener', OWN, '2026-12-05T07:00:00.000Z')] }
    const d = cardDescriptionOf(opened)!
    expect(headTldrOf(opened, { drawn: drawnOnNodeCard({ description: d.text }) })).toBe(OWN)
  })
  it('the folded row and the open card say the same line: an explicit open with no latest, a reply on it', () => {
    // Review of 2026-12-18: the folded row read the description's first sentence, the open card (whose
    // Description row holds those words) the reply's: the row is handed the same Description.
    const REPLY = 'The fleece went on at dusk. The beans are in two rows.'
    const opened: HeadThread = { title: 'Broad beans', state: 'answered', description: OWN, opener: { text: OWN }, messages: [{ text: OWN, answer: { text: REPLY } }] }
    const boxes: CardBoxes = { decision: null, open: [box('tm-00000000b001', 'answer', REPLY, '2026-12-05T08:00:00.000Z')], earlier: [box('opener', 'opener', OWN, '2026-12-05T07:00:00.000Z')] }
    const d = describedBoxes(opened, boxes)
    expect(d.description?.text).toBe(OWN)
    const card = headTldrOf(opened, { drawn: drawnOnNodeCard({ boxes: { decision: null, open: d.boxes.open }, description: d.description!.text }) })
    const popped = headTldrOf(opened, { drawn: drawnOnPoppedCard({ boxes: { decision: null, open: d.boxes.open }, description: d.description!.text }) })
    const row = headTldrOf(opened, { drawn: drawnOnFoldedRow(d.description!.text) })
    // 2026-12-19 (no raw reply on a head): the reply's sentence is no longer a candidate; its own description's first is the line, on all three.
    expect(card).toBe('Sow the broad beans under the fleece.')
    expect(popped).toBe(card)
    expect(row).toBe(card)
    // The row's component hands the card's Description to its line; both card kinds give it theirs.
    expect(read('web/src/components/org/thread-fold.tsx')).toContain('headTldrOf(t, { drawn: drawnOnFoldedRow(description, boxWords), desc:')
    expect(read('web/src/components/org/OrgThreads.tsx')).toMatch(/<ThreadFoldedItem t=\{t\}[^\n]*description=\{description\?\.text\}/)
    expect(read('web/src/components/org/PoppedThreadCard.tsx')).toMatch(/<ThreadFoldedItem t=\{t\}[^\n]*description=\{description\?\.text\}/)
  })
})

/** A box he read or not, by when he asked; `read`: behind Earlier in the model. */
const asked = (n: string, hhmm: string) => box(`tm-0000000${n}`, 'answer', `Answer at ${hhmm}.`, `2026-12-10T${hhmm}:30.000Z`, { asked: `2026-12-10T${hhmm}:00.000Z`, messages: [{ id: `tm-0000000${n}`, at: `2026-12-10T${hhmm}:00.000Z`, text: `Question at ${hhmm}?` }] as CardBox['messages'] })
const order = (x: { hidden: CardBox[]; shown: Array<{ b: CardBox }> }) => [...x.hidden, ...x.shown.map((s) => s.b)].map((b) => b.asked ?? b.at)

describe('the conversations: ONE time line, read-ness never reorders (review r1, P1)', () => {
  it('he acknowledged the 12:00 reply alone, the 09:00 one is unread: 09:00 above 12:00, nothing hidden', () => {
    const x = timeLineOf([asked('a9', '09:00')], [asked('a12', '12:00')])
    expect(x.hidden).toEqual([])
    expect(x.shown.map((s) => [s.b.key, s.earlier])).toEqual([['tm-0000000a9', false], ['tm-0000000a12', true]])
  })
  it('mixed read and unread across times: only the read ones older than every box shown hide, the whole order by time', () => {
    const drawn = [asked('b9', '09:00'), asked('b14', '14:00')]
    const earlier = [asked('b12', '12:00'), asked('b8', '08:00'), asked('b16', '16:00'), asked('b7', '07:00')]
    const x = timeLineOf(drawn, earlier)
    // Load earlier holds a prefix of the time line: 07:00 and 08:00, oldest first.
    expect(x.hidden.map((b) => b.key)).toEqual(['tm-0000000b7', 'tm-0000000b8'])
    // Shown: 09:00 (unread), 12:00 (read, in its place), 14:00 (unread), 16:00 (read, the newest, never behind Load earlier).
    expect(x.shown.map((s) => [s.b.key, s.earlier])).toEqual([['tm-0000000b9', false], ['tm-0000000b12', true], ['tm-0000000b14', false], ['tm-0000000b16', true]])
    expect(order(x)).toEqual([...order(x)].sort())
    // The newest box is on screen.
    expect(x.shown.at(-1)!.b.key).toBe('tm-0000000b16')
  })
  it('every box read: all behind Load earlier, by time; a decision with no time is the newest; a read box with no time the oldest', () => {
    expect(timeLineOf([], [asked('c12', '12:00'), asked('c9', '09:00')]).hidden.map((b) => b.key)).toEqual(['tm-0000000c9', 'tm-0000000c12'])
    const d = box('decision', 'decision', 'Net it?', '')
    const note = box('note', 'update', 'The old plan.', '', { history: true })
    const x = timeLineOf([asked('d9', '09:00'), d], [asked('d12', '12:00'), note])
    expect(x.hidden).toEqual([note])
    expect(x.shown.map((s) => s.b.key)).toEqual(['tm-0000000d9', 'tm-0000000d12', 'decision'])
  })
  it('over every kind of card above: the line is the open and read boxes, each once', () => {
    for (const k of KINDS) {
      const x = timeLineOf(k.boxes.open, k.boxes.earlier)
      const line = x.shown
      expect(x.hidden.length + x.shown.length, k.name).toBe(k.boxes.open.length + k.boxes.earlier.length)
      expect(line.filter((s) => !s.earlier).map((s) => s.b), k.name).toEqual(k.boxes.open)
    }
  })
})

describe('the head\'s TLDR is never a sentence of the Description (review r1, P3)', () => {
  // A thread with no stored latest: the fallback reads its summary first.
  // 2026-12-19: an opener's sentence is no candidate any more (no raw message on a head); an ask it no longer waits on is.
  const t = { title: 'The cold frame', reply: SUMMARY, ask: 'Which tomatoes go in the frame this spring?', opener: { text: 'Which tomatoes go in the frame this spring?' } }
  const first = 'Three kinds go in the cold frame: two cherry and one plum.'
  it('without the Description handed in, the fallback is the summary\'s first sentence (the repeat this guards)', () => {
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({}) })).toBe(first)
  })
  it.each([
    ['the node\'s card', (d: string) => drawnOnNodeCard({ description: d })],
    ['a thread of a task below', (d: string) => drawnOnPoppedCard({ description: d })],
    ['the chat card', (d: string) => drawnOnChatCard({ words: 'Lid on tonight.', description: d })],
  ] as const)('%s: the card\'s one Description goes to its head too', (_name, drawn) => {
    const boxes: CardBoxes = { decision: null, open: [his(4)], earlier: [his(1), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }
    // A description that says the summary's sentences (its own field: the only words a row draws).
    const d = cardDescriptionOf({ ...t, description: SUMMARY })!
    expect(d.text).toBe(SUMMARY)
    const line = headTldrOf(t, { drawn: drawn(d.text) })
    expect(line).not.toBeNull()
    for (const s of SUMMARY.split(/(?<=\.)\s+/)) expect(sameWords(line, s), `the TLDR says the Description's sentence again: ${s}`).toBe(false)
    expect(line).toBe('Which tomatoes go in the frame this spring?')
    // With only the opener besides the Description: the Description's first, the last resort, never the opener's sentence.
    expect(headTldrOf({ ...t, ask: undefined }, { drawn: drawn(d.text) })).toBe(first)
  })
  it('the boxes draw the same Description the card decided: none from a summary, which stays behind Earlier or in the decision box', () => {
    const boxes: CardBoxes = { decision: null, open: [his(4)], earlier: [his(1), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }
    const d = cardDescriptionOf({})
    expect(d).toBeNull()
    expect(withDescription(boxes, d)).toEqual({ description: null, boxes })
    // The decision box took the summary as its words (decisionTakesSummary): no row, the words are in that box.
    const taken: CardBoxes = { decision: box('decision', 'decision', SUMMARY, '2026-12-05T09:00:00.000Z'), open: [his(4)], earlier: [his(1)] }
    expect(withDescription(taken, cardDescriptionOf({}))).toEqual({ description: null, boxes: taken })
  })
})

describe('every surface draws the formal thread', () => {
  it('the head: one TLDR, in body text, never the grey latest line beside it', () => {
    const css = read('web/src/styles/org-threads.css')
    const rule = /\.org-thread-tldr \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule, 'the TLDR rule').toMatch(/font-size: var\(--font-size-md\)/)
    expect(rule).toMatch(/color: var\(--fg\);/)
    expect(rule, 'the TLDR is cut or drawn as small grey meta').not.toMatch(/ellipsis|nowrap|font-size-(xs|sm)|fg-secondary|fg-muted/)
    // The node's own card: no ThreadLatest, nor its room, while the head names the thread; its latest is not counted as drawn then.
    const node = read('web/src/components/org/OrgThreads.tsx')
    expect(node).toContain('{!names && (latestShown && headLatest ? <ThreadLatest')
    expect(node).toContain('latest: names || fold.latestHeld ? null : headLatest?.text')
    // No other card draws a grey latest line under its head.
    for (const f of ['web/src/components/org/PoppedThreadCard.tsx', 'web/src/components/sessions/chat-thread-card.tsx']) expect(read(f), f).not.toMatch(/<ThreadLatest\b/)
  })
  it('the Description: folded by default, above the conversations, on the node\'s cards, a thread of a task below and the chat card', () => {
    const row = read('web/src/components/org/thread-description-row.tsx')
    expect(row).toMatch(/const \[open, setOpen\] = useRowDisclosure\(`thread-description\\n\$\{t\.id\}[^\n]*, false\);/)
    expect(row).toMatch(/\{\(open \|\| whole \|\| edit\.editing\) && \(\s*<div id=\{id\} className="org-thread-description"/)
    const boxes = read('web/src/components/org/thread-card-boxes.tsx')
    expect(boxes).toContain('const formal = useCardNames() && !compact;')
    expect(boxes).toContain('formal ? withDescription(given, described)')
    // Decided once per card and handed to its head and its boxes (review r1, P3).
    const node = read('web/src/components/org/OrgThreads.tsx')
    expect(node).toContain('cardDescriptionOf(t)')
    expect(node).toContain('description: description?.text,')
    expect(node).toMatch(/const boxProps = \{[^\n]*\bdescription,/)
    const popped = read('web/src/components/org/PoppedThreadCard.tsx')
    expect(popped).toContain('cardDescriptionOf(t)')
    expect(popped).toContain('description: description?.text }')
    expect(popped).toContain('<ThreadCardBoxes t={justSaid ? boxThread : t} sent={inPlace} boxes={beside.boxes} description={description}')
    // Drawn before the ground, so it is above every conversation.
    expect(boxes.indexOf('{descriptionRow}')).toBeGreaterThan(0)
    expect(boxes.indexOf('{descriptionRow}')).toBeLessThan(boxes.indexOf('<div ref={groundRef}'))
    // Both card kinds draw their boxes through this one door.
    expect(read('web/src/components/org/thread-card-decision.tsx')).toContain('<ThreadCardBoxes {...box}')
    expect(read('web/src/components/org/PoppedThreadCard.tsx')).toContain('<ThreadCardBoxes t={justSaid ? boxThread : t} sent={inPlace} boxes={beside.boxes}')
    const chat = read('web/src/components/sessions/chat-thread-card.tsx')
    expect(chat).toContain('const description = useChatCardDescription(here, words);')
    expect(chat).toContain('drawnOnChatCard({ words: wordsDrawn, description: !folded && !light ? description?.text : null, questions: t && decides ? questionsDrawn(t, !t.heldAsk, t.heldAsk?.ask) : [] })')
    expect(chat).toContain('<ChatCardDescription t={here} state={state} row={seenCard.row} description={description} />')
  })
  it('the conversations: Load earlier at their top, the earlier ones above the open ones, the open ones held in place, folded again by the same control', () => {
    const boxes = read('web/src/components/org/thread-card-boxes.tsx')
    const ground = boxes.slice(boxes.indexOf('<div ref={groundRef}'))
    const load = ground.indexOf('{atTop && earlierRow && (')
    const earlier = ground.indexOf('{atTop && earlierRow && earlierOpen && above.length > 0 && <ol')
    const open = ground.indexOf('<ol className="org-thread-boxes" ')
    expect(load).toBeGreaterThan(0)
    expect(load).toBeLessThan(earlier)
    expect(earlier).toBeLessThan(open)
    // The chat's words, on the card's own fold control, drawn in both states so the opened ones can be folded back.
    const control = ground.slice(load, earlier)
    expect(control).toMatch(/<DisclosureButton expanded=\{earlierOpen\} className="org-thread-toggle" data-testid="org-thread-history"[^>]*onClick=\{foldEarlier\}>/)
    expect(control).toContain("{earlierOpen ? 'Hide earlier' : 'Load earlier'} {'\\u00b7'}")
    expect(boxes).toContain('setEarlierOpen(!earlierOpen);\n  };')
    // Its press either way holds the open boxes where they were.
    expect(boxes).toContain('keep.current = { el, at: placeInList(el) };')
    expect(boxes).toMatch(/if \(k\?\.el\.isConnected\) keepAt\(k\.el, k\.at\);\n\s*\}, \[earlierOpen\]\);/)
    // With every one of them behind Load earlier their list is drawn empty: the control he pressed is held, not that list.
    expect(boxes).toContain(': open?.childElementCount ? open : null;')
    // keepAt scrolls the list by the drift, the keepers told first and the write marked.
    expect(read('web/src/hooks/scroll-jump.ts')).toMatch(/export function keepAt\([^\n]*\n[^}]*if \(!box \|\| Math\.abs\(drift\) < 0\.5\) return;[^}]*stood = edge\(\);\s*tellKeepers\(box\);\s*markProgrammaticScroll\(box\);\s*box\.scrollTop \+= drift \+ edge\(\) - stood;\s*\}/)
    // ONE time line: Load earlier holds only its prefix, the rest drawn in time order (P1).
    expect(boxes).toContain('formal ? timeLineOf(drawn, before)')
    // The earlier ones, less what the picture of a decision he answered says already.
    expect(boxes).toMatch(/before = \(placed \? besidePictures.*besideDecided/)
    expect(ground).toContain('{rows(above.map((b) => ({ b, earlier: true })))}')
    expect(ground).toContain('{main}')
    expect(boxes).toContain('const main = rows(inLine)')
    // The control stays, so his focus stays on it: nothing moves it to a box loaded (P2 held by the control itself).
    const press = boxes.slice(boxes.indexOf('const keep = useRef'), boxes.indexOf('}, [earlierOpen]);'))
    expect(press).toContain('const foldEarlier = ')
    expect(press).not.toContain('.focus(')
    // Its name says its own words (folded "Load earlier", open "Hide earlier").
    expect(control).toContain('aria-label={loadEarlierName(earlierOpen, hidden.length, fresh)}')
  })
  it('the lean room above a chat keeps the TLDR one cut line (review r1, P4)', () => {
    const css = read('web/src/styles/top-thread.css')
    expect(css).toMatch(/\.session-top\[data-room="lean"\] \.top-thread-list :is\(\.org-thread-head > \.org-thread-tldr, [^)]*\.org-thread-tldr\) \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/)
  })
})
