/**
 * Every write a thread card sends says its refusal or a lost connection ON that card, in plain words
 * (web/src/components/org/thread-write-failure.tsx; 2026-12-07: three refused presses flashed the
 * button and put a raw server sentence at the top of the list). Read from the source, comments left
 * out (tests/helpers/source-literals.ts):
 *  - the write calls of the web's thread API (api/org-threads.ts) are made only by the node's thread
 *    store, which keeps one failure per thread, and by the files named in API_CALLERS with their own
 *    line (a new direct caller would fail with no card to say it);
 *  - every file whose code sends a card write through the store (`state.update(`, `state.split(`,
 *    `leave.patch(`) is in WRITERS, naming the file whose line says its failure; each of those draws
 *    the line (CardWriteFailure, or the card's own failure line for a card of a task below);
 *  - the store never puts a server's sentence on screen: no list-wide "did not save" line.
 * And the words themselves: a refusal because the card changed says so; a server not reached says
 * that; nothing repeats the server's own sentence.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { blankComments } from '../helpers/source-literals'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { ApiError } from '../../web/src/api/api-error'
import { CHANGED_WORDS, CLOSED_WORDS, NOT_SAVED_WORDS, UNREACHED_WORDS, failureHere, failureOfPatch, failureWords } from '../../web/src/components/org/thread-write-failure'

const ORG = 'web/src/components/org'
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name).split(path.sep).join('/')
  return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const code = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))

/** The calls of the thread API that write, read from its source (an async function whose body posts, patches or deletes). */
const API = 'web/src/api/org-threads.ts'
function writeCalls(): string[] {
  const src = code(API)
  const out: string[] = []
  const re = /export async function (\w+)\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const next = src.indexOf('export ', m.index + 1)
    const body = src.slice(m.index, next < 0 ? undefined : next)
    if (/\bapi(?:Patch|Post|Put|Delete)\b/.test(body)) out.push(m[1]!)
  }
  return out
}

/** Files that call a write of the thread API directly, and where its failure is said. */
const API_CALLERS: Record<string, string> = {
  'web/src/components/org/useOrgThreads.ts': 'the node\'s thread store: each failure kept per thread, said on its card',
  'web/src/components/org/PoppedThreadCard.tsx': 'his reply on a card of a task below: its own line in the card (org-thread-popped-failed), his words kept in its box',
}

/** Every file that sends a card write through the store, and the file whose line says its failure. */
const WRITERS: Record<string, string> = {
  'web/src/components/org/useLeaveCard.ts': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/OrgThreads.tsx': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/PoppedThreadCard.tsx': 'web/src/components/org/PoppedThreadCard.tsx',
  'web/src/components/org/thread-card-answer.tsx': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/thread-card-boxes.tsx': 'web/src/components/org/thread-card-boxes.tsx',
  'web/src/components/org/thread-reply-entries.tsx': 'web/src/components/org/thread-reply-entries.tsx',
  'web/src/components/org/useThreadLayerMove.ts': 'web/src/components/org/OrgThreads.tsx',
}
const WRITE = /\b(?:state\.(?:update|split)|leave\.patch)\(/

describe('every thread card write says its failure on the card', () => {
  it('found the thread API\'s writes', () => {
    expect(writeCalls()).toEqual(expect.arrayContaining(['patchOrgThread', 'splitOrgThread', 'replyOnOrgThread']))
  })

  it('only the store (and the callers named) call a write of the thread API', () => {
    const calls = writeCalls()
    const callers = files('web/src').filter((f) => f !== API && calls.some((c) => new RegExp(`\\b${c}\\(`).test(code(f))))
    expect(callers.sort()).toEqual(Object.keys(API_CALLERS).sort())
  })

  it('every file sending a card write is classed, and the file it names draws the line', () => {
    const writers = files(ORG).filter((f) => WRITE.test(code(f)))
    expect(writers.sort()).toEqual(Object.keys(WRITERS).sort())
    for (const home of new Set(Object.values(WRITERS))) {
      const src = code(home)
      expect(/<CardWriteFailure\b/.test(src) || /leave\.failure/.test(src), `${home} draws no failure line`).toBe(true)
    }
    // A box's own Acknowledge is said in that box: every file with one draws the box's line.
    for (const f of files(ORG).filter((x) => /<button\b[^>]*data-testid="org-thread-entry-ack"/.test(fs.readFileSync(x, 'utf8')))) {
      expect(/<CardWriteFailure\b[^>]*\bbox=/.test(code(f)), `${f}: a box's Acknowledge with no line of its own`).toBe(true)
    }
  })

  it('the store keeps every refused write and split as its card\'s failure, in his words', () => {
    const src = code('web/src/components/org/useOrgThreads.ts')
    expect(src).toMatch(/node\.failures\.set\(threadId, failureOfPatch\(patch, failureWords\(err\)\)\)/)
    expect(src).toMatch(/node\.failures\.set\(threadId, \{ how: 'split', why: failureWords\(err\) \}\)/)
  })

  it('the store never puts a server sentence above the list', () => {
    const src = code('web/src/components/org/useOrgThreads.ts')
    expect(src).not.toMatch(/did not (?:save|split)/)
    expect(src).not.toMatch(/setWriteError/)
  })
})

describe('the words', () => {
  const body = (code: string) => ({ error: { code, message: 'The description in thread th-1 changed after he saw it (he saw the one of 2026-12-07T17:50:58.000Z)' } })
  it('a card that changed while he read it says so, never the server\'s sentence', () => {
    const w = failureWords(new ApiError(409, 'raw', body('thread_changed')))
    expect(w).toBe(CHANGED_WORDS)
    expect(w).not.toMatch(/th-|2026|he saw/)
  })
  it('a server not reached, a thread closed meanwhile, anything else', () => {
    expect(failureWords(new TypeError('Failed to fetch'))).toBe(UNREACHED_WORDS)
    expect(failureWords(new ApiError(504, 'Gateway Timeout'))).toBe(UNREACHED_WORDS)
    expect(failureWords(new ApiError(409, 'raw', body('thread_closed')))).toBe(CLOSED_WORDS)
    expect(failureWords(new ApiError(500, 'boom'))).toBe(NOT_SAVED_WORDS)
  })
  it('a box\'s own Acknowledge is that box\'s; the card\'s Acknowledge, a snooze, a watch are the card\'s', () => {
    expect(failureOfPatch({ ack_answers: [{ id: 'description', at: 'x' }] }, 'w')).toEqual({ how: 'ack', why: 'w', box: 'description' })
    expect(failureOfPatch({ ack_answers: [{ id: 'description', at: 'x' }, { id: 'tm-1', at: 'y' }] }, 'w')).toEqual({ how: 'ack', why: 'w' })
    expect(failureOfPatch({ close: 'acked' }, 'w')).toEqual({ how: 'ack', why: 'w' })
    expect(failureOfPatch({ snooze: '2026-12-08T09:00:00.000Z' }, 'w').how).toBe('snooze')
    expect(failureOfPatch({ watch: true }, 'w').how).toBe('watch')
    expect(failureOfPatch({ reopen: true }, 'w').how).toBe('reopen')
  })
  it('each line says only its own: the card\'s, a box\'s, never his words\' (their box says those)', () => {
    const card = { how: 'ack' as const, why: 'w' }
    const box = { how: 'ack' as const, why: 'w', box: 'tm-1' }
    expect(failureHere(card)).toBe(card)
    expect(failureHere(card, 'tm-1')).toBeNull()
    expect(failureHere(box)).toBeNull()
    expect(failureHere(box, 'tm-1')).toBe(box)
    expect(failureHere({ how: 'follow-up', why: 'Not sent.' })).toBeNull()
  })
})
