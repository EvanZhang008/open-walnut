/**
 * Guard, the class "a line says a message still waits, by a reading of its own" (2026-12-08, the user,
 * paraphrased: a box said "Still working" though the work had come back, and a line at the card's top
 * said an answer was awaited though the node had answered minutes before). Read from the source, in
 * every file of src and web/src that reads the answer facts:
 *
 *  1. What he is TOLD asks the one fact: computed once on the server over the whole thread (stillWaits,
 *     sent as `result_since`: still-waits.ts withResultSince), read everywhere else by that mark
 *     (toldWaits, toldOverdue). The files that do are listed; a new one fails until it is listed here.
 *     No file of web/src computes it from its own copy of a thread, which can be a window of it.
 *  2. The record's reading (waitsForAnswer, heldOpen, holdReplaced, mayFillHeld) stays for what writes,
 *     moves a card between groups or marks words read: each file that asks it is listed with why its
 *     question is another one; a new one fails until it is listed, one that stopped fails until removed.
 *  3. The card's top line reads the told schedule and the listing the record's (a listed card's group
 *     must not move with the fact).
 *  4. The words are written once (thread-card-words.ts): no other file of the card's source holds
 *     "Still working", "Still waiting" or "No answer yet" in a literal or a JSX text, but the listed ones
 *     that say another thing; and every file that imports them is one that asks the fact (review r1,
 *     m4: a new file choosing between them by another fact fails).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments, sourceLiterals } from '../../helpers/source-literals.js'
import { NO_ANSWER_YET, STILL_WAITING, STILL_WORKING } from '../../../src/core/org/thread-card-words.js'

const root = path.resolve(import.meta.dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) walk(rel, out)
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}
const SOURCES = [...walk('src'), ...walk('web/src')]
/** An import or re-export of names, blanked: it names a reading and asks nothing. */
const IMPORTS = /^(?:import|export)\s[^;]*?\bfrom\s*'[^']*';?/gms
const code = new Map(SOURCES.map((f) => [f, blankComments(read(f)).replace(IMPORTS, (s) => s.replace(/[^\n]/g, ' '))] as const))
/** The facts' own home and its re-export: they define the readings. */
const DEFINES = new Set(['src/core/org/thread-answer-facts.ts', 'src/core/org/still-waits.ts', 'src/core/org/thread-card-entries.ts', 'src/core/org/answered-since.ts'])
/** Only files that read the answer facts (the same names live elsewhere: a PR watch's `heldOpen`, a send retry's `stillWaits`). */
const readsFacts = (f: string) => /thread-answer-facts|still-waits|thread-view|answered-since/.test(read(f))
const asks = (f: string, names: readonly string[]) => names.some((n) => new RegExp(`(?<![\\w.])${n}\\b`).test(code.get(f)!))
const filesAsking = (names: readonly string[]) => SOURCES.filter((f) => !DEFINES.has(f) && readsFacts(f) && asks(f, names)).sort()

const FACT_NAMES = ['stillWaits', 'resultSinceIds', 'withResultSince', 'toldWaits', 'toldOverdue'] as const
/** The fact computed from a thread itself: the server's alone, on the whole thread. */
const COMPUTES = ['stillWaits', 'resultSinceIds', 'withResultSince'] as const
/** The record's reading; answered-since.ts's heldOwed, owedAnswer and owesNothingSince are it, less what the node answered past since. */
const STORE_NAMES = ['waitsForAnswer', 'heldOpen', 'holdReplaced', 'mayFillHeld', 'heldOwed', 'owedAnswer', 'owesNothingSince', 'answeredSince'] as const

/** What he or the node is told: the one fact. */
const TELLS: Record<string, string> = {
  'src/core/org/thread-view.ts': 'the card\'s top line (overdueLine through toldOverdue, by the mark) and the summary of a card never answered (NO_ANSWER_YET)',
  'src/web/routes/org-threads-v1.ts': 'sends `result_since`, judged on the whole thread (withResultSince), in the list, cut and single reads',
  'src/core/org/thread-card-boxes.ts': 'a box\'s time line (the page\'s boxFootOf through CardBox.waits, which boxesOfCard sets)',
  'web/src/components/org/thread-reply-entries.tsx': 'the holding row of a card without boxes says "Still waiting for its answer" only while it does',
  'web/src/components/sessions/chat-card-reply-model.ts': 'the grey line under his Reply on a chat thread card ("Waiting for an answer") shows only while it does',
}

/**
 * A file that draws the wait words by a field alone, which another file sets from the fact: the field
 * it reads, the file that sets it (listed in TELLS), and the line there that sets it from the fact.
 * The page's time line is one: which boxes a card has is built in core (thread-card-boxes.ts, read by
 * the server too), and that builder asks the fact once for each box (`CardBox.waits`).
 */
const THROUGH: Record<string, { field: RegExp; setBy: string; set: RegExp }> = {
  'web/src/components/org/thread-card-boxes-model.ts': {
    field: /\(b\.kind === 'waiting' \|\| b\.kind === 'holding'\) && b\.waits !== false/,
    setBy: 'src/core/org/thread-card-boxes.ts',
    set: /const waits = \(ex: ThreadExchange<M>\) => ex\.messages\.some\(\(m\) => toldWaits\(t, m\)\)/,
  },
}

/** The record's reading, each with why its question is another one. */
const RECORD: Record<string, string> = {
  'src/core/org/ask-threads.ts': 'closes an ask thread nothing is owed on: a state move',
  'src/core/org/reply-part-answers.ts': 'a writer: which of his messages a turn\'s part is filed under',
  'src/core/org/reply-part.ts': 'a writer: whether a part is the newest message\'s answer',
  'src/core/org/thread-answer-write.ts': 'a writer: what a new answer may replace',
  'src/core/org/organize/merge.action.ts': 'a merge decision (his Apply of an Organize proposal): it moves data, so it reads the record',
  'src/core/org/thread-audit-merge.ts': 'a merge decision: it moves data, so it reads the record',
  'src/core/org/thread-done-kind.ts': 'the finished group: a group move the fact must not make',
  'src/core/org/thread-home.ts': 'a writer: a thread an Undo gives a waiting message back to is working again, not answered (putBack)',
  'src/core/org/thread-kept-fields.ts': 'a writer: whether the state an Undo gives back still holds, a message brought later waiting (takeStepOff)',
  'src/core/org/thread-ended.ts': 'the sweep that settles an ended thread: a state move',
  'src/core/org/thread-handed-on.ts': 'a writer: which messages a hand-off row is filed under',
  'src/core/org/thread-handed-result.ts': 'a writer: which hand-off rows a result settles',
  'src/core/org/thread-return.ts': 'a write check: whether his words since a decision have their answer, before the node may ask there again (owedSinceAsk)',
  'src/core/org/thread-owed.ts': 'what a thread owes him (the read\'s count and every close\'s refusal): whether a node may close a card moves it to Done, so a question the record still holds refuses it',
  'src/core/org/thread-unmerge.ts': 'a writer: the state a thread comes back in when its merge is taken back (settledSince)',
  'src/core/org/thread-question.ts': 'a writer: the state a card takes when another joins it (mergedState)',
  'src/core/org/thread-recheck.ts': 'the node\'s reminder: it makes the node do what the record still owes, a question held while another was answered too (review round 3, M3), never a thread it answered after his last message (heldOwed, owesNothingSince)',
  'src/core/org/thread-settle.ts': 'the rule that closes a card by itself: a group move the fact must not make',
  'src/core/org/thread-wip-left.ts': 'the node\'s reminder too: a request it still owes after "on it", while nobody works on it',
  'src/core/org/threads-model.ts': 'the store\'s own writes (a holding part filled by a result, a state move)',
  'src/ops/org-answer-shapes.ts': 'the node\'s own read (thread_get `interim`): the record, as its reminder is, so the two name the same held question (review r1, M1)',
  'src/core/org/thread-view.ts': 'what is read (holdReplaced marks exchanges known), which boxes a card draws (cardView), and the schedule that lists a card (threadOverdue, overdueShown)',
  'src/core/sessions/status-thread-line.ts': 'a writer: whether a status line may mark the card answered',
  'src/core/sessions/status-thread-pick.ts': 'which threads the status question asks first (resultDue): it makes the node give what the record still owes, as the reminder does, never a line told to him',
  'src/core/sessions/user-asks-threads.ts': 'whether a task\'s ask is answered by the thread: a state of the ask',
  'src/web/routes/org-threads-v1.ts': '`hold_replaced`, which the phone reads as known: what is unread must not move with the fact',
  'web/src/components/org/ack-stay-draw.ts': 'whether his words filed after his choice are drawn on the held card yet (withoutOwed): what the record still owes him, never a line told to him',
  'web/src/components/org/thread-pressed.ts': 'an answer he has not read is left: what is unread',
  'web/src/components/org/thread-fold-default.ts': 'whether a card\'s answer is on its way (inTurn) and whether the node changed it (nodeChanged): what the node still owes in the record, never a line told to him',
}

describe('what he is told asks the one fact', () => {
  it('lists every file that asks it, and every listed file does', () => {
    expect(filesAsking(FACT_NAMES)).toEqual(Object.keys(TELLS).sort())
  })

  it('the fact is defined once, in its own file', () => {
    for (const name of [...COMPUTES, 'toldWaits']) {
      expect(SOURCES.filter((f) => new RegExp(`export function ${name}\\b`).test(code.get(f)!)), name).toEqual(['src/core/org/still-waits.ts'])
    }
  })

  it('no file of the web computes it from its own copy of a thread: each reads the server\'s mark', () => {
    expect(filesAsking(COMPUTES).filter((f) => f.startsWith('web/src/'))).toEqual([])
  })

  /** Files whose words say a message still waits by the record, each with why. */
  const SAYS_BY_RECORD: Record<string, string> = {
    'src/core/org/thread-recheck.ts': 'the node\'s reminder names the questions the record still owes it (heldOpen): work for the node, never a line he reads',
    'src/core/org/thread-owed.ts': 'the close refusal (questionRefusal, for checkClose and the finished close): whether the node may close moves a card to Done, so it names the record\'s hold',
    'src/core/org/thread-dup-words.ts': 'why a pair was kept apart (his_question, read on older audit rows only; thread-audit-merge.ts wrote it): the merge\'s own reading, the record',
  }
  it('a line that says a message still waits sits in a file that asks the fact', () => {
    // A message of his that waits for its answer (not an approval that waits for a press, nor a check that waits for a turn).
    const SAYS = /still waits for (?:its answer|\$\{name\}'s answer)|Still waiting for its answer|only your holding words/
    const found = SOURCES.filter((f) => /^(src\/core\/org|web\/src\/components\/org)\//.test(f) && sourceLiterals(read(f)).some((l) => SAYS.test(l.body)))
    expect(found.length).toBeGreaterThan(0)
    for (const f of found) if (!SAYS_BY_RECORD[f]) expect(Object.keys(TELLS), `${f} says a message still waits and must ask the fact`).toContain(f)
    for (const f of Object.keys(SAYS_BY_RECORD)) expect(found, `${f} is listed but says no such line`).toContain(f)
  })
})

describe('the record\'s reading stays where its question is another one', () => {
  it('every file that asks it is listed with why, and every listed file still does', () => {
    expect(filesAsking(STORE_NAMES)).toEqual(Object.keys(RECORD).sort())
    for (const [f, why] of Object.entries(RECORD)) expect(why.length, f).toBeGreaterThan(15)
  })

  it('the card\'s top line reads the told schedule; what lists a card, the node\'s reminder and the status line\'s picks read the record\'s', () => {
    const view = code.get('src/core/org/thread-view.ts')!
    const body = (name: string) => new RegExp(`function ${name}\\b[\\s\\S]*?\\n\\}`).exec(view)?.[0] ?? ''
    expect(body('overdueLine')).toMatch(/\btoldOverdue\(/)
    expect(body('overdueLine')).not.toMatch(/\bthreadOverdue\(/)
    expect(body('overdueShown')).toMatch(/\bthreadOverdue\(/)
    expect(body('overdueShown')).not.toMatch(/\btoldOverdue\(/)
    for (const f of [...SOURCES.filter((x) => x.startsWith('src/core/sessions/')), 'src/core/org/thread-recheck.ts']) expect(code.get(f)!, f).not.toMatch(/\btoldOverdue\(/)
  })
})

describe('the words are written once', () => {
  const WORDS = new RegExp(`${STILL_WORKING}|${STILL_WAITING}|${NO_ANSWER_YET}`)
  /** Files of the card's source that hold one of the words for another thing, each with what it is. */
  const OTHER: Record<string, string> = {}
  const CHECKED = SOURCES.filter((f) => /^(src\/core\/org|web\/src\/components\/org)\//.test(f) && f !== 'src/core/org/thread-card-words.ts')

  it('no other file of the card\'s source writes them in a literal or a JSX text', () => {
    const hits: string[] = []
    for (const f of CHECKED) {
      const literal = sourceLiterals(read(f)).some((l) => WORDS.test(l.body))
      const jsx = new RegExp(`>[^<>{}\\n]*(?:${WORDS.source})[^<>{}]*<`).test(code.get(f)!)
      if (literal || jsx) hits.push(f)
    }
    expect(hits.sort()).toEqual(Object.keys(OTHER).sort())
  })

  it('every file that imports the words asks the fact (a new one choosing between them by another fact fails)', () => {
    const NAMES = /\b(?:STILL_WORKING|STILL_WAITING|NO_ANSWER_YET)\b/
    const IMPORT_OF = /(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'[^']*thread-card-words(?:\.js)?'/g
    const importers = SOURCES.filter((f) => [...read(f).matchAll(IMPORT_OF)].some((x) => NAMES.test(x[1]!))).sort()
    expect(importers.length).toBeGreaterThan(0)
    for (const f of importers) {
      const via = THROUGH[f]
      if (!via) { expect(Object.keys(TELLS), `${f} imports the wait words and must ask the fact`).toContain(f); continue }
      // It chooses between the words by a field alone, and the file that sets that field asks the fact for it.
      expect(code.get(f), `${f} reads ${via.setBy}'s field`).toMatch(via.field)
      expect(asks(f, FACT_NAMES), `${f} asks the fact itself: list it in TELLS, not THROUGH`).toBe(false)
      expect(Object.keys(TELLS), `${via.setBy} sets the field ${f} reads and must ask the fact`).toContain(via.setBy)
      expect(code.get(via.setBy), `${via.setBy} sets the field from the fact`).toMatch(via.set)
    }
    expect(Object.keys(THROUGH).filter((f) => !importers.includes(f)), 'a THROUGH entry that imports no wait word is stale').toEqual([])
  })

  it('the words file holds each word once', () => {
    const values = sourceLiterals(read('src/core/org/thread-card-words.ts')).map((l) => l.body)
    for (const w of [STILL_WORKING, STILL_WAITING, NO_ANSWER_YET]) expect(values.filter((v) => v === w), w).toHaveLength(1)
  })
})
