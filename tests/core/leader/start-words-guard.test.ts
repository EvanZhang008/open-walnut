/**
 * Every place where the words of a start leave a book, and the one door they leave by.
 *
 * Two books hold them: the companion's (src/core/leader/starts-owed.ts) and the primary's, of what it was asked while it
 * was away (src/core/offline-merge/asked-starts-store.ts). A start that left one of them because "the other side has it
 * now" was made by nobody, with nobody told (2027-01-01). So each has one way out, which asks where the words are
 * (start-late.ts WordsAt), and every caller of it is listed here with what it knows. A new one fails until it is.
 */
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSources, type SourceSet } from '../../helpers/source-files.js'

const BOOK = 'src/core/leader/starts-owed.ts'
const SETTLE = 'src/core/leader/start-settle.ts'
const STORE = 'src/core/offline-merge/asked-starts-store.ts'
const ASKED = 'src/core/offline-merge/asked-starts.ts'

/** Who takes a start out of the companion's book, through start-settle.ts alone, and how many times. */
const LEAVES: Record<string, { calls: number; why: string }> = {
  'src/core/leader/start-here.ts': { calls: 4, why: 'the press: its session, refused on its task, refused with nothing said, kept in the journal' },
  'src/core/leader/start-doors.ts': { calls: 1, why: 'the switch went off between the press and its start: said on its task' },
  'src/core/leader/starts-owed-pay.ts': { calls: 10, why: 'the payment: a session found or made, a delete on record, a close, its time over' },
  'src/web/server.ts': { calls: 2, why: 'the person closed or deleted the task here' },
  'src/core/companion-journal.ts': { calls: 1, why: 'the primary says what became of what it was handed' },
}

const LEAVE_CALL = /(?<!function )(?<!const )\b(?:settleInSession|settleOnTask|settleDeleted|settleClosed|settleRefused|owedTaskOver|startsSettledByPrimary)\(/g

let src: SourceSet
beforeAll(async () => { src = await loadSources(path.resolve(import.meta.dirname, '../../..'), ['src']) }, 60_000)

/** The text of one top-level function of a file. */
function body(file: string, name: string): string {
  const code = src.code(file)
  const from = code.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\b`))
  expect(from, `${file} has ${name}`).toBeGreaterThan(-1)
  const end = code.indexOf('\n}', from)
  return code.slice(from, end)
}
const count = (text: string, re: RegExp): number => (text.match(re) ?? []).length

describe('the words of a start leave a book', () => {
  it('the companion\'s by leaveBook alone, which asks where they are', () => {
    expect(src.filesWith(/\bleaveBook\(/)).toEqual([SETTLE, BOOK])
    expect(body(BOOK, 'leaveBook')).toMatch(/checkWordsAt\(/)
    // Nothing else there makes the entry of a task go away.
    expect(count(src.code(BOOK), /next\.delete\(/g)).toBe(1)
    expect(body(BOOK, 'leaveBook')).toMatch(/next\.delete\(/)
    // A start that takes another one's place: only of one with no words left to lose, and the primary hears it first.
    expect(body(BOOK, 'oweStart')).toMatch(/hasOpenWords\(have\)\) throw/)
    expect(body(BOOK, 'replace')).toMatch(/callOffHanded\([\s\S]*save\(/)
    for (const name of ['oweStart', 'bookPress']) expect(body(BOOK, name), name).toMatch(/await replace\(now, start\)/)
    expect(count(src.code(BOOK), /\.set\(start\.taskId, start\)/g)).toBe(1)
  })

  it('words go into a session from one place on each side, under one id, and never unasked', () => {
    const sends = /\b(?:enqueueSessionSend|continueTaskConversation)\(/
    expect(src.filesWith(/\bstartWordsId\(/).sort()).toEqual(['src/core/leader/start-here.ts', SETTLE, ASKED].sort())
    // The companion: settleInSession alone sends, after it asked the session's machine.
    expect(count(src.code(SETTLE), /await sendTo\(session\b/g)).toBe(1)
    expect(body(SETTLE, 'settleInSession')).toMatch(/await wordsThere\([\s\S]*sendTo\(session/)
    expect(body(SETTLE, 'wordsThere')).toMatch(/deliveryMarkersOnHost\(/)
    expect(count(src.code(SETTLE), new RegExp(sends, 'g'))).toBe(1)
    // The primary: its queue asks that machine before it writes them (relay-fates.ts asOffered).
    expect(count(src.code(ASKED), new RegExp(sends, 'g'))).toBe(1)
    expect(body(ASKED, 'wordsInto')).toMatch(/asOffered\(messageId, \(\) => continueTaskConversation\(/)
    expect(body(ASKED, 'inSession')).toMatch(/await overNow\([\s\S]*await wordsInto\(/)
  })

  it('from the places listed, each through start-settle.ts', () => {
    const found = Object.fromEntries(src.files.filter((f) => f !== SETTLE).map((f) => [f, count(src.code(f), LEAVE_CALL)] as const).filter(([, n]) => n > 0))
    expect(found, 'a new place ends a start that is owed: say here what it knows of its words').toEqual(Object.fromEntries(Object.entries(LEAVES).map(([f, l]) => [f, l.calls])))
  })

  it('the primary\'s by drop, or by the companion\'s own word of it', () => {
    expect(src.filesWith(/asked-starts-store\.js/).filter((f) => /\b(?:drop|callOff)\b/.test(src.code(f)))).toEqual(['src/core/offline-merge/asked-starts.ts'])
    expect(body(STORE, 'drop')).toMatch(/checkWordsAt\(/)
    expect(count(src.code(STORE), /starts\.delete\(/g)).toBe(2)
    // What a run found is what it gives: no other value, and no start dropped without one.
    expect(count(src.code('src/core/offline-merge/asked-starts.ts'), /\bdrop\(/g)).toBe(count(src.code('src/core/offline-merge/asked-starts.ts'), /\bdrop\(s, at\)/g))
  })

  it('"on the task" is said by the one function that writes it there', () => {
    expect(src.filesWith(/as SaidOnTask\b/)).toEqual(['src/core/leader/start-late.ts'])
    expect(count(src.code('src/core/leader/start-late.ts'), /as SaidOnTask\b/g)).toBe(1)
  })

  it('a start handed to the primary stays in the book', () => {
    const hand = body('src/core/leader/starts-owed-pay.ts', 'handOwedToPrimary')
    expect(hand.slice(hand.indexOf('journalOwedStart('))).not.toMatch(/settle|leaveBook/)
  })

  it('each book\'s file is written by its own module', () => {
    expect(src.filesWith(/'starts-owed\.json'/)).toEqual(['src/core/leader/starts-owed-file.ts'])
    expect(src.filesWith(/'asked-starts\.json'/)).toEqual([STORE])
  })
})
