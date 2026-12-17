/**
 * Lean records on the session channel (src/core/session-channel/lean-records.ts), over a JSON link
 * as production has it. The rules alone (the token, the LRU limits, strictness, frozen sharing)
 * are in lean-records-rules.test.ts.
 *
 * The cost it removes: a host said each session's whole background ledger again on every change
 * (`session:background-tasks`) and the session's whole mirrored state, that ledger inside it, in
 * every `live` record; 2026-12-15 one host's facts frames were 142.6 MB in ten minutes on the Mac.
 *
 * What must hold:
 *   - the budget: 1,000 ledger changes of 40 sessions (one row each, a live record after each)
 *     cross in at most a tenth of the text the whole records take;
 *   - the leader applies exactly the records a leader that is sent them whole applies, also when
 *     the link drops at random points and resumes from the leader's cursor;
 *   - an older leader, or a host whose rules differ from the leader's (one more kind, another
 *     block version: another token), is sent whole records;
 *   - a record the leader cannot rebuild closes the link and applies nothing of its frame; the
 *     next link asks for whole records, so the failure never loops.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FactLog } from '../../../src/core/session-channel/fact-log.js'
import { HostChannel, READS_HELD_TURN_ENDS, READS_RESYNC_ACK, attachLeaderChannel, type AppliedFact, type ChannelCursor, type ChannelFrame, type ChannelLink } from '../../../src/core/session-channel/channel.js'
import { LEAN_RECORD_RULES, READS_LEAN_RECORDS, type LeanRecordRules } from '../../../src/core/session-channel/lean-records.js'
import type { SessionRecord } from '../../../src/core/types.js'

let dir = ''
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lean-records-')) })
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await tick(2) }
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}
const words = (r: () => number, n: number) => Array.from({ length: n }, () => ['marina', 'quay-free', 'lighthouse', 'tide', 'anchor', 'buoy', 'keel', 'sail'][Math.floor(r() * 8)]).join(' ')

/** An invented background ledger row, about the size real ones are (a prompt, a summary). */
function taskRow(r: () => number, sid: string, i: number) {
  return {
    taskId: `bg-${sid.slice(0, 4)}-${i}`, description: words(r, 10), subagentType: 'general-purpose', taskType: 'local_agent',
    status: 'running', tokens: Math.floor(r() * 90_000), lastTool: 'Read', summary: words(r, 40), toolUseId: `toolu_${i}_${sid.slice(0, 6)}`,
    toolUses: 0, durationMs: 0, startedAt: 1_790_000_000_000 + i, prompt: words(r, 60),
  }
}

/** 40 sessions, each a ledger and a slash-command list; `step(k)` changes one row of one session. */
function world(seed: number, sessions = 40, rows = 20) {
  const r = rng(seed)
  const sids = Array.from({ length: sessions }, (_, i) => `${String(i).padStart(8, '0')}-aaaa-4bbb-8ccc-${String(i).padStart(12, '0')}`)
  const ledgers = new Map(sids.map((sid) => [sid, Array.from({ length: rows }, (_, i) => taskRow(r, sid, i))]))
  const commands = { names: Array.from({ length: 150 }, (_, i) => `skill-${i}-${words(r, 1)}`), at: 1_790_000_000_000 }
  const ledgerOf = (sid: string) => ({
    sessionId: sid, taskId: 'task-marina', workflowName: 'tide-chart', inFlight: 3, foregroundActive: false,
    tasks: ledgers.get(sid)!.map((t) => ({ ...t })), phases: [{ name: 'gather', status: 'running' }], agents: [], scriptSource: `// ${words(r, 80)}`,
  })
  return {
    sids,
    /** One update: a row of one session moved, its ledger fact, then its live record. */
    step(log: FactLog, k: number) {
      const sid = sids[k % sids.length]!
      const rowsOf = ledgers.get(sid)!
      if (k % 50 === 49) rowsOf.push(taskRow(r, sid, rowsOf.length))
      const t = rowsOf[Math.floor(r() * rowsOf.length)]!
      t.toolUses += 1
      t.durationMs += 1500
      t.lastTool = ['Read', 'Bash', 'Grep', 'Edit'][k % 4]!
      if (r() < 0.05) t.status = 'completed'
      const ledger = ledgerOf(sid)
      log.append(sid, 'session:background-tasks', ledger, { to: ['main-ai', 'web-ui'] })
      log.append(sid, 'live', { state: { turnGen: 3, processStatus: 'running', inTurn: true, mode: 'default', cliSlashCommands: commands, backgroundTasks: ledger, consumedOffset: 1000 + k, timestamps: { lastClaudeOutputAt: 1_790_000_000_000 + k, lastMessageDeliveryAt: 1_790_000_000_000 } } })
    },
  }
}

interface Run { chars: number; frames: number; applied: AppliedFact[]; closed: string[]; resumes: string[][]; facts: string[]; flushes: number }
const newRun = (): Run => ({ chars: 0, frames: 0, applied: [], closed: [], resumes: [], facts: [], flushes: 0 })

interface Host { log: FactLog; host: HostChannel; hostId: string }

/**
 * A host of its own id (what a leader remembers of a host's failed lean records is by host): `leanRules` plays a host of another build.
 * `compactBytes`: the log's compaction size (FactLog's own default when not given).
 */
async function hostOf(hostId: string, leanRules?: LeanRecordRules, compactBytes?: number): Promise<Host> {
  const d = path.join(dir, hostId)
  await fsp.mkdir(d, { recursive: true })
  const log = await FactLog.open({ dir: d, walnutId: 'w1', flushMs: 1, durable: false, ...(compactBytes ? { compactBytes } : {}) })
  const own: SessionRecord[] = []
  return { log, hostId, host: new HostChannel({ log, walnutId: 'w1', hostId, ownRows: async () => own, leanRules }) }
}

/**
 * A host and a leader over a JSON link (as production: each frame a string, parsed on arrival).
 * `olderLeader`: the leader's resume names nothing lean (a build before this one).
 */
function connect(h: Host, run: Run, cursor: { at: ChannelCursor | null }, opts: { olderLeader?: boolean; keepFacts?: boolean; tamper?: (f: ChannelFrame) => ChannelFrame; lose?: (f: ChannelFrame) => boolean } = {}) {
  let up = true
  let hostSide: ReturnType<HostChannel['attach']> | null = null
  let leaderSide: ReturnType<typeof attachLeaderChannel> | null = null
  const cut = () => { if (!up) return; up = false; hostSide?.onClose(); leaderSide?.onClose() }
  const toLeader: ChannelLink = {
    send: (f) => {
      // A lost frame: the link stays open (a frame that did not parse on the leader, leader-side.ts).
      if (!up || opts.lose?.(f)) return
      const text = JSON.stringify(opts.tamper ? opts.tamper(f) : f)
      if (f.op === 'facts') { run.chars += text.length; run.frames++; if (opts.keepFacts) run.facts.push(text) }
      queueMicrotask(() => { if (up) leaderSide!.onFrame(JSON.parse(text) as ChannelFrame) })
    },
    close: cut,
  }
  const toHost: ChannelLink = {
    send: (f) => {
      if (!up) return
      const sent = opts.olderLeader && f.op === 'resume' ? { ...f, reads: (f.reads ?? []).filter((x) => !x.startsWith('lean-records-')) } : f
      if (sent.op === 'resume') run.resumes.push([...(sent.reads ?? [])])
      const text = JSON.stringify(sent)
      queueMicrotask(() => { if (up) hostSide!.onFrame(JSON.parse(text) as ChannelFrame) })
    },
    close: (why) => { run.closed.push(String(why)); cut() },
  }
  leaderSide = attachLeaderChannel(toHost, {
    walnutId: 'w1', hostId: h.hostId, permit: () => ({ permitNumber: 0, epoch: 1 }), ackEveryMs: 1,
    loadCursor: async () => cursor.at,
    apply: async (_h, recs, next) => { run.applied.push(...recs); cursor.at = next },
    applyRows: async (_h, _rows, next) => { cursor.at = next },
  })
  hostSide = h.host.attach(toLeader)
  return { cut, get up() { return up }, idle: () => leaderSide!.idle() }
}

/** What a reader of the record reads: its kind, session, place and data. */
const said = (recs: AppliedFact[]) => recs.map((r) => ({ seq: r.seq, sid: r.sid, name: r.name, data: r.data }))
/** A lean block, or a facts frame's lean mark. */
const LEAN_BLOCK = /"lean(Fields)?":(\{|\d)/

/**
 * 1,000 updates (2,000 records) of world(7). `drops`: the link is cut at that many random points
 * (some right after a flush, frames in flight) and a new one resumes from the leader's cursor.
 * `flushEvery`: updates between two flushes of the log (default 3, as a host's 50 ms flush gathers them).
 * `compactBytes`: the log's compaction size; a compaction stands a session's newest `live` and snapshot
 * record for the earlier ones it has not confirmed (fact-log.ts), so a read-back after a drop sends
 * fewer records than went live. `settle`: after each flush but a drop's, the leader applies up to the
 * log's head before the next update (each batch goes live, not read back after the next drop).
 */
async function drive(hostId: string, opts: { olderLeader?: boolean; drops?: number; leanRules?: LeanRecordRules; keepFacts?: boolean; flushEvery?: number; compactBytes?: number; settle?: boolean } = {}, updates = 1000): Promise<Run> {
  const h = await hostOf(hostId, opts.leanRules, opts.compactBytes)
  const run = newRun()
  const cursor = { at: null as ChannelCursor | null }
  const r = rng(29)
  const cuts = new Set(Array.from({ length: opts.drops ?? 0 }, () => 20 + Math.floor(r() * (updates - 40))))
  /** What a wait that timed out says: what applied, what is missing, and the links. */
  const stateOf = (): string => {
    const got = new Set(run.applied.map((x) => x.seq))
    const missing = Array.from({ length: h.log.head }, (_, i) => i + 1).filter((q) => !got.has(q))
    return `${run.applied.length} of ${h.log.head} applied (missing ${missing.length}: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` ... ${missing[missing.length - 1]}` : ''}; the cursor ${cursor.at?.seq}), ${run.frames} facts frames, closed ${JSON.stringify(run.closed)}, ${run.resumes.length} resumes, leader live ${h.host.leaderLive()}`
  }
  let link = connect(h, run, cursor, opts)
  await until(() => !!h.host.leaderLive())
  const w = world(7)
  for (let k = 0; k < updates; k++) {
    w.step(h.log, k)
    // A frame every few updates, as a host's 50 ms flush gathers them.
    const every = opts.flushEvery ?? 3
    if (k % every === every - 1 || cuts.has(k)) { await h.log.flush(); run.flushes++; if (!cuts.has(k) || k % 2 === 0) await tick() }
    if (opts.settle && k % every === every - 1 && !cuts.has(k)) await until(() => cursor.at?.seq === h.log.head).catch((err: Error) => { throw new Error(`${err.message}: ${stateOf()}`) })
    if (cuts.has(k)) {
      link.cut()
      link = connect(h, run, cursor, opts)
    }
  }
  await h.log.flush()
  run.flushes++
  await until(() => run.applied.length >= updates * 2).catch((err: Error) => { throw new Error(`${err.message}: ${stateOf()}`) })
  await link.idle()
  link.cut()
  await h.log.close()
  return run
}

describe('the cost: a ledger change crosses as what changed', () => {
  it('1,000 ledger changes of 40 sessions take at most a tenth of the whole records\' text, and apply the same records', async () => {
    const whole = await drive('cost-whole', { olderLeader: true })
    const lean = await drive('cost-lean')
    expect(lean.closed).toEqual([])
    expect(lean.resumes).toEqual([[READS_HELD_TURN_ENDS, READS_RESYNC_ACK, READS_LEAN_RECORDS]])
    expect(said(lean.applied)).toEqual(said(whole.applied))
    expect(lean.chars).toBeLessThan(whole.chars / 10)
  }, 120_000)

  it('with the link cut at 8 random points and resumed from the cursor each time, the leader applies exactly what a whole-records run applies', async () => {
    const whole = await drive('drops-whole', { olderLeader: true })
    const lean = await drive('drops-lean', { drops: 8 })
    expect(lean.closed).toEqual([])
    expect(lean.resumes.length).toBeGreaterThanOrEqual(8)
    expect(lean.resumes.every((reads) => reads.includes(READS_LEAN_RECORDS))).toBe(true)
    expect(lean.applied.map((r) => r.seq)).toEqual(whole.applied.map((r) => r.seq))
    expect(said(lean.applied)).toEqual(said(whole.applied))
    // Each new link starts both ends empty, and still the run leans.
    expect(lean.chars).toBeLessThan(whole.chars / 2)
  }, 120_000)

  // Review round 3, must-fix 1: a flush every 3 updates makes batches of about 6 records (135 KB),
  // under both of a frame's limits (REPLAY_BATCH, REPLAY_FRAME_BYTES), so no frame was ever cut among
  // leaned records. Here a batch is 300 records of about 23 KB (6.9 MB): cut into about 20 frames,
  // live and, after each of 4 drops, read back. The frame is cut by the whole records' bytes and only
  // the records it holds are shaped (channel.ts factsFrameOf); shaping past the cut moves the host's
  // state past what the leader got, and the next frame cannot be rebuilt. The log is not compacted
  // here: with batches this large the 8 MB compaction ran between drops and stood each session's
  // newest records for the earlier ones not confirmed yet, so what a read-back sent depended on when it
  // ran (whole records too: 859 of 2,000 never sent, the position at the head).
  it('with a flush every 150 updates (batches cut into many frames) and 4 drops, the leader applies exactly what a whole-records run applies', async () => {
    const noCompaction = 1024 ** 3
    const whole = await drive('cut-whole', { olderLeader: true, flushEvery: 150, compactBytes: noCompaction })
    const lean = await drive('cut-lean', { drops: 4, flushEvery: 150, keepFacts: true, compactBytes: noCompaction, settle: true })
    expect(lean.closed).toEqual([])
    expect(said(lean.applied)).toEqual(said(whole.applied))
    // More live lean frames than flushes: some durable batch went as more than one frame.
    const leanFrames = lean.facts.filter((t) => /"lean":\d/.test(t))
    const live = leanFrames.filter((t) => !t.includes('"replay":true'))
    const replay = leanFrames.length - live.length
    expect(live.length, `${live.length} live and ${replay} read-back lean frames, ${lean.flushes} flushes; whole: ${whole.frames} frames, ${Math.round(whole.chars / whole.applied.length)} characters a record`).toBeGreaterThan(lean.flushes)
    expect(replay, 'a drop read records back, in lean frames').toBeGreaterThan(0)
  }, 180_000)
})

describe('older ends, other rules and broken links', () => {
  it('an older leader is sent whole records: no lean block crosses', async () => {
    const run = await drive('older-only', { olderLeader: true, keepFacts: true }, 6)
    expect(run.applied).toHaveLength(12)
    expect(run.facts.join('')).not.toMatch(LEAN_BLOCK)
  })

  it('a host leaner than its leader (one more kind, another block version): the tokens differ and it sends whole records', async () => {
    const reference = await drive('rules-reference', { olderLeader: true }, 30)
    for (const [hostId, leanRules] of [
      ['rules-more-kinds', { ...LEAN_RECORD_RULES, names: [...LEAN_RECORD_RULES.names, 'session:future-snapshot'] }],
      ['rules-other-version', { ...LEAN_RECORD_RULES, fieldsVersion: 2 }],
    ] as Array<[string, LeanRecordRules]>) {
      const run = await drive(hostId, { leanRules, keepFacts: true }, 30)
      // The leader asked for its own build's lean records; the host did not lean to it.
      expect(run.resumes).toEqual([[READS_HELD_TURN_ENDS, READS_RESYNC_ACK, READS_LEAN_RECORDS]])
      expect(run.closed).toEqual([])
      expect(run.facts.join('')).not.toMatch(LEAN_BLOCK)
      expect(said(run.applied)).toEqual(said(reference.applied))
    }
  }, 60_000)

  it('a host that declined the token sends records as they are: a field of a record\'s own named like the block is never misread', async () => {
    const h = await hostOf('declined', { ...LEAN_RECORD_RULES, fieldsVersion: 2 })
    const run = newRun()
    const link = connect(h, run, { at: null }, { keepFacts: true })
    await until(() => !!h.host.leaderLive())
    const data = { sessionId: 'sess-own', leanFields: { v: 1, omit: ['members'], keep: [] }, members: null }
    h.log.append('sess-own', 'session:team-info', data, { to: ['web-ui'] })
    await h.log.flush()
    await until(() => run.applied.length === 1)
    expect(run.closed).toEqual([])
    expect(run.applied[0]!.data).toEqual(data)
    expect(run.facts.join('')).not.toMatch(/"lean":\d/)
    link.cut()
    await h.log.close()
  })

  it('a facts frame lost on a link that stays open: team-info A, then B lost, then B again closes the link, and the leader never applies A for B', async () => {
    const h = await hostOf('lost-frame')
    const run = newRun()
    const cursor = { at: null as ChannelCursor | null }
    let loseNext = false
    const lose = (f: ChannelFrame): boolean => { if (f.op !== 'facts' || !loseNext) return false; loseNext = false; return true }
    const first = connect(h, run, cursor, { lose })
    await until(() => !!h.host.leaderLive())
    const team = (v: string) => ({ sessionId: 'sess-lost', members: v.repeat(2048) })
    h.log.append('sess-lost', 'session:team-info', team('A'), { to: ['web-ui'] })
    await h.log.flush()
    await until(() => run.applied.length === 1)
    loseNext = true
    h.log.append('sess-lost', 'session:team-info', team('B'), { to: ['web-ui'] })
    await h.log.flush()
    await until(() => !loseNext)
    h.log.append('sess-lost', 'session:team-info', team('B'), { to: ['web-ui'] })
    await h.log.flush()
    await until(() => !first.up)
    expect(run.closed).toEqual(['lean_rebuild_failed'])
    expect(run.applied).toHaveLength(1)
    const second = connect(h, run, cursor)
    await until(() => run.applied.length === 3)
    await second.idle()
    expect(run.applied.map((r) => (r.data as { members: string }).members[0])).toEqual(['A', 'B', 'B'])
    second.cut()
    await h.log.close()
  })

  it('a record the leader cannot rebuild closes the link and applies nothing of its frame; the next link asks for whole records, and it never loops', async () => {
    const h = await hostOf('broken')
    const run = newRun()
    const cursor = { at: null as ChannelCursor | null }
    let breakNext = false
    // One frame loses what a leaned record needs: the leader never saw the field it names unchanged.
    const tamper = (f: ChannelFrame): ChannelFrame => {
      if (f.op !== 'facts' || !breakNext) return f
      breakNext = false
      return { ...f, recs: f.recs.map((r) => (r.name === 'live' ? { ...r, data: { state: { leanFields: { v: 1, omit: ['cliSlashCommands'], keep: [] }, cliSlashCommands: null } } } : r)) }
    }
    const first = connect(h, run, cursor, { tamper })
    await until(() => !!h.host.leaderLive())
    const w = world(5, 3, 8)
    w.step(h.log, 0)
    await h.log.flush()
    await until(() => run.applied.length === 2)
    breakNext = true
    w.step(h.log, 1)
    await h.log.flush()
    await until(() => !first.up)
    expect(run.closed).toEqual(['lean_rebuild_failed'])
    expect(run.applied.length).toBe(2)
    const second = connect(h, run, cursor, { keepFacts: true })
    await until(() => run.applied.length === 4)
    for (let k = 2; k < 12; k++) w.step(h.log, k)
    await h.log.flush()
    await until(() => run.applied.length === 24)
    await second.idle()
    expect(run.applied.map((r) => r.seq)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1))
    expect((run.applied[3]!.data as { state: { cliSlashCommands: { names: string[] } } }).state.cliSlashCommands.names).toHaveLength(150)
    // The first resume asked for lean records, the second did not: the second link carries whole records and stays up.
    expect(run.resumes.map((reads) => reads.includes(READS_LEAN_RECORDS))).toEqual([true, false])
    expect(run.facts.join('')).not.toMatch(LEAN_BLOCK)
    expect(run.closed).toEqual(['lean_rebuild_failed'])
    expect(second.up).toBe(true)
    second.cut()
    await h.log.close()
  })
})
