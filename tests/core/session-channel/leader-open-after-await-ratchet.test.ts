/**
 * Every wait in the leader's handling of a host's frame is followed by a check that the link is
 * still open, before anything is applied or moved.
 *
 * 2026-12-16: the leader's facts, rows-part and rows-end handlers waited for a turn of their own
 * (nextTurn) and then applied. A link closed during that wait still applied, after the next link had
 * loaded the stored position, and that link's host replayed the same records: they applied twice
 * (tests/core/session-channel/lean-records.test.ts, links cut at 8 random points). The server's own
 * apply (leader-apply.ts) checks the link itself, but that does not count here: another apply path
 * may come in later. The class: in channel.ts attachLeaderChannel, every `await` inside a frame's
 * serial work, then any of its effects (EFFECTS) before an open check. A wait the work ends with
 * passes; a wait followed only by other waits or local reads passes. The walk is
 * tests/helpers/after-await-scan.ts; the host's side of the class is host-alive-after-await-ratchet.test.ts.
 *
 * Every call in attachLeaderChannel that changes the link's state or sends is in EFFECTS (review
 * round 3 found dropped( missing). The list is held closed: each state variable and helper of
 * attachLeaderChannel is in STATE or HELPERS, as an effect (a pattern of EFFECTS must match it) or
 * with the reason it is not, so a new one fails until it is classified. A `.then`, `.catch` or
 * `.finally` holds no `await` and is not walked: the only ones are the serial chain's own.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { AfterAwaitScan, blockEnd, type ScanRules } from '../../helpers/after-await-scan.js'

const ROOT = path.resolve(__dirname, '../../..')
const FILE = 'src/core/session-channel/channel.ts'
const MARKER = 'export function attachLeaderChannel('
/** A frame's serial work, however its function is written. */
const SERIAL = /(?<![.\w])serial\(async\b/

const RULES: ScanRules = {
  /** What a frame's work does that must not happen on a closed link: an apply, the position, the link, the lean state, a drop said, a handler. */
  effects: [
    /(?<![.\w])o\.(?:apply\w*|on\w+)!?\??\.?\(/,
    /(?<![.\w])(?:hostId|cursor|rowsAt|lean|helloHead|parts|offset|ackTimer)\s*=(?!=)/,
    /(?<![.\w])p\.(?:next\s*\+\+|count\s*\+=|named\.add\()/,
    /(?<![.\w])link\.(?:send|close)\(/,
    /(?<![.\w])(?:scheduleAck|noteCaughtUp|noteHostClock|dropped|broken|serial|noteLeanRebuildFailed|sampleRecordSizes|rowsApplied)\(/,
  ],
  /** The work stops once the link is gone. */
  checks: [/\bif \(!(?:open|stillOpen\(\))\) return\b/],
  /** Runs only while the link is open: its statement or block. */
  guards: [/\bif \((?:open|stillOpen\(\))(?:\s*&&|\))/],
}

/** Each `let` of attachLeaderChannel: 'effect' (EFFECTS matches its write), or why its write after a wait is not one. */
const STATE: Record<string, string> = {
  hostId: 'effect', cursor: 'effect', rowsAt: 'effect', offset: 'effect', lean: 'effect', ackTimer: 'effect', helloHead: 'effect', parts: 'effect',
  chain: 'written only in serial itself, never in a frame\'s work',
  open: 'only ever set false: closing a closed link again',
  waiting: 'read only by onFrame, which stops first on a closed link; the batch it names has started whatever the link',
}
/** Each arrow helper of attachLeaderChannel: 'effect' (EFFECTS matches its call), or why its call is not one. */
const HELPERS: Record<string, string> = {
  noteHostClock: 'effect', dropped: 'effect', noteCaughtUp: 'effect', broken: 'effect', serial: 'effect', scheduleAck: 'effect', rowsApplied: 'effect',
  stillOpen: 'a read of open',
}

function scan() {
  const text = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  const s = new AfterAwaitScan(text)
  const at = text.indexOf(MARKER)
  if (at < 0) throw new Error(`marker not found: ${MARKER}`)
  // The body opens at the last `{` of the signature's line (its return type has braces of its own).
  const fn = s.body(s.code.lastIndexOf('{', text.indexOf('\n', at)))
  const bodies = s.bodiesOn(at, blockEnd(s.code, fn.open), SERIAL)
  return { s, fn, bodies, waits: s.waits(bodies, RULES) }
}

describe('the leader checks its link is open after every wait in a frame\'s work', () => {
  it('finds the waits it guards (a handler that lost its serial work fails here)', () => {
    const all = scan().waits
    // The hello's position read, the facts' turn and apply, a part's and an end's turn and apply.
    expect(all.some((w) => w.text.includes('await o.loadCursor('))).toBe(true)
    expect(all.filter((w) => w.text.includes('await nextTurn()')).length).toBeGreaterThanOrEqual(3)
    expect(all.some((w) => w.text.includes('await o.apply('))).toBe(true)
  })

  it('every wait in attachLeaderChannel is in a frame\'s serial work (a helper that waits is walked here too, or fails)', () => {
    const { s, fn, bodies } = scan()
    expect(s.waitsOutside(fn.first, fn.last, bodies)).toEqual([])
  })

  it('every continuation in attachLeaderChannel is the serial chain\'s own (a .then holds no await, so the walk never sees it)', () => {
    const { s, fn } = scan()
    const conts = s.code.split('\n').slice(fn.first - 1, fn.last).map((l) => l.trim()).filter((l) => /\.(?:then|catch|finally)\(/.test(l))
    expect(conts).toEqual([
      'let chain: Promise<void> = o.after ? o.after.catch(() => {}) : Promise.resolve()',
      'chain = chain.then(() => (open ? fn() : undefined)).catch((err: unknown) => {',
    ])
  })

  it('every state variable and helper of attachLeaderChannel is one this ratchet has classified', () => {
    const { s, fn } = scan()
    const top = s.code.split('\n').slice(fn.first, fn.last).filter((l) => /^  (?:let|const) \w+/.test(l))
    const lets = top.filter((l) => l.startsWith('  let ')).map((l) => /let (\w+)/.exec(l)![1]!)
    const helpers = top.filter((l) => /^  const \w+ = \([^)]*\)(?::[^=]+)? =>/.test(l)).map((l) => /const (\w+)/.exec(l)![1]!)
    expect(lets.sort(), 'a new state variable: an effect in EFFECTS, or its reason in STATE').toEqual(Object.keys(STATE).sort())
    expect(helpers.sort(), 'a new helper: an effect in EFFECTS, or its reason in HELPERS').toEqual(Object.keys(HELPERS).sort())
    const effect = (code: string) => RULES.effects.some((re) => re.test(code))
    for (const [name, why] of Object.entries(STATE)) expect(effect(`${name} = x`), `${name}: ${why}`).toBe(why === 'effect')
    for (const [name, why] of Object.entries(HELPERS)) expect(effect(`${name}(x)`), `${name}: ${why}`).toBe(why === 'effect')
  })

  it('no wait is followed by an apply, a move of the position or a send before an open check', () => {
    const bad = scan().waits.filter((w) => w.effect !== null).map((w) => `${FILE}:${w.line}  ${w.text}  ->  ${w.effect}`)
    expect(bad, 'after this wait the link may be closed: check `if (!open) return` before the effect named').toEqual([])
  })
})
