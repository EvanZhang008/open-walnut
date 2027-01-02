/**
 * What a box of a boxed card draws (threads_card_boxes): a follow-up shows only its question and its
 * answer, and one reply is one thing (point 7). So a box holds the user's messages, one
 * answer, its keys (its Acknowledge, its "...", the tasks it handed on to) and its time line, with a
 * quiet label on a box of the node's own words. Nothing else: the summary a newer one replaced was
 * drawn inside a box as "Earlier summary" beside the answer, a second copy of a reply on the card;
 * it is now the node's earlier update. An older summary under a newer answer he has not read is a box
 * of its own with its own Acknowledge; every other one (the earlier note a write carried, read or
 * not) is never an open box: it is behind Earlier, marked new while unread (thread-card-boxes-model.ts
 * historyOf; 2026-12-06, a thread that holds one thing shows one box).
 * Found from the source: every part CardBoxRow renders, and every field of a box. A new part fails
 * here until it is one of these.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const VIEW = read('web/src/components/org/thread-card-boxes.tsx')
// Which boxes a card has is built in the core file the web model re-exports; what the drawing adds is in the web one.
const MODEL = `${read('src/core/org/thread-card-boxes.ts')}\n${read('web/src/components/org/thread-card-boxes-model.ts')}`
const row = VIEW.slice(VIEW.indexOf('function CardBoxRow'), VIEW.indexOf('\nconst NO_BOXES'))
const all = (re: RegExp, s: string) => [...new Set([...s.matchAll(re)].map((m) => m[1]!))].sort()

/** Each part a box renders, and which of the four it is (and, threads_box_input, its own Follow up field). */
const PARTS: Record<string, 'his messages' | 'one answer' | 'its keys' | 'its time line' | 'its label' | 'its field'> = {
  Bubble: 'his messages',
  ThreadReplyDescription: 'one answer',
  // Its answer's words, stored or being written (card-live-words.tsx), and the time line's word while written.
  RowWords: 'one answer',
  // What else the thread keeps beside it, each with its time (request-updates.tsx).
  MoreWords: 'one answer',
  LiveWhen: 'its time line',
  // The time its grey has left, after its status (stay-ring.tsx).
  RingSeat: 'its time line',
  // The room of its Acknowledge while its answer is still written.
  LiveRoom: 'its keys',
  HandedTo: 'its keys',
  'org-thread-box-handed': 'its keys',
  CardBoxMenu: 'its keys',
  'org-thread-box-end': 'its keys',
  'org-thread-entry-ack': 'its keys',
  // The line saying his Acknowledge of this box was refused, and why (thread-write-failure.tsx): beside its keys.
  CardWriteFailure: 'its keys',
  'btn btn-sm org-thread-entry-ack': 'its keys',
  'org-thread-entry-meta': 'its time line',
  'org-thread-entry-by': 'its time line',
  'org-thread-live-writing': 'its time line',
  'session-working-label': 'its time line',
  'org-thread-box-label': 'its label',
  // threads_keys_below: who speaks, and the marks at its first line and at the end of its words (keys-below.ts).
  BoxLast: 'its label',
  // The type of those marks' refs, no part.
  HTMLElement: 'its label',
  'org-thread-entry-head': 'its label',
  // Not read yet (the earlier update behind Earlier while its summary is unread): the one unread dot.
  'org-thread-entry-unread': 'its label',
  'task-unread-dot org-thread-box-unread': 'its label',
  // Its own status (threads_conversation_status, ConversationStatus.tsx), first in its label row.
  ConversationWord: 'its label',
  // The box itself (data-entry, data-ack-id: what the close motion reads).
  'org-thread-entry': 'its keys',
  // Its slot for its stay label drawn at his press (stay-label.tsx): the stay's own keys (Undo), out of the flow.
  AtPressRoot: 'its keys',
}

/** Every field of a box, and what it draws or carries. */
const FIELDS = ['key', 'ackId', 'kind', 'messages', 'text', 'at', 'saidAt', 'asked', 'ack', 'seen',
  // The decision's: words it says again, drawn in no box, which he has had with it (had-on-screen.ts).
  'saysToo', 'handedTo', 'history',
  // The carried note's entry behind Earlier: its time line ("before <the summary's time>") and its unread dot.
  'before', 'unread', 'shared', 'entry', 'exchange',
  // The answer being written (card-live-thread.ts liveRow): its words are the stream's, drawn by StreamWords alone.
  'live',
  // A read holding box behind Earlier (threads_holding_ack), still counted by the compact card's line.
  'heldRead',
  // A box of his the server marked answered past (toldWaits, result_since): its time line is its time alone.
  'waits',
  // The new words alone of a box held above the box he pressed in (thread-box-held-above.ts newPartOf): drawn with no bubble, field or menu.
  'part',
  // Its words come from the reply the thread keeps under his message (request-runs.ts withStoredReplies): drawn as any answer's.
  'filed',
  // Unread words cut from another box: no Acknowledge of its own, it greys with the one that reads them (withOwnAnswers).
  'readBy',
  // The node's update as the Response of the question it is stored under (withUpdatesUnder): drawn as any answer's.
  'fromUpdate',
  // The same answer as his other messages hold it: drawn by nothing, its one Acknowledge reads them too (acksOf).
  'also',
  // Its other stored answers, each a Response with its own time on a Request (request-more-answers.ts).
  'more',
  // Its words answer no question of his: its Request still says WIP (request-one-answer.ts waitingAsServed, RequestCard.tsx).
  'none',
  // The question of a decision he made, over its words (request-decided.ts, card-live-words.tsx RowWords).
  'decided',
  // A decision's: the message of his it was asked under. Drawn by nothing: his words from its Reply name it (wordsRefOf).
  'under',
  // Its options, the one he picked marked (request-decided.ts, card-live-words.tsx RowWords).
  'chose',
  // His messages that answered it: the first is drawn under those options (decision-answer.ts, RequestCard.tsx AnswerGiven).
  'answered',
  // Its messages drawn at the decision they answered, and the card of that decision, which it stands in (decision-answer.ts withAnswersInPlace): drawn by nothing.
  'inDecision', 'card',
  // Why the agent asks that question no more, under it (request-decided.ts, card-live-words.tsx RowWords).
  'over',
  'asks',
  // Which question of the thread that is (request-each.ts standsIn).
  'askOf',
  // On the decision's box: the question it asks, so one put again stays in the Request he reads it in (thread-card-boxes.tsx homeOn). Nothing of it is drawn.
  'asking',
  // News on the way to an answer that he acknowledged; a long run of them takes one row (request-more-answers.ts, request-updates.tsx).
  'note']

/**
 * Every kind of box (BOX_KINDS) and where an earlier update a newer summary replaced may stand as
 * one: 'never' (it is no such box), or 'own Acknowledge only' (an open box only with an Acknowledge
 * of its own: the older summary under a newer answer; the carried note never). A new kind must say.
 */
const REPLACED: Record<string, 'never' | 'own Acknowledge only'> = {
  answer: 'never', holding: 'never', waiting: 'never', update: 'own Acknowledge only', opener: 'never', decision: 'never',
}

describe('a box draws his messages, one answer, its keys and its time line', () => {
  it('every part CardBoxRow renders is one of them', () => {
    const parts = [
      ...all(/<([A-Z][A-Za-z]+)[\s>/]/g, row).filter((c) => c !== 'HTMLLIElement'),
      ...all(/data-testid="([^"]+)"/g, row),
      ...all(/className="([^"]+)"/g, row),
    ]
    expect(parts.filter((p) => !PARTS[p]), 'a new part in a box: a box draws only his messages, one answer, its keys and its time line').toEqual([])
    expect(row).not.toMatch(/Earlier summary|org-thread-previous|earlierSummary/)
  })

  it('every field of a box is listed', () => {
    const body = MODEL.slice(MODEL.indexOf('export interface CardBox<'), MODEL.indexOf('\n}\n', MODEL.indexOf('export interface CardBox<')))
    expect([...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1])).toEqual(FIELDS)
  })

  it('no open box of a card is the earlier note, in any view: the full card, the compact card and the card without boxes (2026-12-06)', () => {
    const kinds = [...MODEL.matchAll(/export const BOX_KINDS = \[([^\]]+)\]/g)][0]![1]!.match(/'(\w+)'/g)!.map((k) => k.slice(1, -1))
    expect(Object.keys(REPLACED).sort(), 'every kind of box says whether a replaced summary may be one').toEqual([...kinds].sort())
    // A replaced summary is an open box only with its own Acknowledge; every other one is history behind Earlier.
    expect(MODEL).toMatch(/if \(!h\.ack\) \{ folded\.push\(h\); continue; \}/)
    // Behind Earlier, in time order: what he read, the read holding boxes of a card with something unread (threads_holding_ack), then the folded updates.
    expect(MODEL).toMatch(/earlier: \[\.\.\.byTime\(\[\.\.\.earlier, \.\.\.held\]\), \.\.\.folded\.map\(\(h\) => box\(h, null\)\)\]/)
    // The carried note never asks to be open: unread is a mark behind Earlier, nothing more.
    expect(MODEL).toMatch(/out\.push\(\{ key: NOTE_KEY, text: note, \.\.\.\(at \? \{ under: at \} : \{\}\), \.\.\.\(summaryUnread\(t\) && !t\.closed && !noteSeen\(t\) && t\.entriesRead\?\.description !== at \? \{ unread: true as const \} : \{\}\) \}\);/)
    expect(MODEL).not.toMatch(/leavesWith|openShown|besideItsLead/)
    // The compact card draws one open box alone, the newest he has not read (threads_request_response), else the newest, the others counted (the boxes as drawn: a greyed box he acknowledged stays among them, thread-box-pictures.ts).
    expect(VIEW).toMatch(/const pictured = useMemo\(\(\) => picturedBoxes\(boxes\.open, /)
    expect(VIEW).toMatch(/function picturedBoxes\([^\n]*\n  return withStayPictures\(open, /)
    // With a stored compact drawn (threads_compact) the replies inside its one box are no boxes of their own: the same list with them folded in, and the list itself with none (thread-compact-model.ts openWithFold).
    expect(VIEW).toMatch(/const boxed = useMemo\(\(\) => openWithFold\(pictured, fold\), \[pictured, fold\]\);/)
    expect(VIEW).toMatch(/const open = newestOnly \? \[stacked \? newestForHim\(boxed\) : boxed\[boxed\.length - 1\]!\] : boxed;/)
    expect(read('web/src/components/org/thread-compact-model.ts')).toMatch(/if \(!fold\) return open as CardBox<M>\[\];/)
    // No box carries another's Acknowledge id: only its own (the close motion takes one box per press).
    expect(row).toMatch(/data-ack-id=\{ack \? b\.ackId : undefined\}/)
    // The card without boxes draws the server's entries; none of them is the note (it rides its summary's entry).
    const plain = read('src/core/org/thread-card-entries.ts')
    expect(plain).not.toMatch(/NOTE_KEY|'earlier-note'/)
    // Behind Earlier it is a message like any other: its words and its time, with no heading over it.
    expect(VIEW).not.toMatch(/EARLIER_UPDATE_HEAD|Earlier update/)
  })

  it('the Earlier row and an entry in it he has not read carry the one unread dot, one per thing, never a word or a number; the row says it in words to a screen reader', () => {
    expect(MODEL).toMatch(/return b\.earlier\.filter\(\(x\) => x\.unread\)\.length;/)
    // One row per pair of numbers (the count and its dot), so the close motion keeps the old row whole while his box holds;
    // the row's dot only while the fold is closed (open, the entry's dot says it: one signal per thing).
    expect(VIEW).toMatch(/<span key=\{`\$\{hidden\.length\}-\$\{fresh\}`\}><span data-testid="org-thread-count">\{hidden\.length\}<\/span>\{fresh > 0 && !earlierOpen && <EarlierNew n=\{fresh\} \/>\}<\/span>/)
    expect(VIEW).toMatch(/aria-label=\{earlierName\(hidden\.length, fresh\)\}/)
    expect(VIEW).toMatch(/\{b\.unread && !grey && <i className="task-unread-dot org-thread-box-unread" role="img" aria-label="Not read yet"/)
    // The compact card has no Earlier row: its one line that opens the card whole carries the same dot (review of 2026-12-06, M1).
    expect(VIEW).toMatch(/const line = compact \? compactLineOf\(counts\.others, counts\.earlier, fresh, newestOnly && open\[0\] !== boxed\[boxed\.length - 1\]\) : null;/)
    // Counted as before the read holding boxes went behind Earlier (review of 2026-12-08, P3b).
    expect(VIEW).toMatch(/const counts = compactCountsOf\(\{ open: boxed, earlier: boxes\.earlier \}, open\.length\);/)
    expect(VIEW).toMatch(/\{line\.text\}\{line\.dot && <EarlierNew n=\{fresh\} \/>\}/)
    expect(VIEW).toMatch(/aria-label=\{line\.label\} onClick=\{compact!\.onShowAll\}/)
    // ONE piece draws the dot wherever it is (Load earlier, Earlier, the compact line): its markup is written once.
    // What it means is its hover title, the number in it; hidden from a screen reader, whose row name says it.
    expect(VIEW.match(/className="task-unread-dot org-thread-earlier-unread"/g)).toHaveLength(1)
    expect(VIEW.match(/<EarlierNew n=\{fresh\} \/>/g)).toHaveLength(3)
    expect(VIEW).toMatch(/return <i className="task-unread-dot org-thread-earlier-unread" aria-hidden="true" title=\{earlierNewTitle\(n\)\} data-testid="org-thread-earlier-unread" \/>;/)
    expect(MODEL).toMatch(/export const earlierNewTitle = \(n: number\): string => `\$\{n\} earlier \$\{n === 1 \? 'update' : 'updates'\} you have not read`;/)
    // No word for it: the dot is the signal (walnut-ui-requirements rule 17).
    for (const src of [VIEW, MODEL]) expect(src).not.toMatch(/ new`|· new|\d+ new/)
  })
})
