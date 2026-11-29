/**
 * What a row of the duplicate-check record says (web/src/components/org/thread-dup-row.ts, drawn by
 * ThreadDupRecord.tsx at the end of a node's Threads; 2026-11-29: he saw two cards on one matter and
 * could not see which pairs the check judged, who judged, what was done, or why they stayed two).
 *
 *  - every outcome and every reason reads in the server's one table's words
 *    (src/core/org/thread-dup-words.ts), the reason's words as the route sends them;
 *  - who judged, its verdict and reason, then what nominated the pair, for every verdict and source;
 *  - a card that still exists is a link to where it is now (moved: its new place); one merged away
 *    or gone is plain text; a card on a task below names that task;
 *  - the component reads the words only through this model and the table (no second set).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DUP_HOWS, DUP_REASONS, DUP_SOURCES, DUP_VERDICTS, DUP_WORDS, reasonWords } from '../../src/core/org/thread-dup-words'
import { UNTITLED_CARD, cardFrom, cardTarget, cardTitle, dupRecordLine, judgedLine, outcomeLine } from '../../web/src/components/org/thread-dup-row'
import type { DupCard, DupRecordRow } from '../../web/src/api/thread-duplicates'

const NODE = 'node-1'
const AT = '2026-11-29T10:00:00.000Z'
const card = (over: Partial<DupCard> = {}): DupCard => ({ id: 'th-a', title: 'North barn roof leak', state: 'answered', taskId: NODE, now: 'open', ...over })
const outcome = (over: Partial<DupRecordRow['outcome']>): Pick<DupRecordRow, 'outcome' | 'second'> => ({ outcome: { how: 'left', at: AT, ...over } })
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)

describe('the record line', () => {
  it('names the record and counts its pairs', () => {
    expect(dupRecordLine(3)).toBe('Duplicate checks · 3')
  })
})

describe('what came of a pair', () => {
  it('made one card: by Walnut, or by the node by its name', () => {
    expect(outcomeLine(outcome({ how: 'merged', by: 'walnut', into: 'th-a' }), 'Farm lead')).toBe(`${cap(DUP_WORDS.how.merged)} by Walnut`)
    expect(outcomeLine(outcome({ how: 'merged', by: 'node', into: 'th-a' }), 'Farm lead')).toBe(`${cap(DUP_WORDS.how.merged)} by Farm lead`)
  })

  it('told to the node: the table\'s words, and why Walnut did not merge it when there is a reason', () => {
    expect(outcomeLine(outcome({ how: 'told' }), 'Farm lead')).toBe(cap(DUP_WORDS.how.told))
    const why = reasonWords('needs')
    expect(outcomeLine(outcome({ how: 'told', code: 'needs', why }), 'Farm lead')).toBe(`${cap(DUP_WORDS.how.told)}: ${why}`)
  })

  it('every reason a pair is left as two reads in the words the route sends', () => {
    for (const code of DUP_REASONS) {
      const why = reasonWords(code)
      expect(outcomeLine(outcome({ how: 'left', code, why }), 'Farm lead'), code).toBe(`${cap(DUP_WORDS.how.left)}: ${why}`)
    }
    // A refusal's own sentence rides its reason, as the server words it.
    const refused = reasonWords('refused', 'the thread is locked')
    expect(outcomeLine(outcome({ how: 'left', code: 'refused', why: refused }), 'Farm lead')).toBe(`${cap(DUP_WORDS.how.left)}: ${refused}`)
  })

  it('a second read that kept them two adds its own reason', () => {
    const row = { ...outcome({ how: 'left', code: 'second_keep', why: reasonWords('second_keep') }), second: { verdict: 'keep' as const, reason: 'one card asks a choice', at: AT } }
    expect(outcomeLine(row, 'Farm lead')).toBe(`${cap(DUP_WORDS.how.left)}: ${reasonWords('second_keep')} (one card asks a choice)`)
  })

  it('every outcome has its words', () => {
    for (const how of DUP_HOWS) expect(outcomeLine(outcome({ how }), 'Farm lead').length, how).toBeGreaterThan(5)
  })
})

describe('who judged and why', () => {
  it('names the check, its verdict and its reason, then what nominated the pair', () => {
    expect(judgedLine({ verdict: 'same', reason: 'one roof leak, told twice', nominated: DUP_WORDS.sources.meaning }))
      .toBe(`Walnut's check read them as one matter: one roof leak, told twice. Nominated because ${DUP_WORDS.sources.meaning}.`)
  })

  it('a reason that ends its own sentence keeps one stop; an older record with no reason or source still reads', () => {
    expect(judgedLine({ verdict: 'different', reason: 'Two separate barns.' })).toBe(`${DUP_WORDS.judge} ${DUP_WORDS.verdicts.different}: Two separate barns.`)
    expect(judgedLine({ verdict: 'unsure' })).toBe(`${DUP_WORDS.judge} ${DUP_WORDS.verdicts.unsure}.`)
  })

  it('every verdict and every source reads in the table\'s words', () => {
    for (const verdict of DUP_VERDICTS) {
      for (const by of DUP_SOURCES) {
        const line = judgedLine({ verdict, reason: 'a reason', nominated: DUP_WORDS.sources[by] })
        expect(line).toContain(DUP_WORDS.verdicts[verdict])
        expect(line).toContain(DUP_WORDS.sources[by])
      }
    }
  })
})

describe('the cards', () => {
  it('an open or closed card opens itself; a moved one opens where it went; merged away or gone is plain text', () => {
    expect(cardTarget(card())).toEqual({ taskId: NODE, id: 'th-a' })
    expect(cardTarget(card({ now: 'closed' }))).toEqual({ taskId: NODE, id: 'th-a' })
    expect(cardTarget(card({ now: 'moved', into: { id: 'th-a', taskId: 'node-2' } }))).toEqual({ taskId: 'node-2', id: 'th-a' })
    expect(cardTarget(card({ now: 'merged', into: { id: 'th-b', taskId: NODE } }))).toBeNull()
    expect(cardTarget(card({ now: 'gone' }))).toBeNull()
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

describe('one set of words', () => {
  it('the component reads its words through the model and the server\'s table, and the mount is one line', () => {
    const root = join(__dirname, '..', '..')
    const model = readFileSync(join(root, 'web/src/components/org/thread-dup-row.ts'), 'utf8')
    expect(model).toMatch(/import \{ DUP_WORDS \} from '@open-walnut\/thread-dup-words'/)
    // Its code, not its comments, which may quote the words.
    const view = readFileSync(join(root, 'web/src/components/org/ThreadDupRecord.tsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').toLowerCase()
    for (const words of [...Object.values(DUP_WORDS.how), ...Object.values(DUP_WORDS.reasons), ...Object.values(DUP_WORDS.sources)]) {
      expect(view, words).not.toContain(words.toLowerCase())
    }
    const list = readFileSync(join(root, 'web/src/components/org/OrgThreads.tsx'), 'utf8')
    expect(list.match(/<ThreadDupRecord /g)).toHaveLength(1)
  })
})
