/**
 * Every wait in the host's side of the channel (HostChannel) is followed by a check that the reader
 * is still alive, before anything is sent to it, it is made the leader, or its position moves.
 *
 * Review round 3, must-fix 2 (2026-12-16): resume waited for the log to write the leader's permit
 * (notePermit, behind a flush or a compaction when the pair rose), then refused the leader link that
 * was there and took its place, without looking whether its own link had closed in that wait. The
 * leader redialed meanwhile: its new link was refused 'replaced', and a dead link was the leader until
 * the leader dialed again. The leader's side of the same class is held by
 * leader-open-after-await-ratchet.test.ts. The class: in channel.ts's HostChannel, every `await` in an
 * async method or arrow, then any of EFFECTS before a check (CHECKS) or under no guard (GUARDS). The
 * walk is tests/helpers/after-await-scan.ts.
 *
 * Not effects, on purpose: locals of a send (the part, its bytes, k, waitMs, rest); reads of the log
 * and the budget (log.head, startLoopBudget.over()); `draining = false` and `outbox = []` in
 * drainOutbox's finally (they must run whatever the link, and only tidy a reader's own queue).
 * Not walked: a `.catch(...)` continuation, and the catch of a try a wait is in (it runs when the wait
 * throws, the reader perhaps gone): each one in the class only fails its own reader, logs, or does
 * nothing (checked below), which on a gone reader closes a closed link again.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { AfterAwaitScan, blockEnd, type ScanRules } from '../../helpers/after-await-scan.js'

const ROOT = path.resolve(__dirname, '../../..')
const FILE = 'src/core/session-channel/channel.ts'
const MARKER = 'export class HostChannel {'

const RULES: ScanRules = {
  /** What must not happen for a reader that is gone, or to another reader on its behalf. */
  effects: [
    /(?<![.\w])(?:\w+\.)?link\.(?:send|close)\(/,
    /(?<![.\w])sendTextOn\(/,
    /(?<![.\w])refuse\(/,
    /\bthis\.(?:refuse\w*|fail|tellRowsCap|replay|sendRows\w*|drainOutbox|sendFactsFrame|sendFlow|live)\(/,
    /\bthis\.leaderReader\s*=(?!=)/,
    /\bthis\.readers\.(?:add|delete|clear)\(/,
    /\bthis\.capHolds\.(?:set|delete|clear)\(/,
    /\bthis\.flows\.\w+\(/,
    /\bthis\.o\.on\w+\??\.?\(/,
    /\blog\.(?:ack|notePermit)\(/,
    /\.(?:sentUpTo|caughtUp|alive|leader|reads|lean|started)\s*=(?!=)/,
    /\.outbox(?:\[\w+\])?\s*=\s*(?!\[\])/,
    /\.outbox\.(?:push|shift|unshift|splice)\(/,
  ],
  /** The work stops once the reader is gone; a call that answers it (drained, put) in the same if. */
  checks: [
    /\bif \((?:.*\|\|\s*)?!\w+\.alive\) return\b/,
    /!\(await (?:this\.)?(?:drained|put)\([^()]*\)\)\) return\b/,
  ],
  /** Runs only while the reader is alive: its statement or block (an `||` after it is no guard). */
  guards: [/\b(?:if|while) \(\w+\.alive(?:\s*&&|\))/],
  /** Answer null or false once the reader is gone (checked below). */
  aliveCalls: ['rowText', 'drained'],
}

function scan() {
  const text = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  const s = new AfterAwaitScan(text)
  const at = text.indexOf(MARKER)
  if (at < 0) throw new Error(`marker not found: ${MARKER}`)
  const open = at + MARKER.length - 1
  const cls = s.body(open)
  const bodies = s.bodiesOn(at, blockEnd(s.code, open), /(?<![.\w])async\b/)
  return { s, cls, bodies, waits: s.waits(bodies, RULES) }
}

/** The source of HostChannel's method `name` (its line through its end). */
function methodText(name: string): string {
  const { s, bodies } = scan()
  const b = bodies.find((x) => new RegExp(`\\b(?:async ${name}\\(|const ${name} = async)`).test(x.head))
  if (!b) throw new Error(`no async ${name} in HostChannel`)
  return s.code.split('\n').slice(b.first - 1, b.last).join('\n')
}

describe('the walk after a wait (after-await-scan.ts), on small pieces', () => {
  const found = (src: string) => {
    const s = new AfterAwaitScan(src)
    return s.waits(s.bodiesOn(0, src.length, /(?<![.\w])async\b/), RULES).map((w) => w.effect && w.effect.replace(/^\d+: /, ''))
  }
  it('an effect after a wait is found; a check before it covers it', () => {
    expect(found('async function f(r) {\n  await x()\n  r.link.send(a)\n}\n')).toEqual(['r.link.send(a)'])
    expect(found('async function f(r) {\n  await x()\n  if (!r.alive) return\n  r.link.send(a)\n}\n')).toEqual([null])
  })
  it('a check inside a block opened after the wait covers nothing after that block', () => {
    expect(found('async function f(r) {\n  await x()\n  if (y) {\n    if (!r.alive) return\n  }\n  r.link.send(a)\n}\n')).toEqual(['r.link.send(a)'])
  })
  it('an effect after a `;` on the wait\'s own line, or as the statement of the if the wait is in, is found', () => {
    expect(found('async function f(r) {\n  await x(); r.link.send(a)\n}\n')).toEqual(['await x(); r.link.send(a)'])
    expect(found('async function f(r) {\n  if (await x()) r.link.send(a)\n}\n')).toEqual(['if (await x()) r.link.send(a)'])
  })
  it('the else of the if the wait is in is skipped; the else of an if after the wait is walked', () => {
    expect(found('async function f(r) {\n  if (y) await x()\n  else {\n    r.link.send(a)\n  }\n}\n')).toEqual([null])
    expect(found('async function f(r) {\n  await x()\n  if (y) {\n    z()\n  } else {\n    r.link.send(a)\n  }\n}\n')).toEqual(['r.link.send(a)'])
  })
  it('the catch of the try the wait is in is skipped, after a guard too; the else of a guard is walked', () => {
    expect(found('async function f(r) {\n  try {\n    await x()\n    if (r.alive) {\n      y()\n    }\n  } catch (e) {\n    r.link.close(e)\n  }\n}\n')).toEqual([null])
    expect(found('async function f(r) {\n  await x()\n  if (r.alive) {\n    y()\n  } else {\n    r.link.send(a)\n  }\n}\n')).toEqual(['r.link.send(a)'])
  })
  it('a guard covers its block only; a nested function is walked on its own', () => {
    expect(found('async function f(r) {\n  await x()\n  if (r.alive && y) {\n    r.link.send(a)\n  }\n  r.sentUpTo = 1\n}\n')).toEqual(['r.sentUpTo = 1'])
    expect(found('async function f(r) {\n  const g = async () => {\n    await x()\n    r.link.send(a)\n  }\n  await g()\n  if (!r.alive) return\n}\n')).toEqual([null, 'r.link.send(a)'])
  })
})

describe('the host checks its reader is alive after every wait', () => {
  it('finds the waits it guards (a method that lost its waits, or a scan that lost the class, fails here)', () => {
    const { bodies, waits } = scan()
    const heads = bodies.map((b) => b.head).join('\n')
    for (const name of ['resume', 'sendRows', 'rowText', 'drained', 'sendRowsInParts', 'put', 'sendRowsWhole', 'replay', 'drainOutbox']) {
      expect(heads, name).toMatch(new RegExp(`\\b(?:async ${name}\\(|const ${name} = async)`))
    }
    const said = waits.map((w) => w.text)
    for (const wait of ['await log.notePermit(', 'await log.flush()', 'await this.o.ownRows()', 'await log.read(', 'await this.sendRows(', 'await this.replay(']) {
      expect(said.some((t) => t.includes(wait)), wait).toBe(true)
    }
    expect(said.filter((t) => t.includes('await nextTurn()')).length).toBeGreaterThanOrEqual(4)
  })

  it('the calls it takes for a check answer false or null once the reader is gone', () => {
    // drained: true only while alive.
    expect(methodText('drained').match(/\breturn\b[^\n]*/g)).toEqual(['return reader.alive'])
    // put: false once drained says gone, else alive after its send.
    expect(methodText('put').match(/\breturn\b[^\n]*/g)).toEqual(['return false', 'return reader.alive'])
    // rowText: null once gone, checked after its only wait.
    expect(methodText('rowText')).toMatch(/await nextTurn\(\)\s*\n\s*if \(!reader\.alive\) return null\n/)
  })

  it('every continuation outside a wait (.then, .catch) only fails its own reader', () => {
    const { s, cls } = scan()
    const lines = s.code.split('\n').slice(cls.first - 1, cls.last)
    const conts = lines.filter((l) => /\.(?:then|catch|finally)\(/.test(l))
    for (const l of conts) expect(l).toMatch(/\.catch\(\((\w+)\) => this\.fail\((\w+), \1\)\)/)
  })

  it('a catch only fails its own reader, logs, or does nothing (the walk skips it, and it runs when the wait throws)', () => {
    const { s, cls } = scan()
    const lines = s.code.split('\n').slice(cls.first - 1, cls.last)
    const bad: string[] = []
    let seen = 0
    lines.forEach((l, i) => {
      if (!/\bcatch\b(?!\()/.test(l)) return
      seen++
      const body = /\bcatch\b\s*(?:\(\w+\))?\s*\{(.*)$/.exec(l)?.[1] ?? null
      const oneLine = body !== null && /^\s*(?:this\.o\.onLog\?\.\(.*\)\s*)?\}\s*$/.test(body)
      const block = body !== null && body.trim() === '' && /^\s*this\.fail\((\w+), \w+\)\s*$/.test(lines[i + 1] ?? '') && /^\s*\}/.test(lines[i + 2] ?? '')
      if (!oneLine && !block) bad.push(`${FILE}:${cls.first + i}  ${l.trim()}`)
    })
    expect(seen, 'the catches it holds').toBeGreaterThan(0)
    expect(bad).toEqual([])
  })

  it('no wait is followed by a send, a leader change or a move of a reader\'s position before an alive check', () => {
    const bad = scan().waits.filter((w) => w.effect !== null).map((w) => `${FILE}:${w.line}  ${w.text}  ->  ${w.effect}`)
    expect(bad, 'after this wait the reader may be gone: check `if (!reader.alive) return` before the effect named').toEqual([])
  })
})
