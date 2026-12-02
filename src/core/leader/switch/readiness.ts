/**
 * The readiness check a window starts on a host's row (Settings > Remote Hosts, "Move main Walnut here..."): the
 * switch's own checks, run in this leader server and changing nothing about who leads. Each part is a row with its
 * state and what it read; the window draws the words. The check is the command's preflight without its records
 * (switch-checks.ts): the permission here, the witnesses as this machine reads them, the begin's refusals, the new
 * leader's own check over the copy link (its copy, its disk and version, the witnesses it reaches alone), the standby
 * caught up, the sessions in the data home, and one more the command does not make: a way back, whether this machine
 * could lead again after the switch (it reaches a majority of the witnesses on its own, with the relay only where
 * leader_switch.relay_commit allows it).
 *
 * The verdict: `refused` when any row refused; `one-way` when every row passed but the way back did not, in which
 * case a window offers no switch; `ready` otherwise. A window starts no switch yet (docs/reference/leader-switch-hosts.md,
 * "Not built yet"): a ready verdict names the command that does.
 * One check at a time in this server, kept in memory until the next one.
 */
import { withDeadline } from '../../../lib/with-deadline.js'
import type { CandidateCheck, BeginChecks } from './switch-checks.js'
import type { CatchUpOutcome } from './catch-up.js'

export type ReadinessKey = 'permit' | 'witnesses-here' | 'copy' | 'witnesses-there' | 'run' | 'caught-up' | 'sessions' | 'way-back' | 'other'
export type ReadinessState = 'checking' | 'ready' | 'refused' | 'not-yet' | 'waits'

/** What a row read, for the window's words (each row fills its own part). */
export interface ReadinessFacts {
  permitState?: string
  answered?: number
  of?: number
  need?: number
  /** Witnesses holding this machine's record (witnesses-here), or reached without the host link (witnesses-there, way-back). */
  naming?: number
  alone?: number
  landedAgoS?: number | null
  drift?: number
  freeBytes?: number | null
  needBytes?: number
  version?: string
  ourVersion?: string
  catchUpMs?: number
  budgetMs?: number
  windowMs?: number
  moves?: number
  liveTurns?: number
  liveIdle?: number
  ends?: Array<{ title: string; why: string }>
  relayNeeded?: boolean
  relayCommit?: boolean
  /** How the new leader reaches this machine as a host afterwards (old-machine-reach.ts). */
  oldMachine?: string
}

export interface ReadinessRow {
  key: ReadinessKey
  state: ReadinessState
  facts?: ReadinessFacts
  /** The product's own sentence for a row that did not pass. */
  why?: string
}

export interface ReadinessCheckState {
  id: string
  /** The host row it was started on, and the machine of leader_switch.machines that is. */
  host: string
  machine: string
  startedAt: number
  finishedAt?: number
  rows: ReadinessRow[]
  verdict?: 'ready' | 'one-way' | 'refused'
}

export interface WayBackReach { answered: number; alone: number; need: number; of: number; relayNeeded: boolean; relayCommit: boolean; why?: string }

export interface ReadinessDeps {
  permit(): { machine: string; state: string; mayAct: boolean } | null
  readWitnesses(): Promise<{ answered: number; of: number; need: number; naming: number; standingHolder: string | null }>
  begin(to: string, switchId: string): Promise<BeginChecks>
  candidate(to: string, switchId: string): Promise<CandidateCheck>
  catchUp(switchId: string): Promise<CatchUpOutcome | { ok: false; why: string }>
  wayBack(): Promise<WayBackReach>
  commitWindowMs(): number
  version(): string
  newSwitchId(): string
  olderVersion(a: string | undefined, b: string | undefined): boolean
  /** A switch running from this home now (its job's lock, or a switch record mid-way), in words; null: none. */
  switchUnderWay(): string | null
  /** The whole check's deadline: a part still checking then is refused, and the next check may start. */
  deadlineMs(): number
  now(): number
  /** The check finished (its verdict set): the server keeps the verdict for a stopped switch's resume (check-verdict.ts). */
  finished?(st: ReadinessCheckState): void
}

// The order the window lists them in (the design's): the copy before the witnesses.
const ORDER: ReadinessKey[] = ['permit', 'copy', 'witnesses-here', 'witnesses-there', 'run', 'caught-up', 'sessions', 'way-back']

let current: ReadinessCheckState | null = null
let running: Promise<void> | null = null

/** The check running or last run in this server (null: none since it started). */
export function readinessCheck(): ReadinessCheckState | null {
  return current ? structuredClone(current) : null
}

/** Tests: forget the last check. */
export function resetReadinessForTests(): void {
  current = null
  running = null
}

/**
 * Start a check of `machine` (the host row `host`): the running one is returned as it is when it is of the same
 * machine; another machine's while one runs is refused.
 */
export function startReadinessCheck(host: string, machine: string, deps: ReadinessDeps): { ok: true; check: ReadinessCheckState } | { ok: false; why: string } {
  if (running && current) {
    if (current.machine === machine) return { ok: true, check: structuredClone(current) }
    return { ok: false, why: `a readiness check of ${current.host} runs now` }
  }
  const switchId = deps.newSwitchId()
  const st: ReadinessCheckState = { id: switchId, host, machine, startedAt: deps.now(), rows: ORDER.map((key) => ({ key, state: 'checking' as const })) }
  current = st
  const total = deps.deadlineMs()
  const settle = (why: string) => {
    for (const r of st.rows) if (r.state === 'checking') { r.state = 'refused'; r.why = why }
    finish(st, deps)
  }
  // One deadline for the whole check: a part that hangs (a witness read queued behind the permission's own work, a
  // link that never answers) is refused at it, and a part that answers later changes nothing (`set` ignores it).
  running = withDeadline(runChecks(st, deps).then(() => 'done' as const), total, () => 'late' as const).then(
    (r) => (r === 'late' ? settle(`not finished within ${Math.round(total / 1000)} s`) : finish(st, deps)),
    (err: unknown) => settle(err instanceof Error ? err.message : String(err)),
  ).finally(() => { running = null })
  return { ok: true, check: structuredClone(st) }
}

function set(st: ReadinessCheckState, key: ReadinessKey, state: ReadinessState, o: { facts?: ReadinessFacts; why?: string } = {}): void {
  if (st.finishedAt) return
  let row = st.rows.find((r) => r.key === key)
  if (!row) { row = { key, state }; st.rows.push(row) }
  row.state = state
  if (o.facts) row.facts = { ...row.facts, ...o.facts }
  if (o.why) row.why = o.why
  else delete row.why
}

/** More facts on a row, its state and reason kept. */
function note(st: ReadinessCheckState, key: ReadinessKey, facts: ReadinessFacts): void {
  const row = st.rows.find((r) => r.key === key)
  if (row && !st.finishedAt) row.facts = { ...row.facts, ...facts }
}

function finish(st: ReadinessCheckState, deps: ReadinessDeps): void {
  if (st.finishedAt) return
  st.finishedAt = deps.now()
  const main = st.rows.filter((r) => r.key !== 'way-back')
  st.verdict = main.some((r) => r.state === 'refused' || r.state === 'checking' || r.state === 'waits') ? 'refused'
    : st.rows.find((r) => r.key === 'way-back')?.state === 'ready' ? 'ready' : 'one-way'
  try { deps.finished?.(structuredClone(st)) } catch { /* kept for a resume only: the check stands without it */ }
}

async function runChecks(st: ReadinessCheckState, deps: ReadinessDeps): Promise<void> {
  // 1. The permission here: only the process that holds it can hand it over.
  const p = deps.permit()
  if (!p) set(st, 'permit', 'refused', { why: 'this server does not run the write permission (the experiment and leader_switch must be set when it starts)' })
  else if (p.state !== 'leading' || !p.mayAct) set(st, 'permit', 'refused', { facts: { permitState: p.state }, why: `this server may not act now (${p.state})` })
  else set(st, 'permit', 'ready', { facts: { permitState: p.state } })

  // 2. The witnesses as this machine reads them, and 8. the way back (independent of the rest): both read at once.
  const wayBack = deps.wayBack().then((w) => {
    const facts: ReadinessFacts = { answered: w.answered, alone: w.alone, need: w.need, of: w.of, relayNeeded: w.relayNeeded, relayCommit: w.relayCommit }
    if (w.why) set(st, 'way-back', 'not-yet', { facts, why: w.why })
    else if (w.alone < w.need) set(st, 'way-back', 'not-yet', { facts })
    else if (w.relayNeeded && !w.relayCommit) set(st, 'way-back', 'not-yet', { facts })
    else set(st, 'way-back', 'ready', { facts })
  }, (err: unknown) => set(st, 'way-back', 'not-yet', { why: err instanceof Error ? err.message : String(err) }))
  const w = await deps.readWitnesses().catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }))
  if ('error' in w) set(st, 'witnesses-here', 'refused', { why: w.error })
  else {
    const facts = { answered: w.answered, of: w.of, need: w.need, naming: w.naming }
    if (w.answered < w.need) set(st, 'witnesses-here', 'refused', { facts, why: `only ${w.answered} of ${w.of} witnesses answered` })
    else if (w.naming < w.need) set(st, 'witnesses-here', 'refused', { facts, why: w.standingHolder && p && w.standingHolder !== p.machine ? `the witnesses name ${w.standingHolder}, not this machine` : 'the witnesses do not agree that this machine holds the permission' })
    else set(st, 'witnesses-here', 'ready', { facts })
  }

  try {
    await linkedParts(st, deps, p)
  } catch (err) {
    // Said on the rows at once: the way back may still run up to the deadline, which must not cover this reason.
    const why = err instanceof Error ? err.message : String(err)
    for (const r of st.rows) if (r.state === 'checking' && r.key !== 'way-back') { r.state = 'refused'; r.why = why }
    throw err
  } finally {
    // A part that threw still lets the way back land before the check finishes (nothing rewrites it after).
    await wayBack
  }
}

/** Why parts 3 to 5 are not run (they reach the standby: its copy verified, a check job there, its batches), or null. */
function heldBack(st: ReadinessCheckState, deps: ReadinessDeps, p: ReturnType<ReadinessDeps['permit']>): string | null {
  const under = deps.switchUnderWay()
  if (under) { set(st, 'other', 'refused', { why: under }); return 'checked once the switch under way ends' }
  if (!p) return 'checked once this server holds the permission'
  if (rowState(st, 'permit') !== 'ready') return `checked once this server leads (it is ${p.state})`
  return null
}

async function linkedParts(st: ReadinessCheckState, deps: ReadinessDeps, p: ReturnType<ReadinessDeps['permit']>): Promise<void> {
  const to = st.machine
  const held = heldBack(st, deps, p)
  if (held) {
    for (const key of ['copy', 'witnesses-there', 'run', 'caught-up', 'sessions'] as const) set(st, key, 'waits', { why: held })
    return
  }

  // 3. The begin's refusals (no record): the trust rule and the copy link, the sessions, the host steps, the reach back.
  const begin = await deps.begin(to, st.id)
  if (!begin.ok) {
    const key: ReadinessKey = begin.code === 'home_stop_unavailable' ? 'sessions' : begin.status === 403 ? 'copy' : 'other'
    set(st, key, 'refused', { why: begin.why })
  } else {
    const pl = begin.plan
    set(st, 'sessions', 'ready', { facts: { moves: pl.moves, liveTurns: pl.live.turn, liveIdle: pl.live.idle, ends: pl.ends.map((e) => ({ title: e.title ?? e.sid, why: e.why })) } })
    if (begin.oldMachine) note(st, 'way-back', { oldMachine: begin.oldMachine })
  }

  // 4. The new leader's own check over the copy link: its copy, its disk and program, the witnesses it reaches alone.
  if (!begin.ok && begin.status === 403) {
    for (const key of ['witnesses-there', 'run'] as const) set(st, key, 'waits', { why: 'checked once the copy link stands' })
  } else {
    const c = await deps.candidate(to, st.id)
    if (!c.ok) for (const key of ['copy', 'witnesses-there', 'run'] as const) set(st, key, 'refused', { why: c.why })
    else candidateRows(st, deps, c)
  }

  // 5. Caught up: only on a copy that passed (the batches it takes are the standby's own).
  if (rowState(st, 'copy') === 'ready') {
    const u = await deps.catchUp(st.id)
    const facts: ReadinessFacts = { windowMs: deps.commitWindowMs(), ...('ms' in u ? { catchUpMs: u.ms, budgetMs: u.budgetMs } : {}) }
    set(st, 'caught-up', u.ok ? 'ready' : 'refused', { facts, ...(u.ok ? {} : { why: u.why }) })
  } else if (rowState(st, 'caught-up') === 'checking') {
    set(st, 'caught-up', 'waits', { why: 'checked once the copy is ready' })
  }
  if (rowState(st, 'sessions') === 'checking') set(st, 'sessions', 'waits', { why: begin.ok || begin.status === 403 ? 'checked once the copy link stands' : 'checked once the switch\'s own checks above pass' })
}

const NOT_REACHED = 'not checked: the new leader\'s check stopped before this part'

/**
 * The candidate's report as rows. A part is passed only when the report says so (null); a part it never reached
 * (undefined) waits, never passes, and a problem no part names refuses the check on its own row, so the window never
 * says ready where the command, which reads `ok`, would refuse.
 */
function candidateRows(st: ReadinessCheckState, deps: ReadinessDeps, c: Extract<CandidateCheck, { ok: true }>): void {
  const r = c.report
  const v = c.verify as { drift?: number; error?: string } | undefined
  const read = r.read ?? {}
  const parts = r.checks
  if (!parts) {
    // A build before the parts: its problems are its whole answer, on the copy's row.
    set(st, 'copy', r.ok ? 'waits' : 'refused', { why: r.ok ? `not checked part by part: ${st.host} runs an older Walnut (${r.version})` : r.problems.join('; ') })
    for (const key of ['witnesses-there', 'run'] as const) set(st, key, 'waits', { why: `not checked part by part: ${st.host} runs an older Walnut (${r.version})` })
    if (deps.olderVersion(r.version, deps.version())) set(st, 'run', 'refused', { facts: { version: r.version, ourVersion: deps.version() }, why: `the new leader runs ${r.version}, older than ${deps.version()} that wrote the data` })
    return
  }
  const state = (whys: Array<string | null>, ran: Array<string | null | undefined>): ReadinessState =>
    whys.some(Boolean) ? 'refused' : ran.every((x) => x === null) ? 'ready' : 'waits'
  // The copy: verified by this server over the copy link, then complete and recent as the candidate reads it.
  const copyWhy = v?.error ? `the standby copy did not verify: ${v.error}` : v?.drift ? `the standby copy had ${v.drift} path(s) changed in it directly (repaired, saved under drift/): check them first` : parts.setup || parts.copy || null
  const copyState = state([copyWhy], [parts.setup, parts.copy])
  set(st, 'copy', copyState, { facts: { landedAgoS: read.copy?.landedAgoS ?? null, ...(v?.drift ? { drift: v.drift } : {}) }, ...(copyWhy ? { why: copyWhy } : copyState === 'waits' ? { why: NOT_REACHED } : {}) })
  const reachWhy = parts.reach || null
  const reachState = state([reachWhy], [parts.reach])
  set(st, 'witnesses-there', reachState, { facts: read.reach ? { answered: read.reach.answered, alone: read.reach.alone, need: read.reach.need, of: read.reach.of } : {}, ...(reachWhy ? { why: reachWhy } : reachState === 'waits' ? { why: NOT_REACHED } : {}) })
  const older = deps.olderVersion(r.version, deps.version())
  const runWhy = [parts.server, parts.disk, older ? `the new leader runs ${r.version}, older than ${deps.version()} that wrote the data` : null].filter(Boolean).join('; ') || null
  const runState = state([runWhy], [parts.server, parts.disk])
  set(st, 'run', runState, { facts: { freeBytes: read.disk?.freeBytes ?? null, needBytes: read.disk?.needBytes ?? 0, version: r.version, ourVersion: deps.version() }, ...(runWhy ? { why: runWhy } : runState === 'waits' ? { why: NOT_REACHED } : {}) })
  // A problem the parts do not name (a build whose error names no part): the report is not ok, so neither is the check.
  if (!r.ok && ![copyState, reachState, runState].includes('refused')) set(st, 'other', 'refused', { why: r.problems.join('; ') || 'the new leader\'s check did not pass' })
}

function rowState(st: ReadinessCheckState, key: ReadinessKey): ReadinessState | undefined {
  return st.rows.find((r) => r.key === key)?.state
}
