/**
 * Guard: every Walnut notice that asks a node to check or write its threads or its report (its
 * status, its Brief, its letters, its Board's choices, its cards) and may need no words back says how
 * to end in ONE wording, lib/turn-end-marker.ts ACK_LINE_ONLY (or THREADS_WRITE_END, which ends with
 * it). 2026-12-13: the threads reminder said nothing on how to end, and two of its turns put a line
 * in his chat that told him nothing; its siblings each spelled the ack line in words of their own.
 *
 * The family is read from the send sources such notices use (task-wait-resume.ts WORDS_ONLY_SOURCES,
 * org/org-enabled.ts ORG_OFF_BLOCKED_SOURCES): each source is classed here, so a NEW one fails until
 * it is, and each member's builder must use the constant.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { ACK_LINE_ONLY, NO_ACTION_TAG, THREADS_WRITE_END, WRITE_STILL_FAILS } from '../../src/lib/turn-end-marker.js'
import { blankComments, quotedStrings, sourceLiterals } from '../helpers/source-literals.js'

type Entry =
  /** In the family: the files whose notes under this source must use the constant. */
  | { builders: string[] }
  /** Not in the family, or in it with a true reason not to carry the sentence. */
  | { why: string }

const SOURCES: Record<string, Entry> = {
  'thread-recheck': { builders: ['src/core/org/thread-recheck.ts', 'src/core/org/thread-work-ended-notice.ts'] },
  'thread-audit': { why: 'older queued rows only: the retired thread check sent its notes under it, and nothing sends under it now' },
  'card-check': { builders: ['src/core/org/card-owed.ts'] },
  'organize-stale': { builders: ['src/core/org/organize/stale.action.ts'] },
  'choice-recheck': { builders: ['src/core/sessions/needs-recheck.ts'] },
  'brief-refresh': { builders: ['src/core/sessions/brief-refresh.ts'] },
  // The needs and letter re-checks send their notes under wait-until; the source is shared with
  // waking sends that ask for words (a trigger, the ack-on-person wake), which are no check.
  'wait-until': { builders: ['src/core/sessions/needs-recheck.ts', 'src/core/sessions/letter-recheck.ts'] },
  'needs-recheck': { why: 'the needs re-check\'s task-store write source; its note goes in under wait-until' },
  'status-report': { why: 'the status side question\'s store write: a side query whose answer is the report itself, never a turn of the session' },
  'idle-compact': { why: 'a compaction Walnut runs: it asks the model nothing' },
  'context-compact': { why: 'a compaction Walnut runs: it asks the model nothing' },
  'held-notes': { why: 'carries other notes held to go together: each note keeps its own ending' },
  'direction-notice': { why: 'tells a lead of another leader\'s direction to its worker: no check of its threads or report' },
  'trigger-check-failed': { why: 'a trigger\'s own check failed: the session fixes its script, words of what it waits for' },
  routine: { why: 'a routine\'s run: work to do, not a check of threads or report' },
  'routine-trigger': { why: 'a routine\'s run: work to do, not a check of threads or report' },
  'routine-watcher': { why: 'a routine\'s watch fired: work to do, not a check of threads or report' },
  'task-watch': { why: 'a watched task moved: news to act on, not a check of threads or report' },
  'pr-watch': { why: 'a watched pull request moved: news to act on, not a check of threads or report' },
  'change-watch': { why: 'a watched change moved: news to act on, not a check of threads or report' },
  ORG_START_SOURCE_NAME: { why: 'starts Main or a lead: its first turn, never a check' },
  'org-reflection': { why: 'corrects a session for a bad decision: the session answers the correction' },
}

/** The entries of a `new Set([...])` literal named `name` in `file`: quoted strings, or a constant's name. */
function setLiteral(file: string, name: string): string[] {
  const src = fs.readFileSync(file, 'utf8')
  const at = src.indexOf(`${name}: ReadonlySet<string> = new Set([`)
  expect(at, `${name} in ${file}`).toBeGreaterThan(0)
  const body = blankComments(src.slice(at, src.indexOf('])', at)))
  const list = body.slice(body.indexOf('[') + 1)
  // Its quoted sources, and the constants it names (read with the shared reader: a comment is no entry).
  const names = sourceLiterals(list).reduceRight((t, l) => `${t.slice(0, l.start)}${' '.repeat(l.end - l.start)}${t.slice(l.end)}`, list).match(/\b[A-Z_][A-Z0-9_]+\b/g) ?? []
  return [...quotedStrings(list), ...names]
}

/** A file's code without its comments. */
function codeOf(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('every notice that asks a node to check its threads or report ends in one wording', () => {
  const sources = [...new Set([
    ...setLiteral('src/core/task-wait-resume.ts', 'WORDS_ONLY_SOURCES'),
    ...setLiteral('src/core/org/org-enabled.ts', 'ORG_OFF_BLOCKED_SOURCES'),
  ])].sort()

  it('each send source of the family lists is classed here, a new one included', () => {
    expect(sources).toEqual(Object.keys(SOURCES).sort())
  })

  for (const [source, entry] of Object.entries(SOURCES)) {
    if ('why' in entry) {
      it(`${source}: left out with a reason`, () => { expect(entry.why.length).toBeGreaterThan(20) })
      continue
    }
    for (const file of entry.builders) {
      it(`${source}: ${file} ends its note with the shared sentence, never its own spelling of the line`, () => {
        const code = codeOf(file)
        expect(code).toMatch(/\b(ACK_LINE_ONLY|THREADS_WRITE_END)\b/)
        expect(code, 'the ack line spelled out again').not.toContain('only the agent-ack line, <walnut-turn')
      })
    }
  }

  it('the sentence names the line itself, and the threads ending ends on it or on the one line of a write that still fails', () => {
    expect(ACK_LINE_ONLY).toContain(NO_ACTION_TAG)
    expect(THREADS_WRITE_END.endsWith(`Then ${ACK_LINE_ONLY}, or, ${WRITE_STILL_FAILS}.`)).toBe(true)
  })
})
