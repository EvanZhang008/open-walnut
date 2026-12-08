/**
 * What rehearsal (b) judges about a real Mac, as pure functions over text the Mac printed (fed saved output in
 * tests/scripts/mac-judge.test.ts; the scripts that print it are real/mac/*.sh):
 *
 *   parseGate / judgeMacGate      the read-only gate before anything is made there: limits, hold files, the night, the
 *                                 machine's own load and test queue (go, WAIT, or refuse)
 *   snapshotFromRows              the production snapshot (production-watch.ts format) from `ps` rows
 *   dialogShaped / newDialogs     a process that shows a dialog or makes sound, new since the gate
 *   parseDeployShape / judgeDeploy / productionVerdict
 *                                 a production deploy of the Mac (its server and daemon replaced) is a known shape:
 *                                 the run is VOID (cleanup first, stop, report: the proof is lost, never a pass), anything
 *                                 else that changed is an ABORT (cleanup, stop, report); neither is run again (Evan: once)
 *   judgeHostExecAnswer           what a host_exec answer means to the operator: only Allow is a person's, the rest stops
 */
import { classifyProcs, compareSnapshots, isDeployRootCmd, LOG_ONLY, parseSnapshot, productionShapedWords, type ProcChange, type ProcClass } from './production-watch.js'
import { isUnder, parseLsofListen, parseLsofPaths, parsePs, type ProcRow } from './mac-proc.js'

const GIB = 1024 ** 3

// ---------------------------------------------------------------- the gate

/** `@@ name` sections of real/mac/gate.sh's output. */
export function parseSections(raw: string): Map<string, string> {
  const out = new Map<string, string>()
  let cur: string | null = null
  let buf: string[] = []
  const flush = () => { if (cur !== null) out.set(cur, buf.join('\n').trim()) }
  for (const l of raw.split('\n')) {
    const m = /^@@ (\S+)\s*$/.exec(l)
    if (m) { flush(); cur = m[1]!; buf = [] } else if (cur !== null) buf.push(l)
  }
  flush()
  return out
}

export interface GateFacts {
  os: string; arch: string; ncpu: number; load1: number; memAvailBytes: number; pressure: number; idlePct: number | null
  diskAvailBytes: number
  /** The hold file's first line (gate.sh prints that line only), or null when there is no hold file. */
  holdFile: string | null
  /** The hold file's number of lines (gate.sh `holdlines`), or null when it was not read (an older gate, or no hold file): a quiet window is exactly one line. */
  holdLines: number | null
  nightFile: boolean; hour: number; cltPath: string | null
  tools: Record<string, boolean>; hostKeyKnown: boolean; sshAgentKeys: number
  /** The gate's one BatchMode ssh to the clouddev alias: its exit and ssh's last line; null in an output from before it was made. */
  reach: { rc: number; last: string } | null
  home: string; user: string; uid: number; rootExists: boolean; nowMs: number
  listeners: Array<{ pid: number; addr: string }>; rows: ProcRow[]; paths: Map<number, { cwd?: string; exe?: string }>; comm: Array<{ pid: number; name: string }>
  launchctl: string; launchAgents: string; pwLease: string[]; simLock: string; ssh: Record<string, string>
  /** Lines of the `ps` part the parser could not read: a row the snapshots would silently miss. */
  psUnread: string[]
  /** The gate's own shell pid (`$$`), or null in an output from before it was printed. */
  selfPid: number | null
  /** The Mac's ephemeral port range (`net.inet.ip.portrange.first` and `.last`), or null in an output from before it was read. */
  ephemeral: [number, number] | null
  /** The run root the gate was given (`ROOT`, /private/tmp/wrb-<run>), or null in an output from before it was printed. */
  root: string | null
  /** The last line of the Mac's deploy-queue runner.log ('' when the file is missing or empty), or null in an output from before it was read. */
  runner: string | null
  /** The Mac's time zone (gate.sh `tz`: `date +%z` and the zone /etc/localtime names), each null when not printed (an older gate). */
  tz: { offsetS: number | null; zone: string | null }
  /**
   * Whether `rows[].start` is the true UTC second: ps's lstart is the Mac's local time, converted with the zone's own rules (or the
   * offset alone). False with neither (an older gate): then each start is the Mac's local wall time read as if it were UTC, and is
   * printed as local time, never with a Z (run c509f8 printed 19:05:59 PST as 19:05:59Z).
   */
  startsUtc: boolean
}

/** The offset (seconds east of UTC) of `zone` at the UTC second `t`. */
function zoneOffsetAt(t: number, zone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(t * 1000)).map((x) => [x.type, x.value]))
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)) / 1000 - t
}
/** The UTC second of a wall time in `zone` (`wall`: that wall time's fields read as UTC), by the zone's rules at that time. */
export function zonedWallToUtc(wall: number, zone: string): number {
  const first = wall - zoneOffsetAt(wall, zone)
  const off = zoneOffsetAt(first, zone)
  return wall - off
}
const validZone = (z: string): boolean => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true } catch { return false } }
/** gate.sh's `tz` part: `+HHMM` or `-HHMM`, then the path /etc/localtime links to (`.../zoneinfo/<Area>/<City>`). */
export function parseTz(text: string): { offsetS: number | null; zone: string | null } {
  const [first, second] = text.split('\n').map((l) => l.trim())
  const m = /^([+-])(\d\d)(\d\d)$/.exec(first ?? '')
  const offsetS = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60) : null
  const z = /\/zoneinfo\/([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*)$/.exec(second ?? '')?.[1] ?? null
  return { offsetS, zone: z && validZone(z) ? z : null }
}
/**
 * The rows with their start as the true UTC second. parsePs read the lstart text with this computer's zone; its wall fields are
 * taken back from that zone and converted with the Mac's zone (or offset). With neither, the wall time read as UTC (see startsUtc).
 */
function rowsInUtc(rows: ProcRow[], tz: { offsetS: number | null; zone: string | null }): ProcRow[] {
  return rows.map((r) => {
    const d = new Date(r.start * 1000)
    const wall = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) / 1000
    const start = tz.zone ? zonedWallToUtc(wall, tz.zone) : tz.offsetS !== null ? wall - tz.offsetS : wall
    return { ...r, start }
  })
}

const num = (s: string | undefined, d = NaN) => { const n = Number((s ?? '').trim()); return Number.isFinite(n) ? n : d }

export function parseGate(raw: string): GateFacts {
  const s = parseSections(raw)
  const g = (k: string) => s.get(k) ?? ''
  const pageSize = num(/page size of (\d+) bytes/.exec(g('vm_stat'))?.[1], 16384)
  const pages = (k: string) => num(new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'm').exec(g('vm_stat'))?.[1], 0)
  const df = g('df').split('\n')[1]?.trim().split(/\s+/) ?? []
  const idle = /([\d.]+)% idle/.exec(g('cpu'))?.[1]
  const [os, arch] = g('uname').split(/\s+/)
  const tools: Record<string, boolean> = {}
  for (const l of g('tools').split('\n')) { const m = /^(\S+)=(yes|no)$/.exec(l.trim()); if (m) tools[m[1]!] = m[2] === 'yes' }
  const ssh: Record<string, string> = {}
  for (const l of g('ssh').split('\n')) { const i = l.indexOf(' '); if (i > 0) ssh[l.slice(0, i)] = l.slice(i + 1).trim() }
  return {
    os: os ?? '', arch: arch ?? '', ncpu: num(g('ncpu')), load1: num(/\{\s*([\d.]+)/.exec(g('loadavg'))?.[1]),
    memAvailBytes: (pages('free') + pages('inactive') + pages('speculative')) * pageSize,
    pressure: num(g('pressure'), 1), idlePct: idle === undefined ? null : Number(idle), diskAvailBytes: num(df[3]) * 1024,
    holdFile: g('hold').startsWith('yes') ? g('hold').split('\n').slice(1).join('\n').trim() : null, holdLines: /^\d+$/.test(g('holdlines').trim()) ? Number(g('holdlines').trim()) : null, nightFile: g('night').startsWith('yes'), hour: num(g('hour'), 12),
    cltPath: /^\//.test(g('clt')) ? g('clt') : null, tools, hostKeyKnown: num(g('hostkey'), 0) > 0, sshAgentKeys: num(g('sshagent'), 0),
    reach: (() => { const m = /^rc (\d+)(?:\n([\s\S]*))?$/.exec(g('reach').trim()); return m ? { rc: Number(m[1]), last: (m[2] ?? '').trim() } : null })(),
    home: g('home').split('\n')[0]!.trim(), user: g('user').trim(), uid: num(g('uid')), rootExists: g('root_exists').startsWith('yes'), nowMs: /^\d+$/.test(g('now_ms').trim()) ? Number(g('now_ms').trim()) : NaN,
    listeners: parseListeners(g('listeners')), rows: rowsInUtc(parsePsRows(g('ps')), parseTz(g('tz'))), paths: parseLsofPaths(g('paths')), comm: g('comm').split('\n').flatMap((l) => { const m = /^\s*(\d+)\s+(.+)$/.exec(l); return m ? [{ pid: Number(m[1]), name: m[2]!.trim() }] : [] }),
    launchctl: g('launchctl'), launchAgents: g('launchagents'),
    pwLease: g('pwlease').split('\n').map((l) => l.trim()).filter(Boolean), simLock: g('simlock').trim(), ssh,
    psUnread: g('ps').split('\n').filter((l) => l.trim() && parsePsRows(l).length === 0),
    selfPid: Number.isInteger(num(g('self'))) && num(g('self')) > 1 ? num(g('self')) : null,
    root: s.has('root') ? g('root').split('\n')[0]!.trim() : null,
    runner: s.has('runner') ? (g('runner').split('\n').pop() ?? '').trim() : null,
    ephemeral: (() => { const [lo, hi] = g('ephemeral').split(/\s+/).map(Number); return Number.isInteger(lo) && Number.isInteger(hi) && lo! > 1024 && hi! >= lo! && hi! <= 65535 ? [lo!, hi!] as [number, number] : null })(),
    tz: parseTz(g('tz')),
    startsUtc: (() => { const t = parseTz(g('tz')); return t.zone !== null || t.offsetS !== null })(),
  }
}

const parseListeners = parseLsofListen
const parsePsRows = parsePs

/** Processes that are somebody's own test run or build on a Mac (the iOS line runs on Evan's Mac every day): the rehearsal waits for them. */
const BUSY_RE = /\b(xcodebuild|maestro|vitest|swift-build|swiftc|run-ui-tests|ios-fleet-test)\b|simctl (boot|install|launch|spawn)|playwright (test|install)|bun (run )?test|walnut-pw|--ephemeral/

/** The run id of a run root (/private/tmp/wrb-<run>); null for the placeholder root of a first gate (wrb-none) or anything else. */
export function runOfRoot(root: string | null): string | null {
  const m = /^\/private\/tmp\/wrb-([A-Za-z0-9]+)$/.exec(root ?? '')
  return m && m[1] !== 'none' ? m[1]! : null
}

/**
 * Whether the runner's last line (scripts/lib/deploy-queue.sh's own dq_log lines, with their UTC stamp) says a deploy waits on THIS
 * run's freeze (F1: deploy-freeze.sh start 45 "leader-switch drill <run>") before it touches production: one of exactly two lines,
 *   deploys are frozen (leader-switch drill <run>): the deploy waits until ...
 *   the deploy's build is ready; it waits for a freeze (leader-switch drill <run>) to end at ...
 * Any other line (another run's freeze, "deploying", "deployed", "the freeze ended", none) is not.
 */
export function heldByRunFreeze(runner: string | null, run: string | null): boolean {
  if (!runner || !run || !/^[A-Za-z0-9]+$/.test(run)) return false
  const why = `\\(leader-switch drill ${run}\\)`
  return new RegExp(`^(?:\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z )?(?:deploys are frozen ${why}: the deploy waits until |the deploy's build is ready; it waits for a freeze ${why} to end at )`).test(runner.trim())
}

/** A runner line that says a deploy is stopping or has replaced production ("deploying <sha>", "deployed <sha> ..."). */
export const runnerDeploying = (runner: string | null): boolean => /^(?:\S+Z )?deploy(?:ing|ed) /.test((runner ?? '').trim())

export interface GateVerdict { verdict: 'go' | 'wait' | 'refuse'; refuse: string[]; wait: string[]; notes: string[] }

/** What the "Mac quiet window" tool writes on the first line of ~/.config/walnut/hold: the window's end and the task that opened it (its id's first 8 characters). */
export interface QuietWindow { untilMs: number; until: string; by: string; why: string }

const QUIET_WINDOW_RE = /^walnut-cloud quiet window until (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})Z, opened by ([0-9a-f-]{8,}): (.+)$/
const QUIET_WINDOW_START = /^walnut-cloud quiet window\b/
/** A gate clock before this is not a clock (an empty or broken `now_ms`): never inside a window. */
const CLOCK_FLOOR_MS = Date.UTC(2026, 0, 1)

/**
 * The quiet window a hold file's first line says, or null. Strict: the whole line must be exactly the tool's line, with a real
 * calendar date and an id of at least 8 hex or dash characters. A line that was edited in any way is not one.
 */
export function parseQuietWindow(line: string): QuietWindow | null {
  const m = QUIET_WINDOW_RE.exec(line)
  if (!m) return null
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [number, number, number, number, number]
  const at = new Date(Date.UTC(y, mo - 1, d, h, mi))
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d || at.getUTCHours() !== h || at.getUTCMinutes() !== mi) return null
  return { untilMs: at.getTime(), until: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}Z`, by: m[6]!, why: m[7]! }
}

/**
 * Whether a hold file is this run's own quiet window: `own` when it is (the person's tool kept others off the Mac for this very
 * rehearsal), else why not. Own = the line is exactly a quiet window, `by` is the run's own task id (the tool writes its first 8
 * characters), and the gate's own clock is still inside the window.
 */
export function ownQuietWindow(hold: string, by: string | undefined, nowMs: number, lines: number | null): { own: QuietWindow } | { why: string } {
  const w = parseQuietWindow(hold)
  if (w && lines !== 1) return { why: lines === null ? 'a quiet window, but the gate did not count the hold file\'s lines (an older gate.sh), so more may follow it' : `the hold file has ${lines} lines: a quiet window is one line, so someone added to it` }
  if (!w) return { why: QUIET_WINDOW_START.test(hold) ? 'it starts like a quiet window but cannot be read as one (edited?), so it is not taken as this run\'s own' : '' }
  if (!by || !/^[0-9a-f-]{8,}$/.test(by)) return { why: 'a quiet window, but this plan names no task of its own to compare its opener with' }
  if (!by.startsWith(w.by)) return { why: `a quiet window opened by another task (${w.by}; this run's is ${by.slice(0, 8)})` }
  if (!Number.isFinite(nowMs) || nowMs < CLOCK_FLOOR_MS || nowMs >= w.untilMs) return { why: `this run's quiet window, but it ended at ${w.until} (the gate's clock: ${Number.isFinite(nowMs) && nowMs >= CLOCK_FLOOR_MS ? `${new Date(nowMs).toISOString().slice(0, 16).replace('T', ' ')}Z` : 'unreadable'})` }
  return { own: w }
}

/**
 * The limits of rehearsal (b) on a Mac: refused below them, WAIT while someone else's run or a busy machine is there.
 * `quietBy` is the rehearsal's own task id (the plan's `task`): a hold file that is exactly this task's quiet window, still open by
 * the gate's own clock, is a note; any other hold (or any hold when `quietBy` is absent) refuses.
 */
export function judgeMacGate(f: GateFacts, o: { ownPids?: number[]; run?: string; quietBy?: string } = {}): GateVerdict {
  const refuse: string[] = []
  const wait: string[] = []
  const notes: string[] = []
  const fmt = (b: number) => `${(b / GIB).toFixed(1)} GiB`
  if (f.os !== 'Darwin') refuse.push(`this is ${f.os || 'not a Mac'}, not macOS`)
  if (f.arch !== 'arm64') refuse.push(`the machine is ${f.arch || 'unknown'}; only arm64 is staged`)
  if (f.rootExists) refuse.push('the root exists (an earlier run\'s?): clean it first')
  if (!Number.isFinite(f.nowMs) || f.nowMs < CLOCK_FLOOR_MS) refuse.push('the gate\'s clock (now_ms) could not be read: the run is timed from it and a quiet window is judged by it')
  if (f.holdFile !== null) {
    const q = ownQuietWindow(f.holdFile, o.quietBy, f.nowMs, f.holdLines)
    if ('own' in q) notes.push(`~/.config/walnut/hold is this run's own quiet window (until ${q.own.until}, opened by ${q.own.by}: ${q.own.why}); it keeps other tasks off the Mac for this rehearsal`)
    else refuse.push(`~/.config/walnut/hold exists${f.holdFile ? `: ${f.holdFile.replace(/\s*\n\s*/g, ' ')}` : ''}${q.why ? ` (${q.why})` : ''}`)
  }
  if (f.nightFile && (f.hour >= 22 || f.hour < 8)) refuse.push(`~/.config/walnut/night-quiet exists and it is ${f.hour}:00 here (22:00 to 08:00)`)
  if (!f.cltPath) refuse.push('the Command Line Tools are not installed (xcode-select -p fails): a git or python3 call would open an install dialog')
  for (const t of ['codesign', 'sandbox-exec', 'ssh', 'tar', 'lsof', 'shasum', 'caffeinate']) if (f.tools[t] !== true) refuse.push(`${t} is not available`)
  if (!f.hostKeyKnown) refuse.push('the ssh host key of the clouddev alias is not in known_hosts (nothing adds one)')
  if (!Number.isFinite(f.memAvailBytes) || f.memAvailBytes < 3 * GIB) refuse.push(`${fmt(f.memAvailBytes)} of memory available, under 3 GiB`)
  if (!Number.isFinite(f.diskAvailBytes) || f.diskAvailBytes < 9 * GIB) refuse.push(`${fmt(f.diskAvailBytes)} of disk free, under 9 GiB (3 x 3 GiB)`)
  if (!Number.isFinite(f.ncpu) || !Number.isFinite(f.load1)) refuse.push('the load or the core count could not be read')
  // Any `ps` line the parser drops is a process no snapshot would see: the format changed, so the parser is fixed and tested first.
  if (f.psUnread.length) refuse.push(`${f.psUnread.length} ps line(s) could not be read, e.g. ${f.psUnread[0]!.trim().slice(0, 100)}`)
  // Wait, not refuse: the machine is busy with its own work (the repo's gates: tests/setup/cpu-idle.ts, a load line of 2 per core, a backstop of 4).
  if (Number.isFinite(f.ncpu) && Number.isFinite(f.load1) && f.load1 / f.ncpu > 4) wait.push(`load ${f.load1} on ${f.ncpu} cores is over 4 per core`)
  if (f.idlePct !== null && f.idlePct < 20) wait.push(`${f.idlePct}% of the CPU is idle, under 20%`)
  // Wait, not refuse: the network and the sign-in are the person's (the first real run stopped at S3 when ssh could not reach clouddev).
  if (f.reach && f.reach.rc !== 0) wait.push(`the Mac's BatchMode ssh to the clouddev alias failed (${f.reach.rc === 142 ? 'no answer in 30 s' : `exit ${f.reach.rc}`}${f.reach.last ? `: ${f.reach.last.slice(0, 160)}` : ''}): the ssh master would fail`)
  if (f.pressure >= 2) wait.push(`memory pressure level ${f.pressure} (warn or worse)`)
  if (f.pwLease.length) wait.push(`a Playwright lease is held (${f.pwLease.slice(0, 2).join(', ')})`)
  if (f.simLock) wait.push(`the iOS simulator lock is held (${f.simLock.split('\n')[0]!.slice(0, 80)})`)
  const own = new Set([...(o.ownPids ?? []), ...gateOwnPids(f)])
  const busy = f.rows.filter((r) => !own.has(r.pid) && BUSY_RE.test(r.cmd)).slice(0, 4)
  for (const r of busy) wait.push(`another run is going: pid ${r.pid} ${r.cmd.slice(0, 80)}`)
  // A deploy of the Mac's production under way at the gate (the deploy tool's own processes, the same classifier the production verdict uses) is
  // not a state to start from: the production verdict would see it as a deploy during the run. The operator reads S1 again when it ends.
  // A deploy whose every process only waits in the queue (waitingDeployKeys), with the runner's last line one of this run's freeze lines,
  // cannot touch production: a note. Any other process in its tree, or any other line, is the wait.
  const snap = gateSnapshot(f)
  const waiting = heldByRunFreeze(f.runner, o.run ?? runOfRoot(f.root)) ? waitingDeployKeys(snap) : new Set<string>()
  for (const d of deployUnderWay(f)) if (waiting.has(`${d.pid} ${d.tick}`)) notes.push(`a deploy waits in the Mac's deploy queue under this run's freeze (runner: ${f.runner!.slice(0, 160)}): pid ${d.pid} ${d.cmd.slice(0, 100)}`)
  else wait.push(`a deploy of the Mac's production is under way: pid ${d.pid} ${d.cmd.slice(0, 100)}; read S1 again when it ends`)
  if (f.sshAgentKeys === 0) notes.push('no key in the ssh agent: the master relies on the config\'s own identity or a sign-in certificate of its own; BatchMode fails if neither works')
  return { verdict: refuse.length ? 'refuse' : wait.length ? 'wait' : 'go', refuse, wait, notes }
}

/** The deploy-class processes (classifyProcs `deploy`, the Mac's classes) in the gate's process list, less the gate's own job. */
export function deployUnderWay(f: GateFacts): Array<{ pid: number; tick: string; cmd: string }> {
  return deployLines(gateSnapshot(f)).map((l) => { const [pid, tick, ...cmd] = l.split(' '); return { pid: Number(pid), tick: tick!, cmd: cmd.join(' ') } })
}
/** The production snapshot of a gate's process list, less the gate's own job. */
export const gateSnapshot = (f: GateFacts): string => snapshotFromRows(f.rows, { uid: f.uid, selfPid: -1, paths: f.paths, ownPids: gateJobPids(f) })

/**
 * The gate's own processes: its shell, every parent of it (the host_exec job that ran it, whose command line is the gate's
 * whole text and so names what BUSY_RE looks for) and every child (its ps). The first real gates waited on themselves.
 */
export function gateOwnPids(f: Pick<GateFacts, 'rows' | 'selfPid'>): number[] {
  const self = f.selfPid
  if (self === null) return []
  const parentOf = new Map(f.rows.map((r) => [r.pid, r.ppid]))
  const out = new Set<number>([self])
  // Its parents, up to launchd (not included).
  for (let p = parentOf.get(self); p !== undefined && p > 1 && !out.has(p); p = parentOf.get(p)) out.add(p)
  // Its children and theirs: a row whose parent chain reaches the gate's shell (never a sibling under one of its parents).
  const under = (pid: number): boolean => { for (let p = parentOf.get(pid), n = 0; p !== undefined && p > 1 && n < 64; p = parentOf.get(p), n++) if (p === self) return true; return false }
  for (const r of f.rows) if (under(r.pid)) out.add(r.pid)
  return [...out]
}

/**
 * The gate's own host_exec job as the production snapshots must leave it out: the gate's shell, the wrapper shells above it (at most
 * three; never a process of the production's own shape, so never the server that carried the job: gateOwnPids climbs to launchd
 * and would hide the production itself), and everything below it. Without it each gate's own job showed as a production change.
 */
export function gateJobPids(f: Pick<GateFacts, 'rows' | 'selfPid' | 'paths'>): number[] {
  const self = f.selfPid
  if (self === null) return []
  const byPid = new Map(f.rows.map((r) => [r.pid, r]))
  const shaped = (pid: number) => productionShapedWords([f.paths.get(pid)?.exe ?? '', ...(byPid.get(pid)?.cmd.split(' ').slice(0, 3) ?? [])])
  const out = new Set<number>([self])
  for (let p = byPid.get(self)?.ppid, n = 0; p !== undefined && p > 1 && n < 3 && byPid.has(p) && !out.has(p) && !shaped(p); p = byPid.get(p)!.ppid, n++) out.add(p)
  const under = (pid: number): boolean => { for (let p = byPid.get(pid)?.ppid, n = 0; p !== undefined && p > 1 && n < 64; p = byPid.get(p)?.ppid, n++) if (p === self) return true; return false }
  for (const r of f.rows) if (under(r.pid)) out.add(r.pid)
  return [...out]
}

/** The made-up ports that a listener of the Mac already holds (the run picks others), or any of the never ports. */
export const NEVER_PORTS: readonly number[] = [3456, 3457, 3491]
export function portsHeld(f: GateFacts, ports: number[]): number[] {
  const held = new Set(f.listeners.map((l) => Number(l.addr.slice(l.addr.lastIndexOf(':') + 1))))
  return ports.filter((p) => held.has(p) || NEVER_PORTS.includes(p))
}

// ---------------------------------------------------------------- snapshots and dialogs

export const kindOf = (cmd: string): 'turn' | 'service' | null => (/claude|acp/.test(cmd) ? 'turn' : /walnut|daemon-linux-|daemon-darwin-/i.test(cmd) ? 'service' : null)

/**
 * real/snapshot.sh's output for these rows: this account's Walnut-shaped processes that are not the rehearsal's (under
 * `root`, or `also`, by cwd or program), one line each: `<pid> <start> <parents or -> <program or -> <kind> <command>`.
 */
export function snapshotFromRows(rows: ProcRow[], o: { uid: number; selfPid: number; root?: string; also?: string[]; paths?: Map<number, { cwd?: string; exe?: string }>; ownPids?: readonly number[] }): string {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const own = new Set(o.ownPids ?? [])
  const skipRoots = [o.root, ...(o.also ?? [])].filter((x): x is string => !!x).map((x) => x.replace(/\/+$/, ''))
  // Every process of a deploy's tree is listed, whatever its name (its sleep, its build, its scripts): the waiting shape is judged on all of them.
  const deployRoots = new Set(rows.filter((r) => r.uid === o.uid && isDeployRootCmd(r.cmd)).map((r) => r.pid))
  const inDeploy = (r: ProcRow) => { for (let a: number | undefined = r.pid, n = 0; a !== undefined && a > 1 && n < 64; a = byPid.get(a)?.ppid, n++) if (deployRoots.has(a)) return true; return false }
  const lines: Array<{ pid: number; line: string }> = []
  for (const r of rows) {
    if (r.uid !== o.uid || r.pid === o.selfPid || r.ppid === o.selfPid || own.has(r.pid)) continue
    const e = o.paths?.get(r.pid)
    if (skipRoots.some((d) => isUnder(e?.cwd, d) || isUnder(e?.exe, d))) continue
    const kind = kindOf(r.cmd.slice(0, 300)) ?? (inDeploy(r) ? 'service' : null)
    if (!kind) continue
    const chain: number[] = []
    for (let a = r.ppid; a > 1 && byPid.has(a) && !chain.includes(a); a = byPid.get(a)!.ppid) chain.push(a)
    if (!chain.length && r.ppid > 1) chain.push(r.ppid)
    const prog = (e?.exe ?? r.cmd.split(' ')[0] ?? '').replace(/ /g, '?')
    lines.push({ pid: r.pid, line: `${r.pid} ${r.start} ${chain.join(',') || '-'} ${prog || '-'} ${kind} ${r.cmd.replace(/\n/g, ' ').slice(0, 300)}` })
  }
  return lines.sort((a, b) => a.pid - b.pid).map((l) => l.line).join('\n') + (lines.length ? '\n' : '')
}

/** Programs that show a dialog or make sound, by the name of the program. A new one during the run stops it. */
export const DIALOG_PROGRAMS: readonly string[] = ['SecurityAgent', 'authorizationhost', 'UserNotificationCenter', 'CoreServicesUIAgent', 'LocalAuthenticationRemoteService', 'osascript', 'say', 'afplay', 'security']
const DIALOG_RE = new RegExp(`(^|/)(${DIALOG_PROGRAMS.join('|')})( |$)|Install Command Line Developer Tools`)

export interface DialogProc { pid: number; start: number; what: string }
export const dialogShaped = (rows: ProcRow[]): DialogProc[] => rows.filter((r) => DIALOG_RE.test(r.cmd)).map((r) => ({ pid: r.pid, start: r.start, what: r.cmd.slice(0, 120) }))
/** The ones that were not there at the gate. */
export function newDialogs(baseline: DialogProc[], now: DialogProc[]): DialogProc[] {
  const was = new Set(baseline.map((d) => `${d.pid} ${d.start}`))
  return now.filter((d) => !was.has(`${d.pid} ${d.start}`))
}
/** The dialogs the gate's comm list holds (name only: no start key there). */
export const dialogNamesInComm = (comm: GateFacts['comm']): string[] => comm.filter((c) => DIALOG_RE.test(c.name)).map((c) => c.name)

// ---------------------------------------------------------------- the Mac's production deploy

/**
 * The shape of a deploy of the Mac's production (a fact of that machine, so the patterns are in a file the lead gives:
 * `--real-production-update <file>`, design/mac-production-update.txt). One `<kind> <glob>` a line (`#` starts a note):
 *   replaces <glob>   a production program that may be replaced: each one running before is running again after (the
 *                     server, the daemon, walnut-net), and the old process may be gone;
 *   helper <glob> [word]  a program the deploy runs for a while (a shell, git, bun, a build); new only, with `word` in its
 *                     command when given;
 * Globs are absolute, no `..`, `*` within one name, a final `/**`, and `{home}` and `{uid}`.
 */
export interface DeployShape { replaces: string[]; helpers: Array<{ glob: string; word?: string }> }

export function parseDeployShape(text: string): DeployShape {
  const r: DeployShape = { replaces: [], helpers: [] }
  for (const l of text.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'))) {
    const [kind, g, w, ...more] = l.split(/\s+/)
    const plain = (g ?? '').replace(/\{home\}|\{uid\}/g, 'x').replace(/\/\*\*$/, '/x')
    if (!g || !(g.startsWith('/') || g.startsWith('{home}/')) || g.split('/').includes('..') || /[?[\]{}\\]|\*\*/.test(plain) || more.length || (kind === 'replaces' && w)) throw new Error(`a production-deploy line must be "<replaces|helper> <absolute plain glob> [word]" (only *, a final /**, {home}, {uid}): ${l}`)
    if (kind === 'replaces') r.replaces.push(g)
    else if (kind === 'helper') r.helpers.push({ glob: g, ...(w ? { word: w } : {}) })
    else throw new Error(`a production-deploy line must start with replaces or helper: ${l}`)
  }
  if (!r.replaces.length) throw new Error('a production-deploy file needs at least one "replaces" line (the server and the daemon)')
  return r
}

const esc = (x: string) => x.replace(/[.+^$()|/\\]/g, '\\$&')
function globRe(g: string, home: string, uid: string): RegExp {
  const deep = g.endsWith('/**')
  const body = (deep ? g.slice(0, -3) : g).split(/(\{home\}|\{uid\}|\*)/).map((x) => (x === '{home}' ? esc(home) : x === '{uid}' ? esc(uid) : x === '*' ? '[^/]*' : esc(x))).join('')
  return new RegExp(`^${body}${deep ? '/.+' : ''}$`)
}

export interface DeployVerdict { shape: boolean; why: string[] }

/** Mac snapshots without the session CLIs (Evan's own `claude` runs come and go all day: logged, never a change). */
const withoutTurns = (snap: string) => snap.split('\n').filter((l) => l && !/^\d+ \S+ \S+ \S+ turn /.test(l)).join('\n') + '\n'
export const turnLines = (snap: string) => snap.split('\n').filter((l) => /^\d+ \S+ \S+ \S+ turn /.test(l))

/**
 * Whether every change of the production from `before` through `later` is a deploy of its own: (1) a process gone (not a
 * logged-only one) runs a program of a `replaces` line; (2) a new one (judged at its first snapshot) runs a `replaces`
 * program or is a `helper`; (3) with `final`, each `replaces` program that ran before runs again, as many as before.
 */
export function judgeDeploy(before: string, later: string[], shape: DeployShape, ctx: { home: string; uid: string }, final: boolean): DeployVerdict {
  const why: string[] = []
  const b = parseSnapshot(withoutTurns(before))
  const lastText = withoutTurns(later[later.length - 1] ?? before)
  const last = parseSnapshot(lastText)
  const key = (p: { pid: number; tick: string }) => `${p.pid} ${p.tick}`
  const rep = shape.replaces.map((g) => globRe(g, ctx.home, ctx.uid))
  // The gate's snapshot has no program path (it is the first word of the command line) and the agent's has the real one (lsof): a
  // glob matches either, so the baseline and the later snapshots are judged alike.
  const named = (p: { program: string; cmd: string }) => [p.program, p.cmd.split(' ')[0] ?? '']
  const isRep = (p: { program: string; cmd: string }) => rep.some((re) => named(p).some((n) => re.test(n)))
  const helpers = shape.helpers.map((h) => ({ re: globRe(h.glob, ctx.home, ctx.uid), word: h.word }))
  const lastKeys = new Set(last.map(key))
  const bKeys = new Set(b.map(key))
  const cb = classifyProcs(b, { mac: true })
  // The deploy tool's own processes (classifyProcs `deploy`) are the deploy itself: part of its shape, coming or going.
  const ofDeploy = (c: ProcClass | undefined) => c !== undefined && (LOG_ONLY.has(c) || c === 'deploy')
  for (const p of b) if (!lastKeys.has(key(p)) && !ofDeploy(cb.get(p.pid)) && !isRep(p)) why.push(`gone, not a program the deploy replaces: ${key(p)} ${p.cmd.slice(0, 120)}`)
  const seen = new Set<string>()
  for (const snap of later) {
    const procs = parseSnapshot(withoutTurns(snap))
    const c = classifyProcs(procs, { mac: true })
    for (const p of procs) {
      if (bKeys.has(key(p)) || seen.has(key(p))) continue
      seen.add(key(p))
      if (ofDeploy(c.get(p.pid))) continue
      const help = helpers.some((h) => named(p).some((n) => h.re.test(n)) && (!h.word || p.cmd.split(/\s+/).includes(h.word)))
      if (!isRep(p) && !help) why.push(`new, not the deploy's shape: ${key(p)} ${p.cmd.slice(0, 120)}`)
    }
  }
  if (final) {
    for (const g of shape.replaces) {
      const re = globRe(g, ctx.home, ctx.uid)
      const was = b.filter((p) => named(p).some((n) => re.test(n))).length
      const now = last.filter((p) => named(p).some((n) => re.test(n))).length
      if (was !== now) why.push(`${g}: ${was} running before, ${now} after`)
    }
  }
  return { shape: why.length === 0, why }
}

/** Two Mac snapshots compared the way the production verdict does: without the session CLIs of the person's own work, with the Mac's classes. */
const macDiff = (before: string, after: string, logOnly?: { gone: ReadonlySet<string>; added: ReadonlySet<string>; why: string }, production?: ReadonlySet<number>) => compareSnapshots(withoutTurns(before), withoutTurns(after), { mac: true, ...(logOnly ? { logOnly } : {}), ...(production ? { production } : {}) })
/** The deploy tool's deploy processes (classifyProcs `deploy`) in a Mac snapshot, one line each. */
export const deployLines = (snap: string): string[] => { const procs = parseSnapshot(snap); const c = classifyProcs(procs, { mac: true }); return procs.filter((p) => c.get(p.pid) === 'deploy').map((p) => `${p.pid} ${p.tick} ${p.cmd}`) }

/** `changed`: every production process that came or went and is not logged only, in any later snapshot (once each), for the detail. */
export interface ProductionVerdict { kind: 'same' | 'void' | 'abort'; lines: string[]; why: string[]; changed?: ProcChange[] }

/**
 * The decision a changed production process leads to: `same` (only logged-only changes), `void` (every change has the
 * Mac deploy's shape: cleanup first, stop, report; the run proves nothing and is not run again), or `abort` (anything else:
 * cleanup, stop, tell the lead). Without a shape every change is an abort. The difference is only what is reported.
 */
/**
 * The waiting shape: the only processes a deploy that waits in the Mac's deploy queue runs (a land's queued call, the queue's runner in
 * its sleep loops: scripts/lib/deploy-queue.sh, scripts/deploy-committed.sh). Anything else in a deploy's tree (deploy-web.sh,
 * dev-prod.sh, bun, node, git, a build, tar, launchctl, the server) is a deploy under way.
 */
const WAITING_SHAPE: readonly RegExp[] = [
  /^(?:\S*\/)?(?:ba)?sh \S*\/walnut-cloud deploy-landed [0-9a-f]{7,40}(?: [A-Za-z0-9._/-]+)?$/,
  /^(?:\S*\/)?(?:ba)?sh (?:\S*\/)?scripts\/deploy-committed\.sh(?: [0-9a-f]{7,40})?$/,
  /^(?:\S*\/)?tee (?:-a )?\S*\/\.cache\/walnut-cloud\/tmp\/[^\s/]+$/,
  /^(?:\S*\/)?sleep \d+$/,
]
export const waitingShaped = (cmd: string): boolean => WAITING_SHAPE.some((re) => re.test(cmd.trim()))
/** The waiting processes that run the queue's own shell code (the tool's deploy-landed call, deploy-committed.sh, the runner): only their children may be a short utility. */
const waitingParent = (cmd: string): boolean => WAITING_SHAPE.slice(0, 2).some((re) => re.test(cmd.trim()))
/** The short-lived utilities the queue's shell code runs while it waits (a read, a file move, a liveness check: `kill -0` only). */
const WAITING_UTILITY = /^(?:\S*\/)?(?:(?:date|cat|stat|ls|mv|rm|mkdir|printf|head|tail|awk|sed|grep|wc|tr|cut|basename|dirname|readlink|ps|pgrep)(?: .*)?|kill -0(?: \d+)+)$/

/** The deploy processes (`pid tick`) of a Mac snapshot whose whole deploy tree (from its root, the top deploy process) has the waiting shape. */
export function waitingDeployKeys(snap: string): Set<string> {
  const procs = parseSnapshot(snap)
  const c = classifyProcs(procs, { mac: true })
  const dep = procs.filter((p) => c.get(p.pid) === 'deploy')
  const depPids = new Set(dep.map((p) => p.pid))
  // The top deploy process above a process (any class: a server a deploy started is production-shaped, never `deploy`), or undefined.
  const rootOf = (p: (typeof procs)[number]) => [p.pid, ...p.chain].filter((a) => depPids.has(a)).pop()
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  // A short utility, or a subshell (a `$(...)` fork shows its parent's command line), is waiting only as the child of a waiting parent.
  const waits = (p: (typeof procs)[number]) => {
    if (waitingShaped(p.cmd)) return true
    const parent = p.chain[0] === undefined ? undefined : byPid.get(p.chain[0])
    return parent !== undefined && waitingParent(parent.cmd) && (WAITING_UTILITY.test(p.cmd.trim()) || p.cmd.trim() === parent.cmd.trim())
  }
  const bad = new Set(procs.filter((p) => rootOf(p) !== undefined && !waits(p)).map(rootOf))
  return new Set(dep.filter((p) => !bad.has(rootOf(p))).map((p) => `${p.pid} ${p.tick}`))
}

/**
 * Which snapshots were taken under this run's freeze (their runner line one of its two freeze lines: heldByRunFreeze): `before`, and
 * one flag per `later` snapshot. Only when `before` and that snapshot both are, the deploys of waiting shape in them are logged only.
 */
export interface FreezeHeld { before?: boolean; later?: boolean[] }

/**
 * A start second as text: true UTC with a Z, or (`local`: a start that is the Mac's wall time read as UTC, GateFacts.startsUtc false)
 * that wall time said to be the Mac's local time.
 */
export function startWhen(t: string, local: boolean): string {
  if (!/^\d+$/.test(t)) return t
  const iso = new Date(Number(t) * 1000).toISOString().replace(/\.000Z$/, 'Z')
  return local ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} (the Mac's local time)` : iso
}

/**
 * The production processes that came or went, compact, for a FAIL's detail: `went: pid 102 started 2026-12-03T08:00:05Z <program> [class]`,
 * at most `max`, then how many more.
 */
export function describeChanged(changed: readonly ProcChange[], max = 6, o: { local?: boolean } = {}): string {
  const when = (t: string) => startWhen(t, o.local === true)
  const one = (c: ProcChange) => `${c.sign === '+' ? 'came' : 'went'}: pid ${c.pid} started ${when(c.tick)} ${c.program.slice(0, 120)} [${c.cls}]`
  return [...changed.slice(0, max).map(one), ...(changed.length > max ? [`${changed.length - max} more`] : [])].join(' | ')
}

/**
 * `production`: the pids that held a production port (3456, 3457, 3491) at a gate (productionPids): with it, a Walnut-shaped process
 * that is not the production (classifyProcs `other-work`) is logged only, and otherWorkChanges names it. Without it, as before.
 */
export function productionVerdict(before: string, later: string[], shape: DeployShape | null, ctx: { home: string; uid: string }, final = false, held: FreezeHeld = {}, production?: ReadonlySet<number>): ProductionVerdict {
  const last = later[later.length - 1] ?? before
  const none = new Set<string>()
  const waitB = held.before ? waitingDeployKeys(before) : none
  const waitOf = (i: number) => (held.before && held.later?.[i] ? waitingDeployKeys(later[i]!) : none)
  const why = "it waits in the deploy queue under this run's freeze"
  // A gone waiting process of `before` is logged only when the snapshot it is gone from is held too (a freeze ended mid-run is not).
  const diff = (i: number) => { const w = waitOf(i); return macDiff(before, later[i]!, { gone: w === none ? none : waitB, added: w, why }, production) }
  // Each later snapshot's diff, once (the last one is the verdict's own; any of them changing counts).
  const diffs = later.map((_, i) => diff(i))
  const d = diffs.length ? diffs[diffs.length - 1]! : macDiff(before, last, undefined, production)
  // A change seen in any snapshot counts, even when the processes came back by the last one (a deploy that already ended).
  const everChanged = diffs.some((x) => x.abort.length > 0)
  // A deploy of the Mac's production under way in any snapshot, the gate's included (one still building at the end changed
  // nothing yet, but the freeze did not hold): never `same`, unless it only waits under this run's freeze in that snapshot.
  const tagged = [{ s: before, w: later.every((_, i) => waitOf(i) !== none) ? waitB : none }, ...later.map((s, i) => ({ s, w: waitOf(i) }))]
  const all = [...new Set(tagged.flatMap(({ s, w }) => deployLines(s).map((l) => `${w.has(l.split(' ').slice(0, 2).join(' ')) ? 'w' : 'd'} ${l}`)))]
  const deploying = [...new Set(all.filter((l) => l.startsWith('d ')).map((l) => l.slice(2)))]
  const waiting = [...new Set(all.filter((l) => l.startsWith('w ')).map((l) => l.slice(2)))].filter((l) => !deploying.includes(l)).map((l) => `deploy waits under this run's freeze (logged only): ${l}`)
  if (!d.abort.length && !everChanged && !deploying.length) return { kind: 'same', lines: [...d.lines, ...waiting], why: [] }
  const lines = [...d.lines, ...waiting, ...deploying.map((l) => `deploy under way: ${l}`)]
  const seen = new Set<string>()
  const changed = diffs.flatMap((x) => x.aborted).filter((c) => { const k = `${c.sign} ${c.pid} ${c.tick}`; return seen.has(k) ? false : (seen.add(k), true) })
  if (!shape) return { kind: 'abort', lines, changed, why: ['no production-deploy shape was given, so every change of a production process is an abort', ...(deploying.length ? ['the Mac\'s deploy tool ran a deploy during the run'] : [])] }
  const j = judgeDeploy(before, later, shape, ctx, final)
  return j.shape ? { kind: 'void', lines, why: [], changed } : { kind: 'abort', lines, why: j.why, changed }
}

/** The pids that hold a production port (NEVER_PORTS) in these gates: the production server (and whatever else holds one). */
export function productionPids(...gates: Array<Pick<GateFacts, 'listeners'>>): Set<number> {
  return new Set(gates.flatMap((g) => g.listeners.filter((l) => NEVER_PORTS.includes(Number(l.addr.slice(l.addr.lastIndexOf(':') + 1)))).map((l) => l.pid)))
}

/** What a process of other work is, by its command line (for the NOTE that names it). */
export function describeOtherWork(cmd: string, program: string): string {
  const task = /\/\.local\/state\/open-walnut\/tasks\/([0-9a-z]{8})[0-9a-z-]*\//.exec(cmd)?.[1]
  if (task) return `another task's host_exec job (task ${task})`
  if (/^ssh: .*\[mux\]$/.test(cmd.trim())) return 'an ssh control master ([mux])'
  const verb = /(?:^|\s)\S*\/walnut-cloud (\S+)/.exec(cmd)?.[1]
  if (verb) return `walnut-cloud ${verb} (the Mac's own pipeline)`
  const tool = /(?:^|\s|\/)walnut tools call (?:--\S+ )*([A-Za-z0-9_.-]+)/.exec(cmd)?.[1]
  if (tool) return `a Walnut CLI call (walnut tools call ${tool})`
  if (/(^|\/)walnut-dtach /.test(cmd)) return 'a Walnut terminal session (walnut-dtach)'
  return `a Walnut-shaped process (${program.slice(program.lastIndexOf('/') + 1) || cmd.split(' ')[0]})`
}

/** One process of other work that came or went (otherWorkChanges), with what it is. */
export interface OtherWorkChange { sign: '+' | '-'; pid: number; tick: string; cmd: string; what: string }
/** Every process of other work (classifyProcs `other-work`, with `production`) that came or went from `before` through `later`, once each. */
export function otherWorkChanges(before: string, later: string[], production: ReadonlySet<number>): OtherWorkChange[] {
  if (!production.size) return []
  const out: OtherWorkChange[] = []
  const seen = new Set<string>()
  const b = parseSnapshot(withoutTurns(before))
  const cb = classifyProcs(b, { mac: true, production })
  const key = (p: { pid: number; tick: string }) => `${p.pid} ${p.tick}`
  const bKeys = new Set(b.map(key))
  const add = (sign: '+' | '-', p: (typeof b)[number]) => { const k = `${sign} ${key(p)}`; if (seen.has(k)) return; seen.add(k); out.push({ sign, pid: p.pid, tick: p.tick, cmd: p.cmd, what: describeOtherWork(p.cmd, p.program) }) }
  for (const snap of later) {
    const procs = parseSnapshot(withoutTurns(snap))
    const c = classifyProcs(procs, { mac: true, production })
    const keys = new Set(procs.map(key))
    for (const p of b) if (!keys.has(key(p)) && cb.get(p.pid) === 'other-work') add('-', p)
    for (const p of procs) if (!bKeys.has(key(p)) && c.get(p.pid) === 'other-work') add('+', p)
  }
  return out
}

// ---------------------------------------------------------------- host_exec answers

export type AnswerVerdict = { kind: 'ok' } | { kind: 'needs-allow'; why: string } | { kind: 'busy'; why: string } | { kind: 'stop'; why: string }

/**
 * What an answer of host_exec means to the operator. The only thing that is a person's is the one Allow of the first call
 * (403 exec_grant_required). Every other prompt, dialog or refusal stops the run (cleanup, report): never allow_prompts,
 * never a retry. A busy host (429) is a wait, not a prompt.
 */
export function judgeHostExecAnswer(answer: unknown): AnswerVerdict {
  const parsed = typeof answer === 'string' ? (() => { try { return JSON.parse(answer) as unknown } catch { return answer } })() : answer
  // What the command printed (`output`) is not the host's answer about it: a process list holds words like Keychain, a log holds
  // numbers like 409. The words of the answer itself are read; the output only for an exit 97 (the screen gate's own).
  const rest = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>), output: undefined } : parsed
  const text = (() => { try { return typeof rest === 'string' ? rest : JSON.stringify(rest ?? '') } catch { return String(rest) } })()
  if (/exec_grant_required/.test(text)) return { kind: 'needs-allow', why: 'the first call of this task on that host asks Evan to allow it (a letter): the one tap that is his' }
  const stop: Array<[RegExp, string]> = [
    [/may[_ ]?prompt/i, 'host_exec refused a command that could put a password or permission dialog on the screen (409 may_prompt)'],
    [/makes[_ ]?sound/i, 'host_exec refused a command that makes sound (409 makes_sound)'],
    [/foreground[_ ]?input/i, 'host_exec refused a command that sends input to the front window (409 foreground_input)'],
    [/screen[_ ]?gate[_ ]?files/i, 'host_exec refused a line that writes the screen gate files (409 screen_gate_files)'],
    [/screen[_ ]?in[_ ]?use/i, 'the screen gate refused the line: somebody is at the Mac (exit 97, screen_in_use)'],
    [/"status"\s*:\s*"blocked"|\bblocked\b.{0,40}dialog|found waiting at a dialog/i, 'a run was found waiting at a dialog and was stopped (blocked)'],
    [/allow[_ ]?prompts/i, 'the answer asks for allow_prompts: that is Evan\'s to give, never ours'],
    [/\bkeychain\b|\bpassword\b.{0,30}\b(dialog|prompt)\b|\bpermission\b.{0,30}\b(dialog|prompt)\b/i, 'the answer names a Keychain, password or permission dialog'],
    [/"(code|status)"\s*:\s*"?40[39]"?|\bHTTP 40[39]\b|^\s*(error:?\s*)?40[39]\b/i, 'host_exec answered 403 or 409 in a form this check does not know'],
  ]
  for (const [re, why] of stop) if (re.test(text)) return { kind: 'stop', why }
  if (/"(code|status)"\s*:\s*"?429"?|\b429\b|host_busy|"error"\s*:\s*"busy"/.test(text)) return { kind: 'busy', why: 'the host is busy (429): wait and ask again, it is no prompt' }
  // Fail closed: only an affirmative success shape is fine. An empty answer (the CLI wrote its refusal to stderr), a failure
  // object, or any shape this check does not know stops the run, and the operator reads it.
  if (text.trim() === '' || text === '""' || text === 'null') return { kind: 'stop', why: 'an empty answer: a refusal may have gone to stderr; read it before anything else runs' }
  const o = parsed
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { kind: 'stop', why: 'an answer that is not a host_exec answer object (read it)' }
  const r = o as Record<string, unknown>
  if (r.ok === false || r.success === false || ('error' in r && r.error) || (typeof r.code === 'number' && r.code >= 400) || (typeof r.status === 'number' && r.status >= 400)) return { kind: 'stop', why: `a failure answer: ${text.slice(0, 160)}` }
  const success = ['jobId', 'job_id', 'exitCode', 'exit_code', 'output', 'state', 'nextOffset'].some((k) => k in (parsed as Record<string, unknown>))
  return success ? { kind: 'ok' } : { kind: 'stop', why: `an answer of an unknown shape (no job id, exit code or output): ${text.slice(0, 160)}` }
}

/** What a process listing says about a prompt on the Mac at the end of a step: the operator's check between steps. */
export const promptSeen = (baseline: DialogProc[], rows: ProcRow[]): string[] => newDialogs(baseline, dialogShaped(rows)).map((d) => `${d.what} (pid ${d.pid})`)
