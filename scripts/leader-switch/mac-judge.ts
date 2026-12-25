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
import { classifyProcs, compareSnapshots, isDeployRootCmd, LOG_ONLY, parseSnapshot, productionShapedWords, type FirstGate, type ProcChange, type ProcClass } from './production-watch.js'
import { isUnder, parseLsofListen, parseLsofPaths, parsePs, type ProcRow } from './mac-proc.js'
import { gateClockRefusal, parseTz, rowsInUtc, startWhen } from './mac-clock.js'
import { parseEphemeralRange } from './mac-ports.js'

export { gateClockRefusal, parseTz, startWhen, zonedWallToUtc } from './mac-clock.js'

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
   * Whether `rows[].start` is the true UTC second: ps's lstart is the Mac's local time, converted with the zone's own rules
   * (mac-clock.ts). False without a zone (an older gate, or the offset alone): then each start is the Mac's local wall time read as
   * if it were UTC, and is printed as local time, never with a Z (run c509f8 printed 19:05:59 PST as 19:05:59Z); a run refuses
   * such a gate (gateClockRefusal, in judgeMacGate).
   */
  startsUtc: boolean
  /** gate.sh ran to its end: its last lines are the end marker (`@@ end`, `complete`). False for a file that was cut, by whatever cut it. */
  complete: boolean
}

/** The end of every whole gate output (gate.sh's last section). */
const GATE_END = /(?:^|\n)@@ end\ncomplete\s*$/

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
  const tz = parseTz(g('tz'))
  return {
    os: os ?? '', arch: arch ?? '', ncpu: num(g('ncpu')), load1: num(/\{\s*([\d.]+)/.exec(g('loadavg'))?.[1]),
    memAvailBytes: (pages('free') + pages('inactive') + pages('speculative')) * pageSize,
    pressure: num(g('pressure'), 1), idlePct: idle === undefined ? null : Number(idle), diskAvailBytes: num(df[3]) * 1024,
    holdFile: g('hold').startsWith('yes') ? g('hold').split('\n').slice(1).join('\n').trim() : null, holdLines: /^\d+$/.test(g('holdlines').trim()) ? Number(g('holdlines').trim()) : null, nightFile: g('night').startsWith('yes'), hour: num(g('hour'), 12),
    cltPath: /^\//.test(g('clt')) ? g('clt') : null, tools, hostKeyKnown: num(g('hostkey'), 0) > 0, sshAgentKeys: num(g('sshagent'), 0),
    reach: (() => { const m = /^rc (\d+)(?:\n([\s\S]*))?$/.exec(g('reach').trim()); return m ? { rc: Number(m[1]), last: (m[2] ?? '').trim() } : null })(),
    home: g('home').split('\n')[0]!.trim(), user: g('user').trim(), uid: num(g('uid')), rootExists: g('root_exists').startsWith('yes'), nowMs: /^\d+$/.test(g('now_ms').trim()) ? Number(g('now_ms').trim()) : NaN,
    listeners: parseListeners(g('listeners')), rows: rowsInUtc(parsePsRows(g('ps')), tz), paths: parseLsofPaths(g('paths')), comm: g('comm').split('\n').flatMap((l) => { const m = /^\s*(\d+)\s+(.+)$/.exec(l); return m ? [{ pid: Number(m[1]), name: m[2]!.trim() }] : [] }),
    launchctl: g('launchctl'), launchAgents: g('launchagents'),
    pwLease: g('pwlease').split('\n').map((l) => l.trim()).filter(Boolean), simLock: g('simlock').trim(), ssh,
    psUnread: g('ps').split('\n').filter((l) => l.trim() && parsePsRows(l).length === 0),
    selfPid: Number.isInteger(num(g('self'))) && num(g('self')) > 1 ? num(g('self')) : null,
    root: s.has('root') ? g('root').split('\n')[0]!.trim() : null,
    runner: s.has('runner') ? (g('runner').split('\n').pop() ?? '').trim() : null,
    ephemeral: parseEphemeralRange(g('ephemeral')),
    tz,
    startsUtc: tz.zone !== null,
    complete: GATE_END.test(raw),
  }
}

const parseListeners = parseLsofListen
const parsePsRows = parsePs

/** Processes that are somebody's own test run or build on a Mac (the iOS line runs on Evan's Mac every day): the rehearsal waits for them. */
const BUSY_RE = /\b(xcodebuild|maestro|vitest|swift-build|swiftc|run-ui-tests|ios-fleet-test)\b|simctl (boot|install|launch|spawn)|playwright (test|install)|bun (run )?test|walnut-pw|--ephemeral/

/** The Mac's side of `walnut-cloud run <task> --from <dir> -- CMD`: CMD runs on clouddev, and this process waits for it. */
const CLOUD_CLIENT_RE = /^(?:(?:\/\S*\/)?(?:ba|z)?sh (?:-\S+ )*)?(?:\S*\/)?walnut-cloud run /
/** A Claude session (its text may be a prompt about a test), and a shell given its command as text. */
const SESSION_RE = /^(?:\S*\/)?claude(?: |$)|^\S*\/claude\/versions\/[^/ ]+(?: |$)/
const SHELL_TEXT_RE = /^(?:\/\S*\/)?-?(?:ba|z)?sh (?:-o [^\s-]\S* |-[a-z]+ )*-[a-z]*c /
/** A program that only reads or waits: a test's name in its text is a file or a pattern. */
const READER_RE = /^(?:\S*\/)?(?:tail|grep|egrep|rg|cat|less|sed|awk|jq|sleep) /
/**
 * Somebody else's test runs and builds on this Mac. Left out: each `walnut-cloud run` client, what it started, and what waits above it
 * (the shell or script that called it), which all name CMD in their text and do no work here. On 2026-12-24 the rehearsal waited 17
 * minutes, the last of them for such clients at 0% CPU, until the person was back. A shell or an ssh with no such client is
 * counted by its text as before: its run may be between two programs (a build before its tests). Not so a shell below a Claude
 * session: agents leave such shells polling for a result for many minutes (3 of them on 2026-12-24, with only a sleep or a tail
 * below), and what one of them runs has its own row. Should its tests start later, the run's own watch of free CPU and memory
 * answers, and the shell's end is logged only (mac-other-work.ts: below the person's own session).
 */
export function otherRuns<R extends { pid: number; ppid: number; cmd: string }>(rows: readonly R[]): R[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const chain = (r: R): R[] => { const out: R[] = []; for (let p = byPid.get(r.ppid); p && p.pid > 1 && !out.includes(p) && p !== r; p = byPid.get(p.ppid)) out.push(p); return out }
  const clients = new Set(rows.filter((r) => CLOUD_CLIENT_RE.test(r.cmd)))
  const above = new Set([...clients].flatMap(chain))
  const names = (r: R) => SESSION_RE.test(r.cmd) || READER_RE.test(r.cmd) || (SHELL_TEXT_RE.test(r.cmd) && chain(r).some((p) => SESSION_RE.test(p.cmd)))
  return rows.filter((r) => BUSY_RE.test(r.cmd) && !names(r) && !clients.has(r) && !above.has(r) && !chain(r).some((p) => clients.has(p)))
}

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

/** The runner's last line says it ended with nothing waiting. */
export const nothingWaits = (runner: string | null): boolean => /^(?:\S+Z )?runner \d+ done: nothing waits$/.test((runner ?? '').trim())
/**
 * The queue stood still from a run's first reading (taken while the run holds the freeze: F1) to a later one: it holds a deploy for this
 * freeze, or it had none and its line is still the same. A deploy asked for from there on only waits, so its waiting processes are logged
 * only (productionVerdict). A "nothing waits" of a later runner is no standing still: a deploy went through. 2026-12-24: a land comes every
 * few minutes, and one during a run would have ended it. With no later reading: the first one's own answer.
 */
export function queueStands(first: string | null, run: string | null, later: string | null = first): boolean {
  if (!run || !(heldByRunFreeze(first, run) || nothingWaits(first))) return false
  return heldByRunFreeze(later, run) || (nothingWaits(first) && later?.trim() === first?.trim())
}

/** A runner line that says a deploy is stopping or has replaced production ("deploying <sha>", "deployed <sha> ..."). */
export const runnerDeploying = (runner: string | null): boolean => /^(?:\S+Z )?deploy(?:ing|ed) /.test((runner ?? '').trim())

/**
 * One check of the gate by a stable name (mac-gate-facts.ts sends these off the Mac, never the free text): `kind` is what a failed
 * check does (refuse, wait) or `note` (said, never a failure; present only when it applies). `pids` and `n`: the only detail a
 * check carries off the Mac (the processes it names, a count), never a command line, a path or a title.
 */
export interface GateCheck { name: string; ok: boolean; kind: 'refuse' | 'wait' | 'note'; pids?: number[]; n?: number }
export interface GateVerdict { verdict: 'go' | 'wait' | 'refuse'; refuse: string[]; wait: string[]; notes: string[]; checks: GateCheck[] }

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
/** `rejudge`: the judge of evidence already made (judge-evidence.ts): an old gate's clock is judged with its fallback, not refused. */
export function judgeMacGate(f: GateFacts, o: { ownPids?: number[]; run?: string; quietBy?: string; rejudge?: boolean } = {}): GateVerdict {
  const refuse: string[] = []
  const wait: string[] = []
  const notes: string[] = []
  const checks: GateCheck[] = []
  // Each check by its name, passed or not; a failed one adds its text to refuse or wait, as before.
  const check = (kind: 'refuse' | 'wait', name: string, failed: boolean, text: () => string, extra: { pids?: number[]; n?: number } = {}) => {
    checks.push({ name, ok: !failed, kind, ...(failed ? extra : {}) })
    if (failed) (kind === 'refuse' ? refuse : wait).push(text())
  }
  const note = (name: string, text: string, extra: { pids?: number[] } = {}) => { checks.push({ name, ok: true, kind: 'note', ...extra }); notes.push(text) }
  // A cut gate has no process, listener or lock below the cut: every check on them would pass on nothing.
  check('refuse', 'gate-complete', !f.complete || f.rows.length === 0, () => (f.complete ? 'the gate lists no process at all: its ps part did not run' : 'the gate\'s output has no end marker: it was cut, or gate.sh is too old; run the gate again'))
  const clock = o.rejudge ? null : gateClockRefusal(f)
  if (!o.rejudge) check('refuse', 'clock-utc', clock !== null, () => clock!)
  const fmt = (b: number) => `${(b / GIB).toFixed(1)} GiB`
  check('refuse', 'os-macos', f.os !== 'Darwin', () => `this is ${f.os || 'not a Mac'}, not macOS`)
  check('refuse', 'arch-arm64', f.arch !== 'arm64', () => `the machine is ${f.arch || 'unknown'}; only arm64 is staged`)
  check('refuse', 'root-absent', f.rootExists, () => 'the root exists (an earlier run\'s?): clean it first')
  check('refuse', 'gate-clock-read', !Number.isFinite(f.nowMs) || f.nowMs < CLOCK_FLOOR_MS, () => 'the gate\'s clock (now_ms) could not be read: the run is timed from it and a quiet window is judged by it')
  const q = f.holdFile !== null ? ownQuietWindow(f.holdFile, o.quietBy, f.nowMs, f.holdLines) : null
  if (q && 'own' in q) note('hold-is-own-quiet-window', `~/.config/walnut/hold is this run's own quiet window (until ${q.own.until}, opened by ${q.own.by}: ${q.own.why}); it keeps other tasks off the Mac for this rehearsal`)
  else check('refuse', 'no-hold-file', q !== null, () => `~/.config/walnut/hold exists${f.holdFile ? `: ${f.holdFile.replace(/\s*\n\s*/g, ' ')}` : ''}${q && 'why' in q && q.why ? ` (${q.why})` : ''}`)
  check('refuse', 'night-quiet', f.nightFile && (f.hour >= 22 || f.hour < 8), () => `~/.config/walnut/night-quiet exists and it is ${f.hour}:00 here (22:00 to 08:00)`)
  check('refuse', 'command-line-tools', !f.cltPath, () => 'the Command Line Tools are not installed (xcode-select -p fails): a git or python3 call would open an install dialog')
  for (const t of GATE_TOOLS) check('refuse', `tool-${t}`, f.tools[t] !== true, () => `${t} is not available`)
  check('refuse', 'ssh-host-key', !f.hostKeyKnown, () => 'the ssh host key of the clouddev alias is not in known_hosts (nothing adds one)')
  check('refuse', 'memory-available', !Number.isFinite(f.memAvailBytes) || f.memAvailBytes < 3 * GIB, () => `${fmt(f.memAvailBytes)} of memory available, under 3 GiB`)
  check('refuse', 'disk-free', !Number.isFinite(f.diskAvailBytes) || f.diskAvailBytes < 9 * GIB, () => `${fmt(f.diskAvailBytes)} of disk free, under 9 GiB (3 x 3 GiB)`)
  check('refuse', 'load-read', !Number.isFinite(f.ncpu) || !Number.isFinite(f.load1), () => 'the load or the core count could not be read')
  // Any `ps` line the parser drops is a process no snapshot would see: the format changed, so the parser is fixed and tested first.
  check('refuse', 'ps-read', f.psUnread.length > 0, () => `${f.psUnread.length} ps line(s) could not be read, e.g. ${f.psUnread[0]!.trim().slice(0, 100)}`, { n: f.psUnread.length })
  // Wait, not refuse: too little CPU is free for the run's timers. The load average counts threads, not CPU: on 2026-12-23 the Mac stood at
  // 220 to 230 on 14 cores with a fifth of its CPU idle, about 8 of those threads ours, so a line on it would never open. It decides only
  // where the idle CPU could not be read. (The run is small, unlike the builds tests/setup/cpu-idle.ts holds to a load line; the operator
  // also waits for Walnut's own share of the load, host_load's ownLoadPerCpu.)
  check('wait', 'load-per-core', f.idlePct === null && Number.isFinite(f.ncpu) && Number.isFinite(f.load1) && f.load1 / f.ncpu > 4, () => `the idle CPU could not be read, and load ${f.load1} on ${f.ncpu} cores is over 4 per core`)
  check('wait', 'cpu-idle', f.idlePct !== null && f.idlePct < 20, () => `${f.idlePct}% of the CPU is idle, under 20%`, { n: f.idlePct ?? 0 })
  // Wait, not refuse: the network and the sign-in are the person's (the first real run stopped at S3 when ssh could not reach clouddev).
  check('wait', 'ssh-reach', !!f.reach && f.reach.rc !== 0, () => `the Mac's BatchMode ssh to the clouddev alias failed (${f.reach!.rc === 142 ? 'no answer in 30 s' : `exit ${f.reach!.rc}`}${f.reach!.last ? `: ${f.reach!.last.slice(0, 160)}` : ''}): the ssh master would fail`, { n: f.reach?.rc ?? 0 })
  check('wait', 'memory-pressure', f.pressure >= 2, () => `memory pressure level ${f.pressure} (warn or worse)`, { n: f.pressure })
  check('wait', 'playwright-lease', f.pwLease.length > 0, () => `a Playwright lease is held (${f.pwLease.slice(0, 2).join(', ')})`, { n: f.pwLease.length })
  check('wait', 'simulator-lock', !!f.simLock, () => `the iOS simulator lock is held (${f.simLock.split('\n')[0]!.slice(0, 80)})`)
  const own = new Set([...(o.ownPids ?? []), ...gateOwnPids(f)])
  const busy = otherRuns(f.rows).filter((r) => !own.has(r.pid)).slice(0, 4)
  checks.push({ name: 'no-other-run', ok: busy.length === 0, kind: 'wait', ...(busy.length ? { pids: busy.map((r) => r.pid) } : {}) })
  for (const r of busy) wait.push(`another run is going: pid ${r.pid} ${r.cmd.slice(0, 80)}`)
  // A deploy of the Mac's production under way at the gate (the deploy tool's own processes, the same classifier the production verdict uses) is
  // not a state to start from: the production verdict would see it as a deploy during the run. The operator reads S1 again when it ends.
  // A deploy whose every process only waits in the queue (waitingDeployKeys), with the runner's last line one of this run's freeze lines,
  // cannot touch production: a note. Any other process in its tree, or any other line, is the wait.
  const snap = gateSnapshot(f)
  const waiting = heldByRunFreeze(f.runner, o.run ?? runOfRoot(f.root)) ? waitingDeployKeys(snap) : new Set<string>()
  const deploys = deployUnderWay(f)
  const held = deploys.filter((d) => waiting.has(`${d.pid} ${d.tick}`))
  const going = deploys.filter((d) => !waiting.has(`${d.pid} ${d.tick}`))
  for (const d of held) notes.push(`a deploy waits in the Mac's deploy queue under this run's freeze (runner: ${f.runner!.slice(0, 160)}): pid ${d.pid} ${d.cmd.slice(0, 100)}`)
  if (held.length) checks.push({ name: 'deploy-waits-under-run-freeze', ok: true, kind: 'note', pids: held.map((d) => d.pid) })
  checks.push({ name: 'no-deploy-under-way', ok: going.length === 0, kind: 'wait', ...(going.length ? { pids: going.map((d) => d.pid) } : {}) })
  for (const d of going) wait.push(`a deploy of the Mac's production is under way: pid ${d.pid} ${d.cmd.slice(0, 100)}; read S1 again when it ends`)
  if (f.sshAgentKeys === 0) note('ssh-agent-empty', 'no key in the ssh agent: the master relies on the config\'s own identity or a sign-in certificate of its own; BatchMode fails if neither works')
  return { verdict: refuse.length ? 'refuse' : wait.length ? 'wait' : 'go', refuse, wait, notes, checks }
}

/** The programs the gate's `tools` part must find (gate.sh also lists perl, which no check needs). */
export const GATE_TOOLS: readonly string[] = ['codesign', 'sandbox-exec', 'ssh', 'tar', 'lsof', 'shasum', 'caffeinate']

/** The deploy-class processes (classifyProcs `deploy`, the Mac's classes) in the gate's process list, less the gate's own job. */
export function deployUnderWay(f: GateFacts): Array<{ pid: number; tick: string; cmd: string }> {
  return deployLines(gateSnapshot(f)).map((l) => { const [pid, tick, ...cmd] = l.split(' '); return { pid: Number(pid), tick: tick!, cmd: cmd.join(' ') } })
}
/** A gate as the first one (ClassifyOptions `first`); undefined when its clock and its rows' starts are not known to be the same clock. */
export const firstGate = (f: GateFacts): FirstGate | undefined => (f.startsUtc && Number.isFinite(f.nowMs) && gateClockRefusal(f) === null ? { seconds: Math.floor(f.nowMs / 1000), listening: new Set(f.listeners.map((l) => l.pid)) } : undefined)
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
/** A snapshot line's command: whole up to SNAPSHOT_CMD_MAX letters (a janitor's find runs to 500, review r2 #1), else cut and marked SNAPSHOT_CUT. */
export const SNAPSHOT_CMD_MAX = 2000
export const SNAPSHOT_CUT = ' <cut>'
const snapshotCmd = (cmd: string) => { const c = cmd.replace(/\n/g, ' '); return c.length > SNAPSHOT_CMD_MAX ? `${c.slice(0, SNAPSHOT_CMD_MAX)}${SNAPSHOT_CUT}` : c }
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
    lines.push({ pid: r.pid, line: `${r.pid} ${r.start} ${chain.join(',') || '-'} ${prog || '-'} ${kind} ${snapshotCmd(r.cmd)}` })
  }
  return lines.sort((a, b) => a.pid - b.pid).map((l) => l.line).join('\n') + (lines.length ? '\n' : '')
}

/** Programs that show a dialog or make sound, by the name of the program. A new one during the run stops it. */
export const DIALOG_PROGRAMS: readonly string[] = ['SecurityAgent', 'authorizationhost', 'UserNotificationCenter', 'CoreServicesUIAgent', 'LocalAuthenticationRemoteService', 'osascript', 'say', 'afplay', 'security']
const DIALOG_RE = new RegExp(`(^|/)(${DIALOG_PROGRAMS.join('|')})( |$)|Install Command Line Developer Tools`)

export interface DialogProc { pid: number; start: number; what: string }
/**
 * `security` draws no window itself: a keychain question is SecurityAgent's, and `security` waits for its answer. Read without a question
 * it ends at once (gh reads its token so: 5 in 10 minutes on the person's Mac, each under a second), so with the time given it counts
 * from this age on. A start more than that ahead of the clock is no young one: it counts.
 */
const KEYCHAIN_RE = /^(?:\/\S*\/)?security(?: |$)/
export const KEYCHAIN_WAITS_S = 5
/**
 * Not a shell by the text of its -c: a security agent's long script names such programs in it (2026-12-25, a compliance script on the
 * person's Mac), and one it starts has a row of its own, by its own name.
 */
const youngKeychain = (r: ProcRow, nowS: number) => KEYCHAIN_RE.test(r.cmd) && Math.abs(nowS - r.start) < KEYCHAIN_WAITS_S
/** Whether a `security` too young to count is there: the mid-run watch looks again KEYCHAIN_WAITS_S later (one that waits for an answer is still there). */
export const keychainJustAsked = (rows: ProcRow[], nowS: number): boolean => rows.some((r) => youngKeychain(r, nowS))
export const dialogShaped = (rows: ProcRow[], nowS?: number): DialogProc[] => rows.filter((r) => DIALOG_RE.test(r.cmd) && !SHELL_TEXT_RE.test(r.cmd) && !(nowS !== undefined && youngKeychain(r, nowS))).map((r) => ({ pid: r.pid, start: r.start, what: r.cmd.slice(0, 120) }))
/** The ones that were not there at the gate. */
export function newDialogs(baseline: DialogProc[], now: DialogProc[]): DialogProc[] {
  const was = new Set(baseline.map((d) => `${d.pid} ${d.start}`))
  return now.filter((d) => !was.has(`${d.pid} ${d.start}`))
}
/** The dialogs the gate's comm list holds (name only: no start key there). */
export const dialogNamesInComm = ({ comm, rows, nowMs }: Pick<GateFacts, 'comm' | 'rows' | 'nowMs'>): string[] => {
  const waiting = new Set(dialogShaped(rows, nowMs / 1000).map((d) => d.pid))
  return comm.filter((c) => DIALOG_RE.test(c.name) && (!KEYCHAIN_RE.test(c.name) || waiting.has(c.pid))).map((c) => c.name)
}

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
export const withoutTurns = (snap: string) => snap.split('\n').filter((l) => l && !/^\d+ \S+ \S+ \S+ turn /.test(l)).join('\n') + '\n'
export const turnLines = (snap: string) => snap.split('\n').filter((l) => /^\d+ \S+ \S+ \S+ turn /.test(l))
/**
 * The pids of one snapshot's Claude Code sessions, which withoutTurns drops: its `turn` lines whose program is Claude Code's own
 * (under claude/versions/, as it installs itself), for classifyProcs `sessions`. A `turn` is any command with claude or acp in it
 * (kindOf), a shell of a session or a tool named so too: only the session's own program roots one (review r2). One snapshot's
 * each: a pid that is a session in a later one may have been another process before (the Mac reuses pids).
 */
export const sessionPids = (snap: string): Set<number> => new Set(turnLines(snap).filter((l) => /\/claude\/versions\/[^/ ]+$/.test(l.split(' ')[3] ?? '')).map((l) => Number(l.split(' ')[0])))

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
const macDiff = (before: string, after: string, logOnly?: { gone: ReadonlySet<string>; added: ReadonlySet<string>; why: string }, production?: ReadonlySet<number>, runTask?: string, first?: FirstGate) => compareSnapshots(withoutTurns(before), withoutTurns(after), { mac: true, ...(first ? { first } : {}), sessions: sessionPids(before), sessionsAfter: sessionPids(after), ...(logOnly ? { logOnly } : {}), ...(production ? { production } : {}), ...(runTask ? { runTask } : {}) })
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
 * its sleep loops: scripts/lib/deploy-queue.sh, scripts/deploy-committed.sh; and the runner's dev-prod.sh, whose build is ready and which
 * holds before it stops production, dq_hold_freeze). Anything else in a deploy's tree (deploy-web.sh, a git that writes, bun, node, a
 * build, tar, launchctl, the server) is a deploy under way. tests/scripts/mac-held-deploy.test.ts holds the real scripts in a freeze and
 * judges every process they start by this shape (2026-12-24: a rehearsal waited 24 minutes for a deploy its own freeze held).
 */
const WAITING_SHAPE: readonly RegExp[] = [
  /^(?:\S*\/)?(?:ba)?sh \S*\/walnut-cloud deploy-landed [0-9a-f]{7,40}(?: [A-Za-z0-9._/-]+)?$/,
  /^(?:\S*\/)?(?:ba)?sh (?:\S*\/)?scripts\/deploy-committed\.sh(?: [0-9a-f]{7,40})?$/,
  /^(?:\S*\/)?tee (?:-a )?\S*\/\.cache\/walnut-cloud\/tmp\/[^\s/]+$/,
  /^(?:\S*\/)?sleep \d+$/,
]
export const waitingShaped = (cmd: string): boolean => WAITING_SHAPE.some((re) => re.test(cmd.trim()))
/** The waiting processes that run the queue's own shell code (the tool's deploy-landed call, deploy-committed.sh, the runner): only below them may a short utility be. */
const waitingParent = (cmd: string): boolean => WAITING_SHAPE.slice(0, 2).some((re) => re.test(cmd.trim()))
/** The runner's deploy itself, in its hold: waiting only below the runner's own call of it (runnersDeploy); its build would be a process of its own. */
const HOLDING_DEPLOY = /^(?:\S*\/)?(?:ba)?sh (?:\S*\/)?scripts\/dev-prod\.sh$/
/**
 * Whether these commands (a process's parents, nearest first) hold the runner's deploy of one commit below the runner. A deploy forced by
 * hand passes the queue and its freeze and has one deploy-committed.sh above it (its forks show the same words), so it is never waiting.
 */
const runnersDeploy = (above: string[]): boolean => {
  const i = above.findIndex((c) => /\/scripts\/deploy-committed\.sh [0-9a-f]{7,40}$/.test(c))
  return i >= 0 && above.slice(i + 1).some((c) => /\/scripts\/deploy-committed\.sh$/.test(c))
}
/** A process that ended and is not collected yet: macOS ps shows its name in parentheses, Linux in brackets. */
const ENDED = /^\([^()]+\)$|^\[[^[\]]+\]$|<defunct>$/
/** How the queue starts its runner, and tries its own new code before it goes on with it (dq_start_runner, dq_reload). */
const QUEUE_STEP = /^(?:(?:env (?:-u \S+ )*)?(?:[^\s=]+=\S* )*(?:nohup )?(?:\S*\/)?perl -e use POSIX qw\(setsid\);|bash -c set -euo pipefail; \. "\$1" _ )/
/** A look the queue takes at the repository, production's answer (`bun run - {...}` reads that JSON: dq_config_line) or the machine: none of them writes a file of production. */
const WAITING_LOOK = /^(?:\S*\/)?(?:git (?:-C \S+ )?(?:merge-base|rev-parse|rev-list|cherry|patch-id|config|diff|diff-tree|log|grep|cat-file|ls-tree|show)(?: |$)|curl (?:-H .*? )?-s |(?:lsof|sort|uniq|cksum|id|uname|sysctl|pmset|ioreg|vm_stat|memory_pressure|df|du|tee|touch)(?: |$)|(?:ba)?sh -n |bun run -(?: \{.*)?$)/
/** The short-lived utilities the queue's shell code runs while it waits (a read, a file move, a liveness check: `kill -0` only). */
const WAITING_UTILITY = /^(?:\S*\/)?(?:(?:date|cat|stat|ls|mv|rm|mkdir|printf|head|tail|awk|sed|grep|wc|tr|cut|basename|dirname|readlink|ps|pgrep|rmdir)(?: .*)?|kill -0(?: \d+)+)$/

/** The deploy processes (`pid tick`) of a Mac snapshot whose whole deploy tree (from its root, the top deploy process) has the waiting shape. */
export function waitingDeployKeys(snap: string): Set<string> {
  const procs = parseSnapshot(snap)
  const c = classifyProcs(procs, { mac: true })
  const dep = procs.filter((p) => c.get(p.pid) === 'deploy')
  const depPids = new Set(dep.map((p) => p.pid))
  // The top deploy process above a process (any class: a server a deploy started is production-shaped, never `deploy`), or undefined.
  const rootOf = (p: (typeof procs)[number]) => [p.pid, ...p.chain].filter((a) => depPids.has(a)).pop()
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  const above = (p: (typeof procs)[number]) => p.chain.map((a) => byPid.get(a)?.cmd.trim() ?? '')
  // A short utility, a look or an ended process is waiting only below the queue's own code; each process between is judged by itself, so
  // one below dev-prod.sh needs the runner's deploy too. A subshell (a `$(...)` fork) shows its parent's command line: its parent's shape.
  const waits = (p: (typeof procs)[number]) => {
    const cmd = p.cmd.trim()
    if (waitingShaped(cmd)) return true
    if (HOLDING_DEPLOY.test(cmd)) return runnersDeploy(above(p))
    return above(p).some(waitingParent) && [ENDED, WAITING_LOOK, WAITING_UTILITY, QUEUE_STEP].some((re) => re.test(cmd))
  }
  const bad = new Set(procs.filter((p) => rootOf(p) !== undefined && !waits(p)).map(rootOf))
  return new Set(dep.filter((p) => !bad.has(rootOf(p))).map((p) => `${p.pid} ${p.tick}`))
}

/**
 * Which snapshots were taken while the queue stood still under this run's freeze (their runner line: queueStands): `before`, and
 * one flag per `later` snapshot. Only when `before` and that snapshot both are, the deploys of waiting shape in them are logged only.
 */
export interface FreezeHeld { before?: boolean; later?: boolean[] }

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
 * `first`: the gate `before` was read by (firstGate): then a Walnut-worded process of no known kind is the production only when it had lasted or listened (ClassifyOptions).
 */
export function productionVerdict(before: string, later: string[], shape: DeployShape | null, ctx: { home: string; uid: string }, final = false, held: FreezeHeld = {}, production?: ReadonlySet<number>, runTask?: string, first?: FirstGate): ProductionVerdict {
  const last = later[later.length - 1] ?? before
  const none = new Set<string>()
  const waitB = held.before ? waitingDeployKeys(before) : none
  const waitOf = (i: number) => (held.before && held.later?.[i] ? waitingDeployKeys(later[i]!) : none)
  const why = "it waits in the deploy queue under this run's freeze"
  // A gone waiting process of `before` is logged only when the snapshot it is gone from is held too (a freeze ended mid-run is not).
  const diff = (i: number) => { const w = waitOf(i); return macDiff(before, later[i]!, { gone: w === none ? none : waitB, added: w, why }, production, runTask, first) }
  // Each later snapshot's diff, once (the last one is the verdict's own; any of them changing counts).
  const diffs = later.map((_, i) => diff(i))
  const d = diffs.length ? diffs[diffs.length - 1]! : macDiff(before, last, undefined, production, runTask, first)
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

export { productionPids, describeOtherWork, otherWorkChanges, type OtherWorkChange } from './mac-other-work.js'
export { judgeHostExecAnswer, promptSeen, type AnswerVerdict } from './mac-host-answer.js'
