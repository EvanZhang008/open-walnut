/**
 * Guard for the class "an answer filed at a time the chat's card cannot find" (2026-12-11: a reply's
 * part was filed at its turn's END, a second or two after the reply row, and the card looked only at
 * the row's own time, so 10 cards of 10 on a real session had no Acknowledge).
 *
 * The chat's card (web chat-thread-card-model.ts partAnswerOf) finds its answer at one of two times:
 * the reply row's own, or the time the row's entry for the thread names (ReplyThread.turnAt), which
 * reply-thread-index.ts takes from the turn's mark placed on that very row. So every place under
 * src/core/org/ that makes a thread answer (a message's `answer`) is listed here with the time it
 * files at, and a new one fails this test until it is listed and its time is one the card can find
 * (or it is said why no chat card shows it). Read from the source, comments out.
 */
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSources, type SourceSet } from '../../helpers/source-files'

const ROOT = path.resolve(__dirname, '../../..')
const DIR = 'src/core/org'

/** The times an answer can be filed at. */
const KIND = {
  /** The reply row's own time: the card finds it by the row's time. */
  row: 'row',
  /** The turn's end, with the turn's mark on its reply row: the card finds it by the entry's turnAt. */
  turnEnd: 'turn end',
  /** Keeps the time of an answer another maker made (a copy, a spread, a call of another maker). */
  kept: 'kept',
  /** A letter thread's reply in the inbox: no chat row, so no chat card. */
  letter: 'letter',
  /** A thread_update summary filling holding words, at that write's time: no chat card is drawn for it (a card's part is the turn's end's). */
  summary: 'summary',
} as const
type Kind = typeof KIND[keyof typeof KIND]

/** Every maker, `<file> <enclosing function>`, and the time it files at. */
const MAKERS: Readonly<Record<string, Kind>> = {
  'thread-answer-rows.ts answerOfRow': KIND.row,
  'thread-answer-rows.ts answerAfter': KIND.kept,
  'thread-answer-rows.ts resentAfter': KIND.kept,
  'thread-answered-check.ts unpairedAnswer': KIND.row,
  'thread-answered-check.ts answerOne': KIND.kept,
  'thread-answered-check.ts checkOnce': KIND.kept,
  // The one maker of a line's part, for partAnswers and heldBackAnswers, at the turn's end.
  'reply-part-answers.ts partAnswer': KIND.turnEnd,
  'thread-answers.ts letterAnswerOf': KIND.letter,
  'threads-model.ts updateThread': KIND.summary,
  'threads-model.ts withFiledAt': KIND.kept,
  'threads-model.ts withHandedTo': KIND.kept,
  'thread-handed-on.ts handOffHold': KIND.kept,
  'thread-handed-result.ts withResultOf': KIND.kept,
  'thread-answer-ack.ts ackAnswerOn': KIND.kept,
  'reflection/candidates.ts taskCandidates': KIND.kept,
  'reflection/candidates.ts threadCandidates': KIND.kept,
  'reflection/inputs.ts threadsFromRecords': KIND.kept,
}

/** A function that returns an answer, a literal typed as one, or a literal under an `answer` key (a type's `text: string;` is no literal). */
const MAKER_RE = /\):\s*ThreadAnswer(?:\s*\|\s*null)?\s*\{|:\s*ThreadAnswer\s*=\s*\{|\banswer:\s*\{\s*(?:text|at)\b(?!\s*:\s*string\s*;)/g
/** A top-level declaration (a function, or a const such as an arrow): the maker is named by the one it sits in. */
const DECL_RE = /^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*[=:])/gm

function enclosing(code: string, at: number): string {
  let name = '?'
  for (const m of code.slice(0, at + 200).matchAll(DECL_RE)) {
    if (m.index! > at) break
    name = m[1] ?? m[2] ?? name
  }
  return name
}

let src: SourceSet
beforeAll(async () => { src = await loadSources(ROOT, [DIR]) })

function makersFound(): string[] {
  const out = new Set<string>()
  for (const f of src.files) {
    const code = src.code(f)
    for (const m of code.matchAll(MAKER_RE)) {
      // A function's return type names the function itself; a literal names the function around it.
      out.add(`${path.posix.relative(DIR, f)} ${enclosing(code, m.index!)}`)
    }
  }
  return [...out].sort()
}

describe('every maker of a thread answer files at a time the chat card can find', () => {
  it('lists exactly the makers the source has (a new one is listed with its time first)', () => {
    expect(makersFound()).toEqual(Object.keys(MAKERS).sort())
  })

  it('a maker at the row\'s time files the row\'s own timestamp', () => {
    for (const [key, kind] of Object.entries(MAKERS)) {
      if (kind !== KIND.row) continue
      const [file, fn] = key.split(' ') as [string, string]
      const body = src.code(`${DIR}/${file}`)
      const at = body.indexOf(`function ${fn}`)
      expect(at, key).toBeGreaterThanOrEqual(0)
      expect(body.slice(at, at + 2_000), key).toMatch(/\bat:\s*row\.timestamp\b/)
    }
  })

  it('a maker at the turn\'s end is reached only through the end\'s door, whose mark names the reply row at that same end', () => {
    const card = src.code('src/core/org/reply-card.ts')
    // The end's mark: its time is the turn's end, and it names the turn's reply row (turn-wrote.ts withMark), so the read places it on that row.
    expect(card).toMatch(/writtenByTurn\(\{\s*sid:\s*sessionId,\s*at:\s*endAt,\s*row\s*\}/)
    // The parts are filed inside that door (writeCards runs within it) at the turn's upper bound, read from the same end time.
    expect(card).toMatch(/replyTurnOf\(sessionId,\s*task,\s*input\.endedAt \? Date\.parse\(input\.endedAt\)/)
    expect(card).toMatch(/filePartAnswers\(\{/)
    const parts = src.code(`${DIR}/reply-part-answers.ts`)
    expect(parts).toMatch(/partAnswers\(x\.file,\s*x\.cards,\s*x\.saw,\s*turn,\s*turn\.upTo\b/)
    expect(parts).toMatch(/heldBackAnswers\(x\.file,[\s\S]*?x\.queued,\s*turn,\s*turn\.upTo\)/)
  })
})
