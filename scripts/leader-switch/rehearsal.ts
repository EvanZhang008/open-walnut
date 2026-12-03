/**
 * The leader-switch rehearsal's scenarios (scripts/leader-switch-rehearsal.ts runs them and
 * prints one line per check; tests/e2e/leader-switch-real-*.test.ts assert them). Real servers
 * (rehearsal-server.ts) on synthetic homes, the real `walnut leader switch` command as its own
 * process, three local witnesses. Only a Claude CLI is absent (no scenario starts an agent).
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import YAML from 'yaml'
import Database from '../../src/lib/sqlite.js'
import { compareKept, describeKept, snapshotHome } from '../../src/core/home-manifest/home-kept.js'
import { makeWorld, REPO, type Machine, type World } from './world.js'
import { consoleDirOfAccount } from '../../src/core/handed-over-console.js'
import { catchUpBudgetMs } from '../../src/core/leader/switch/catch-up.js'
import { parseSwitchSettings } from '../../src/core/leader/switch/settings.js'
import { experimentalEnabled } from '../../src/core/experimental.js'
import { readMayAct, readMarker, type MayActLine } from '../../src/core/leader/switch/records.js'
import { readSwitchOutcome as readSwitchState, TEST_KNOBS_ENV } from '../../src/core/leader/switch/flow.js'
import { ioAt } from './machine-io.js'
import { actingSpans, clockSaid, judgeOneLeader, overlappingSpans } from './one-leader.js'
import { clockGap } from './clocks.js'

export interface Check { name: string; ok: boolean; detail: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class Checks {
  readonly all: Check[] = []
  constructor(private readonly print: (c: Check) => void = () => {}) {}
  add(name: string, ok: boolean, detail = ''): boolean {
    const c = { name, ok, detail }
    this.all.push(c)
    this.print(c)
    return ok
  }
  get ok(): boolean { return this.all.every((c) => c.ok) }
}

export async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000, everyMs = 500): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v as T
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(everyMs)
  }
}

/** A standby batch taken after `since` (ms) is current at `dir`. */
export async function waitForBatch(dir: string, since: number, timeoutMs = 120_000): Promise<number> {
  return waitFor(`a standby batch at ${dir}`, async () => {
    const s = await ioAt(dir).op('standbyStatus', dir).catch(() => null)
    return s?.batch && s.takenAt && Date.parse(s.takenAt) > since ? s.batch : null
  }, timeoutMs, 500)
}

/**
 * How long a rehearsal waits for a standby to catch up before it starts a switch: a small home's batches take
 * seconds; a home of `gb` GB of filler sends the whole home in its first batch, and the first batch the other
 * way after a switch is the whole home again (measured unslowed: 20.5 GB in 12 to 13 min, a tracked home's 28 to
 * 33 GB with its git objects in 16 to 20 min).
 */
export function catchUpBoundMs(gb = 0): number {
  return gb > 0 ? Math.max(1_800_000, gb * 180_000) : 180_000
}

/** The copy link slowed to 20 Mbit/s (bytes a second), as every rehearsal slows it (`slow {bytesPerSec}`). */
export const SLOW_COPY_BYTES_PER_SEC = 2_500_000

/**
 * Wire bytes per payload byte of the standby copy over a slow link, as measured: base64 is 4/3 (remote-transport.ts
 * fs.writePart), and a link with a round trip adds the stop-and-wait of one 1 MiB part at a time (the two-machine run of
 * 2026-12-02: 1.52, the one-box run: 1.33). Used only to size the cap of the wait for the first batch back.
 */
export const WIRE_PER_PAYLOAD_BYTE_MEASURED = 1.52

/** How long the first batch back may go without any progress (a chunk landing, an apply step) before it is a stall. */
export const SLOW_COPY_BACK_STALL_MS = 600_000

/**
 * The most the first batch back may take at 20 Mbit/s: 3 times what the home's real size (measured where the new
 * leader's home is, when the copy starts) needs at the measured wire factor, never under 30 minutes. A cap only: the
 * wait ends on a stall, or on the batch landing.
 */
export function slowCopyBackCapMs(homeBytes: number): number {
  return Math.max(1_800_000, Math.ceil(3 * homeBytes * WIRE_PER_PAYLOAD_BYTE_MEASURED / SLOW_COPY_BYTES_PER_SEC) * 1000)
}

/** The standby was not caught up when a switch was to start: the switch was not tried, so this is no failed switch. */
export class StandbyNotCaughtUp extends Error {}

/**
 * The rehearsal saw the standby caught up (by the switch's own test, untilCaughtUp), and the switch's preflight
 * still refused it as not caught up: a failure of the switch (its catch-up, or the candidate's check), never of
 * the standby.
 */
export class PreflightRefusedCaughtUp extends Error {}

/** A preflight refusal because the standby is behind: the old leader's catch-up, or the candidate's check of a batch still under way. */
export const NOT_CAUGHT_UP = /not caught up/

/** What the rehearsal saw last of a caught-up standby, for a refusal that follows it. */
export const caughtUpSaid = (r: Extract<CaughtUp, { ok: true }>) => `batch ${r.batch}, ${(r.batchMs / 1000).toFixed(1)} s`

export type CaughtUpSwitch<R> =
  | { kind: 'ran'; r: R; refused: number }
  | { kind: 'not-caught-up'; why: string; refused: number }
  | { kind: 'refused-after-caught-up'; why: string; refused: number }

/**
 * A switch started on a standby the rehearsal saw caught up (`seen`). Refused by its preflight as not caught up
 * (the standby fell behind again meanwhile, a batch over a slow link), it waits again (`waitAgain`, a whole
 * `boundMs` from the refusal) and tries again; refused that way `maxRefusals` times, each after the rehearsal saw it
 * caught up, it is the switch's failure (`refused-after-caught-up`, with the batch the rehearsal saw); a wait that
 * runs out is the standby's (`not-caught-up`). Any other answer is the switch's own result (`ran`).
 *
 * The bound starts at each refusal, not before the first attempt: an attempt's own catch-up may take a whole
 * commit window (300 s) before it refuses, longer than a small home's bound (180 s), and a bound already spent
 * then would put a refusal of a standby seen caught up on the standby (review round 2). `maxRefusals` keeps the
 * whole at most that many attempts and waits.
 */
export async function switchOnCaughtUp<R extends { code: number | null; out: string }>(o: {
  seen: Extract<CaughtUp, { ok: true }>
  trySwitch: () => Promise<R>
  waitAgain: (boundMs: number) => Promise<CaughtUp>
  boundMs: number
  maxRefusals?: number
}): Promise<CaughtUpSwitch<R>> {
  const max = o.maxRefusals ?? 2
  let seen = o.seen
  let refused = 0
  for (;;) {
    const r = await o.trySwitch()
    if (r.code !== 1 || !NOT_CAUGHT_UP.test(r.out)) return { kind: 'ran', r, refused }
    refused++
    const line = r.out.trim().split('\n').at(-1) ?? ''
    if (refused >= max) return { kind: 'refused-after-caught-up', refused, why: `the rehearsal saw the standby caught up (${caughtUpSaid(seen)}) and the switch's preflight still refused it as not caught up, ${refused} time(s); the last: ${line}` }
    const cu = await o.waitAgain(o.boundMs)
    if (!cu.ok) return { kind: 'not-caught-up', refused, why: `the switch's preflight refused it as not caught up (the last: ${line}); then ${cu.why}` }
    seen = cu
  }
}

export type CaughtUp =
  | { ok: true; batch: number; batchMs: number; waitedMs: number }
  | { ok: false; why: string; waitedMs: number }


/** The daemon dir a machine's server logs into: WALNUT_DAEMON_DIR of its env, else <dir>/daemon. */
const logDirOf = (m: Machine): string => m.env?.WALNUT_DAEMON_DIR ?? path.join(m.dir, 'daemon')

/** The commit window the leader's switch would run in (its config's leader_switch), in ms. */
async function commitWindowOf(m: Machine): Promise<number> {
  try {
    const file = path.join(m.home, 'config.yaml')
    const cfg = YAML.parse((await ioAt(file).op('text', file)) ?? '') as { leader_switch?: unknown }
    return parseSwitchSettings(cfg.leader_switch).settings?.commitWindowMs ?? 300_000
  } catch { return 300_000 }
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/**
 * Wait, at most `boundMs`, until the standby a switch would rely on has really caught up: a batch of `leader`'s
 * runner that began after `since` (default now: after the writes the switch must carry) took at most the budget
 * the switch's own catch-up asks of one (catch-up.ts catchUpBudgetMs, from the leader's commit window), and landed
 * at `standbyDir`. That is the test the switch's preflight runs, so a switch started on it is not refused as "not
 * caught up", and a switch that fails after it failed for another reason. Never throws: the bound's end is
 * `{ok: false}` with what the standby did meanwhile (its last batches, a batch under way at the target).
 */
export async function untilCaughtUp(leader: Machine, standbyDir: string, o: { since?: number; boundMs: number }): Promise<CaughtUp> {
  const since = o.since ?? Date.now()
  const budgetMs = catchUpBudgetMs(await commitWindowOf(leader))
  const t0 = Date.now()
  const logDir = logDirOf(leader)
  for (;;) {
    const st = await ioAt(standbyDir).op('standbyStatus', standbyDir).catch(() => null)
    // The leader's own log, read on its machine from where the last read ended (machine-ops.ts committedBatches).
    const batches = (await ioAt(logDir).op('committedBatches', logDir)).filter((b) => b.start >= since)
    const fit = batches.find((b) => b.ms <= budgetMs && st?.batch != null && st.batch >= b.batch)
    if (fit) return { ok: true, batch: fit.batch, batchMs: fit.ms, waitedMs: Date.now() - t0 }
    if (Date.now() - t0 >= o.boundMs) {
      const under = st ? await ioAt(standbyDir).op('batchUnderWay', standbyDir, st.committedAt ?? st.takenAt).catch(() => null) : null
      const lastOnes = batches.slice(-3).map((b) => `batch ${b.batch} ${secs(b.ms)}/${(b.sentBytes / 1_048_576).toFixed(1)} MB`).join(', ') || 'none'
      const there = under
        ? `a batch under way there since ${under.since} (${under.chunks} chunk(s), ${(under.bytes / 1_048_576).toFixed(1)} MB, the last ${secs(Date.now() - Date.parse(under.lastAt))} ago)`
        : 'nothing under way there'
      return { ok: false, waitedMs: Date.now() - t0, why: `standby not caught up: within ${secs(o.boundMs)} no batch of ${leader.id} begun after ${new Date(since).toISOString()} took at most ${secs(budgetMs)} (the budget the switch's catch-up asks of one) and landed at ${standbyDir}; its batches since: ${lastOnes}; the copy holds ${st?.batch != null ? `batch ${st.batch}, landed ${st.committedAt}` : 'no batch'}; ${there}` }
    }
    await sleep(2_000)
  }
}

export type FirstBatch =
  | { ok: true; batch: number; batchMs: number; sentBytes: number; waitedMs: number }
  | { ok: false; kind: 'stalled' | 'cap'; why: string; waitedMs: number; bytesSoFar: number; lastProgressAt: string | null }

/**
 * Wait until the first batch `leader`'s runner committed after `since` has landed at `standbyDir`, whatever its size or
 * duration (untilCaughtUp wants a batch that fits the switch's budget, which the first batch after a switch, the whole
 * home, never does over a slow link). It rests on no estimate of size or rate: it goes on while the copy grows (the
 * chunks landed at `standbyDir` since the last batch, and the apply that follows, read each `sampleMs`) and ends in
 * 'stalled' when `stallMs` passed with no progress, or in 'cap' at `capMs`. Gives that batch's duration and bytes
 * (the leader's log), or what was landed so far and when it last moved.
 */
export async function untilFirstBatchLanded(leader: Machine, standbyDir: string, o: { since: number; stallMs: number; capMs: number; sampleMs?: number }): Promise<FirstBatch> {
  const t0 = Date.now()
  const logDir = logDirOf(leader)
  const sampleMs = o.sampleMs ?? 60_000
  let sampledAt = 0
  let bytes = 0
  let progressKey = ''
  let movedAt = t0
  let lastProgressAt: string | null = null
  for (;;) {
    const st = await ioAt(standbyDir).op('standbyStatus', standbyDir).catch(() => null)
    const first = (await ioAt(logDir).op('committedBatches', logDir)).filter((b) => b.start >= o.since)[0]
    if (first && st?.batch != null && st.batch >= first.batch) return { ok: true, batch: first.batch, batchMs: first.ms, sentBytes: first.sentBytes, waitedMs: Date.now() - t0 }
    if (Date.now() - sampledAt >= sampleMs) {
      sampledAt = Date.now()
      const under = await ioAt(standbyDir).op('batchUnderWay', standbyDir, st?.committedAt ?? st?.takenAt ?? null).catch(() => null)
      if (under) {
        const key = `${under.bytes}|${under.progressAt}|${under.applyingSince}`
        bytes = under.bytes
        lastProgressAt = under.progressAt
        if (key !== progressKey) { progressKey = key; movedAt = Date.now() }
      }
    }
    const waited = Date.now() - t0
    const where = `landed at ${standbyDir}: ${(bytes / 1_000_000).toFixed(0)} MB so far, ${lastProgressAt ? `last progress ${lastProgressAt}` : 'no progress seen'}; the copy holds ${st?.batch != null ? `batch ${st.batch}, landed ${st.committedAt}` : 'no batch'}; ${first ? `its first batch ${first.batch} took ${secs(first.ms)}` : 'no batch of its committed yet'}`
    if (Date.now() - movedAt >= o.stallMs) {
      return { ok: false, kind: 'stalled', waitedMs: waited, bytesSoFar: bytes, lastProgressAt, why: `the first batch of ${leader.id} begun after ${new Date(o.since).toISOString()} made no progress for ${secs(Date.now() - movedAt)} (the stall bound ${secs(o.stallMs)}), ${where}` }
    }
    if (waited >= o.capMs) {
      return { ok: false, kind: 'cap', waitedMs: waited, bytesSoFar: bytes, lastProgressAt, why: `the first batch of ${leader.id} begun after ${new Date(o.since).toISOString()} had not landed within the cap of ${secs(o.capMs)} (3 times the estimate from the home's size), ${where}` }
    }
    await sleep(Math.min(2_000, sampleMs))
  }
}

/** untilCaughtUp, as one check: a FAIL named for the standby, never for the switch, when the bound ran out. */
export async function caughtUpBeforeSwitch(c: Checks, label: string, leader: Machine, standbyDir: string, o: { since?: number; boundMs?: number } = {}): Promise<boolean> {
  const r = await untilCaughtUp(leader, standbyDir, { since: o.since, boundMs: o.boundMs ?? catchUpBoundMs() })
  if (r.ok) return true
  return c.add(`${label}: the standby caught up before the switch (no switch was tried)`, false, r.why)
}

export type LogLine = { time: string; subsystem?: string; message?: string; switchId?: string; [k: string]: unknown }

/**
 * A machine's server log: every line of `m`'s server (its daemon dir's open-walnut-<day>.log, oldest first),
 * parsed, read on its machine; `match`: only the lines whose text matches this regex (read there).
 */
export async function serverLog(m: Machine, match?: RegExp): Promise<LogLine[]> {
  const dir = logDirOf(m)
  return (await ioAt(dir).op('serverLog', dir, match?.source)) as LogLine[]
}

/** What the shared checks need of a world: a request to a machine's server. */
export type Api = Pick<World, 'api'>

export async function status(w: Api, m: Machine): Promise<{ mayAct: boolean | null; state?: string; console?: string } | null> {
  const r = await w.api(m, 'GET', '/api/leader/status').catch(() => null)
  const j = r?.json as { machine?: string | null; permit?: { mayAct?: boolean; state?: string } } | null
  // The old machine's console (its host replica of the new leader, leader-switch-console.md) answers at its address
  // with the leader's own status: it says nothing of whether that machine acts (null; its own may-act log does,
  // actsByItsLog).
  if (j?.machine && j.machine !== m.id) return { mayAct: null, state: `console of ${j.machine}`, console: j.machine }
  const p = j?.permit
  return p ? { mayAct: !!p.mayAct, state: p.state } : null
}

/** Whether `m` acts now by its own may-act log (a span still open): what its address cannot say while a console answers there. */
export async function actsByItsLog(m: Machine): Promise<boolean> {
  return actingSpans(await ioAt(m.home).op('readMayAct', m.home)).some(([, end]) => !Number.isFinite(end))
}

export interface Seeded {
  tasks: { id: string; title: string; opId: string }[]
  notes: { rel: string; content: string }[]
  pluginFiles: { rel: string; content: string }[]
  cronId: string | null
}

/** Real data shapes on A: tasks (with op ids), notes, plugin files, a routine. */
export async function seed(w: Api, m: Machine, n = 10): Promise<Seeded> {
  const out: Seeded = { tasks: [], notes: [], pluginFiles: [], cronId: null }
  for (let i = 0; i < n; i++) {
    const title = `rehearsal task ${i} é中 ${randomBytes(3).toString('hex')}`
    const opId = `seed-${i}-${randomBytes(4).toString('hex')}`
    const r = await w.api(m, 'POST', '/api/tasks', { title, project: 'Rehearsal', description: `seeded ${i}` }, opId)
    if (r.status < 300) out.tasks.push({ id: r.json.task.id, title, opId })
  }
  for (let i = 0; i < Math.max(3, n / 2); i++) {
    const rel = `rehearsal/note-${i}.md`
    const content = `# Note ${i}\n\nLine with unicode ✓ and ${randomBytes(8).toString('hex')}\n`
    const r = await w.api(m, 'PUT', `/api/notes-v2/content/${rel}`, { content })
    if (r.status < 300) out.notes.push({ rel, content })
  }
  // A plugin's own file, written by its process outside Walnut's write gate.
  const rel = 'plugins/rehearsal-plugin/data/state.json'
  const content = JSON.stringify({ cursor: randomBytes(6).toString('hex'), at: Date.now() })
  fs.mkdirSync(path.join(m.home, path.dirname(rel)), { recursive: true })
  fs.writeFileSync(path.join(m.home, rel), content)
  out.pluginFiles.push({ rel, content })
  // A mail send the old leader claimed and never settled (the mail plugin's ledger shape).
  const mailDb = path.join(m.home, 'plugins', 'mail', 'plugin.sqlite')
  fs.mkdirSync(path.dirname(mailDb), { recursive: true })
  const db = new Database(mailDb)
  db.exec("CREATE TABLE IF NOT EXISTS sends (send_id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, account_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, approval_kind TEXT, approval_ref TEXT, state TEXT NOT NULL DEFAULT 'pending', provider_message_id TEXT, error TEXT)")
  db.prepare('INSERT OR REPLACE INTO sends (send_id, draft_id, account_id, idempotency_key, state) VALUES (?, ?, ?, ?, ?)').run('s-1', 'd-1', 'acct', 'd-1:3', 'sending')
  db.close()
  const cron = await w.api(m, 'POST', '/api/cron', {
    name: 'Rehearsal routine', schedule: { kind: 'every', everyMs: 15_000 }, sessionTarget: 'main', wakeMode: 'next-cycle',
    payload: { kind: 'systemEvent', text: 'rehearsal routine fired' },
  })
  out.cronId = cron.status < 300 ? (cron.json?.id ?? cron.json?.job?.id ?? null) : null
  return out
}

/** Writes through A's API until it stops answering; every write it acknowledged is listed. */
export function startLoad(w: Api, m: Machine): { stop(): Promise<Seeded['tasks']>; notes: Seeded['notes']; acked: Readonly<Seeded['tasks']> } {
  const acked: Seeded['tasks'] = []
  const notes: Seeded['notes'] = []
  let running = true
  const loop = (async () => {
    for (let i = 0; running; i++) {
      const title = `load ${i} ${randomBytes(3).toString('hex')}`
      const opId = `load-${i}-${randomBytes(4).toString('hex')}`
      try {
        const r = await w.api(m, 'POST', '/api/tasks', { title, project: 'Rehearsal load' }, opId)
        if (r.status < 300) acked.push({ id: r.json.task.id, title, opId })
        if (i % 3 === 0) {
          const rel = `rehearsal/load-${i}.md`
          const content = `load note ${i}\n`
          const n = await w.api(m, 'PUT', `/api/notes-v2/content/${rel}`, { content })
          if (n.status < 300) notes.push({ rel, content })
        }
      } catch {
        await sleep(100) // stopped or refused: not acknowledged
      }
    }
  })()
  return { notes, acked, async stop() { running = false; await loop; return acked } }
}

export async function checkCarried(c: Checks, w: Api, to: Machine, from: Machine, s: { tasks: Seeded['tasks']; notes: Seeded['notes']; pluginFiles: Seeded['pluginFiles'] }, label: string): Promise<void> {
  let bad: string[] = []
  for (const t of s.tasks) {
    const r = await w.api(to, 'GET', `/api/tasks/${t.id}`).catch(() => null)
    const title = r?.json?.task?.title ?? r?.json?.title
    if (r?.status !== 200 || title !== t.title) bad.push(`${t.id} (${r?.status})`)
  }
  c.add(`${label}: every task acknowledged on ${from.id} is on ${to.id}, by content`, bad.length === 0, `${s.tasks.length} tasks${bad.length ? `; missing or changed: ${bad.slice(0, 5).join(', ')}` : ''}`)
  bad = []
  for (const n of s.notes) {
    const r = await w.api(to, 'GET', `/api/notes-v2/content/${n.rel}`).catch(() => null)
    // The server stamps a note's id into its frontmatter when it creates it.
    const body = typeof r?.json?.content === 'string' ? r.json.content.replace(/^---\nid: [^\n]+\n---\n/, '') : null
    if (r?.status !== 200 || body !== n.content) bad.push(n.rel)
  }
  c.add(`${label}: every note acknowledged on ${from.id} is on ${to.id}, by content`, bad.length === 0, `${s.notes.length} notes${bad.length ? `; missing: ${bad.slice(0, 5).join(', ')}` : ''}`)
  bad = []
  for (const f of s.pluginFiles) {
    const file = path.join(to.home, f.rel)
    const got = await ioAt(file).op('text', file).catch(() => null)
    if (got !== f.content) bad.push(f.rel)
  }
  c.add(`${label}: plugin files are on ${to.id}, byte for byte`, bad.length === 0, `${s.pluginFiles.length} files`)
}

/**
 * At no instant do both machines act: from the two homes' permission logs and their door calls (one-leader.ts): by
 * the records each acted under (no clock), and by time with b's clock taken onto a's and widened by the measured bound
 * in the direction that fails (clocks.ts; 0 on one computer).
 */
export async function checkOneLeader(c: Checks, label: string, a: Machine, b: Machine, handoverAt: { stoppedAt?: string; startedAt?: string }): Promise<void> {
  const la = await ioAt(a.home).op('readMayAct', a.home)
  const lb = await ioAt(b.home).op('readMayAct', b.home)
  const clock = await clockGap(a.home, b.home)
  const v = judgeOneLeader({ a: { id: a.id, lines: la }, b: { id: b.id, lines: lb }, stoppedAt: handoverAt.stoppedAt, startedAt: handoverAt.startedAt, clock })
  c.add(`${label}: ${a.id} acted only before it stopped, ${b.id} only after that`, v.byTime.ok, `${v.byTime.why}${clock.clocks === 2 ? ` (${clock.said})` : ''}`)
  c.add(`${label}: ${a.id} acted only under records below every record ${b.id} acted under in this switch`, v.byRecord.ok, v.byRecord.why)
  const doorsA = la.filter((l) => l.event === 'door' && l.mayAct)
  const doorsB = lb.filter((l) => l.event === 'door' && l.mayAct)
  // Kinds whose op id names one operation (a mail, a routine slot, a trigger fire); a periodic
  // upload's op id is a label of its kind, and the time check above covers it.
  const ONE_OPERATION = new Set(['mail-send', 'mail-unsubscribe', 'cron-fire', 'trigger-fire'])
  const ops = new Map<string, Set<string>>()
  for (const l of [...doorsA, ...doorsB]) {
    if (!ONE_OPERATION.has(l.kind ?? '')) continue
    const k = `${l.kind}:${l.opId}`
    ops.set(k, (ops.get(k) ?? new Set()).add(l.machine))
  }
  const both = [...ops].filter(([, s]) => s.size > 1).map(([k]) => k)
  c.add(`${label}: no outward operation went through a door on both machines`, both.length === 0, both.length ? both.slice(0, 5).join(', ') : `${ops.size} operations, each on one machine`)
}

/**
 * The mayAct lines of both machines never overlap: at every instant at most one may act. b's spans are taken onto a's
 * clock and widened by the measured bound (one-leader.ts overlappingSpans; 0 on one computer).
 */
export async function checkNoOverlap(c: Checks, label: string, a: Machine, b: Machine): Promise<void> {
  const la = await ioAt(a.home).op('readMayAct', a.home)
  const lb = await ioAt(b.home).op('readMayAct', b.home)
  const clock = await clockGap(a.home, b.home)
  const at = (t: number) => (Number.isFinite(t) ? iso(t) : 'open')
  const both = overlappingSpans(la, lb, clock).map(({ a: x, b: y }) => `${a.id} ${at(x[0])}..${at(x[1])} with ${b.id} ${at(y[0])}..${at(y[1])} (on ${a.id}'s clock, widened)`)
  c.add(`${label}: never two leaders (the mayAct logs of ${a.id} and ${b.id} never overlap)`, both.length === 0,
    `${both.length ? both.slice(0, 3).join('; ') : `${actingSpans(la).length} span(s) on ${a.id}, ${actingSpans(lb).length} on ${b.id}, none at the same time`}; ${clockSaid(clock)}${clock.clocks === 2 ? ` (${clock.said})` : ''}`)
}

/**
 * The new leader's home holds no path of the old machine but those the rule table keeps
 * (src/core/leader/switch/home-path-rules.ts): the whole home scanned, kept places included.
 */
export async function checkNoOldPaths(c: Checks, to: Machine, from: Machine, label: string): Promise<void> {
  // The scan runs on the new leader's machine (machine-ops.ts oldPathsLeft): its home is there.
  const r = await ioAt(to.home).op('oldPathsLeft', { fromHome: from.home, toHome: to.home, fromAccount: from.env?.HOME, toAccount: to.env?.HOME })
  c.add(`${label}: no path of ${from.id}'s home or account home is left in ${to.id}'s home but those kept on purpose`, r.left.length === 0,
    `${r.files} files in ${Math.round(r.ms)} ms; ${r.keptCount} kept (${r.keptRules.join(', ')})${r.left.length ? `; left: ${r.left.slice(0, 5).join('; ')}` : ''}`)
}

function iso(t: number): string {
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : 'never'
}

export async function cronDoorCalls(home: string): Promise<MayActLine[]> {
  return (await ioAt(home).op('readMayAct', home)).filter((l) => l.event === 'door' && l.kind === 'cron-fire')
}

/**
 * A handed-over home started by hand runs as a standby (src/core/leader/switch/handed-over.ts):
 * it starts and stays up, names the machine that leads, answers a write `handed_over`, reaches
 * no outward door through a routine's period, and leaves its home as it was by the manifest's
 * classes (home-kept.ts: leader data and machine data to the byte).
 */
export async function checkStandby(c: Checks, w: World, m: Machine, leader: string, label: string): Promise<void> {
  const before = await snapshotHome(m.home)
  const t0 = Date.now()
  const s = await w.byHand(m, label.replace(/[^a-z0-9]+/gi, '-').toLowerCase())
  try {
    const st = s.ok ? await w.api(m, 'GET', '/api/leader/status').catch(() => null) : null
    const j = st?.json
    c.add(`${label}: starts and stays up as a standby naming ${leader}`, s.ok && st?.status === 200 && j?.standby === true && j?.leader === leader && j?.permit?.mayAct === false,
      s.ok ? JSON.stringify({ leader: j?.leader, state: j?.permit?.state, record: j?.record?.number ?? null, message: j?.message }) : s.logText().split('\n').slice(-4).join(' | '))
    const write = s.ok ? await w.api(m, 'POST', '/api/tasks', { title: 'written on a standby', project: 'Rehearsal' }).catch(() => null) : null
    const read = s.ok ? await w.api(m, 'GET', '/api/tasks').catch(() => null) : null
    c.add(`${label}: a write is answered handed_over, naming ${leader}`, write?.status === 409 && write.json?.code === 'handed_over' && String(write.json?.error).includes(`handed the leader to ${leader}`) && read?.status === 409,
      `write ${write?.status} ${JSON.stringify(write?.json)}; read ${read?.status}`)
    // One period of the rehearsal's 15 s routine while it runs: nothing may fire or pass a door.
    await sleep(16_000)
    const doors = readMayAct(m.home).filter((l) => l.t >= t0)
    c.add(`${label}: it reaches no outward door and fires nothing (no line in its door log)`, s.ok && doors.length === 0, `${doors.length} line(s) since its start`)
  } finally {
    await s.stop()
  }
  const kept = compareKept(before, await snapshotHome(m.home))
  c.add(`${label}: its home is as before (no path of the leader's data or this machine's data changed, by the manifest's classes)`, kept.ok, describeKept(kept, 8, m.home))
}

/** The main scenario: switch under load, every check, the classic mistake, switch back. */
export async function rehearseSwitchAndBack(root: string, print: (c: Check) => void, opts: { portA?: number; portB?: number; fillerGb?: number; filler?: FillerPlace; noBack?: boolean; log?: (s: string) => void } = {}): Promise<{ checks: Checks; downtimeMs?: number; backDowntimeMs?: number }> {
  const log = opts.log ?? (() => {})
  const c = new Checks(print)
  const w = makeWorld(root, { portA: opts.portA ?? 4731, portB: opts.portB ?? 4732 })
  if (opts.fillerGb) await writeFiller(w.a.home, opts.fillerGb, log, opts.filler)
  const a = w.side(w.a)
  const b = w.side(w.b)
  try {
    const started = await a.startServer('leader', 300_000)
    if (!c.add('A starts as the leader with the write permission', started.ok && !!(await status(w, w.a))?.mayAct, started.why ?? '')) return { checks: c }
    const s = await seed(w, w.a, 10)
    c.add('seed: tasks, notes, a plugin file and a routine on A', s.tasks.length === 10 && s.notes.length >= 3 && !!s.cronId, `${s.tasks.length} tasks, ${s.notes.length} notes, routine ${s.cronId}`)
    const t0 = Date.now()
    await waitForBatch(w.b.standbyDir, t0, catchUpBoundMs(opts.fillerGb)).catch(() => 0)
    log(`first standby batch at B after ${((Date.now() - t0) / 1000).toFixed(1)} s`)
    // The first batch of a large home takes minutes; caught up is a later one within the switch's budget.
    const t1 = Date.now()
    if (!await caughtUpBeforeSwitch(c, 'switch A -> B', w.a, w.b.standbyDir, { since: t0, boundMs: catchUpBoundMs(opts.fillerGb) })) return { checks: c }
    log(`the standby at B caught up after another ${((Date.now() - t1) / 1000).toFixed(1)} s`)
    // A second plugin write while A runs (outside the gate): the final batch must carry it.
    const late = { rel: 'plugins/rehearsal-plugin/data/late.json', content: JSON.stringify({ late: randomBytes(4).toString('hex') }) }
    fs.writeFileSync(path.join(w.a.home, late.rel), late.content)
    const load = startLoad(w, w.a)
    await sleep(1_500)
    const sw = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id])
    const acked = await load.stop()
    log(sw.out)
    const st = readSwitchState(w.a.home)
    if (!c.add('switch A -> B completes', sw.code === 0 && st?.step === 'done', `exit ${sw.code}; ${sw.out.trim().split('\n').slice(-4).join(' | ')}`)) return { checks: c }
    c.add('downtime measured (old leader stopped -> new leader ready)', typeof st?.downtimeMs === 'number', `${((st?.downtimeMs ?? NaN) / 1000).toFixed(1)} s`)
    c.add('B leads with the write permission', !!(await status(w, w.b))?.mayAct)
    c.add('a send A claimed and never settled is listed as outcome unknown, never sent again', (st?.outcomeUnknown ?? []).includes('mail d-1:3 (sending)'), JSON.stringify(st?.outcomeUnknown))
    await checkCarried(c, w, w.b, w.a, { tasks: [...s.tasks, ...acked], notes: [...s.notes, ...load.notes], pluginFiles: [...s.pluginFiles, late] }, 'A -> B')
    c.add('the trial scanned the new home for old-machine paths', (st?.log ?? []).some((l) => /old-machine paths rewritten/.test(l.note ?? '')) && (st?.log ?? []).some((l) => /paths scanned/.test(l.note ?? '')),
      (st?.log ?? []).filter((l) => /paths/.test(l.note ?? '')).map((l) => l.note).join(' | '))
    await checkNoOldPaths(c, w.b, w.a, 'A -> B')
    c.add('load ran across the switch', acked.length > 0, `${acked.length} tasks acknowledged by A during the switch`)
    // The applied-ops ledger came along under B's home: A's last ops replayed on B apply none twice.
    const before = (await w.api(w.b, 'GET', '/api/tasks?project=Rehearsal%20load')).json?.tasks?.length ?? -1
    const replay = acked.slice(-5)
    let replayed = 0
    for (const t of replay) {
      const r = await w.api(w.b, 'POST', '/api/tasks', { title: t.title, project: 'Rehearsal load' }, t.opId)
      if (r.headers.get('x-walnut-op-replayed') === '1' && r.json?.task?.id === t.id) replayed++
    }
    const after = (await w.api(w.b, 'GET', '/api/tasks?project=Rehearsal%20load')).json?.tasks?.length ?? -2
    c.add("replaying A's last accepted ops on B applies none twice", replayed === replay.length && before === after, `${replayed}/${replay.length} answered as replays; tasks ${before} -> ${after}`)
    await checkOneLeader(c, 'A -> B', w.a, w.b, { stoppedAt: st?.stoppedAt, startedAt: st?.startedAt })
    // The routine: every slot that went through the door went through it on one machine, once.
    const cronA = (await cronDoorCalls(w.a.home)).filter((l) => l.mayAct)
    await sleep(17_000) // one more period of the 15 s routine, so a slot due during the switch is caught up on B
    const cronB = (await cronDoorCalls(w.b.home)).filter((l) => l.mayAct)
    const slotsA = new Set(cronA.map((l) => l.opId))
    const slotsB = new Set(cronB.map((l) => l.opId))
    const twice = [...slotsA].filter((x) => slotsB.has(x))
    const dupA = cronA.length - slotsA.size
    const dupB = cronB.length - slotsB.size
    c.add('the routine fired each slot exactly once in total across the switch', twice.length === 0 && dupA === 0 && dupB === 0 && slotsB.size > 0,
      `${slotsA.size} slot(s) on A, ${slotsB.size} on B, ${twice.length} on both, repeats A ${dupA} B ${dupB}`)
    // The classic mistake: the old app started again by hand, online...
    await checkStandby(c, w, w.a, w.b.id, 'A started again by hand after the commit (witnesses online)')
    // ...and with every witness unreachable.
    for (const x of w.witnesses) fs.renameSync(x.dir, `${x.dir}.off`)
    try {
      await checkStandby(c, w, w.a, w.b.id, 'A started again by hand with all witnesses unreachable')
    } finally {
      for (const x of w.witnesses) fs.renameSync(`${x.dir}.off`, x.dir)
    }
    // Control: the marker is what makes the standby offline. Without it, A boots with its doors closed.
    const markerPath = path.join(w.a.home, 'local', 'leader-switch', 'handed-over.json')
    const saved = fs.readFileSync(markerPath)
    fs.rmSync(markerPath)
    // The handed-over standby still runs on A's port: with its marker gone it ends (handed-over.ts). The control
    // boots only once that standby is gone, so the answer it reads is the new process's, never the ending standby's
    // (CI run 45998577601: the probe met the ending standby, then the status read found nothing: null).
    const standbyGone = await waitFor('the standby to end once its marker is gone', async () => (await status(w, w.a)) === null, 60_000, 250).then(() => true, () => false)
    c.add('control: the handed-over standby ends once its marker is gone', standbyGone, standbyGone ? 'A answers nothing before the control boots' : 'A still answers 60 s after the marker went')
    for (const x of w.witnesses) fs.renameSync(x.dir, `${x.dir}.off`)
    const keptBefore = await snapshotHome(w.a.home)
    const unmarked = await w.byHand(w.a, 'control-unmarked')
    const unmarkedStatus = unmarked.ok ? await status(w, w.a) : null
    await unmarked.stop()
    const booted = compareKept(keptBefore, await snapshotHome(w.a.home))
    for (const x of w.witnesses) fs.renameSync(`${x.dir}.off`, x.dir)
    fs.writeFileSync(markerPath, saved)
    c.add('control: without the marker, A offline boots but acts on nothing (doors closed, waiting)', unmarked.ok && unmarkedStatus?.mayAct === false && unmarkedStatus?.state === 'waiting', JSON.stringify(unmarkedStatus))
    // ...and the kept-home check notices a real server's boot (its lock file, databases, door log): the standby checks above are not blind.
    c.add('control: the kept-home check fails when a real server boots on the home', !booted.ok, describeKept(booted))
    if (opts.noBack) return { checks: c, downtimeMs: st?.downtimeMs }
    // A's standby is left running for the switch back: the switch stops it and A leads again.
    const standbyA = await w.byHand(w.a, 'before-back')
    c.add('A runs as a standby while B leads, before the switch back', standbyA.ok && !!a.standbyServer() && !a.runningServer(), `standby ${JSON.stringify(a.standbyServer())}`)
    // Switch back: B's writes come along.
    const onB: Seeded['tasks'] = []
    for (let i = 0; i < 5; i++) {
      const title = `written on B ${i} ${randomBytes(3).toString('hex')}`
      const opId = `b-${i}-${randomBytes(4).toString('hex')}`
      const r = await w.api(w.b, 'POST', '/api/tasks', { title, project: 'Rehearsal' }, opId)
      if (r.status < 300) onB.push({ id: r.json.task.id, title, opId })
    }
    const noteB = { rel: 'rehearsal/written-on-b.md', content: '# written on B\n' }
    await w.api(w.b, 'PUT', `/api/notes-v2/content/${noteB.rel}`, { content: noteB.content })
    // The copy the other way: its first batch is the whole home.
    if (!await caughtUpBeforeSwitch(c, 'switch back B -> A', w.b, w.a.standbyDir, { boundMs: catchUpBoundMs(opts.fillerGb) })) return { checks: c, downtimeMs: st?.downtimeMs }
    const back = await w.cli(w.b.home, ['leader', 'switch', '--back'])
    log(back.out)
    const sb = readSwitchState(w.b.home)
    if (!c.add('switch back B -> A completes', back.code === 0 && sb?.step === 'done', `exit ${back.code}; ${back.out.trim().split('\n').slice(-3).join(' | ')}`)) return { checks: c, downtimeMs: st?.downtimeMs }
    c.add('A leads again with the write permission', !!(await status(w, w.a))?.mayAct)
    c.add('A\'s standby was stopped by the switch back; the leader now holds its port', !a.standbyServer() && !!a.runningServer() && (await w.api(w.a, 'GET', '/api/leader/status')).json?.standby !== true)
    await standbyA.stop()
    await checkCarried(c, w, w.a, w.b, { tasks: [...s.tasks, ...acked, ...onB], notes: [...s.notes, noteB], pluginFiles: [...s.pluginFiles, late] }, 'B -> A')
    await checkNoOldPaths(c, w.a, w.b, 'B -> A')
    c.add("A's handed-over home is kept beside the new one", fs.existsSync(`${w.a.home}.before-${sb!.id}`) && readMarker(`${w.a.home}.before-${sb!.id}`)?.state === 'handed-over')
    await checkStandby(c, w, w.b, w.a.id, 'B started again by hand after the switch back')
    return { checks: c, downtimeMs: st?.downtimeMs, backDowntimeMs: sb?.downtimeMs }
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

/**
 * Control for the ledger rewrite: the same switch without it, and A's last ops replayed on B
 * apply again (the ledger is keyed by the home's path). Red here is the expected result.
 */
export async function rehearseLedgerControl(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const a = w.side(w.a)
  const b = w.side(w.b)
  try {
    if (!c.add('ledger control: A starts', (await a.startServer('leader', 300_000)).ok)) return c
    const s = await seed(w, w.a, 5)
    if (!await caughtUpBeforeSwitch(c, 'ledger control', w.a, w.b.standbyDir)) return c
    const sw = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id], { WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE: '1' })
    if (!c.add('ledger control: switch without the rewrite completes', sw.code === 0)) return c
    let applied = 0
    for (const t of s.tasks) {
      const r = await w.api(w.b, 'POST', '/api/tasks', { title: t.title, project: 'Rehearsal' }, t.opId)
      if (r.headers.get('x-walnut-op-replayed') !== '1') applied++
    }
    c.add('ledger control: without the rewrite, the replayed ops apply a second time on B (the bug the rewrite fixes)', applied === s.tasks.length, `${applied}/${s.tasks.length} applied again`)
    return c
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

export const KILL_POINTS = ['during-wait-mark', 'after-handover', 'during-final-batch', 'during-promote', 'after-promote', 'during-trial', 'after-commit-majority', 'after-commit-seen', 'after-commit'] as const

/** Kill the switch command at one point, rerun it with --resume: one consistent leader results. */
export async function rehearseKill(root: string, point: typeof KILL_POINTS[number], print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const a = w.side(w.a)
  const b = w.side(w.b)
  try {
    if (!c.add(`kill ${point}: A starts`, (await a.startServer('leader', 300_000)).ok)) return c
    const s = await seed(w, w.a, 5)
    if (!await caughtUpBeforeSwitch(c, `kill ${point}`, w.a, w.b.standbyDir)) return c
    const first = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id], { WALNUT_LEADER_SWITCH_KILL_AT: point })
    c.add(`kill ${point}: a switch job died there and the command said so`, first.code === 4 && /died|stopped at/.test(first.out), `exit ${first.code}; step ${readSwitchState(w.a.home)?.step}; ${first.out.trim().split('\n').slice(-1).join('')}`)
    const resumed = await w.cli(w.a.home, ['leader', 'switch', '--resume'])
    const st = readSwitchState(w.a.home)
    const finished = st?.step === 'done' || st?.step === 'rolled-back'
    c.add(`kill ${point}: --resume finishes or rolls back`, finished && (resumed.code === 0 || resumed.code === 3 || /no switch from this home is under way/.test(resumed.out)), `step ${st?.step}; exit ${resumed.code}; ${resumed.out.trim().split('\n').slice(-2).join(' | ')}`)
    const sa = await status(w, w.a)
    const sbb = await status(w, w.b)
    const leaders = [sa?.mayAct ? 'A' : null, sbb?.mayAct ? 'B' : null].filter(Boolean)
    c.add(`kill ${point}: exactly one leader`, leaders.length === 1, `leaders: ${leaders.join(', ') || 'none'} (A ${JSON.stringify(sa)}, B ${JSON.stringify(sbb)})`)
    const leader = st?.step === 'done' ? w.b : w.a
    await checkCarried(c, w, leader, w.a, { tasks: s.tasks, notes: s.notes, pluginFiles: s.pluginFiles }, `kill ${point}`)
    return c
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

/**
 * A switch killed after its commit stood (between the majority and the marker), then
 * cancelled by hand: a committed switch only goes forward, so the cancel finishes it, B leads.
 */
export async function rehearseCancelAfterCommit(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const a = w.side(w.a)
  const b = w.side(w.b)
  try {
    if (!c.add('cancel after commit: A starts', (await a.startServer('leader', 300_000)).ok)) return c
    const s = await seed(w, w.a, 3)
    if (!await caughtUpBeforeSwitch(c, 'cancel after commit', w.a, w.b.standbyDir)) return c
    const first = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-commit-majority' })
    c.add('cancel after commit: the new leader\'s job died after the commit stood', first.code === 4, `exit ${first.code}; ${first.out.trim().split('\n').slice(-1).join('')}`)
    const cancel = await w.cli(w.a.home, ['leader', 'switch', '--cancel'])
    const st = readSwitchState(w.a.home)
    c.add('cancel after commit: --cancel finishes the switch instead', st?.step === 'done' && cancel.code === 0, `step ${st?.step}; exit ${cancel.code}; ${cancel.out.trim().split('\n').slice(-2).join(' | ')}`)
    const sa = await status(w, w.a)
    const sbb = await status(w, w.b)
    c.add('cancel after commit: B leads, A does not', !!sbb?.mayAct && !sa?.mayAct, `A ${JSON.stringify(sa)}, B ${JSON.stringify(sbb)}`)
    await checkCarried(c, w, w.b, w.a, { tasks: s.tasks, notes: s.notes, pluginFiles: s.pluginFiles }, 'cancel after commit')
    return c
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

/**
 * A switch cut off right after its handover record, then cancelled by hand while the old
 * leader still runs: the cancel stands, the old leader takes its permission back by itself.
 */
export async function rehearseCancel(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const a = w.side(w.a)
  const b = w.side(w.b)
  try {
    if (!c.add('cancel: A starts', (await a.startServer('leader', 300_000)).ok)) return c
    const s = await seed(w, w.a, 3)
    if (!await caughtUpBeforeSwitch(c, 'cancel', w.a, w.b.standbyDir)) return c
    const first = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-handover' })
    c.add('cancel: the source job died after the handover record, A still running', first.code === 4 && !!a.runningServer(), `exit ${first.code}; ${first.out.trim().split('\n').slice(-1).join('')}`)
    const lost = await waitFor('A to see the handover', async () => (await status(w, w.a))?.mayAct === false, 40_000).catch(() => false)
    c.add('cancel: A stops acting once the handover stands', lost === true)
    const cancel = await w.cli(w.a.home, ['leader', 'switch', '--cancel'])
    c.add('cancel: --cancel rolls back', cancel.code === 3 && readSwitchState(w.a.home)?.step === 'rolled-back', cancel.out.trim().split('\n').slice(-1).join(''))
    const back = await waitFor('A to act again', async () => (await status(w, w.a))?.mayAct === true, 60_000).catch(() => false)
    c.add('cancel: A takes its permission back by itself, without a restart', back === true)
    const left = consoleLeft(w.a)
    c.add('cancel: the console minted for the handover is withdrawn (no console file, no console device)', left.files.length === 0 && left.devices.length === 0, JSON.stringify(left))
    await checkCarried(c, w, w.a, w.a, { tasks: s.tasks, notes: s.notes, pluginFiles: s.pluginFiles }, 'cancel')
    return c
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

export const TRIAL_FAILURES = ['corrupt-database', 'missing-file', 'old-version', 'undecided-path'] as const

/** The trial finds a broken copy: the switch cancels and A leads again with everything. */
export async function rehearseTrialFailure(root: string, kind: typeof TRIAL_FAILURES[number], print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const a = w.side(w.a)
  const b = w.side(w.b)
  try {
    if (!c.add(`trial ${kind}: A starts`, (await a.startServer('leader', 300_000)).ok)) return c
    const s = await seed(w, w.a, 5)
    if (!await caughtUpBeforeSwitch(c, `trial ${kind}`, w.a, w.b.standbyDir)) return c
    const first = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-promote' })
    c.add(`trial ${kind}: stopped after the copy became B's home`, first.code === 4 && fs.existsSync(w.b.home), `exit ${first.code}; ${first.out.trim().split('\n').slice(-1).join('')}`)
    if (kind === 'corrupt-database') {
      const db = path.join(w.b.home, 'tasks', 'tasks.sqlite')
      const fd = fs.openSync(db, 'r+')
      fs.writeSync(fd, randomBytes(8192), 0, 8192, 4096)
      fs.closeSync(fd)
    } else if (kind === 'missing-file') {
      fs.rmSync(path.join(w.b.home, 'notes', s.notes[0]!.rel))
    } else if (kind === 'undecided-path') {
      // A store no path rule decides (as a new one would be) still names A's home.
      fs.mkdirSync(path.join(w.b.home, 'cache'), { recursive: true })
      fs.writeFileSync(path.join(w.b.home, 'cache', 'status-reconcile.json'), JSON.stringify({ dir: path.join(w.a.home, 'workdir') }))
    } else {
      // The target job reads its own machine's entry from its own (promoted) home.
      const cfgFile = path.join(w.b.home, 'config.yaml')
      fs.chmodSync(cfgFile, 0o600)
      const cfg = YAML.parse(fs.readFileSync(cfgFile, 'utf8'))
      cfg.leader_switch.machines[1].env.WALNUT_LEADER_SWITCH_FAKE_VERSION = '0.0.1'
      cfg.leader_switch.machines[1].env[TEST_KNOBS_ENV] = '1' // the claimed version counts only with the test gate open (flow.ts gatedVersion)
      fs.writeFileSync(cfgFile, YAML.stringify(cfg))
    }
    const resumed = await w.cli(w.a.home, ['leader', 'switch', '--resume'])
    const st = readSwitchState(w.a.home)
    c.add(`trial ${kind}: the switch rolled back`, st?.step === 'rolled-back' && resumed.code === 3, `exit ${resumed.code}; why: ${st?.rollbackWhy?.slice(0, 200)}`)
    if (kind === 'undecided-path') c.add('trial undecided-path: the reason names the file, the key and the path', (st?.rollbackWhy ?? '').includes(`cache/status-reconcile.json (dir): ${path.join(w.a.home, 'workdir')}`), st?.rollbackWhy?.slice(0, 300) ?? '')
    c.add(`trial ${kind}: A leads again`, !!(await status(w, w.a))?.mayAct)
    c.add(`trial ${kind}: no marker left on A, B not running`, !readMarker(w.a.home) && !b.runningServer())
    await checkCarried(c, w, w.a, w.a, { tasks: s.tasks, notes: s.notes, pluginFiles: s.pluginFiles }, `trial ${kind}`)
    return c
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

/**
 * A home moved to another HOME prefix (B's account folder is `<root>.users/b`, sharing only a
 * string prefix with A's): A's settings, its trigger script, a task that works in the home and
 * one in a repo of A's account. After the switch the home's own places name B's home, the
 * settings B's account, the repo stays A's (the work is there), and the scan finds nothing left.
 */
export async function rehearseHomePrefix(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports, dirB: path.join(`${root}.users`, 'b') })
  const a = w.side(w.a)
  const b = w.side(w.b)
  const A = w.a.env!.HOME!
  const B = w.b.env!.HOME!
  try {
    const cfgFile = path.join(w.a.home, 'config.yaml')
    const cfg = YAML.parse(fs.readFileSync(cfgFile, 'utf8'))
    cfg.stt = { whisper_cpp_model: `${A}/models/ggml-base.bin` }
    cfg.push = { apns: { key_path: `${w.a.home}/secrets/apns.p8` } }
    fs.writeFileSync(cfgFile, YAML.stringify(cfg))
    fs.mkdirSync(path.join(w.a.home, 'triggers', 't1'), { recursive: true })
    fs.writeFileSync(path.join(w.a.home, 'triggers', 't1', 'check.sh'), `#!/bin/sh\ncat ${w.a.home}/notes/watch.md\n`)
    if (!c.add('home prefix: A starts', (await a.startServer('leader', 300_000)).ok)) return c
    const inHome = await w.api(w.a, 'POST', '/api/tasks', { title: 'works in the home', project: 'Rehearsal', cwd: w.a.home })
    const inRepo = await w.api(w.a, 'POST', '/api/tasks', { title: 'works in a repo', project: 'Rehearsal', cwd: `${A}/code/proj` })
    if (!c.add('home prefix: two tasks with folders on A', inHome.status < 300 && inRepo.status < 300, `${inHome.status} ${inRepo.status}`)) return c
    if (!await caughtUpBeforeSwitch(c, 'home prefix', w.a, w.b.standbyDir)) return c
    const sw = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id])
    const st = readSwitchState(w.a.home)
    if (!c.add('home prefix: switch A -> B completes (the trial\'s scan passed)', sw.code === 0 && st?.step === 'done', `exit ${sw.code}; ${sw.out.trim().split('\n').slice(-3).join(' | ')}`)) return c
    const cwdOf = async (id: string) => { const r = await w.api(w.b, 'GET', `/api/tasks/${id}`); return r.json?.task?.cwd ?? r.json?.cwd }
    const homeCwd = await cwdOf(inHome.json.task.id)
    const repoCwd = await cwdOf(inRepo.json.task.id)
    c.add('home prefix: the task that works in the home now works in B\'s home; the repo task keeps A\'s repo', homeCwd === w.b.home && repoCwd === `${A}/code/proj`, `home task ${homeCwd}; repo task ${repoCwd}`)
    const cfgB = YAML.parse(fs.readFileSync(path.join(w.b.home, 'config.yaml'), 'utf8'))
    c.add('home prefix: settings name B\'s account and B\'s home; standby.dir is A\'s standby folder', cfgB.stt?.whisper_cpp_model === `${B}/models/ggml-base.bin` && cfgB.push?.apns?.key_path === `${w.b.home}/secrets/apns.p8` && cfgB.standby?.dir === w.a.standbyDir,
      JSON.stringify({ stt: cfgB.stt, push: cfgB.push, standby: cfgB.standby?.dir }))
    const script = fs.readFileSync(path.join(w.b.home, 'triggers', 't1', 'check.sh'), 'utf8')
    c.add('home prefix: the trigger script reads B\'s home', script === `#!/bin/sh\ncat ${w.b.home}/notes/watch.md\n`, JSON.stringify(script))
    await checkNoOldPaths(c, w.b, w.a, 'home prefix')
    return c
  } finally {
    await a.stopServer().catch(() => {})
    await b.stopServer().catch(() => {})
  }
}

/**
 * Restarts of the leader with witnesses set up: a planned one (SIGTERM: the server releases its
 * permission) closes the outward doors for seconds; a crash (SIGKILL: no release) until the
 * dead process's record runs out at the witnesses. A routine slot due while the doors were
 * closed fires once after they open, never twice.
 */
export async function rehearseRestart(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks & { plannedMs?: number; crashMs?: number }> {
  const c = new Checks(print) as Checks & { plannedMs?: number; crashMs?: number }
  const w = makeWorld(root, { ...ports })
  const a = w.side(w.a)
  const firstActAfter = (t: number) => readMayAct(w.a.home).find((l) => l.t > t && l.mayAct && l.event !== 'door')?.t
  // The status route can say mayAct a moment before the server's lease line reaches may-act.jsonl
  // (seen at load 62): wait for the line, up to 10 s, instead of reading once.
  const waitActAfter = (t: number) => waitFor('the lease line after the restart', async () => firstActAfter(t), 10_000, 100).catch(() => undefined)
  try {
    if (!c.add('restart: A starts as the leader', (await a.startServer('leader', 300_000)).ok)) return c
    await seed(w, w.a, 2)
    await sleep(16_000) // one routine slot fires before the restarts
    // Planned: SIGTERM, the server's stop releases the permission.
    await a.stopServer()
    const released = readMayAct(w.a.home).filter((l) => l.why === 'released (planned stop)').at(-1)
    c.add('restart: the planned stop released the permission', !!released)
    const startedP = await a.startServer('leader', 120_000)
    const okP = await waitFor('A to act after the planned restart', async () => (await status(w, w.a))?.mayAct === true, 120_000).then(() => true).catch(() => false)
    const openP = released ? await waitActAfter(released.t) : undefined
    c.plannedMs = released && openP ? openP - released.t : undefined
    c.add('restart: after a planned restart the doors are closed under 5 s', startedP.ok && okP && c.plannedMs !== undefined && c.plannedMs < 5_000, `closed ${c.plannedMs ?? '?'} ms (release to the new process acting, its boot included)`)
    // Crash: SIGKILL, no release.
    const pid = a.runningServer()?.pid
    const killedAt = Date.now()
    if (pid) process.kill(pid, 'SIGKILL')
    await waitFor('A to be gone', async () => !a.runningServer(), 10_000).catch(() => null)
    const startedC = await a.startServer('leader', 120_000)
    const okC = await waitFor('A to act after the crash', async () => (await status(w, w.a))?.mayAct === true, 180_000).then(() => true).catch(() => false)
    const openC = await waitActAfter(killedAt)
    c.crashMs = openC ? openC - killedAt : undefined
    c.add('restart: after a crash the doors open again once the dead process\'s record ran out', startedC.ok && okC && c.crashMs !== undefined, `closed ${c.crashMs ?? '?'} ms`)
    // The routine: a 15 s slot came due while the doors were closed; it fires once after they open.
    await sleep(20_000)
    const calls = (await cronDoorCalls(w.a.home)).filter((l) => l.mayAct)
    const ids = calls.map((l) => l.opId)
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i)
    const afterCrash = calls.filter((l) => openC !== undefined && l.t >= openC)
    const duringClosed = calls.filter((l) => l.t > killedAt && openC !== undefined && l.t < openC)
    c.add('restart: no routine slot fired twice, none while the doors were closed, and the one due fired after they opened',
      dup.length === 0 && duringClosed.length === 0 && afterCrash.length >= 1, `${calls.length} fires, duplicates ${dup.join(',') || 'none'}, ${afterCrash.length} after the reopen`)
    return c
  } finally {
    await a.stopServer().catch(() => {})
  }
}

/** When the routine last ran, from the cron state (cron-state.json): null while it never did. */
function cronLastRun(home: string, id: string | null | undefined): number | null {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(home, 'cron-state.json'), 'utf8')) as { states?: Record<string, { lastRunAtMs?: number }> }
    return (id && state.states?.[id]?.lastRunAtMs) || null
  } catch { return null }
}

/**
 * The experiment on and no witnesses set up (its own switch on, and "every experiment on" too,
 * the worst case: since 0a42505506 "every experiment on" alone no longer turns this one on): the server boots, takes writes and fires a routine as before, and loads
 * no module of the permit or the switch but doors.ts (each door's call site imports it; it
 * imports nothing and does nothing while no checker is registered).
 */
export async function rehearseNoWitnesses(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const cfgFile = path.join(w.a.home, 'config.yaml')
  const cfg = YAML.parse(fs.readFileSync(cfgFile, 'utf8'))
  cfg.experimental.switchable_leader = true
  cfg.experimental.every_experiment = true
  delete cfg.leader_switch
  delete cfg.standby
  fs.writeFileSync(cfgFile, YAML.stringify(cfg))
  const trap = path.join(root, 'loaded-leader-modules.txt')
  fs.writeFileSync(trap, '')
  w.a.env = { ...w.a.env, WALNUT_REHEARSAL_LOAD_TRAP: trap }
  const a = w.side(w.a)
  try {
    c.add('no witnesses: A starts as before', (await a.startServer('leader', 300_000)).ok)
    const on = YAML.parse(fs.readFileSync(cfgFile, 'utf8')).experimental as Record<string, boolean>
    c.add('no witnesses: the experiment reads on (its own switch and every_experiment)', experimentalEnabled(on, 'switchable_leader') && on.every_experiment === true, JSON.stringify(on))
    const r = await w.api(w.a, 'GET', '/api/leader/status')
    c.add('no witnesses: no leader status route', r.status === 404, `status ${r.status}`)
    // The witness route of a host's service is not on a leader's app, and answers no differently than a path it never had.
    const witnessCall = await w.api(w.a, 'POST', '/host-api/witness/request', { v: 1, walnutId: 'x', witness: 'w1', request: { type: 'read' } })
    const neverHad = await w.api(w.a, 'POST', '/host-api/never-had-this', {})
    c.add('no witnesses: no witness route answers, as for a path it never had', witnessCall.status === neverHad.status && witnessCall.status !== 200 && witnessCall.status < 500, `witness ${witnessCall.status}, never had ${neverHad.status}`)
    const s = await seed(w, w.a, 3)
    const fired = await waitFor('the routine to fire', async () => cronLastRun(w.a.home, s.cronId) !== null, 90_000).then(() => true).catch(() => false)
    c.add('no witnesses: a task is created and the routine fires', s.tasks.length === 3 && fired, `${s.tasks.length} tasks, routine last ran ${cronLastRun(w.a.home, s.cronId)}`)
    const written = ['may-act.jsonl', 'switch-state.json', 'handed-over.json', 'history.json', 'promoted.json'].filter((f) => fs.existsSync(path.join(w.a.home, 'local', 'leader-switch', f)))
    c.add('no witnesses: the server wrote nothing of the permit or the switch in its home', written.length === 0, written.join(', '))
    const loaded = [...new Set(fs.readFileSync(trap, 'utf8').split('\n').filter(Boolean).map((p) => path.relative(REPO, p)))].sort()
    // doors.ts and its replica half (replica-doors.ts, which imports nothing: flag-off-imports.test.ts) are every server's.
    const doorsOnly = new Set(['doors.ts', 'replica-doors.ts'].map((f) => path.join('src', 'core', 'leader', 'switch', f)))
    c.add('no witnesses: no module of the permit or the switch was loaded but doors.ts and its replica half', loaded.every((p) => doorsOnly.has(p)), loaded.join(', ') || 'none')
    const witnessFiles = w.witnesses.map((x) => fs.readFileSync(path.join(x.dir, 'permit-record.json'), 'utf8'))
    c.add('no witnesses: the witnesses were never asked', witnessFiles.every((t) => JSON.parse(t).held === null))
    const sw = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id])
    c.add('no witnesses: the switch command refuses and changes nothing', sw.code === 1 && /leader_switch/.test(sw.out) && !fs.existsSync(w.b.home), sw.out.trim().split('\n').slice(-1).join(''))
    return c
  } finally {
    await a.stopServer().catch(() => {})
  }
}

/** The experiment off: the boot path, the doors and the CLI as before. */
export async function rehearseFlagOff(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = makeWorld(root, { ...ports })
  const cfgFile = path.join(w.a.home, 'config.yaml')
  const cfg = YAML.parse(fs.readFileSync(cfgFile, 'utf8'))
  cfg.experimental.switchable_leader = false
  fs.writeFileSync(cfgFile, YAML.stringify(cfg))
  const a = w.side(w.a)
  try {
    c.add('flag off: A starts as before', (await a.startServer('leader', 300_000)).ok)
    const r = await w.api(w.a, 'GET', '/api/leader/status')
    c.add('flag off: no leader status route', r.status === 404, `status ${r.status}`)
    // The witness route of a host's service is not on a leader's app, and answers no differently than a path it never had.
    const witnessCall = await w.api(w.a, 'POST', '/host-api/witness/request', { v: 1, walnutId: 'x', witness: 'w1', request: { type: 'read' } })
    const neverHad = await w.api(w.a, 'POST', '/host-api/never-had-this', {})
    c.add('flag off: no witness route answers, as for a path it never had', witnessCall.status === neverHad.status && witnessCall.status !== 200 && witnessCall.status < 500, `witness ${witnessCall.status}, never had ${neverHad.status}`)
    await seed(w, w.a, 2)
    // (local/leader-switch/server-leader.log is the rehearsal's own: its LocalSide started the server.)
    const written = ['may-act.jsonl', 'switch-state.json', 'handed-over.json', 'history.json'].filter((f) => fs.existsSync(path.join(w.a.home, 'local', 'leader-switch', f)))
    c.add('flag off: the server wrote nothing of the permit or the switch in its home', written.length === 0, written.join(', '))
    const sw = await w.cli(w.a.home, ['leader', 'switch', '--to', w.b.id])
    c.add('flag off: the switch command refuses and changes nothing', sw.code === 1 && /switchable_leader is off/.test(sw.out) && !fs.existsSync(w.b.home), sw.out.trim().split('\n').slice(-1).join(''))
    const witnessFiles = w.witnesses.map((x) => fs.readFileSync(path.join(x.dir, 'permit-record.json'), 'utf8'))
    c.add('flag off: the witnesses were never asked', witnessFiles.every((t) => JSON.parse(t).held === null))
    return c
  } finally {
    await a.stopServer().catch(() => {})
  }
}

/**
 * Where the large filler goes: `tracked`, under artifacts/ (the data repo tracks it, so the leader's own git
 * auto-commit writes about as much again into .git, the pressure case); `ignored`, under voice-archive/ (leader
 * data git never takes, the shape of a real home's large recordings). The small files are tracked in both.
 */
export type FillerPlace = 'tracked' | 'ignored'
export const FILLER_DIRS: Record<FillerPlace, string> = { tracked: path.join('artifacts', 'rehearsal-filler'), ignored: path.join('voice-archive', 'rehearsal-filler') }

/** Incompressible filler in a leader-data folder, so the home has a real size. */
export async function writeFiller(home: string, gb: number, log: (s: string) => void, place: FillerPlace = 'tracked'): Promise<void> {
  const dir = path.join(home, FILLER_DIRS[place])
  fs.mkdirSync(dir, { recursive: true })
  const fileMb = 256
  const files = Math.ceil((gb * 1024) / fileMb)
  const block = randomBytes(1024 * 1024)
  for (let i = 0; i < files; i++) {
    const fd = fs.openSync(path.join(dir, `blob-${i}.bin`), 'w')
    for (let j = 0; j < fileMb; j++) {
      block.writeUInt32LE(i * fileMb + j, 0) // every MiB differs, so no chunk dedupes
      fs.writeSync(fd, block)
    }
    fs.closeSync(fd)
    if (i % 10 === 0) log(`filler ${i + 1}/${files}`)
  }
  // Many small files too: a real home's notes and session files.
  const small = path.join(home, 'artifacts', 'rehearsal-small')
  for (let i = 0; i < 20_000; i++) {
    const d = path.join(small, String(i % 200))
    if (i < 200) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, `f-${i}.md`), `small file ${i}\n`)
  }
}

/** What is left of a machine's console (core/handed-over-console.ts): its console files and the console devices in its home's auth.json. */
export function consoleLeft(m: Machine): { files: string[]; devices: string[] } {
  const dir = consoleDirOfAccount(m.env?.HOME ?? m.dir)
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.endsWith('.holder.json')) : []
  let devices: string[] = []
  try {
    devices = ((JSON.parse(fs.readFileSync(path.join(m.home, 'auth.json'), 'utf8')) as { devices?: Array<{ name?: string }> }).devices ?? [])
      .map((d) => d.name ?? '').filter((n) => n.startsWith('console-'))
  } catch { /* none */ }
  return { files, devices }
}
