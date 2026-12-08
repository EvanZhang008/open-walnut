/**
 * Guard: every way a turn end reaches the leader goes through the one filing entry, with the turn's
 * identity (src/core/org/reply-card.ts turnEndedWith; src/core/org/turn-end-late.ts).
 *
 * 2026-12-08, production: a host-run session's turn end the leader heard 12 minutes late was a
 * `late` fact, and the hook dispatcher runs only hooks marked firesLate on one; the hook that files a
 * turn's reply was not, so that reply's answer and card lines were written nowhere.
 *
 * The ways, read from the source:
 *  - the announcers (src/core/sessions/turn-end-announcers.ts: the runner's result, each settle, the
 *    sweep after a restart; tests/core/sessions/turn-end-announcers-guard.test.ts ties each emit to
 *    its entry), and the host's channel saying any of them again, live or late (leader-boot.ts
 *    sayHostFact, leader-apply.ts a stand-down's held end), all become onTurnComplete in the
 *    derivation (session-hooks/derive/session.ts);
 *  - the dispatcher then picks the hooks by the marks the event carries (dispatcher.ts `h.fires*`):
 *    the filing hook must take every mark, so no kind of end skips it, and a new mark fails here
 *    until the filing hook takes it too;
 *  - in the filing hook, nothing returns before turnEndedWith but the three ends that are no turn of
 *    a task (no task, a chat lane, an embedded subagent), and every call names the turn's identity
 *    (its message ids and the runner's turn) and, for a late end, when it ended;
 *  - a late end, whose messages did not stream to the leader, reads them from the transcript
 *    (org/turn-lines-durable.ts) or tells the session which turn's lines were not read (A3);
 *  - in the derivation, the only ends that reach no hook are the ones that are no end of a turn's
 *    words (a quiet turn, intermediate results while background work runs, a turn he interrupted).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TURN_END_ANNOUNCERS } from '../../../src/core/sessions/turn-end-announcers.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const BUILTINS = read('src/core/session-hooks/builtins.ts')
const DISPATCHER = read('src/core/session-hooks/dispatcher.ts')
const DERIVE = read('src/core/session-hooks/derive/session.ts')

/** The definition of the builtin hook whose id is `id` (its `export const` block). */
const hookDef = (id: string) => BUILTINS.split(/\nexport const /).find((d) => d.includes(`id: '${id}'`)) ?? ''
/** The hook that calls turnEndedWith: there is exactly one. */
const filers = BUILTINS.split(/\nexport const /).filter((d) => /\bturnEndedWith\(/.test(d.replace(/\bimport\([^)]*\)/g, '')))
const FILER = filers[0] ?? ''

/** The code without comment lines (a word in a comment drops nothing). */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')

describe('every turn end reaches the one filing entry, with its identity', () => {
  it('one builtin hook files a turn, and it is turn-complete-triage on onTurnComplete', () => {
    expect(filers).toHaveLength(1)
    expect(FILER).toMatch(/\bid: 'turn-complete-triage'/)
    expect(FILER).toMatch(/\bhooks: \['onTurnComplete'\]/)
  })

  it('the filing hook takes every mark the dispatcher picks hooks by (a new mark fails until it does)', () => {
    const marks = [...new Set([...code(DISPATCHER).matchAll(/\bh\.(fires\w+) === true\b/g)].map((m) => m[1]!))]
    expect(marks.sort()).toEqual(['firesLate', 'firesWithheld'])
    for (const mark of marks) expect(FILER, `the filing hook does not set ${mark}: a turn end with that mark would be filed nowhere`).toMatch(new RegExp(`\\b${mark}: true\\b`))
    // The dispatcher's own skips (a side-thread lane) stay as they are: no task's thread.
    expect(code(DISPATCHER).match(/\breturn;/g)?.length).toBeGreaterThan(0)
  })

  it('in the filing hook, nothing returns before a turnEndedWith call but the ends that are no turn of a task', () => {
    const body = code(FILER)
    const first = body.search(/\bturnEndedWith\(/)
    expect(first).toBeGreaterThan(0)
    const before = body.slice(0, first)
    const returns = [...before.matchAll(/^.*\breturn\b.*$/gm)].map((m) => m[0].trim())
    expect(returns).toEqual([
      'if (!p.taskId || !p.task) return;',
      'if (isChatLaneSession(p.session)) return;',
      "if (p.session?.provider === 'embedded') return;",
    ])
  })

  it('a late end and a withheld end each have their branch, and each branch files before it returns', () => {
    const body = code(FILER)
    for (const flag of ['late', 'withheld']) {
      const at = body.indexOf(`if (p.${flag}) {`)
      expect(at, `no branch for p.${flag}`).toBeGreaterThan(0)
      const branch = body.slice(at, body.indexOf('return;', at))
      expect(branch, `the p.${flag} branch returns before it files`).toMatch(/\bturnEndedWith\(/)
    }
    // The late branch dates the end when it happened and says when a newer end outran it.
    const late = body.slice(body.indexOf('if (p.late) {'), body.indexOf('return;', body.indexOf('if (p.late) {')))
    expect(late).toMatch(/endedAt: new Date\(at\)\.toISOString\(\)/)
    expect(late).toMatch(/outrun/)
    // A3: a late end's messages are read from the transcript, and when they are not, the session is told.
    expect(late).toMatch(/\blateTurnMessages\(/)
    // M1: late ends of one session are handed to the write queue in the order they ended.
    expect(late).toMatch(/\binEndOrder\(p\.sessionId, at, lateTurnMessages\(/)
    expect(late).toMatch(/\bearlierUnread \? \{ earlierUnread: true \}/)
    const entry = code(read('src/core/org/reply-card.ts'))
    expect(entry).toMatch(/if \(input\.earlierUnread\) refuse\(refusal\.turnUnread\(/)
  })

  it('every call of turnEndedWith names the turn\'s identity: its message ids and the runner\'s turn', () => {
    const calls = [...code(BUILTINS).matchAll(/\bturnEndedWith\(\{[^\n]*/g)].map((m) => m[0])
    expect(calls.length).toBe(3)
    for (const c of calls) {
      expect(c, c.slice(0, 120)).toMatch(/\breplyIds\b/)
      expect(c, c.slice(0, 120)).toMatch(/\bturnGen: p\.turnGen\b/)
      expect(c, c.slice(0, 120)).toMatch(/\btrace: p\.traceId\b/)
    }
    // And turnEndedWith reads the identity before anything else is read of the end.
    const entry = read('src/core/org/reply-card.ts')
    const fn = entry.slice(entry.indexOf('export function turnEndedWith('))
    expect(fn.indexOf('heardAgain(')).toBeGreaterThan(0)
    expect(fn.indexOf('heardAgain(')).toBeLessThan(fn.indexOf('queueCardWrite('))
  })

  it('the derivation hands each turn end its runner turn, and drops only the ends that are no turn\'s words', () => {
    const cases = DERIVE.split(/\n\s*case EventNames\./).slice(1).map((c) => ({ name: c.slice(0, c.indexOf(':')), body: code(c.split(/\n\s*case EventNames\./)[0]!) }))
    const ends = cases.filter((c) => c.body.includes("hookPoint: 'onTurnComplete'"))
    expect(ends.map((c) => c.name).sort()).toEqual(['SESSION_RESULT', 'SESSION_TURN_SETTLED'])
    for (const c of ends) {
      expect(c.body, `${c.name} hands no turnGen`).toMatch(/\.\.\.genOf\(data\)/)
      // Each `break` before the onTurnComplete push is an end that reaches no hook.
      const head = c.body.slice(0, c.body.indexOf("hookPoint: 'onTurnComplete'"))
      const lines = head.split('\n')
      const skips = lines.flatMap((l, i) => {
        if (!/\bbreak;/.test(l)) return []
        for (let j = i; j >= 0; j--) { const m = /^\s*if \((.*)\)\s*\{?\s*$/.exec(lines[j]!); if (m) return [m[1]!.trim()] }
        return ['(a break under no if)']
      })
      const allowed = c.name === 'SESSION_RESULT'
        ? ['isQuietTurn(sessionId, data.turnGen)', 'data.teamActive || data.backgroundActive', 'data.interrupted']
        : ['isQuietTurn(sessionId)']
      expect(skips, `${c.name}: a new way a turn end reaches no hook`).toEqual(allowed)
    }
  })

  it('every announcer is a result or a settle, the two events the derivation turns into onTurnComplete', () => {
    const events = new Set(Object.values(TURN_END_ANNOUNCERS).map((a) => a.event))
    expect([...events].sort()).toEqual(['session:result', 'session:turn-settled'])
  })
})
