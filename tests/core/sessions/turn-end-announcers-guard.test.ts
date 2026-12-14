/**
 * Every announcer of a turn's end says where its words come from (src/core/sessions/turn-end-announcers.ts).
 * Read from the source: each `session:turn-settled` emit (and the `source` it names), each event the
 * hook derivation turns into onTurnComplete (session-hooks/derive/session.ts), and each caller of
 * turnEndedWith and of armStatusQuestion. A new one fails here until it is named, and each named one
 * is walked through the derivation and the card reader: words present where it holds them, read once.
 * 2026-12-03: a follow-up turn's end reached the hooks as a settle that carried no words.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { EventNames } from '../../../src/core/event-bus.js'
import { deriveSessionHookPoints } from '../../../src/core/session-hooks/derive/session.js'
import { turnEndWords } from '../../../src/core/org/reply-card.js'
import { settleAnnouncer, TURN_END_ANNOUNCERS } from '../../../src/core/sessions/turn-end-announcers.js'
import type { OnTurnCompletePayload } from '../../../src/core/session-hooks/types.js'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out
}
const FILES = sourceFiles(SRC).map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))

/**
 * An emit of the settle, in either spelling: the name's constant (`EventNames.SESSION_TURN_SETTLED`)
 * or its string (`'session:turn-settled'`, any quote; review round 1, S3: the string passed unseen).
 */
const SETTLE_EMIT = /\.emit\(\s*(?:EventNames\.SESSION_TURN_SETTLED|(['"`])session:turn-settled\1)\s*,/g

/** Each emit of the settle in `files`: its file and the literal `source` it names, if any. */
function settleEmits(files = FILES): Array<{ file: string; source: string | null }> {
  const out: Array<{ file: string; source: string | null }> = []
  for (const f of files) {
    const re = new RegExp(SETTLE_EMIT.source, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(f.text))) {
      const call = f.text.slice(m.index, m.index + 600)
      // The data object ends where the destinations begin (`}, ['*']`): the emit's own options name a source too.
      // A source chosen between two literals (`kind === 'x' ? 'a' : 'b'`) names both.
      const data = call.slice(0, call.search(/\}\s*,\s*\[/))
      // A source chosen among literals (`k === 'x' ? 'a' : k === 'y' ? 'b' : 'c'`) names each of them.
      const expr = /\bsource:\s*([^,}]+)/.exec(data)?.[1] ?? ''
      const picks = expr.includes('?') ? [...expr.matchAll(/[?:]\s*'([^']+)'/g)].map((m) => m[1]!) : []
      const lit = picks.length ? null : /^'([^']+)'/.exec(expr.trim())
      if (picks.length) for (const p of picks) out.push({ file: f.rel, source: p })
      else out.push({ file: f.rel, source: lit ? lit[1]! : null })
    }
  }
  return out
}

describe('every announcer of a turn end is named, with where its words come from', () => {
  it('each settle emitted in src is in the table, under the source it names', () => {
    const emits = settleEmits()
    expect(emits.length).toBeGreaterThanOrEqual(4)
    for (const e of emits) {
      // A settle whose source is a variable is the snapshot's own (its sources: daemon-push, pull-30s ...).
      const named = e.source ? TURN_END_ANNOUNCERS[e.source] : TURN_END_ANNOUNCERS.snapshot
      expect(named, `${e.file} emits session:turn-settled with source ${e.source ?? '(a variable)'}: name it in src/core/sessions/turn-end-announcers.ts, with where its words come from`).toBeDefined()
      expect(named.event).toBe('session:turn-settled')
      expect(named.file, `${e.file}: the table names another file for this source`).toBe(e.file)
    }
    // And no entry names a settle that is not emitted any more.
    for (const [key, a] of Object.entries(TURN_END_ANNOUNCERS)) {
      if (a.event !== 'session:turn-settled') continue
      expect(emits.some((e) => e.file === a.file && (e.source === key || (key === 'snapshot' && e.source === null))), `${key} is in the table but ${a.file} emits no such settle`).toBe(true)
    }
  })

  it('the pattern finds an emit in either spelling', () => {
    const probe = [
      { rel: 'a.ts', text: "bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId, source: 'zz-a' }, ['*'])" },
      { rel: 'b.ts', text: "bus.emit('session:turn-settled', { sessionId, source: 'zz-b' }, ['*'])" },
      { rel: 'c.ts', text: 'bus.emit("session:turn-settled", { sessionId }, [\'*\'])' },
      { rel: 'd.ts', text: "bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId, source: kind === 'w' ? 'zz-d1' : 'zz-d2' }, ['*'])" },
    ]
    expect(settleEmits(probe)).toEqual([{ file: 'a.ts', source: 'zz-a' }, { file: 'b.ts', source: 'zz-b' }, { file: 'c.ts', source: null }, { file: 'd.ts', source: 'zz-d1' }, { file: 'd.ts', source: 'zz-d2' }])
  })

  it('the hook derivation turns exactly the result and the settle into onTurnComplete', () => {
    const text = FILES.find((f) => f.rel === 'src/core/session-hooks/derive/session.ts')!.text
    const cases = text.split(/\n\s*case EventNames\./).slice(1).map((c) => ({ name: c.slice(0, c.indexOf(':')), body: c }))
    const firing = cases.filter((c) => c.body.split(/\n\s*case EventNames\./)[0].includes("hookPoint: 'onTurnComplete'")).map((c) => c.name)
    expect(firing.sort()).toEqual(['SESSION_RESULT', 'SESSION_TURN_SETTLED'])
    const events = new Set(Object.values(TURN_END_ANNOUNCERS).map((a) => a.event))
    expect([...events].sort()).toEqual([EventNames.SESSION_RESULT, EventNames.SESSION_TURN_SETTLED].sort())
  })

  it('only the hook that reads a turn\'s card lines runs for a follow-up end while work is still held open', () => {
    const text = FILES.find((f) => f.rel === 'src/core/session-hooks/builtins.ts')!.text
    const withheld = text.split(/\nexport const /).filter((def) => /\bfiresWithheld: true\b/.test(def)).map((def) => def.match(/\bid: '([^']+)'/)?.[1])
    expect(withheld).toEqual(['turn-complete-triage'])
    expect(FILES.filter((f) => /\bfiresWithheld: true\b/.test(f.text)).map((f) => f.rel)).toEqual(['src/core/session-hooks/builtins.ts'])
  })

  it('only the turn-end hook reads a turn\'s lines and arms its status question', () => {
    const callers = (fn: string) => FILES.filter((f) => new RegExp(`\\b${fn}\\(`).test(f.text.replace(new RegExp(`export (async )?function ${fn}\\(`, 'g'), ''))).map((f) => f.rel)
    expect(callers('turnEndedWith')).toEqual(['src/core/session-hooks/builtins.ts'])
    expect(callers('armStatusQuestion')).toEqual(['src/core/session-hooks/builtins.ts'])
  })
})

/**
 * A settle dated when the session went idle (an announcer with `datedAtIdle` that reads the turn's
 * words) is said, in a test on a real server, only by the flow's snapshotSettles, which first writes
 * the record's running and then its idle, each stamped, as the snapshot that ends a turn does
 * (session-snapshot-apply.ts: it says the settle only on running to idle). The hooks date that end at
 * the record's idle (turn-ends.ts settledEndAt). 2026-12-14: the flow said a snapshot's settle over a
 * record left idle (or stopped) since earlier, the end was dated before his message, and the turn's
 * words were filed under none of his messages (reply-card-turn-end-once.test.ts S2 and MF1, red on CI).
 * A new such emit in a test fails here until it goes through snapshotSettles.
 */
describe('a test says a settle dated at idle only after a real idle of the record', () => {
  const FLOW = 'tests/helpers/reply-card-flow.ts'
  const TESTS = ['tests/e2e', 'tests/helpers'].flatMap((d) => sourceFiles(path.join(ROOT, d)))
    .map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))

  it('each such emit is the flow\'s snapshotSettles', () => {
    const idle = settleEmits(TESTS).filter((e) => { const a = settleAnnouncer(e.source ?? undefined); return a.datedAtIdle && a.words !== 'none' })
    expect(idle.map((e) => e.file), 'a test says a settle dated at the record\'s idle: call snapshotSettles (tests/helpers/reply-card-flow.ts), which makes that idle real').toEqual([FLOW])
  })

  it('snapshotSettles writes running, then idle, each with its time, before it says the settle', () => {
    const text = TESTS.find((f) => f.rel === FLOW)!.text
    const start = text.indexOf('export async function snapshotSettles(')
    expect(start).toBeGreaterThan(0)
    const body = text.slice(start, text.indexOf('\nexport ', start + 10))
    const running = body.search(/process_status: 'running'[^}]*last_status_change/)
    const idle = body.search(/process_status: 'idle'[^}]*last_status_change/)
    const emit = body.search(new RegExp(SETTLE_EMIT.source))
    expect(running).toBeGreaterThan(-1)
    expect(idle).toBeGreaterThan(running)
    expect(emit).toBeGreaterThan(idle)
  })
})

const SID = '5e55104a-0000-4000-8000-00000000e0a1'
const REPLY = 'The rain barrel is in place.\n\n<walnut-card thread="th-0000000000a1" state="answered"/>'

/** One turn walked through the derivation, then read as the turn-end hook reads it (session-hooks/builtins.ts). */
function walk(announce: (run: (name: string, data?: Record<string, unknown>) => Partial<OnTurnCompletePayload> | undefined) => Array<Partial<OnTurnCompletePayload> & { event: string } | undefined>, opts: { streamed: boolean }) {
  const states = new Map()
  const run = (name: string, data: Record<string, unknown> = {}) => deriveSessionHookPoints({ name, data: { sessionId: SID, ...data } } as never, states, vi.fn()).find((p) => p.hookPoint === 'onTurnComplete')?.extraPayload as Partial<OnTurnCompletePayload> | undefined
  if (opts.streamed) run(EventNames.SESSION_TEXT_DELTA, { delta: REPLY, msgId: 'm1' })
  return announce(run).map((p) => p && turnEndWords({
    reply: p.result, replies: p.replies, ...(p.event !== EventNames.SESSION_RESULT ? { settledBy: p.settledBy ?? 'settle' } : {}),
    ...(p.wordsHeard ? { wordsHeard: true } : {}),
  }))
}

describe('each announcer: words present where it holds them, read once', () => {
  for (const [key, a] of Object.entries(TURN_END_ANNOUNCERS)) {
    const announce = (run: (name: string, data?: Record<string, unknown>) => Partial<OnTurnCompletePayload> | undefined) => {
      const p = a.event === EventNames.SESSION_RESULT
        ? run(EventNames.SESSION_RESULT, { result: REPLY, isError: false, turnGen: 1 })
        // A settle names the live runner's turn (turnGen), as each announcer that holds words does (review round 2, MF1).
        : run(EventNames.SESSION_TURN_SETTLED, { source: key === 'snapshot' ? 'daemon-push' : key, turnGen: 1, ...(a.words === 'result' ? { result: REPLY } : {}) })
      return { ...p, event: a.event }
    }
    it(`${key}: ${a.words === 'none' ? 'wordless (it holds none)' : 'read with the turn\'s words'}, and a second hearing reads none`, () => {
      // As it happens: the turn streamed on this server (none after a restart).
      const [first, second] = walk((run) => [announce(run), { ...run(a.event === EventNames.SESSION_RESULT ? EventNames.SESSION_TURN_SETTLED : EventNames.SESSION_RESULT, a.event === EventNames.SESSION_RESULT ? { source: 'daemon-push', turnGen: 1 } : { result: REPLY, isError: false, turnGen: 1 }), event: a.event === EventNames.SESSION_RESULT ? EventNames.SESSION_TURN_SETTLED : EventNames.SESSION_RESULT }], { streamed: a.words !== 'none' })
      if (a.words === 'none') {
        expect(first).toMatchObject({ reply: undefined, settledOnly: true })
        return
      }
      expect(first?.reply).toBe(REPLY)
      expect(first?.settledOnly).toBeUndefined()
      expect(second).toMatchObject({ reply: undefined, settledOnly: true })
    })
  }

  it('a settle is dated when the session went idle only where its announcer heard an idle', () => {
    expect(settleAnnouncer('pull-30s')).toBe(TURN_END_ANNOUNCERS.snapshot)
    expect(settleAnnouncer('followup-result').datedAtIdle).toBe(false)
    expect(settleAnnouncer('result')).toBe(TURN_END_ANNOUNCERS.snapshot)
  })
})

/**
 * Every way the runner's result handler leaves a result line (each `break` of its `case 'result'`) says
 * that end, or names why it says none: a result event, its own end (announceOwnEnd: a follow-up's, a
 * withheld result's), the withheld turn completed, or a replay the watermark already judged. 2026-12-04:
 * a result withheld for background work said nothing until the drain, whose result carried a later
 * reply's words, and the first reply's card line was never read. A new way out fails here until it is
 * one of these.
 */
describe('every way out of the runner\'s result handler says its end, or why not', () => {
  const SAYS = ['bus.emit(EventNames.SESSION_RESULT', 'this.announceOwnEnd(', 'this._completeTurnOnIdle(']
  /** A line the runner judged already (the replay guards): no end to say. */
  const JUDGED = ['suppressing replayed result (at/below consumed watermark)', 'ignoring duplicate result event (no init since last result)', 'suppressing replayed result (session already complete)']

  it('each break of the result case is after an end said, a withheld turn completed, or a replay guard', () => {
    const text = FILES.find((f) => f.rel === 'src/providers/claude-code-session.ts')!.text
    const start = text.indexOf("      case 'result': {")
    expect(start).toBeGreaterThan(0)
    const end = text.indexOf('\n      case \'', start + 10)
    const body = text.slice(start, end)
    // Every `break` token of the code (an inline `{ ...; break }` included: review S3), comments left out.
    const ways = body.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n').split(/\bbreak\b/).slice(0, -1)
    expect(ways.length).toBeGreaterThanOrEqual(5)
    for (const [i, w] of ways.entries()) {
      // What the handler did between the last way out and this one.
      const branch = w
      const says = SAYS.some((s) => branch.includes(s)) || JUDGED.some((j) => branch.includes(j))
      expect(says, `way out ${i + 1} of the result case says no end and names no replay guard:\n${branch.slice(-400)}`).toBe(true)
    }
  })
})
