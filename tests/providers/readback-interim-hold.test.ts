/**
 * The readback check's hold of an update nobody asked for (src/lib/readback-interim.ts, the Stop branch of
 * src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-14: a lead whose turns notices and its tasks' notes started wrote the user one reply per note
 * ("waiting for a subagent to verify ...", "the cause is still being read", "corrected: what I wrote before
 * is withdrawn"), fourteen in 45 minutes; he could not tell which was the latest, and asked for no update
 * before the cause is found. The class: in a turn the person did not start, a reply that says the looking
 * still goes on, or corrects what was told before, is asked once to end quietly or to tell only what is
 * finished. Every example below is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session, settles } from './readback-session.js'
import { QUIET_NOTE, HELD_NOTE } from '../../src/providers/readback-guard-hook.js'
import { QUIET_TURN_LINE } from '../../src/lib/readback-interim.js'
import { NO_ACTION_TAG } from '../../src/lib/turn-end-marker.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const NOTE = '<walnut-message kind="peer-note" from="Garden task">the helper is back with the hose check</walnut-message>'
const NOTICE = '<walnut-message kind="notification">a task you follow changed its status</walnut-message>'

/** The looking still goes on. */
const LOOKING: string[] = [
  'I am waiting for a read-only helper to verify the hose length.',
  'Why the pump stops is still being read.',
  'The root cause is still unknown; the garden task has it.',
  'Still checking why the pump stops, more soon.',
  'The garden task is investigating the pump and will report.',
  'The hose is laid. The re-check of the tap is still running.',
  'Handed to the garden task, which is looking into the pump.',
]
/** A correction of what was told before. */
const CORRECTS: string[] = [
  'Correction: the hose reaches the tap after all.',
  'I was wrong about the bed: it is the north one.',
  'My earlier reply was wrong: the hose reaches the tap.',
  'I take that back, the tap is fine.',
]
/** Finished, or no look at all: a build, a queue, a bare "not known", a question, another's quoted words, a card's status line. */
const FINISHED: string[] = [
  'The tests still run and the land waits in the queue.',
  'The pump was replaced. Why the old one stopped is not known.',
  'The hose is laid and the tap is on. Nothing is left to check.',
  'The garden task wrote: "still checking the pump".',
  'The pump was replaced.\n<walnut-card thread="th-aaaaaaaaaaaa" state="working" latest="still checking the pump"/>',
  'The deploy is in progress and the build is still running.',
  QUIET_TURN_LINE,
]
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
]
const ZH_CORRECTS: string[] = [
  // Correction: the hose reaches the tap.
  '\u66f4\u6b63\uff1a\u6c34\u7ba1\u591f\u5f97\u5230\u6c34\u9f99\u5934\u3002',
  // What I wrote before, that the hose does not reach, is withdrawn.
  '\u4e4b\u524d\u5199\u7684\u300c\u6c34\u7ba1\u591f\u4e0d\u5230\u300d\u64a4\u56de\u3002',
  // The figure I reported earlier was too low.
  '\u6211\u4e4b\u524d\u62a5\u7684\u6570\u62a5\u4f4e\u4e86\u3002',
]
const ZH_FINISHED: string[] = [
  // The tests are still in the queue, the type check is running.
  '\u6d4b\u8bd5\u8fd8\u5728\u6392\u961f\uff0c\u7c7b\u578b\u68c0\u67e5\u5728\u8dd1\u3002',
  // The pump was replaced. Why the old one stopped is not known.
  '\u6c34\u6cf5\u6362\u597d\u4e86\u3002\u65e7\u7684\u4e3a\u4ec0\u4e48\u505c\u8f6c\u4e0d\u77e5\u9053\u3002',
  // The hose is laid and the tap is on.
  '\u6c34\u7ba1\u94fa\u597d\u4e86\uff0c\u6c34\u9f99\u5934\u5f00\u7740\u3002',
]

const held = (r: { reason?: string } | null) => r?.reason ?? ''

describe('readback check: an update nobody asked for, before the looking is done (class guard)', () => {
  it('the line it asks for is the one that ends a turn quietly', () => {
    expect(QUIET_TURN_LINE).toBe(NO_ACTION_TAG)
    expect(HELD_NOTE.startsWith(QUIET_NOTE.slice(0, -2))).toBe(true)
  })

  it('a reply that says the looking still goes on is held once, in a turn a notice started', () => {
    for (const text of [...LOOKING, ...ZH_LOOKING]) {
      const s = session()
      s.ask(NOTE)
      const r = held(s.stop(text))
      expect(r, text).toMatch(/nobody asked for this reply .* tells its reader the looking still goes on \("[^"]+"\)/)
      expect(r.startsWith(QUIET_NOTE), text).toBe(true)
      expect(r, text).toContain(`end the turn with only the line ${QUIET_TURN_LINE}`)
      expect(r, text).toMatch(/Asked once\.$/)
      expect(s.state(), text).toMatch(/^c\ti$/m)
      // Asked once: the same words again go, and so does the quiet line, with no ask to write it whole.
      expect(s.stop(text, { active: true }), text).toBeNull()
    }
  })

  it('a reply that corrects what was told before is held once, and asked for the state now', () => {
    for (const text of [...CORRECTS, ...ZH_CORRECTS]) {
      const s = session()
      s.ask(NOTICE)
      const r = held(s.stop(text))
      expect(r, text).toMatch(/nobody asked for this reply .* corrects what was told before \("[^"]+"\)/)
      expect(r, text).toContain('write the reply again as the state now, whole and latest first')
      expect(s.stop(QUIET_TURN_LINE, { active: true }), text).toBeNull()
    }
  })

  it('a finished report, a build that still runs, a bare "not known", a question, quoted words and a card line are not held', () => {
    for (const text of [...FINISHED, ...ZH_FINISHED]) {
      const s = session()
      s.ask(NOTE)
      expect(s.stop(text), text).toBeNull()
    }
  })

  it('the answer to his own message is never held: he asked', () => {
    for (const text of [...LOOKING, ...CORRECTS, ...ZH_LOOKING, ...ZH_CORRECTS]) {
      const s = session()
      s.ask('Where does the hose check stand?')
      expect(s.stop(text), text).toBeNull()
      // A notice later in his turn does not make it a turn nobody asked for.
      const t = session()
      t.ask('Where does the hose check stand?')
      t.ask(NOTICE)
      expect(t.stop(text), text).toBeNull()
    }
  })

  it('a session whose prompts are not noted is left alone', () => {
    const s = session()
    expect(s.stop(LOOKING[0]!)).toBeNull()
  })

  it('the quiet line, or less, answers the hold: no ask to write the held reply whole', () => {
    const long = `${LOOKING[0]} ${'The helper reads the tap, the hose and the bed in turn. '.repeat(6)}`
    const s = session()
    s.ask(NOTE)
    expect(held(s.stop(long))).toMatch(/the looking still goes on/)
    expect(s.state()).not.toMatch(/^l\t/m)
    expect(s.stop(QUIET_TURN_LINE, { active: true })).toBeNull()
    // The same with one finished line.
    const t = session()
    t.ask(NOTE)
    expect(held(t.stop(long))).toMatch(/the looking still goes on/)
    expect(t.stop('The hose is laid.', { active: true })).toBeNull()
  })

  it('it is asked once a turn, also after another hook held the turn end, and again in the next turn', () => {
    const s = session()
    s.ask(NOTE)
    expect(held(s.stop(LOOKING[1]!))).toMatch(/the looking still goes on/)
    expect(s.stop('The hose is laid.', { active: true })).toBeNull()
    // Another Stop hook held that turn end: the turn goes on, and what was asked stays asked.
    expect(s.stop(LOOKING[1]!, { active: true })).toBeNull()
    // The next note starts a new turn.
    s.ask(NOTE)
    expect(held(s.stop(LOOKING[1]!))).toMatch(/the looking still goes on/)
  })

  it('a turn that held a cause is not asked this too: its rewrite says the cause is not known and who looks', () => {
    const s = session()
    s.ask(NOTE)
    expect(held(s.stop('The root cause is the blown fuse.'))).toMatch(/gives a cause/)
    settles(s, 'I did not check that. Why the pump stops is not known yet; the garden task is looking into it.')
    expect(s.state()).not.toMatch(/^c\ti$/m)
  })

  it('a reply another check holds first is held for that, with the note that asks for it whole', () => {
    const s = session()
    s.ask(NOTE)
    const r = held(s.stop('Correction: the hose is 40% longer, I am still checking the tap.'))
    expect(r.startsWith(HELD_NOTE)).toBe(true)
    expect(r).toMatch(/gives a number/)
    // The next reply is all its reader gets: it is not asked to be less.
    expect(s.stop('I am still checking the tap and the hose.', { active: true })).toBeNull()
  })

  it('holds the same in every shell on this machine, and with a CLI that escapes every character', () => {
    for (const shell of SHELLS) {
      const s = session(shell)
      s.ask(NOTE)
      expect(held(s.stop(ZH_LOOKING[0]!)), shell).toMatch(/the looking still goes on/)
      const t = session(shell)
      t.ask(NOTE)
      expect(held(t.stop(ZH_CORRECTS[0]!, { ascii: true })), shell).toMatch(/corrects what was told before/)
    }
  })
})
