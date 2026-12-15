/**
 * The readback check's hold of a run of updates before the looking is done (src/lib/readback-interim.ts, the Stop
 * branch of src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-14: a lead whose turns notices and its tasks' notes started wrote the user one reply per note
 * ("waiting for a subagent to verify ...", "the cause is still being read", "corrected: what I wrote before
 * is withdrawn"), fourteen in 45 minutes; he could not tell which was the latest, and asked for no update
 * before the cause is found. The class: in turns the person did not start, the first reply that says the
 * looking still goes on, or corrects what was told before, goes out; each one after it in a row is held until
 * it tells only what is finished, or the turn ends on the quiet line.
 *
 * Class guard: every entry of the word lists has a sentence here that it holds (a new entry with none fails),
 * and the sentences a review found held wrongly (a build that still runs, a decision put to the reader, a fix
 * of a thing, substrings of other words) pass. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session, settles } from './readback-session.js'
import { QUIET_NOTE, HELD_NOTE } from '../../src/providers/readback-guard-hook.js'
import { QUIET_TURN_LINE, INTERIM_HOLD_MAX, STILL_LOOKING, WAITS_ON, LOOK_AFTER, CORRECTS, SAID_EARLIER, CALLED_WRONG } from '../../src/lib/readback-interim.js'
import { NO_ACTION_TAG } from '../../src/lib/turn-end-marker.js'
import { readbackHoldKind } from '../../src/lib/hidden-from-chat.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const NOTE = '<walnut-message kind="peer-note" from="Garden task">the helper is back with the hose check</walnut-message>'
const NOTICE = '<walnut-message kind="notification">a task you follow changed its status</walnut-message>'
/** An update that goes out first, so the next one is one more in a row. */
const FIRST = 'Still checking why the pump stops.'
const LOOKING_HOLD = /one more update before the looking is done \("[^"]+"\), after \d+ in a row in turns the person did not start/
const CORRECTS_HOLD = /one more correction of what was told before \("[^"]+"\), after \d+ in a row in turns the person did not start/

/** The looking still goes on. */
const LOOKING: string[] = [
  'I am waiting for a read-only helper to verify the hose length.',
  'Why the pump stops is still being read.',
  'The root cause is still unknown; the garden task has it.',
  'Still checking why the pump stops, more soon.',
  'The garden task is investigating the pump and will report.',
  'I\'m looking into the pump.',
  'We\u2019re investigating the tap.',
  'Still digging through the pump log.',
  'The helper hasn\'t finished verifying the hose yet.',
  'Handed to the garden task, which is looking into the pump.',
  'Still checking.',
]
/** A correction of what was told before. */
const CORRECTIONS: string[] = [
  'Correction: the hose reaches the tap after all.',
  'The bed is dug.\n- Corrected: the hose reaches the tap.',
  'I was wrong about the bed: it is the north one.',
  'I was mistaken about the bed.',
  'I misread the pump log.',
  'I take that back, the tap is fine.',
  'I retract what I wrote about the tap.',
  'What I said was wrong: the tap is fine.',
  'My earlier reply was wrong: the hose reaches the tap.',
  'My earlier statement is withdrawn.',
  'The earlier report is retracted.',
]
/**
 * Not held: a build, a test, a queue or a deploy that still runs, a finished report with what is not verified, a
 * decision put to the reader, a fix of a thing, a question, another's quoted words, a card's status line.
 */
const PASSES: string[] = [
  'The tests still run and the land waits in the queue.',
  'The fix landed. Verification on prod is still running.',
  'Waiting for CI to finish checking the build.',
  'Done: landed and live on prod. Not done: the Mac app path is still unverified.',
  'Verified the fix, waiting for your decision on the rollback.',
  'I am waiting for you to verify the hose length.',
  'The timezone correction is live on prod.',
  'Correcting the test fixture now; the tests still run.',
  'Is a correction needed for the bed?',
  'The last reading was off by two degrees, so I recalibrated the sensor.',
  'The pump was replaced. Why the old one stopped is not known.',
  'The hose is laid and the tap is on. Nothing is left to check.',
  'The garden task wrote: "still checking the pump".',
  'The deploy is in progress and the build is still running.',
  // A thread card's line is the status, the place for "still working".
  'The pump was replaced.\n<walnut-card thread="th-aaaaaaaaaaaa" state="working" latest="still checking the pump"/>',
]
/** The same, in Chinese (each a made-up sentence, its meaning above it). */
const ZH_LOOKING: string[] = [
  // I am waiting for a read-only helper to check the hose length.
  '\u6211\u5728\u7b49\u4e00\u4e2a\u53ea\u8bfb\u5b50\u4ee3\u7406\u6838\u5bf9\u6c34\u7ba1\u7684\u957f\u5ea6\u3002',
  // Why the pump stops is still being read.
  '\u6c34\u6cf5\u505c\u8f6c\u7684\u539f\u56e0\u8fd8\u5728\u8bfb\u3002',
  // The independent re-check is running; more when it is back.
  '\u72ec\u7acb\u590d\u6838\u5728\u8dd1\uff0c\u7ed3\u679c\u56de\u6765\u518d\u8bf4\u3002',
  // The cause is not known yet, handed to the garden task to read.
  '\u539f\u56e0\u8fd8\u4e0d\u77e5\u9053\uff0c\u5df2\u4ea4\u7ed9\u82b1\u56ed\u4efb\u52a1\u53bb\u8bfb\u3002',
  // What to do with this bed is still being checked.
  '\u8fd9\u5757\u82d7\u5e8a\u600e\u4e48\u5904\u7406\u8fd8\u5728\u6838\u5bf9\u3002',
  // Now waiting for these two answers and the helper's check.
  '\u73b0\u5728\u7b49\u8fd9\u4e24\u4e2a\u7b54\u590d\u548c\u53ea\u8bfb\u5b50\u4ee3\u7406\u7684\u6838\u5bf9\u7ed3\u679c\u3002',
  // The cause: being looked into.
  '\u539f\u56e0\u6392\u67e5\u4e2d\u3002',
  // Not done looking; I report when the helper finished its check.
  '\u8fd8\u6ca1\u67e5\u5b8c\uff0c\u7b49\u5b50\u4ee3\u7406\u6838\u5bf9\u5b8c\u518d\u62a5\u3002',
  // Waiting for the garden task to check the pump.
  '\u7b49\u5f85\u82b1\u56ed\u4efb\u52a1\u6838\u5bf9\u6c34\u6cf5\u3002',
  // Sent a helper to look at the pump.
  '\u6d3e\u4e86\u4e00\u4e2a\u5b50\u4ee3\u7406\u53bb\u67e5\u6c34\u6cf5\u3002',
  // A helper was sent to look into the tap.
  '\u5df2\u6d3e\u5b50\u4ee3\u7406\u6392\u67e5\u6c34\u9f99\u5934\u3002',
  // The garden task was asked to re-check the hose.
  '\u5df2\u8ba9\u82b1\u56ed\u4efb\u52a1\u590d\u6838\u6c34\u7ba1\u3002',
  // Given to the garden task to investigate.
  '\u6d3e\u7ed9\u82b1\u56ed\u4efb\u52a1\u8c03\u67e5\u4e86\u3002',
  // Waiting for the garden task to confirm the pump model.
  '\u5728\u7b49\u82b1\u56ed\u4efb\u52a1\u6838\u5b9e\u6c34\u6cf5\u7684\u578b\u53f7\u3002',
  // Waiting for a helper to verify the tap size.
  '\u7b49\u5f85\u5b50\u4ee3\u7406\u67e5\u8bc1\u6c34\u9f99\u5934\u7684\u53e3\u5f84\u3002',
  // Handed to the garden task to check the bed.
  '\u4ea4\u7ed9\u82b1\u56ed\u4efb\u52a1\u6838\u67e5\u82d7\u5e8a\u4e86\u3002',
  // A helper was asked to read the pump log again.
  '\u5df2\u8ba9\u5b50\u4ee3\u7406\u91cd\u8bfb\u6c34\u6cf5\u7684\u65e5\u5fd7\u3002',
]
/** Corrections, in Chinese. */
const ZH_CORRECTS: string[] = [
  // Correction: the hose reaches the tap.
  '\u66f4\u6b63\uff1a\u6c34\u7ba1\u591f\u5f97\u5230\u6c34\u9f99\u5934\u3002',
  // Let me correct that: the hose reaches the tap.
  '\u7ea0\u6b63\u4e00\u4e0b\uff1a\u6c34\u7ba1\u591f\u5f97\u5230\u6c34\u9f99\u5934\u3002',
  // I got it wrong, it is the north bed.
  '\u6211\u641e\u9519\u4e86\uff0c\u662f\u5317\u8fb9\u90a3\u5757\u82d7\u5e8a\u3002',
  // The earlier conclusion is wrong, the hose reaches.
  '\u4e4b\u524d\u7684\u7ed3\u8bba\u4e0d\u5bf9\uff0c\u6c34\u7ba1\u591f\u5f97\u5230\u3002',
  // What I wrote before, that the hose does not reach, is withdrawn.
  '\u4e4b\u524d\u5199\u7684\u300c\u6c34\u7ba1\u591f\u4e0d\u5230\u300d\u64a4\u56de\u3002',
  // The figure I reported earlier was too low.
  '\u6211\u4e4b\u524d\u62a5\u7684\u6570\u62a5\u4f4e\u4e86\u3002',
  // That sentence is corrected.
  '\u8fd9\u53e5\u8bdd\u5df2\u66f4\u6b63\u3002',
  // Amended: it is the north hose.
  '\u8ba2\u6b63\uff1a\u6c34\u7ba1\u662f\u5317\u8fb9\u90a3\u6839\u3002',
  // I said it wrong just now, it is the north bed.
  '\u521a\u624d\u8bf4\u9519\u4e86\uff0c\u662f\u5317\u8fb9\u90a3\u5757\u3002',
  // Written wrong above, it is the tap.
  '\u4e0a\u9762\u5199\u9519\u4e86\uff0c\u662f\u6c34\u9f99\u5934\u3002',
  // The hose length was reported too high.
  '\u6c34\u7ba1\u7684\u957f\u5ea6\u62a5\u9ad8\u4e86\u3002',
  // I change what I said: the pump is not broken.
  '\u6211\u8981\u6539\u53e3\uff1a\u6c34\u6cf5\u6ca1\u574f\u3002',
  // The hose length I gave just now is wrong.
  '\u6211\u521a\u624d\u8bf4\u7684\u6c34\u7ba1\u957f\u5ea6\u6709\u8bef\u3002',
  // The last one is void, this one counts.
  '\u4e0a\u4e00\u6761\u4f5c\u5e9f\uff0c\u4ee5\u8fd9\u6761\u4e3a\u51c6\u3002',
  // The length I said before is wrong.
  '\u4e4b\u524d\u8bf4\u7684\u957f\u5ea6\u9519\u4e86\u3002',
  // The earlier claim does not hold.
  '\u4e4b\u524d\u7684\u8bf4\u6cd5\u4e0d\u6210\u7acb\u3002',
]
/** Not held, in Chinese: the substring traps of the review among them. */
const ZH_PASSES: string[] = [
  // The tests are still in the queue, the type check is running.
  '\u6d4b\u8bd5\u8fd8\u5728\u6392\u961f\uff0c\u7c7b\u578b\u68c0\u67e5\u5728\u8dd1\u3002',
  // The pump was replaced. Why the old one stopped is not known.
  '\u6c34\u6cf5\u6362\u597d\u4e86\u3002\u65e7\u7684\u4e3a\u4ec0\u4e48\u505c\u8f6c\u4e0d\u77e5\u9053\u3002',
  // As it looks now the tests still run. (xian zai kan lai)
  '\u73b0\u5728\u770b\u6765\u6d4b\u8bd5\u8fd8\u5728\u8dd1\u3002',
  // The fix is on main too, the re-check passed. (ye zai zhu xian)
  '\u4fee\u590d\u4e5f\u5728\u4e3b\u7ebf\u4e0a\u4e86\uff0c\u590d\u6838\u5df2\u901a\u8fc7\u3002',
  // Now the cause is found, still waiting for the deploy. (xian zai zhao dao)
  '\u73b0\u5728\u627e\u5230\u4e86\u539f\u56e0\uff0c\u8fd8\u5728\u7b49\u90e8\u7f72\u3002',
  // This is verified; whether to roll back is yours to decide.
  '\u8fd9\u4e2a\u5df2\u6838\u5b9e\uff0c\u8981\u4e0d\u8981\u56de\u6eda\u4ea4\u7ed9\u4f60\u51b3\u5b9a\u3002',
  // I am waiting for you to check the hose length.
  '\u6211\u5728\u7b49\u4f60\u6838\u5bf9\u6c34\u7ba1\u7684\u957f\u5ea6\u3002',
  // The config we said to change is changed, the tests pass.
  '\u4e4b\u524d\u8bf4\u8981\u6539\u7684\u914d\u7f6e\u5df2\u7ecf\u6539\u597d\uff0c\u6d4b\u8bd5\u901a\u8fc7\u3002',
  // The test that errored before passes now, the wrong assertion is fixed.
  '\u4e4b\u524d\u62a5\u9519\u7684\u6d4b\u8bd5\u73b0\u5728\u901a\u8fc7\u4e86\uff0c\u4e0d\u5bf9\u7684\u65ad\u8a00\u5df2\u7ecf\u6539\u6389\u3002',
  // While looking we found the fuse is fine; the pump is replaced.
  '\u6392\u67e5\u4e2d\u53d1\u73b0\u4fdd\u9669\u4e1d\u662f\u597d\u7684\uff0c\u6c34\u6cf5\u5df2\u6362\u3002',
]

const held = (r: { reason?: string } | null) => r?.reason ?? ''
/** A session in which one update already went out, at the start of the next turn a note started. */
function afterOne(shell?: string) {
  const s = session(shell)
  s.ask(NOTE)
  expect(s.stop(FIRST)).toBeNull()
  s.ask(NOTE)
  return s
}
/** The alternatives of a list, as it joins them. */
function entries(list: string): RegExp[] {
  const body = list.slice(1, -1)
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') i++
    else if (c === '[') { while (body[i] !== ']') i++ }
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === '|' && depth === 0) { out.push(body.slice(from, i)); from = i + 1 }
  }
  out.push(body.slice(from))
  return out.map((e) => new RegExp(e, 'u'))
}

describe('readback check: a run of updates before the looking is done (class guard)', () => {
  it('the line it asks for is the one that ends a turn quietly, and its note is the held note\'s opening', () => {
    expect(QUIET_TURN_LINE).toBe(NO_ACTION_TAG)
    expect(HELD_NOTE.startsWith(QUIET_NOTE.slice(0, -2))).toBe(true)
    expect(INTERIM_HOLD_MAX).toBe(2)
  })

  it('the first update goes out; each one after it in a row is held, twice a turn at most', () => {
    const s = session()
    s.ask(NOTE)
    expect(s.stop(LOOKING[0]!)).toBeNull()
    expect(s.state()).toMatch(/^n\t1$/m)
    s.ask(NOTE)
    const r = held(s.stop(LOOKING[1]!))
    expect(r).toMatch(LOOKING_HOLD)
    expect(r).toMatch(/after 1 in a row.*Held 1 of 2\.$/)
    expect(r.startsWith(QUIET_NOTE)).toBe(true)
    // What is finished or needs its reader comes first; the quiet line only when all it says is that work goes on.
    expect(r.indexOf('write only that, whole')).toBeGreaterThan(0)
    expect(r.indexOf('write only that, whole')).toBeLessThan(r.indexOf(`end the turn with only the line ${QUIET_TURN_LINE}`))
    expect(s.state()).toMatch(/^i\t1$/m)
    expect(s.state()).not.toMatch(/^l\t/m)
    expect(held(s.stop(LOOKING[1]!, { active: true }))).toMatch(/Held 2 of 2\.$/)
    // Said a third time it goes, and counts.
    expect(s.stop(LOOKING[1]!, { active: true })).toBeNull()
    s.ask(NOTICE)
    expect(held(s.stop(ZH_LOOKING[0]!))).toMatch(/after 2 in a row.*Held 1 of 2\.$/)
  })

  it('every sentence that says the looking still goes on is held as one more', () => {
    for (const text of [...LOOKING, ...ZH_LOOKING]) {
      const r = held(afterOne().stop(text))
      expect(r, text).toMatch(LOOKING_HOLD)
      expect(readbackHoldKind(`Stop hook feedback:\n${r}`), text).toBe('one more update before the looking is done')
    }
  })

  it('every correction of what was told before is held as one more, and asked for the state now, with no quiet end', () => {
    for (const text of [...CORRECTIONS, ...ZH_CORRECTS]) {
      const r = held(afterOne().stop(text))
      expect(r, text).toMatch(CORRECTS_HOLD)
      expect(r, text).toContain('Write it once as the state now, whole and latest first')
      expect(r, text).not.toContain(QUIET_TURN_LINE)
      expect(readbackHoldKind(`Stop hook feedback:\n${r}`), text).toBe('one more correction of what was told before')
    }
  })

  it('every entry of the word lists holds a sentence here (a new entry needs one)', () => {
    const looking = [...LOOKING, ...ZH_LOOKING].map((x) => x.toLowerCase())
    const corrections = [...CORRECTIONS, ...ZH_CORRECTS].map((x) => x.toLowerCase().replace(/\u300c[^\u300d]*\u300d/gu, ' '))
    const lists: Array<[string, string, string[]]> = [
      ['STILL_LOOKING', STILL_LOOKING, looking], ['WAITS_ON', WAITS_ON, looking], ['LOOK_AFTER', LOOK_AFTER, looking],
      ['CORRECTS', CORRECTS, corrections], ['SAID_EARLIER', SAID_EARLIER, corrections], ['CALLED_WRONG', CALLED_WRONG, corrections],
    ]
    for (const [name, list, examples] of lists) {
      const all = entries(list)
      expect(all.length, name).toBeGreaterThan(2)
      const bare = all.filter((re) => !examples.some((x) => re.test(x))).map((re) => `${name}: ${re.source}`)
      expect(bare).toEqual([])
    }
  })

  it('a build that still runs, a finished report, a decision put to its reader, a fix of a thing and a card line are not held', () => {
    for (const text of [...PASSES, ...ZH_PASSES, QUIET_TURN_LINE]) expect(afterOne().stop(text), text).toBeNull()
  })

  it('a reply that tells something else ends the row; the quiet line does not', () => {
    const s = afterOne()
    expect(held(s.stop(LOOKING[0]!))).toMatch(LOOKING_HOLD)
    // The held turn ends quietly: the row stands.
    expect(s.stop(QUIET_TURN_LINE, { active: true })).toBeNull()
    s.ask(NOTE)
    expect(held(s.stop(LOOKING[0]!))).toMatch(/after 1 in a row/)
    // It tells what is finished instead: the row is over, and the next update is the first of a new one.
    expect(s.stop('The hose is laid.', { active: true })).toBeNull()
    expect(s.state()).not.toMatch(/^n\t/m)
    s.ask(NOTE)
    expect(s.stop(LOOKING[0]!)).toBeNull()
    s.ask(NOTE)
    expect(held(s.stop(LOOKING[0]!))).toMatch(/after 1 in a row/)
  })

  it('the person\'s message ends the row, and the answer to it is never held: he asked', () => {
    for (const text of [LOOKING[0]!, CORRECTIONS[0]!, ZH_LOOKING[0]!, ZH_CORRECTS[0]!]) {
      const s = afterOne()
      s.ask('Where does the hose check stand?')
      expect(s.stop(text), text).toBeNull()
      // A notice later in his turn does not make it a turn he did not start.
      s.ask(NOTICE)
      expect(s.stop(text, { active: true }), text).toBeNull()
      // After his message the next update is the first of a new row.
      const t = afterOne()
      t.ask('Where does the hose check stand?')
      expect(t.stop('It is laid.')).toBeNull()
      t.ask(NOTE)
      expect(t.stop(text), text).toBeNull()
    }
  })

  it('a session whose prompts are not noted is left alone', () => {
    const s = session()
    expect(s.stop(LOOKING[0]!)).toBeNull()
    expect(s.stop(LOOKING[1]!)).toBeNull()
  })

  it('a turn whose own update went out before another hook held its end is not held for it', () => {
    const s = session()
    s.ask(NOTE)
    expect(s.stop(LOOKING[0]!)).toBeNull()
    // Another Stop hook held that turn end, and the reply is written again: still the first of the row, counted once.
    expect(s.stop(LOOKING[0]!, { active: true })).toBeNull()
    expect(s.state()).toMatch(/^n\t1$/m)
    s.ask(NOTE)
    expect(held(s.stop(LOOKING[0]!))).toMatch(/after 1 in a row/)
    // The same after a hold of this check: the turn goes on with what it was held.
    expect(s.stop(QUIET_TURN_LINE, { active: true })).toBeNull()
    expect(held(s.stop(LOOKING[0]!, { active: true }))).toMatch(/Held 2 of 2/)
  })

  it('a turn that held a cause is not asked this too: its rewrite says the cause is not known and who looks', () => {
    const s = afterOne()
    expect(held(s.stop('The root cause is the blown fuse.'))).toMatch(/gives a cause/)
    settles(s, 'I did not check that. Why the pump stops is not known yet; the garden task is looking into it.')
    expect(s.state()).not.toMatch(/^i\t/m)
  })

  it('a reply another check holds first is held for that, with the note that asks for it whole', () => {
    const s = afterOne()
    const r = held(s.stop('Correction: the hose is 40% longer, I am still checking the tap.'))
    expect(r.startsWith(HELD_NOTE)).toBe(true)
    expect(r).toMatch(/gives a number/)
    // The next reply is all its reader gets: it is not asked to be less.
    expect(s.stop('I am still checking the tap and the hose.', { active: true })).toBeNull()
  })

  it('holds the same in every shell on this machine, and with a CLI that escapes every character', () => {
    for (const shell of SHELLS) {
      expect(held(afterOne(shell).stop(ZH_LOOKING[0]!)), shell).toMatch(LOOKING_HOLD)
      expect(held(afterOne(shell).stop(ZH_CORRECTS[0]!, { ascii: true })), shell).toMatch(CORRECTS_HOLD)
    }
  })
})
