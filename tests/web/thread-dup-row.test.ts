/**
 * What a row of the duplicate-check record says (web/src/components/org/thread-dup-row.ts, drawn by
 * ThreadDupRecord.tsx at the end of a node's Threads; 2026-11-29: he saw two cards on one matter and
 * could not see which pairs the check judged, who judged, what was done, or why they stayed two).
 *
 *  - every outcome reads the state first ("Made one card, by ...", "Still two cards: ...") and every
 *    reason in the words the route sends, once: a second read's reason rides `why` already and is
 *    never added again (a review on 2026-11-29 found it twice);
 *  - who judged, its verdict and reason, then what flagged the pair, in plain words (no "nominated",
 *    "small model", "telling words"), for every verdict and source;
 *  - an open or closed card is a link that shows it in its list; one moved, merged away or gone is
 *    plain text; a card not open says so after its title; a card on a task below names it;
 *  - the record says its window, and says when its answer was cut;
 *  - the read's timing: at once first, a minute apart after, five seconds for the fold's opening;
 *  - the component reads the words only through this model and the table (no second set).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES, DUP_VERDICTS, DUP_WORDS, reasonWords } from '../../src/core/org/thread-dup-words'
import { JUDGED_MAX } from '../../src/core/org/thread-audit-store'
import { UNTITLED_CARD, cardCue, cardFrom, cardTarget, cardTitle, cutLine, droppedLine, dupRecordLine, judgedLine, outcomeLine, windowLine } from '../../web/src/components/org/thread-dup-row'
import { DUP_OPEN_GAP_MS, DUP_READ_GAP_MS, DUP_READ_LIMIT, dupReadDelay, planDupRead } from '../../web/src/components/org/ThreadDupRecord'
import type { DupCard, DupRecordRow } from '../../web/src/api/thread-duplicates'

const NODE = 'node-1'
const AT = '2026-11-29T10:00:00.000Z'
const card = (over: Partial<DupCard> = {}): DupCard => ({ id: 'th-a', title: 'North barn roof leak', state: 'answered', taskId: NODE, now: 'open', ...over })
const outcome = (over: Partial<DupRecordRow['outcome']>): Pick<DupRecordRow, 'outcome'> => ({ outcome: { how: 'left', at: AT, ...over } })

describe('the record line, its window and its cut', () => {
  it('names the record and counts its pairs; says the window; says a cut answer, nothing when whole', () => {
    expect(dupRecordLine(3)).toBe('Duplicate checks · 3')
    expect(windowLine()).toBe('Pairs Walnut\'s thread check judged in the last 7 days.')
    expect(cutLine(300, 302)).toBe('Showing the newest 300 of 302.')
    expect(cutLine(4, 4)).toBeNull()
    expect(droppedLine()).toBe('Older checks of this week are no longer kept.')
  })

  it('the read asks for all the store keeps a node', () => {
    expect(DUP_READ_LIMIT).toBe(JUDGED_MAX)
  })
})

describe('what came of a pair, the state first', () => {
  it('made one card: by Walnut, or by the node by its name; an older record that never said who', () => {
    expect(outcomeLine(outcome({ how: 'merged', by: 'walnut', into: 'th-a' }), 'Farm lead')).toBe('Made one card, by Walnut')
    expect(outcomeLine(outcome({ how: 'merged', by: 'node', into: 'th-a' }), 'Farm lead')).toBe('Made one card, by Farm lead')
    expect(outcomeLine(outcome({ how: 'merged', into: 'th-a' }), 'Farm lead')).toBe('Made one card')
  })

  it('told to the node: still two cards, Walnut told it, and why Walnut did not merge them when there is a reason', () => {
    expect(outcomeLine(outcome({ how: 'told' }), 'Farm lead')).toBe('Still two cards: Walnut told Farm lead, which decides')
    const why = reasonWords('needs')
    expect(outcomeLine(outcome({ how: 'told', code: 'needs', why }), 'Farm lead')).toBe(`Still two cards: Walnut told Farm lead, which decides; ${why}`)
  })

  it('every reason a pair is left as two reads in the words the route sends', () => {
    for (const code of DUP_REASONS) {
      const why = reasonWords(code)
      expect(outcomeLine(outcome({ how: 'left', code, why }), 'Farm lead'), code).toBe(`Still two cards: ${why}`)
    }
    const refused = reasonWords('refused', 'the thread is locked')
    expect(outcomeLine(outcome({ how: 'left', code: 'refused', why: refused }), 'Farm lead')).toBe(`Still two cards: ${refused}`)
  })

  it('a second read\'s reason shows once: the route already put it in why', () => {
    // As the route words it (src/core/org/thread-dup-record.ts outcomeOf, tests/core/org/thread-dup-record.test.ts).
    const why = reasonWords('second_keep', 'one card asks a choice')
    const row = { ...outcome({ how: 'left', code: 'second_keep', why }), second: { verdict: 'keep' as const, reason: 'one card asks a choice', at: AT } }
    const line = outcomeLine(row, 'Farm lead')
    expect(line).toBe(`Still two cards: ${why}`)
    expect(line.split('one card asks a choice')).toHaveLength(2)
  })

  it('every outcome has its words, the state first', () => {
    for (const how of DUP_HOWS) expect(outcomeLine(outcome({ how, by: 'walnut' }), 'Farm lead'), how).toMatch(/^(Made one card|Still two cards)/)
  })
})

describe('who judged and why, in plain words', () => {
  it('names the check, its verdict and its reason, then what flagged the pair', () => {
    expect(judgedLine({ verdict: 'same', reason: 'one roof leak, told twice', nominated: DUP_WORDS.sources.words }))
      .toBe('Walnut\'s check read them as one matter: one roof leak, told twice. Flagged because the two titles share words.')
    expect(judgedLine({ verdict: 'same', nominated: DUP_WORDS.sources.meaning }))
      .toBe('Walnut\'s check read them as one matter. Flagged because a quick read by Walnut\'s model found them alike.')
  })

  it('a reason that ends its own sentence keeps one stop; an older record with no reason or source still reads', () => {
    expect(judgedLine({ verdict: 'different', reason: 'Two separate barns.' })).toBe(`${DUP_WORDS.judge} ${DUP_WORDS.verdicts.different}: Two separate barns.`)
    expect(judgedLine({ verdict: 'unsure' })).toBe(`${DUP_WORDS.judge} ${DUP_WORDS.verdicts.unsure}.`)
    // A reason that ends with a full-width stop (test data: an ideographic full stop) gets no second stop.
    expect(judgedLine({ verdict: 'different', reason: 'Two separate barns\u3002' })).toBe(`${DUP_WORDS.judge} ${DUP_WORDS.verdicts.different}: Two separate barns\u3002`)
    expect(judgedLine({ verdict: 'same', reason: 'One leak\uff01', nominated: DUP_WORDS.sources.words })).toContain('One leak\uff01 ')
  })

  it('every verdict and every source reads in the table\'s words', () => {
    for (const verdict of DUP_VERDICTS) {
      for (const by of DUP_SOURCES) {
        const line = judgedLine({ verdict, reason: 'a reason', nominated: DUP_WORDS.sources[by] })
        expect(line).toContain(DUP_WORDS.verdicts[verdict])
        expect(line).toContain(`Flagged because ${DUP_WORDS.sources[by]}`)
      }
    }
  })

  it('no inside words in anything the record says', () => {
    const said = [DUP_WORDS.judge, DUP_WORDS.flagged, DUP_WORDS.window, DUP_WORDS.cut, DUP_WORDS.dropped, ...Object.values(DUP_WORDS.verdicts), ...Object.values(DUP_WORDS.sources),
      ...Object.values(DUP_WORDS.how), ...Object.values(DUP_WORDS.cardNow), ...Object.values(DUP_WORDS.reasons)].join(' | ')
    expect(said).not.toMatch(/nominat|small model|telling words|the judge\b/i)
  })
})

describe('the cards', () => {
  it('an open or closed card opens itself; moved, merged away or gone is plain text (a click there showed nothing)', () => {
    expect(cardTarget(card())).toEqual({ taskId: NODE, id: 'th-a' })
    expect(cardTarget(card({ now: 'closed' }))).toEqual({ taskId: NODE, id: 'th-a' })
    expect(cardTarget(card({ now: 'moved', into: { id: 'th-a', taskId: 'node-2' } }))).toBeNull()
    expect(cardTarget(card({ now: 'merged', into: { id: 'th-b', taskId: NODE } }))).toBeNull()
    expect(cardTarget(card({ now: 'gone' }))).toBeNull()
  })

  it('a card not open says so after its title', () => {
    expect(cardCue(card())).toBeNull()
    expect(cardCue(card({ now: 'merged' }))).toBe('(merged)')
    expect(cardCue(card({ now: 'closed' }))).toBe('(closed)')
    expect(cardCue(card({ now: 'moved' }))).toBe('(moved)')
    expect(cardCue(card({ now: 'gone' }))).toBe('(no longer kept)')
  })

  it('a card on a task below names that task, the node\'s own names nothing', () => {
    expect(cardFrom(card(), NODE)).toBeNull()
    expect(cardFrom(card({ taskId: 'task-below', taskTitle: 'Fix the barn' }), NODE)).toBe('From Fix the barn')
    expect(cardFrom(card({ taskId: 'task-below' }), NODE)).toBe('From a task below')
  })

  it('a card recorded with no title reads as an untitled card', () => {
    expect(cardTitle(card({ title: '  ' }))).toBe(UNTITLED_CARD)
    expect(cardTitle(card())).toBe('North barn roof leak')
  })
})

describe('when the record is read', () => {
  it('the first read at once; after it, a minute apart; the fold\'s opening after five seconds', () => {
    const t = 1_000_000
    expect(dupReadDelay(null, t, false)).toBe(0)
    expect(dupReadDelay(t, t + 10_000, false)).toBe(DUP_READ_GAP_MS - 10_000)
    expect(dupReadDelay(t, t + DUP_READ_GAP_MS + 1, false)).toBe(0)
    expect(dupReadDelay(t, t + 10_000, true)).toBe(0)
    expect(dupReadDelay(t, t + 1_000, true)).toBe(DUP_OPEN_GAP_MS - 1_000)
  })

  it('the opening\'s read stays owed through a change of the list in its wait, and is let go once it ran or the fold closed', () => {
    const t = 1_000_000
    // Opened a second after a read: owed, five seconds' gap.
    const opened = planDupRead({ wasOpen: false, owed: false }, true, t, t + 1_000)
    expect(opened).toEqual({ delay: DUP_OPEN_GAP_MS - 1_000, state: { wasOpen: true, owed: true } })
    // The list changed two seconds later (the run is asked again, the fold still open): still the opening's gap, never the minute's.
    const changed = planDupRead(opened.state, true, t, t + 3_000)
    expect(changed).toEqual({ delay: DUP_OPEN_GAP_MS - 3_000, state: { wasOpen: true, owed: true } })
    // Once it ran (the reader clears owed), the next change waits the minute.
    expect(planDupRead({ wasOpen: true, owed: false }, true, t + 4_000, t + 5_000).delay).toBe(DUP_READ_GAP_MS - 1_000)
    // Closed before it ran: let go.
    expect(planDupRead(changed.state, false, t, t + 3_500).state).toEqual({ wasOpen: false, owed: false })
  })
})

describe('one set of words', () => {
  it('the component reads its words through the model and the server\'s table, and the mount is one line', () => {
    const root = join(__dirname, '..', '..')
    const model = readFileSync(join(root, 'web/src/components/org/thread-dup-row.ts'), 'utf8')
    expect(model).toMatch(/import \{ DUP_WORDS \} from '@open-walnut\/thread-dup-words'/)
    // Its code, not its comments, which may quote the words.
    const view = readFileSync(join(root, 'web/src/components/org/ThreadDupRecord.tsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').toLowerCase()
    for (const words of [...Object.values(DUP_WORDS.how), ...Object.values(DUP_WORDS.reasons), ...Object.values(DUP_WORDS.sources), DUP_WORDS.window, DUP_WORDS.cut]) {
      expect(view, words).not.toContain(words.toLowerCase())
    }
    const list = readFileSync(join(root, 'web/src/components/org/OrgThreads.tsx'), 'utf8')
    expect(list.match(/<ThreadDupRecord /g)).toHaveLength(1)
  })
})
