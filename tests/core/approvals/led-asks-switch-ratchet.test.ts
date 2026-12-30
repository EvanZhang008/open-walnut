/**
 * The led asks' switch (`companion_owns_asks`) decides new asks only.
 *
 * The class of bug this file keeps out (2026-12-20): a reader of the switch that answers "off" for
 * an ask the cloud companion already took. Every reader did: the companion's gateway and its door
 * refused the ask's own wait, consume and cancel, the Mac stopped relaying its id and stopped
 * listing it, the phone's read and answer got 503. With the switch turned off nobody could answer
 * an ask that was open, and its command waited until it ran out of time.
 *
 * The rule (src/core/approvals/led-asks.ts): the switch stops a NEW ask. An ask that exists is
 * served by the box that made it and relayed by the Mac until it ends, the switch on or off.
 *
 *   1. Every place in the source that reads the switch is in READERS, with how often it names each
 *      reader, what it decides there, and, where an ask that exists passes through it, the test
 *      that keeps such an ask served (`keptBy`). A new reader, or one more read in a file, is red
 *      until someone decides which of the two it is and says so here.
 *   2. Every asker op at the companion's gateway, with the switch off: an ask the box still holds
 *      is taken, a new ask and an id it does not hold are not. An op added to LED_ASK_OPS runs
 *      through the same rows.
 *
 * What the stores really do with the switch off (two real stores, the Mac's routes, relay and
 * drain): tests/core/approvals/led-asks-switch-off.test.ts.
 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { loadSources } from '../../helpers/source-files.js'
import { LED_ASK_OPS, ownsLedAskCall, planLedAsk, type LedAskCall, type LedAskDeps, type LedAskOp } from '../../../src/core/leader/led-asks-gateway.js'

const ROOT = path.resolve(__dirname, '../../..')

/**
 * The names by which the source reads the switch, or what follows from it on the other box.
 * SWITCHED_V2_KINDS is the drain's map from a kind to its experiment: a reader of the switch through
 * it names neither the switch nor its id. A reader that reaches the switch by a new name of its
 * own is not seen here: give that name a row in this list when you add it.
 */
const READ = ['takesLedAsks', 'ledAsksSwitchOn', 'LED_ASKS_EXPERIMENT', 'companion_owns_asks', 'keepsLedMirrors', 'macTakesLedAsksBack', 'SWITCHED_V2_KINDS'] as const
type Read = (typeof READ)[number]

interface Reader {
  /** How often the file's code (comments out) names each reader. */
  reads: Partial<Record<Read, number>>
  /** `new`: only whether a new ask is made, rung or offered. `kept`: an ask that exists passes through it. */
  decides: 'new' | 'kept'
  /** For `kept`: what in the same file keeps an ask already taken served with the switch off. */
  keptBy?: RegExp
  why: string
}

const READERS: Record<string, Reader> = {
  'src/core/approvals/led-asks.ts': {
    reads: { takesLedAsks: 1, ledAsksSwitchOn: 4, LED_ASKS_EXPERIMENT: 2, companion_owns_asks: 1 }, decides: 'kept', keptBy: /ledAsksHeld\(\)\)/,
    why: 'the switch itself; servesLedAsk and listsLedAsks are each "on, or the store still holds it"',
  },
  'src/core/approvals/led-mirrors.ts': {
    reads: { ledAsksSwitchOn: 3, keepsLedMirrors: 1 }, decides: 'kept', keptBy: /stillOpen\(m, now\)/,
    why: 'the Mac keeps mirrors while it is on or one is still open; one mirror by its id is read whatever it says (ledMirror, holdsLedMirror)',
  },
  'src/core/approvals/led-state.ts': {
    reads: { macTakesLedAsksBack: 1 }, decides: 'new',
    why: 'whether the Mac takes a new ask back; a state of an ask that exists is written for any Mac that names the kind (appendForMac)',
  },
  'src/core/approvals/supersedes.ts': {
    reads: { keepsLedMirrors: 1 }, decides: 'kept', keptBy: /keepsLedMirrors\(\)/,
    why: 'a copy of the asking call is noted on the Mac\'s own ask only while it hears of the companion\'s asks: on, or one still open',
  },
  'src/core/experimental.ts': { reads: { companion_owns_asks: 1 }, decides: 'new', why: 'the switch\'s own row in Settings' },
  'src/core/leader/backup-gateway.ts': {
    reads: { takesLedAsks: 1, macTakesLedAsksBack: 1 }, decides: 'new',
    why: 'the wiring of `takes` and `macTakesBack`, which only a new ask and "ask again" read; an ask that exists goes by `serves` (case 2 below)',
  },
  'src/core/offline-merge/apply-v2.ts': {
    reads: { companion_owns_asks: 1, keepsLedMirrors: 1, SWITCHED_V2_KINDS: 7 }, decides: 'kept', keptBy: /LED_ASKS_CLOSING/,
    why: 'the Mac names the kind while it is on, or while a mirror is still open, then with the "no new ask" name beside it',
  },
  'src/core/push/push-test.ts': { reads: { LED_ASKS_EXPERIMENT: 3 }, decides: 'new', why: 'the words of the push test: which switch to turn on' },
  'src/core/replication/kinds/open-asks.ts': {
    reads: { LED_ASKS_EXPERIMENT: 2 }, decides: 'new',
    why: 'whether the companion gets a copy of the Mac\'s own open asks; an answer he already gave there is in its journal and is taken whatever the switch says (mac-asks-away-handback.test.ts)',
  },
  'src/core/replication/kinds/push-targets.ts': {
    reads: { LED_ASKS_EXPERIMENT: 3 }, decides: 'new',
    why: 'the phone rows the companion rings with: an ask rings once, when it is made',
  },
  'src/replica/local-calls.ts': {
    reads: { ledAsksSwitchOn: 2 }, decides: 'kept', keptBy: /namesLedAsk\(call\) \|\|/,
    why: 'a host\'s wait, consume or cancel of an ask already taken leaves the kept-local check before the switch is read',
  },
  'src/web/routes/approvals-led.ts': {
    reads: { takesLedAsks: 3, ledAsksSwitchOn: 2 }, decides: 'kept', keptBy: /holdsLedMirror\(id\)[\s\S]*servesLedAsk\(id\)[\s\S]*listsLedAsks\(\)/,
    why: 'the owner rule: the Mac relays an id it holds a mirror of, the companion serves an id it holds and its list; takesLedAsks only words an id of the Mac\'s and gates a new ask',
  },
}

describe('every reader of the led asks\' switch is known, and none strands an ask already taken', () => {
  it('the readers in the source are exactly READERS, read as often as it says', async () => {
    const src = await loadSources(ROOT, ['src', 'web/src'])
    const found: Record<string, Partial<Record<Read, number>>> = {}
    for (const file of src.files) {
      const code = src.code(file)
      for (const name of READ) {
        const n = code.match(new RegExp(`\\b${name}\\b`, 'g'))?.length ?? 0
        if (n) (found[file] ??= {})[name] = n
      }
    }
    const listed = Object.fromEntries(Object.entries(READERS).map(([file, r]) => [file, r.reads]))
    // A new reader, or one more read: decide whether an ask that exists passes through it. If it
    // does, it must stay served with the switch off (src/core/approvals/led-asks.ts header); then list it.
    expect(found).toEqual(listed)
  })

  it('every reader says what it decides and why; one an existing ask passes through names what keeps that ask served', async () => {
    const src = await loadSources(ROOT, ['src'])
    for (const [file, r] of Object.entries(READERS)) {
      expect(r.why.length, file).toBeGreaterThan(20)
      if (r.decides === 'new') { expect(r.keptBy, file).toBeUndefined(); continue }
      expect(r.keptBy, `${file}: a reader an existing ask passes through names what keeps it served`).toBeInstanceOf(RegExp)
      expect(src.code(file), `${file}: ${r.keptBy}`).toMatch(r.keptBy!)
    }
  })

  it('the Mac\'s return reads no switch on the companion: its drain answer, its two doors and the states it writes go by what it holds', async () => {
    // The companion reads its own copy of the Mac's settings, which is behind for a Mac that turned
    // the switch off and went away at once. That copy must not decide what the Mac hears when it
    // is back: a reader added to one of these files would let a stale "on" or "off" hide an ask.
    const src = await loadSources(ROOT, ['src'])
    for (const file of ['src/core/companion-journal.ts', 'src/web/routes/bridge-journal.ts', 'src/web/routes/bridge-approvals.ts', 'src/core/approvals/store.ts']) {
      expect(src.files, file).toContain(file)
      expect(READERS[file], `${file} reads the led asks' switch`).toBeUndefined()
    }
    // The states' writer reads only whether the Mac takes a new ask back, never the switch itself.
    expect(READERS['src/core/approvals/led-state.ts']!.reads).toEqual({ macTakesLedAsksBack: 1 })
  })

  it('whether the Mac takes a new ask back is read in one place, with the "no new ask" name beside the kind', async () => {
    const src = await loadSources(ROOT, ['src'])
    // A reader of the drained kind alone would take a new ask for a Mac whose switch is off and that only hears open asks end.
    expect(src.filesWith(/macDrains\(\s*(LED_ASK_JOURNAL_KIND|['"]approval-state['"])/)).toEqual(['src/core/approvals/led-state.ts'])
    expect(src.code('src/core/approvals/led-state.ts')).toMatch(/macDrains\(LED_ASK_JOURNAL_KIND\) && !macDrains\(LED_ASKS_CLOSING\)/)
  })

  it('the gateway reads `takes` only for a new ask and "ask again": never on the way of an id this box made', async () => {
    const src = await loadSources(ROOT, ['src'])
    const code = src.code('src/core/leader/led-asks-gateway.ts')
    // One read into a local, in planLedAsk, and one in answersWaitsOnMacAsks (a wait on an ask of the Mac's).
    expect(code.match(/deps\.takes\(\)/g)).toHaveLength(2)
    expect(code).toMatch(/const takes = await deps\.takes\(\)/)
    // An id of this box's own is judged by `serves`, in both places that answer one.
    expect(code.match(/deps\.serves\(/g)).toHaveLength(2)
  })
})

describe('the gateway with the switch off, op by op', () => {
  const HELD = 'apr-C1Ab3_xYz09-QwErTy'
  const NOT_HELD = 'apr-C1Zz3_xYz09-QwErTy'
  const MAC_ID = 'apr-Ab3_xYz09-Qw'
  const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
  const held: string[] = []
  const deps: LedAskDeps = {
    takes: async () => false,
    serves: async (id) => id === HELD,
    macTakesBack: async () => true,
    linkHas: () => true,
    hold: (_proof, sid) => { held.push(sid); return 'f'.repeat(48) },
  }
  const call = (name: LedAskOp, id: string | undefined, leads = true): LedAskCall => ({
    host: 'build-box', name, args: { ...(id ? { id } : {}), token: 't', what: 'Push the release' }, payload: { callerProof: { v: 1, verified: true, pid: 4242 } },
    callerSid: SID, namedTaskId: 't-marina-01', ...(leads ? { leadEpoch: 2 } : { frameEpoch: 2 }),
    sessions: async () => [{ id: SID, host: 'build-box', task_id: 't-marina-01', process_status: 'running' }],
    aliasOf: (h) => h, live: (s) => s === 'running',
  })

  it.each([...LED_ASK_OPS])('%s', async (op) => {
    if (op === 'approval_request') {
      // A new ask: never taken, whatever this box still holds.
      for (const id of [undefined, HELD]) expect(await planLedAsk(deps, call(op, id))).toEqual({ take: false, why: 'off' })
      expect(await ownsLedAskCall(deps, op, { id: HELD })).toBe(false)
      return
    }
    // An ask this box still holds: taken, whether it leads the host or the Mac took it back.
    for (const leads of [true, false]) {
      expect(await planLedAsk(deps, call(op, HELD, leads)), `${op} leads=${leads}`).toMatchObject({ take: true })
      expect(await ownsLedAskCall(deps, op, { id: HELD })).toBe(true)
    }
    // An id of its shape that its store does not hold, and an id of the Mac's: as before led asks, and never "ask again".
    for (const id of [NOT_HELD, MAC_ID]) {
      expect(await planLedAsk(deps, call(op, id)), `${op} ${id}`).toEqual({ take: false, why: 'off' })
      expect(await ownsLedAskCall(deps, op, { id })).toBe(false)
    }
  })

  it('the list is every asker op the gateway knows: a new one runs through the rows above', () => {
    expect([...LED_ASK_OPS].sort()).toEqual(['approval_cancel', 'approval_consume', 'approval_request', 'approval_wait'])
  })
})
