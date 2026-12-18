/**
 * A thread card reads as a formal thread (experiment threads_conversation_status; 2026-12-18, the
 * user: "a thread is a formal thing like a task: a title, a TLDR and a description, the description
 * may be hidden by default, and under them the cards are the conversations ... older at the top, newer
 * at the bottom, and I can load earlier ones"). Looking at a card with a bold title, one small grey
 * line and three old boxes he asked what the difference was from what he asked for.
 *
 * The model half (web/src/components/org/thread-description.ts): over every card kind's boxes (his
 * opened FYI with several old boxes, a task-opened card waiting on his decision with a long opener and
 * a summary, a card whose summary answers his message, a summary he has not read, a closed copy) the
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
import { chatDescriptionOf, describedBoxes, isSummaryBox, ownDescriptionOf } from '../../web/src/components/org/thread-description'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const box = (key: string, kind: CardBox['kind'], text: string, at: string, extra: Partial<CardBox> = {}): CardBox => ({ key, ackId: key, kind, messages: [], text, at, ack: null, ...extra })
const SUMMARY = 'Three kinds go in the cold frame: two cherry and one plum. The frame gets the lid at night until May.'
const his = (n: number) => box(`tm-00000000f00${n}`, 'answer', `Answer ${n} about the frame.`, `2026-12-0${n}T08:00:00.000Z`, { messages: [{ id: `tm-00000000f00${n}`, at: `2026-12-0${n}T07:00:00.000Z`, text: `Question ${n}?` }] as CardBox['messages'] })

interface Kind { name: string; t: object; boxes: CardBoxes; description: string | null }
const KINDS: Kind[] = [
  // His opened FYI, several old boxes behind Earlier, the summary he read among them: the Description.
  { name: 'his opened FYI with three old boxes, the summary read', t: {}, boxes: { decision: null, open: [his(4)], earlier: [his(1), his(2), his(3), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }, description: SUMMARY },
  // The summary is news he has not read: its own open box with its Acknowledge, no Description.
  { name: 'a summary he has not read', t: {}, boxes: { decision: null, open: [his(1), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z', { ack: { id: 'description', at: '2026-12-05T08:00:00.000Z' } })], earlier: [] }, description: null },
  // The summary is the answer to his message: it stays in that answer's box.
  { name: 'a summary that answers his message', t: {}, boxes: { decision: null, open: [{ ...his(1), text: SUMMARY }], earlier: [] }, description: null },
  // A task-opened card waiting on his decision: the decision took the summary as its words.
  { name: 'task-opened, waiting on his decision, the decision holds the summary', t: {}, boxes: { decision: box('decision', 'decision', SUMMARY, '2026-12-05T09:00:00.000Z'), open: [box('opener', 'opener', 'The strawberries are turning red. '.repeat(6), '2026-12-05T07:00:00.000Z')], earlier: [] }, description: null },
  // The same with the thread's own description field (a later change adds it): those words, the boxes as they are.
  { name: 'task-opened, waiting on his decision, its own description', t: { description: '  Nets for the strawberry bed before the birds come.  ' }, boxes: { decision: box('decision', 'decision', SUMMARY, '2026-12-05T09:00:00.000Z'), open: [box('opener', 'opener', 'The strawberries are turning red.', '2026-12-05T07:00:00.000Z')], earlier: [] }, description: 'Nets for the strawberry bed before the birds come.' },
  // Opened explicitly: its description is its opener's words too; the opener box keeps them, no row says them again.
  { name: 'opened with a description that is its opener', t: { description: 'Sow the broad beans under the fleece.' }, boxes: { decision: null, open: [box('opener', 'opener', 'Sow the broad beans  under the fleece.', '2026-12-05T07:00:00.000Z')], earlier: [] }, description: null },
  // A closed copy whose every box he read: the summary leaves Earlier for the Description.
  { name: 'a closed copy, all read', t: { closed: { how: 'acked' } }, boxes: { decision: null, open: [], earlier: [his(1), box('description', 'update', SUMMARY, '2026-12-05T08:00:00.000Z')] }, description: SUMMARY },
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
      expect(out.description.from).toBe(ownDescriptionOf(t) ? 'description' : 'summary')
      if (out.description.from === 'summary') {
        expect(texts(out.boxes).some((x) => x.trim() === out.description!.text), 'the Description is drawn as a box too').toBe(false)
        expect(out.boxes.earlier.some((x) => isSummaryBox(x))).toBe(false)
      }
    } else {
      expect(out.boxes).toBe(boxes)
    }
    // His open boxes, their Acknowledge and the decision are never touched.
    expect(out.boxes.open).toBe(boxes.open)
    expect(out.boxes.decision).toBe(boxes.decision)
  })
  it('the chat card: its thread\'s description, else its summary, unless the card says those words', () => {
    expect(chatDescriptionOf({}, SUMMARY, SUMMARY)).toBeNull()
    expect(chatDescriptionOf({}, SUMMARY, `Done. ${SUMMARY}`)).toBeNull()
    expect(chatDescriptionOf({}, SUMMARY, 'Lid on tonight.')).toEqual({ text: SUMMARY, from: 'summary' })
    expect(chatDescriptionOf({ description: 'Cold frame plan.' }, SUMMARY, SUMMARY)).toEqual({ text: 'Cold frame plan.', from: 'description' })
    expect(chatDescriptionOf({}, null, 'Lid on tonight.')).toBeNull()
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
    expect(row).toMatch(/const \[open, setOpen\] = useRowDisclosure\(`thread-description\\n\$\{threadId\}[^\n]*, false\);/)
    expect(row).toMatch(/\{open && \(\s*<div id=\{id\} className="org-thread-description"/)
    const boxes = read('web/src/components/org/thread-card-boxes.tsx')
    expect(boxes).toContain('const formal = useCardNames() && !compact;')
    expect(boxes).toContain('formal ? describedBoxes(t, given)')
    // Drawn before the ground, so it is above every conversation.
    expect(boxes.indexOf('{descriptionRow}')).toBeGreaterThan(0)
    expect(boxes.indexOf('{descriptionRow}')).toBeLessThan(boxes.indexOf('<div ref={groundRef}'))
    // Both card kinds draw their boxes through this one door.
    expect(read('web/src/components/org/thread-card-decision.tsx')).toContain('<ThreadCardBoxes {...box}')
    expect(read('web/src/components/org/PoppedThreadCard.tsx')).toContain('<ThreadCardBoxes t={t} boxes={boxes}')
    expect(read('web/src/components/sessions/chat-thread-card.tsx')).toContain('<ChatCardDescription t={t} row={seenCard.row} words={words} />')
  })
  it('the conversations: Load earlier at their top, the earlier ones above the open ones, the open ones held in place', () => {
    const boxes = read('web/src/components/org/thread-card-boxes.tsx')
    const ground = boxes.slice(boxes.indexOf('<div ref={groundRef}'))
    const load = ground.indexOf('{formal && earlierRow && !earlierOpen && (')
    const earlier = ground.indexOf('{formal && earlierRow && earlierOpen && <ol')
    const open = ground.indexOf('<ol className="org-thread-boxes">')
    expect(load).toBeGreaterThan(0)
    expect(load).toBeLessThan(earlier)
    expect(earlier).toBeLessThan(open)
    // The chat's words, on the card's own fold control.
    expect(ground).toMatch(/<DisclosureButton expanded=\{false\} className="org-thread-toggle" data-testid="org-thread-history"/)
    expect(ground).toMatch(/Load earlier \{'\\u00b7'\}/)
    // Its press holds the open boxes where they were.
    expect(boxes).toContain('if (box && Math.abs(drift) >= 0.5) { tellKeepers(box); markProgrammaticScroll(); box.scrollTop += drift; }')
  })
})
