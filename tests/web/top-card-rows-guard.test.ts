/**
 * The newest box of a compact card must stay visible. Extra rows, such as the line that opens the card
 * whole and a row of task chips, take height from the boxes and can push the newest one out of
 * sight, so the top of a chat grows by every row of the boxed card that a plain one has not
 * (web/src/components/org/top-card-rows.ts); tests/e2e/browser/thread-compact-fit.spec.ts seeds one
 * card per kind of such row and checks the newest box shows as much as on the plain card.
 *
 * This guard reads the card's rows from its source (OrgThreads.tsx ThreadCard, and the rows inside
 * the boxes' block, thread-card-boxes.tsx ThreadCardBoxes; thread-ack-rows-scan.ts cardRows) and fails on a row that names no kind
 * here: a new row says which seeded card it is measured as, or why the compact boxed card never
 * draws it. Every kind is a seeded card (compact-fit-cases.ts), and the plain rows are exactly the
 * ones top-card-rows.ts leaves out of the count.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardRows } from './thread-ack-rows-scan'
import { ROW_CASES } from '../e2e/browser/compact-fit-cases'
import { PLAIN_ROWS } from '../../web/src/components/org/top-card-rows'
import { sourceLiterals } from '../helpers/source-literals'

const ROOT = path.resolve(__dirname, '../..')
const at = (f: string) => path.join(ROOT, f)

/** The seeded card a row is measured as (a key of ROW_CASES, `ids` for the id line's own pass), or why the compact boxed card never draws it. */
type Kind = { as: keyof typeof ROW_CASES | 'ids' } | { never: string }
const as = (k: keyof typeof ROW_CASES | 'ids'): Kind => ({ as: k })
const never = (why: string): Kind => ({ never: why })

/** Every row of the card (ThreadCard), by its name (card-rows-scan.ts). */
const CARD: Record<string, Kind> = {
  WatchGrip: never('a Watching copy\'s grip: the top draws no copy'),
  'org-thread-close': never('the card\'s fold: the top draws it unfoldable (foldable false), and it sits out of the flow'),
  KeepReading: never('draws nothing, and only in a Threads list: it keeps the box being read in place'),
  FoldStayHead: never('the stay of the card\'s x: the top draws it unfoldable (foldable false), and it sits out of the flow'),
  'org-thread-head': as('plain'),
  ThreadIdMark: as('ids'),
  TopicThreadBadge: as('banner'),
  ThreadParentLine: as('banner'),
  ThreadUndoLine: as('banner'),
  SnoozedUntil: never('the top draws no snoozed card (snoozed false)'),
  'p.org-thread-follows': as('banner'),
  'org-thread-moved-from': as('banner'),
  'org-thread-moved-to': as('banner'),
  'org-thread-ack-line': as('banner'),
  LateLine: as('banner'),
  // "Outdated" with its reason (threads_organize, ThreadOutdated.tsx): one more line of words among the card's lines.
  ThreadOutdated: as('banner'),
  WordsAtEnd: never('words he left on a closed card: the top draws one he writes on as it was before the close'),
  AskedIn: as('banner'),
  'org-thread-held-said': never('drawn only off the boxed card (!boxed): there it is a box'),
  'org-thread-held-ask': as('banner'),
  KnownBlock: as('banner'),
  ThreadYouAsked: never('drawn only off the boxed card (!boxed)'),
  // Every boxed card draws its boxes through it (thread-card-decision.tsx), with its decision or without: the boxes' ground, a decision one box in it.
  CardDecisionBoxes: as('plain'),
  ThreadReplyBody: never('the card without boxes: the boxed card draws ThreadCardBoxes instead'),
  'org-thread-reply': never('the card without boxes: its summary or Walnut\'s own line'),
  'WordsSayContext.Provider': never('the card without boxes: no row of its own, it says whose words its summary is'),
  'org-thread-summary-stale': never('the card without boxes: under its summary'),
  'org-thread-stand-in': never('the card without boxes: under Walnut\'s own line'),
  // The reply being written on a card none of whose boxes holds it (held or acknowledged, thread-reply-entries.tsx): a row of words, measured as one.
  LiveOwnRow: as('banner'),
  TaskChips: as('chips'),
  ThreadApprovals: as('banner'),
  'org-thread-unread-toggle': never('drawn only off the boxed card (!boxed)'),
  'org-thread-unread': never('drawn only off the boxed card (!boxed)'),
  'org-thread-history': never('drawn only off the boxed card (!boxed): the boxed card\'s Earlier is inside its boxes'),
  'org-thread-messages': never('drawn only off the boxed card (!boxed)'),
  ThreadLetterAnswer: as('banner'),
  'org-thread-letter-card': as('plain'),
  'org-thread-choice-card': as('plain'),
  NeedsAnswer: as('plain'),
  ThreadSweepFoot: never('the sweep\'s key line (threads_sweep, thread-sweep-frame.tsx): drawn only in a Threads list (inList), shown only on the card that has the sweep\'s focus; the top draws none'),
  CardWriteFailure: never('a refused write\'s line, drawn only after one failed (thread-write-failure.tsx): nothing is measured for a card with no failure'),
  // The actions row: its class is by the look (ask-card-answer, or the lighter card's light-actions, which the compact card never has).
  div: as('plain'),
  LightDetails: never('what the title of a lighter card opens (threads_light_card): the compact card is never drawn light (OrgThreads.tsx `light`)'),
}

/** Every row inside the boxes' block (ThreadCardBoxes' ground, drawn by BoxesGround). */
const GROUND: Record<string, Kind> = {
  'org-thread-earlier-answers': as('line'),
  'ol.org-thread-boxes': as('plain'),
  'div.org-thread-boxes-earlier-row': never('the full card\'s Earlier row: the compact card draws the line instead (!compact)'),
  'div.org-request-all-row': never('Expand all over a card of Requests (threads_request_response): the compact card draws its one bounded room without it'),
  'org-thread-earlier-boxes': never('inside the full card\'s Earlier, opened: the compact card has no Earlier row'),
}

/** The class each plain row of the card is drawn with: what top-card-rows.ts leaves out of the count. */
const PLAIN_CLASS: Record<string, string> = {
  'org-thread-head': '.org-thread-head',
  ThreadCardBoxes: '.org-thread-boxes-ground',
  CardDecisionBoxes: '.org-thread-boxes-ground',
  div: '.org-thread-actions',
  NeedsAnswer: '.org-thread-ask',
  'org-thread-letter-card': '.org-thread-ask',
  'org-thread-choice-card': '.org-thread-ask',
}

describe('every row of the compact boxed card is measured as a seeded card, or never drawn there', () => {
  const card = [...new Set(cardRows(at('web/src/components/org/OrgThreads.tsx'), 'ThreadCard', 'org-thread'))]
  // The ground is drawn by BoxesGround (ThreadCardBoxes draws it, with what goes above it on a task-below card).
  const ground = [...new Set(cardRows(at('web/src/components/org/thread-card-boxes.tsx'), 'BoxesGround', 'org-thread-boxes-ground'))]

  it('reads the rows from the source', () => {
    expect(card).toContain('org-thread-head')
    expect(card).toContain('CardDecisionBoxes')
    expect(card).toContain('TaskChips')
    expect(ground).toContain('org-thread-earlier-answers')
  })

  it('every row of the card names its kind, and nothing else is listed', () => {
    expect(card.filter((r) => !(r in CARD)), 'a new row of the card: say which seeded card it is measured as, or why the compact boxed card never draws it').toEqual([])
    expect(Object.keys(CARD).filter((r) => !card.includes(r)), 'a row listed here the card no longer draws').toEqual([])
    expect(ground.filter((r) => !(r in GROUND)), 'a new row in the boxes\' block').toEqual([])
    expect(Object.keys(GROUND).filter((r) => !ground.includes(r))).toEqual([])
  })

  it('every kind is a seeded card, and every seeded card is some row\'s kind', () => {
    const kinds = new Set([...Object.values(CARD), ...Object.values(GROUND)].flatMap((k) => ('as' in k ? [k.as] : [])))
    const seeded = new Set<string>([...Object.keys(ROW_CASES), 'ids'])
    expect([...kinds].filter((k) => !seeded.has(k)), 'a kind no card is seeded for').toEqual([])
    // Three seeded cards are no row's own: a title on two lines (the head's lines past one, top-card-rows.ts),
    // the line with the chips together (two extra rows on one card), and every row at once (the bound).
    expect([...seeded].filter((k) => !['title', 'lineChips', 'all'].includes(k) && !kinds.has(k)), 'a seeded card no row is measured as').toEqual([])
  })

  it('the plain rows are exactly the ones the count leaves out', () => {
    const plain = Object.entries(CARD).filter(([, k]) => 'as' in k && k.as === 'plain').map(([r]) => r)
    expect(plain.filter((r) => !(r in PLAIN_CLASS)), 'a plain row with no class here').toEqual([])
    expect([...new Set(plain.map((r) => PLAIN_CLASS[r]))].sort()).toEqual([...PLAIN_ROWS].sort())
    // Each class is the row's own, written in its source.
    const sources = ['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/thread-card-boxes.tsx', 'web/src/components/org/thread-card-answer.tsx']
    const words = new Set(sources.flatMap((f) => sourceLiterals(fs.readFileSync(at(f), 'utf8')).flatMap((l) => l.value.split(/\s+/))))
    for (const cls of PLAIN_ROWS) expect(words.has(cls.slice(1)), `${cls} is a class the card draws`).toBe(true)
  })
})
