/**
 * Ratchet: a session past its idle exit is never kept silently. Every `continue` in the per-session
 * loop of checkIdleTimeout (src/core/session-health-monitor.ts) keeps a session for this tick; each
 * goes through the held-row helper on the same line (`await held(...); continue`), which writes one info
 * row per quiet episode once its quiet reached its exit (src/core/sessions/idle-exit-held.ts).
 *
 * 2026-12-13: a local session stayed 85 awake minutes past its 15-minute exit, and nothing said which
 * rule kept it: each was logged at debug or not at all.
 *
 * Only the keeps listed below go without a row, each with why: there is no quiet to time.
 * Behaviour: tests/core/session-health-monitor-idle-held.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const FILE = 'src/core/session-health-monitor.ts'

/** Keeps with no held row, by a fragment of their line. */
const NO_ROW: Array<[fragment: string, why: string]> = [
  ["continue  // Can't stat file", 'no manager and its output file cannot be read: no quiet to time'],
  ['continue  // No manager and no output file', 'no manager and no local output file: no quiet to time'],
  ['continue  // Its process is gone', 'a dead process is kept by nothing: a held row would say a stopped session was kept'],
]

const isComment = (line: string) => /^\s*(\*|\/\/|\/\*)/.test(line)

/** The per-session loop's body: from its `for` to the brace that closes it. */
function loopBody(src: string): string {
  const fn = src.indexOf('private async checkIdleTimeout(')
  expect(fn, 'checkIdleTimeout moved or was renamed: point this ratchet at it').toBeGreaterThan(0)
  const open = src.indexOf('for (const session of sessions) {', fn)
  expect(open).toBeGreaterThan(fn)
  let depth = 0
  for (let i = src.indexOf('{', open); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
  }
  throw new Error('the loop never closes')
}

describe('a session past its idle exit is never kept silently', () => {
  const body = loopBody(fs.readFileSync(path.join(ROOT, FILE), 'utf8'))
  const lines = body.split('\n').filter((l) => !isComment(l))

  it('reads the whole loop (it ends with the reap)', () => {
    expect(body).toContain('reaps.push(')
    expect(body).not.toContain('Reap concurrently')
  })

  it('every keep in the loop writes its held row on the same line, or is listed with why it cannot', () => {
    const keeps = lines.filter((l) => /\bcontinue\b/.test(l))
    const silent = keeps.filter((l) => !/\bheld\(/.test(l) && !NO_ROW.some(([f]) => l.includes(f))).map((l) => l.trim())
    expect(silent, 'a new keep in checkIdleTimeout: write `await held({ reason: ... }, quietMs, baseMs); continue` on one line (sessions/idle-exit-held.ts)').toEqual([])
    // The list only holds keeps that are still there.
    expect(NO_ROW.filter(([f]) => !keeps.some((l) => l.includes(f))).map(([f]) => f)).toEqual([])
  })

  it('the helper is the held-row log, given the exit and the timeout that applies now', () => {
    expect(body).toMatch(/const held = \(why: IdleHeldWhy \| null, quietMs: number \| null, baseMs: number\) =>\s*this\.idleHeld\.note\(session, \{ why, raised, quietMs, episodeBaseMs: baseMs, dueMs, timeoutMs: idleTimeoutMs \}\)/)
    // Awaited, so its row is written before the loop moves on (an outliving row reads its sources first).
    const unawaited = lines.filter((l) => /\bheld\(/.test(l) && !/const held = /.test(l) && !/\bawait held\(/.test(l)).map((l) => l.trim())
    expect(unawaited).toEqual([])
  })
})
