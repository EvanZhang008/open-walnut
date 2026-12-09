/**
 * Guard: every way a turn end reaches, or skips, the settle of the threads his messages opened
 * (src/core/org/reply-card.ts turnEndedWith `settle`, src/core/org/thread-for-now.ts settleForNow),
 * read from the source, each skip with its reason.
 *
 * 2026-12-09, production: an end said while a helper of the session still ran (`withheld`) read its
 * card lines and skipped the settle; a session with background helpers ended every turn so, its apart
 * lines in answer to the Stop check's hold were never stored, the mark outlived every turn, and a
 * later turn's Stop check held the same thread again. A new condition on the settle, a new early
 * return, a new caller of the one entry or a new end that reaches no filing hook fails here until it
 * is listed with why the mark does not outlive it.
 *
 * And inside settleForNow every branch of a marked thread ends in one `one matter: placed` row or in
 * the judge (whose every verdict writes one, and whose failure clears the mark), so no branch keeps
 * a mark silently.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The code without comment lines (a word in a comment changes nothing). */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')
/** The body of `export (async )?function <name>(` up to the next top-level closing brace. */
const fnBody = (src: string, name: string) => {
  const at = src.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\(`))
  expect(at, `no function ${name}`).toBeGreaterThan(0)
  return src.slice(at, src.indexOf('\n}\n', at))
}

const CARD = code(read('src/core/org/reply-card.ts'))
const ENTRY = fnBody(CARD, 'turnEndedWith')
const FOR_NOW = code(read('src/core/org/thread-for-now.ts'))
const BUILTINS = code(read('src/core/session-hooks/builtins.ts'))
const DERIVE = code(read('src/core/session-hooks/derive/session.ts'))

/** Each term of the settle's own condition, and why an end it is false for leaves no mark behind. */
const SETTLE_TERMS: Record<string, string> = {
  asks: 'a task the status question asks no threads of writes no card lines, so no thread of his is marked there (forNowMark needs the card lines on)',
  '!outrun': 'an end older than one already written: the newer end ran the settle, after it read the same messages',
}
/** Each early return of the one entry, and why that end leaves no mark behind. */
const RETURNS: Record<string, string> = {
  'if (!task || !sessionId) return Promise.resolve(undefined);': 'no task\'s turn: no thread of a task is marked by it',
  'if (!notes && !asks) return Promise.resolve(undefined);': 'a task that keeps no Threads: no thread is filed there, so none is marked',
}
/** The ends the derivation hands to no filing hook (derive/session.ts), and why the mark does not outlive them. */
const NO_HOOK: Record<string, string> = {
  'quiet turn': 'a turn the runner ran for Walnut itself (a side question): no message of his was read by it, the next end of his turn settles',
  'background work active': 'an intermediate result while helpers run: the runner says that end itself as a withheld end, which settles (the case of 2026-12-09)',
  'turn interrupted by user': 'he stopped the turn: no reply answered his message, and the next end, whose reply does, places it or judges it (its mark still reads as that turn\'s: no read mark moved)',
  onTurnError: 'an error result: no reply answered his message, and the next end places it or judges it, as for an interrupted turn',
}

describe('every way a turn end reaches or skips the settle of the threads his messages opened', () => {
  it('the one entry settles in one place, inside the finally of its queued write, after the lines', () => {
    expect(ENTRY.match(/\bawait settle\(\)/g)).toHaveLength(1)
    expect(ENTRY).toMatch(/const settle = async \(\) => \{[^\n]*\bsettleForNow\(forNow\)/)
    const lines = ENTRY.indexOf('await applyReplyCards(')
    const fin = ENTRY.indexOf('} finally {', lines)
    expect(lines).toBeGreaterThan(0)
    expect(fin, 'the settle runs in the finally, so a write that throws still settles').toBeGreaterThan(lines)
    expect(ENTRY.indexOf('await settle()')).toBeGreaterThan(fin)
    // The settle reads every message of the turn (the hold's answer comes after the reply it held).
    expect(ENTRY).toMatch(/const forNow = \{[^\n]*\breplies: input\.replies\b/)
  })

  it('each term of the settle\'s condition is listed with its reason (a withheld end is no reason)', () => {
    const cond = /if \(([^)]*)\) await settle\(\);/.exec(ENTRY)?.[1]
    expect(cond, 'the settle is not under one plain if').toBeDefined()
    const terms = cond!.split('&&').map((t) => t.trim())
    expect(terms.sort()).toEqual(Object.keys(SETTLE_TERMS).sort())
    expect(terms.some((t) => /withheld/.test(t))).toBe(false)
  })

  it('each early return of the one entry is listed with its reason', () => {
    const returns = [...ENTRY.matchAll(/^.*\breturn\b.*$/gm)].map((m) => m[0].trim()).filter((l) => !/\breturn ended;$/.test(l) && !/=>/.test(l))
    expect(returns.sort()).toEqual(Object.keys(RETURNS).sort())
  })

  it('every call of the one entry is the filing hook\'s (late, withheld, the rest), and none drops the words a withheld end has', () => {
    const calls = [...BUILTINS.matchAll(/\bturnEndedWith\(\{[^\n]*/g)].map((m) => m[0])
    expect(calls).toHaveLength(3)
    for (const c of calls) expect(c, c.slice(0, 80)).toMatch(/\breply: p\.result\b/)
    // No other source file calls it (the filing guard ties each kind of end to these calls: tests/core/org/turn-end-filing-guard.test.ts).
    const others = walk('src').filter((f) => f !== 'src/core/session-hooks/builtins.ts' && f !== 'src/core/org/reply-card.ts' && /\bturnEndedWith\(/.test(code(read(f))))
    expect(others).toEqual([])
  })

  it('each end the derivation hands to no filing hook is listed with its reason', () => {
    const skipped = [...DERIVE.matchAll(/'SESSION_RESULT skipped — ([^']+)'/g)].map((m) => m[1]!)
    const errors = DERIVE.match(/hookPoint: 'onTurnError'/g)?.length ?? 0
    expect(errors).toBeGreaterThan(0)
    expect([...skipped, 'onTurnError'].sort()).toEqual(Object.keys(NO_HOOK).sort())
  })

  it('in settleForNow each branch for a marked thread writes its row, or hands it to the judge', () => {
    const body = fnBody(FOR_NOW, 'settleForNow')
    const loop = body.slice(body.indexOf('for (const t of marked) {'), body.indexOf('if (clear.length)'))
    const branches = [...loop.matchAll(/^\s*\}?\s*(?:if|else if|else)\b.*$/gm)].map((m) => m[0].trim().replace(/^\}\s*/, ''))
    expect(branches.length).toBeGreaterThanOrEqual(6)
    for (const b of branches) expect(b, b).toMatch(/\brow\(t\.id, \{ by: '\w+', how: '\w+'|^else if \(why\) \{$|\bjudged\.push\(/)
    // The apart branch writes its row on the lines it opens.
    expect(loop).toMatch(/row\(t\.id, \{ by: 'session', how: 'apart'/)
    // A judge that fails takes the mark off too.
    const judged = fnBody(FOR_NOW, 'joinJudged')
    expect(judged.slice(judged.lastIndexOf('} catch (err) {'))).toMatch(/writeMarks\(input\.taskId, \[t\.id\], new Map\(\)\)/)
  })
})

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`
    return e.isDirectory() ? walk(p) : /\.ts$/.test(e.name) ? [p] : []
  })
}
