/**
 * The evidence of a run on a real Mac: where it may be kept (never in a repository: nat.txt holds the Mac's own addresses),
 * and what the operator's saved after-state says about the Mac once the cleanup is done (real/mac/judge-evidence.ts prints it).
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { describeChanged, dialogNamesInComm, dialogShaped, gateJobPids, firstGate, judgeMacGate, newDialogs, nothingWaits, otherWorkChanges, type OtherWorkChange, parseDeployShape, parseGate, productionPids, productionVerdict, queueStands, runnerDeploying, runOfRoot, snapshotFromRows, startWhen, NEVER_PORTS, type DeployShape, type GateFacts } from './mac-judge.js'
import { isUnder } from './mac-proc.js'
import { sortWritten } from './production-watch.js'
import { denyFolders, judgeSelfTest } from './mac-sandbox.js'
import { byOperatorStep, crashReportsOf, MAC_RUN_WRITABLE_OUTSIDE_ROOT, MAC_USER_TEMP, macCrashReportFile, macPipelinePatterns, macPrefFile, macRunCrashReport, macServiceWritten, prefNamesRun, operatorStepTimes, OPERATOR_STEP_WINDOW_S, selfTestDecoys, SELFTEST_WRITE_DECOY, selftestRefusedPref, selftestRefusedWrite, splitMtimes, tempGroups, splitPipelineCounts } from './mac-written.js'

const REPO = path.resolve(import.meta.dirname, '../..')

/** Why a folder may not hold the evidence of a Mac run (inside this repo, or any git work tree), or null. */
export function evidenceInRepo(dir: string): string | null {
  let at = path.resolve(dir)
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at)
  const real = (() => { try { return fs.realpathSync(at) } catch { return at } })()
  const repo = (() => { try { return fs.realpathSync(REPO) } catch { return REPO } })()
  if (real === repo || real.startsWith(`${repo}${path.sep}`)) return `inside this repository (${repo})`
  try {
    const top = execFileSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (top) return `inside the git work tree ${top}`
  } catch { /* not in a work tree */ }
  return null
}

const IPV4 = /\b(?!127\.|0\.0\.0\.0)\d{1,3}(?:\.\d{1,3}){3}\b/
/** An IPv6 address (or a hardware address) written out: four or more hex groups. `::1` and a time of day (three groups) are not one. */
const IPV6 = /\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}\b/i
const address = (t: string) => IPV4.test(t) || IPV6.test(t.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/g, ''))
const EVIDENCE_DIR = /(^|\/)(evidence|mac-rehearsal)\//
/**
 * Paths that must never be tracked: nat.txt, a file named like an address, and a text file under an evidence folder that
 * holds an IPv4 address other than loopback (`read` returns a file's text, null when unreadable). A path under tests/ with
 * fixtures is not an evidence folder.
 */
export function trackedEvidenceProblems(paths: string[], read: (p: string) => string | null): string[] {
  const out: string[] = []
  for (const p of paths) {
    const base = path.basename(p)
    if (base === 'nat.txt') out.push(`${p}: nat.txt holds the Mac's addresses`)
    else if (address(base)) out.push(`${p}: a file named like an address`)
    else if (EVIDENCE_DIR.test(p) && /\.(txt|log|json)$/.test(p) && !p.startsWith('tests/')) {
      const t = read(p)
      if (t && address(t)) out.push(`${p}: an evidence file with an address in it`)
    }
  }
  return out
}

/**
 * `launchctl list` without the Spotlight workers that the system starts and ends on its own: exactly the two worker families with a
 * UUID tail, `com.apple.mdworker.shared.<uuid>` and `com.apple.mdworker.single.<arch>.<uuid>` (run 31b55c: two `single.arm64` came),
 * nothing else.
 */
const SPOTLIGHT_WORKER = /^com\.apple\.mdworker\.(?:shared|single\.(?:arm64e?|x86_64))\.[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i
export const stableLaunchctl = (list: string): string => list.split('\n').filter((l) => !SPOTLIGHT_WORKER.test((l.split('\t').pop() ?? '').trim())).join('\n')

/**
 * launchd before and after, by job label: a label that came or went (but the Spotlight workers above) is a change; a job that kept
 * its label but whose pid or last exit status changed is the system running its own job (run 312589, 2026-12-06: com.apple.iCloudHelper
 * went from pid 87175 to "-", an Apple agent ending on its own) and is listed only. A job the run installed or removed has a new or a
 * missing label, which this still sees. A kept job is still a change when its last exit status went from 0 (or none) to another, or
 * when its label names Walnut (`failed`).
 * An application's GUI job (`application.<bundle id>.<n>.<n>`, not Walnut's) that came, went, or whose pid or status changed is the
 * person opening or quitting an app while the run ran (run c7a0ba: an app quit), listed in `apps` for a NOTE (a dialog the run
 * shows is newDialogs' own check). Any other new or gone job, Walnut's own desktop program changing or new, and
 * ~/Library/LaunchAgents changing stay a change.
 */
export function compareLaunchctl(before: string, after: string): { ok: boolean; added: string[]; removed: string[]; restarted: string[]; failed: string[]; apps: string[] } {
  const jobs = (list: string) => {
    const m = new Map<string, string>()
    for (const l of stableLaunchctl(list).split('\n')) {
      const t = l.replace(/\r$/, '')
      if (!t.trim()) continue
      const f = t.split('\t')
      const label = (f.length >= 3 ? f.slice(2).join('\t') : t).trim()
      // `launchctl list`'s own header line, when the gate's sort keeps it.
      if (label === 'Label' && f[0] === 'PID') continue
      m.set(label, `${f[0] ?? ''}\t${f[1] ?? ''}`)
    }
    return m
  }
  const b = jobs(before)
  const a = jobs(after)
  const added = [...a.keys()].filter((k) => !b.has(k)).sort()
  const removed = [...b.keys()].filter((k) => !a.has(k)).sort()
  const changed = [...a.keys()].filter((k) => b.has(k) && b.get(k) !== a.get(k)).sort()
  const say = (k: string) => `${k} (${b.get(k)!.replace('\t', ' ')} -> ${a.get(k)!.replace('\t', ' ')})`
  // Still a change (review r1): a job that ended with an error it did not have before (its last exit status 0 or none, now
  // another), and any change of a job whose label names Walnut: the run must not crash or restart either.
  const status = (v: string) => v.split('\t')[1] ?? ''
  const app = (k: string) => /^application\./.test(k) && !/walnut/i.test(k)
  const failed = changed.filter((k) => !app(k) && ['0', '-', ''].includes(status(b.get(k)!)) && !['0', '-', ''].includes(status(a.get(k)!)))
  const walnut = changed.filter((k) => /walnut/i.test(k))
  const bad = [...new Set([...failed, ...walnut])].sort()
  const gone = removed.filter((k) => !app(k))
  const came = added.filter((k) => !app(k))
  const apps = [...added.filter(app).map((k) => `${k} (new)`), ...removed.filter(app).map((k) => `${k} (gone)`), ...changed.filter(app).map(say)]
  return { ok: came.length === 0 && gone.length === 0 && bad.length === 0, added: came, removed: gone, restarted: changed.filter((k) => !bad.includes(k) && !app(k)).map(say), failed: bad.map(say), apps }
}

/**
 * Whether every one of the run's `run` denials (sandbox-denials.txt's own section, which must list them all) is a read, a program or a
 * connection: none tried to write a file or a preference. A refused read says nothing about who wrote a file, so it does not take away
 * the proof that a file outside the root is none of the run's (run 3c7e5e: 20 refused reads, connections and programs made 205 files of
 * other work "of unknown source"). They stay a FAIL of their own (sandbox-no-run-denials). An operation this does not know counts as a write.
 */
export function runDenialsAreNoWrites(t: string, run: number): boolean {
  const m = /^--- the run's denials\n([\s\S]*?)(?=^--- |(?![\s\S]))/m.exec(t)
  const ops = (m?.[1] ?? '').split('\n').filter((l) => l.trim() !== '').map((l) => /\) deny\(\d+\) +(\S+)/.exec(l)?.[1] ?? '?')
  return ops.length === run && ops.every((op) => /^(?:file-read|process-exec|network-outbound)/.test(op))
}

/**
 * sandbox-denials.sh's counts (C2). Passes only when the run's own processes (the pid list, and their followed children) were denied
 * nothing, and the self test's own denials of S5 were seen in the same log (else the log reading saw nothing the sandbox surely
 * denied, and a 0 would mean nothing). The denials of a run-shaped process the pid list does not hold, on the production's paths or
 * ports, are not a finding: on a real Mac the person's own sandboxed sessions and other apps are denied those all day. They are
 * counted in `unattributed` for a NOTE and listed (unattributedLines) for a person to read.
 */
export function judgeSandboxDenials(t: string): { ok: boolean; detail: string; unattributed: number; noWrite?: boolean } {
  const num = (re: RegExp) => { const m = re.exec(t); return m ? Number(m[1]) : null }
  const run = num(/^run denials:\s*(\d+)\s*$/m)
  const procs = num(/^run processes:\s*(\d+)\s*$/m)
  const recorded = num(/^run processes recorded:\s*(\d+)\s*$/m)
  const byCwd = num(/^run processes by cwd:\s*(\d+)\s*$/m)
  const loose = num(/^unattributed run-shaped denials of production paths or ports:\s*(\d+)\s*$/m)
  const self = num(/^self test denials seen:\s*(\d+)\s*$/m)
  const un = loose ?? 0
  if (run === null) return { ok: false, unattributed: un, detail: 'no "run denials:" in sandbox-denials.txt (an old count of every app\'s sandbox does not say what the run did)' }
  if (!procs) return { ok: false, unattributed: un, detail: 'the run\'s pid list was empty or missing: a count of 0 would mean nothing' }
  // Processes taken by their cwd alone may be none of the run's sandboxed ones (an unsandboxed wrapper): no recorded pid is the empty case.
  if (recorded === null) return { ok: false, unattributed: un, detail: 'sandbox-denials.txt has no count of the recorded run processes (an older run-pids.sh or sandbox-denials.sh): the empty case cannot be told apart' }
  if (recorded === 0) return { ok: false, unattributed: un, detail: `the run recorded no pid of its own (${byCwd ?? 0} by their cwd only): a count of 0 denials would mean nothing` }
  if (loose === null || self === null) return { ok: false, unattributed: un, detail: 'sandbox-denials.txt has no count of the unattributed run-shaped denials or of the self test\'s (an older sandbox-denials.sh)' }
  if (self === 0) return { ok: false, unattributed: un, detail: `the log shows none of the self test's own denials (S5's decoys): the denial count cannot be trusted, 0 or not (${run} run, ${loose} unattributed)` }
  return { ok: run === 0, noWrite: run === 0 || runDenialsAreNoWrites(t, run), unattributed: loose, detail: `${run} denial(s) of ${procs} run process(es) (${recorded} recorded, ${byCwd ?? 0} by their cwd); ${self} self test denial(s) seen` }
}

/** The unattributed denials' raw lines of sandbox-denials.txt (what judge-evidence.ts writes to unattributed.txt), at most 50, each cut at 300 letters. */
export function unattributedLines(t: string): string[] {
  const m = /^--- unattributed run-shaped denials\n([\s\S]*?)(?=^--- |(?![\s\S]))/m.exec(t)
  const raw = m ? m[1]!.split('\n').filter((l) => l.trim() !== '').slice(0, 50).map((l) => l.slice(0, 300)) : []
  // Every one, grouped by sandbox-denials.sh (its section header line kept, so a reader sees what the columns are).
  const g = /^(--- unattributed run-shaped denials, grouped[^\n]*)\n([\s\S]*?)(?=^--- |(?![\s\S]))/m.exec(t)
  const grouped = g ? [g[1]!, ...g[2]!.split('\n').filter((l) => l.trim() !== '').slice(0, 200).map((l) => l.slice(0, 320))] : []
  return [...raw, ...grouped]
}

export interface EvidenceFiles { [name: string]: string | undefined }
/**
 * `note`: a line for a person to read, never a pass or a fail (ok is true). `id`: the check's stable name, the only part of it the
 * judge prints off the Mac (judge-evidence.ts: its name and detail name the Mac's processes and files, and stay in judge.txt there).
 */
export interface EvidenceCheck { id: string; name: string; ok: boolean; detail: string; void?: boolean; note?: boolean; files?: string[]; filesFile?: string }

/** The tunnel ports of a run (the driver's tunnels.txt lines `forward <port>:` and `reverse <port>:`), one per line. */
export const runPortsOf = (tunnels: string): number[] => [...tunnels.matchAll(/(?:forward|reverse) (\d+):/g)].map((m) => Number(m[1]))
/** The judge's --run-ports for a run's tunnels.txt: its ports, `none` for a file that names none, `unreadable` (which the judge refuses) for no file. */
export function runPortsFlag(file: string): string {
  try { return `--run-ports ${[...new Set(runPortsOf(fs.readFileSync(file, 'utf8')))].join(',') || 'none'}` } catch { return '--run-ports unreadable' }
}

/**
 * What the operator's saved files say after the run (preflight.txt is the gate before, post.txt the same gate script after the
 * cleanup, cleanup.txt C1's output, written-since.txt the Mac walk, tunnels.txt the driver's, selftest.txt prepare.sh's).
 */
export function judgeMacEvidence(f: EvidenceFiles, o: { deploy?: DeployShape | null; known?: RegExp[]; during?: string[]; task?: string; runPorts?: number[] } = {}): EvidenceCheck[] {
  const out: EvidenceCheck[] = []
  const add = (id: string, name: string, ok: boolean, detail: string, isVoid = false) => out.push({ id, name, ok, detail, ...(isVoid ? { void: true } : {}) })
  const missing = ['preflight.txt', 'post.txt', 'cleanup.txt', 'written-since.txt'].filter((n) => f[n] === undefined)
  if (missing.length) { add('files-saved', 'mac: the operator saved the four files (preflight, post, cleanup, written-since)', false, `missing: ${missing.join(', ')}`); return out }
  const before = parseGate(f['preflight.txt']!)
  const after = parseGate(f['post.txt']!)
  // A gate cut short holds no process, listener or launchd line below the cut: every comparison would pass on nothing.
  const cutGates = [['preflight.txt', before], ['post.txt', after]].filter(([, g]) => !(g as GateFacts).complete).map(([n]) => n as string)
  if (cutGates.length) { add('gates-complete', 'mac: both gates (preflight, post) ran to their end marker', false, `cut short: ${cutGates.join(', ')}`); return out }
  // One gate's starts true UTC (the Mac's zone printed) and the other's the wall time read as UTC: every long-running process would
  // look gone and back by the offset. Such a pair is refused, never judged.
  if (before.startsUtc !== after.startsUtc) {
    const [zoned, bare] = before.startsUtc ? ['preflight.txt', 'post.txt'] : ['post.txt', 'preflight.txt']
    add('gates-same-clock', 'mac: both gates read the Mac\'s clock the same way (both with its zone, or both without)', false, `${zoned} printed the Mac's zone, ${bare} did not: their process starts differ by the offset, so the two are not compared (run the gate of both with today's gate.sh)`)
    return out
  }

  const c = f['cleanup.txt']!
  const left = c.split('\n').filter((l) => /^LEFT( |$)|^cleanup: a process of the rehearsal is still there/.test(l))
  const cleanupEnded = /\[exit 0\]\s*$/m.test(c) && /root_gone/.test(c) && left.length === 0
  const cleanedUp = cleanupEnded && !after.rootExists
  add('cleanup-ended', 'mac: the cleanup ended every process of the run by pid and removed its root', cleanupEnded, left.length ? `${left.length} left: ${left[0]!.slice(0, 120)}` : /\[exit 0\]/.test(c) ? 'exit 0, root gone' : `no [exit 0] in cleanup.txt`)
  add('root-gone', 'mac: the root is gone after the cleanup', !after.rootExists, after.rootExists ? 'the root still exists' : 'absent')

  // A process of the run whose folder and program are elsewhere and that no list recorded is known only by the root in its words.
  const own = new Set(gateJobPids(after))
  const named = before.root ? after.rows.filter((r) => !own.has(r.pid) && r.cmd.split(/[\s'"=:]+/).some((w) => isUnder(w, before.root!))) : []
  add('no-run-process', 'mac: no process names the run\'s root after the cleanup', !named.length, named.length ? named.slice(0, 5).map((r) => `pid ${r.pid} ${r.cmd.slice(0, 120)}`).join(' | ') : 'none')

  const ctx = { home: before.home, uid: String(before.uid) }
  // Each gate's own host_exec job (its shell, its wrapper, its ps) is not a process of the production; the server that carried it stays in.
  const snapB = snapshotFromRows(before.rows, { uid: before.uid, selfPid: -1, paths: before.paths, ownPids: gateJobPids(before) })
  const snapA = snapshotFromRows(after.rows, { uid: before.uid, selfPid: -1, paths: after.paths, ownPids: gateJobPids(after) })
  // A deploy whose whole tree has the waiting shape is logged only when the queue stood still from gate to gate (queueStands; a freeze that
  // ended mid-run, then a deploy, leaves another line at post). The driver's during snapshots carry no line: post's stands for them.
  const run = runOfRoot(before.root) ?? runOfRoot(after.root)
  const later = [...(o.during ?? []), snapA]
  const both = queueStands(before.runner, run, after.runner)
  // The production: what holds its ports (3456, 3457, 3491) at either gate, the holders' start chain and Walnut.app (and a process of
  // the production's own shape elsewhere). The holders' children (run c7a0ba: forwards, session hooks, gh, mcp, host_exec jobs) and
  // every other Walnut-shaped process that came or went are logged only: a NOTE each that names each process (run c509f8).
  const production = productionPids(before, after)
  const v = productionVerdict(snapB, later, o.deploy ?? null, ctx, true, both ? { before: true, later: later.map(() => true) } : {}, production, o.task, firstGate(before))
  // A start second is true UTC when both gates printed the Mac's zone; else it is the Mac's wall time, and said to be local time.
  const local = !(before.startsUtc && after.startsUtc)
  // The queue's last line is not the one the run began with and says a deploy began or ended, or that a later runner is done: a web app
  // swapped between two samples leaves no process to see.
  const swapped = after.runner?.trim() !== before.runner?.trim() && (runnerDeploying(after.runner) || (!!run && nothingWaits(after.runner)))
  if (v.kind === 'same' && swapped) add('production-same', 'mac: the production processes are the same before and after', false, 'the deploy queue says a deploy began or ended during the run')
  else if (v.kind === 'same') add('production-same', `mac: the production processes are the same before and after (the session CLIs of the person's own work, and the daemon's workers, are logged only)`, true, v.lines.length ? `${v.lines.length} logged-only line(s)` : '(the same)')
  else if (v.kind === 'void') add('production-same', `mac: a deploy of the Mac's production happened during the run: VOID (never a pass); it is not run again: report to the lead`, false, v.lines.slice(0, 4).join(' | '), true)
  else add('production-same', 'mac: the production processes are the same before and after', false, [v.why.slice(0, 3).join(' | '), v.changed?.length ? `changed: ${describeChanged(v.changed, 6, { local })}` : v.lines.slice(0, 3).join(' | ')].filter(Boolean).join('; '))

  const workLine = (x: OtherWorkChange) => `${x.sign === '+' ? 'came' : 'went'}: pid ${x.pid} started ${startWhen(x.tick, local)}: ${x.what} | ${x.cmd.slice(0, 200)}`
  const first = (xs: OtherWorkChange[]) => `${xs.slice(0, 3).map((x) => `pid ${x.pid} ${x.what}`).join(' | ')}${xs.length > 3 ? ' | ...' : ''}`
  const other = otherWorkChanges(snapB, later, production, o.task, 'other-work', firstGate(before))
  if (other.length) out.push({ id: 'other-work-processes', name: `mac: ${other.length} Walnut-shaped process(es) of other work came or went (not the production: not what holds ${NEVER_PORTS.join(', ')}, their start chain or Walnut.app, nor below a holder), not a finding, each named in other-work-processes.txt: ${first(other)}`, ok: true, detail: '', note: true,
    files: other.map(workLine), filesFile: 'other-work-processes.txt' })
  const children = otherWorkChanges(snapB, later, production, o.task, 'production-child', firstGate(before))
  if (children.length) out.push({ id: 'production-children', name: `mac: ${children.length} child process(es) of the production server came or went (its forwards, session hooks, gh, git, mcp children and host_exec jobs, this run's own among them, and its daemon's; the server itself is the same or a FAIL above), not a finding, each named in production-children.txt: ${first(children)}`, ok: true, detail: '', note: true,
    files: children.map(workLine), filesFile: 'production-children.txt' })

  const lc = compareLaunchctl(before.launchctl, after.launchctl)
  const agentsSame = before.launchAgents === after.launchAgents
  const lcWhat = [...lc.added.map((l) => `new: ${l}`), ...lc.removed.map((l) => `gone: ${l}`), ...lc.failed.map((l) => `failed or a Walnut job: ${l}`)]
  add('launchd-same', 'mac: launchd holds nothing new (the jobs of launchctl list, by label, and ~/Library/LaunchAgents are the same before and after, but the Spotlight workers that come and go and the apps the person opened or quit)', lc.ok && agentsSame,
    !lc.ok ? `launchctl list changed: ${lcWhat.slice(0, 4).join(' | ')}` : !agentsSame ? 'LaunchAgents changed' : lc.restarted.length ? `the same jobs; pid or status changed (the system's own, listed only): ${lc.restarted.slice(0, 4).join(' | ')}` : 'the same')
  if (lc.apps.length) out.push({ id: 'apps-opened', name: `mac: ${lc.apps.length} application(s) opened or quit while the run ran (the application.* GUI jobs of launchctl list, not Walnut's: the person's own apps), not a finding: ${lc.apps.join(' | ')}`, ok: true, detail: '', note: true })

  // The production's ports: still held as before; none of the run's tunnel ports is left listening.
  const portOf = (a: string) => Number(a.slice(a.lastIndexOf(':') + 1))
  const heldB = new Set(before.listeners.map((l) => portOf(l.addr)))
  const heldA = new Set(after.listeners.map((l) => portOf(l.addr)))
  const never = NEVER_PORTS.filter((p) => heldB.has(p) !== heldA.has(p))
  // The run's tunnel ports: the driver's tunnels.txt, or on the Mac (where that file is not) the list the driver printed (--run-ports).
  const runPorts = o.runPorts ?? (f['tunnels.txt'] !== undefined ? runPortsOf(f['tunnels.txt']) : null)
  const stray = [...new Set(runPorts ?? [])].filter((p) => heldA.has(p) && !heldB.has(p))
  add('ports-as-before', `mac: ports ${NEVER_PORTS.join(', ')} (the production's) are held as before, and no port of the run is left listening`, runPorts !== null && never.length === 0 && stray.length === 0, runPorts === null ? 'the run\'s ports are not known (no --run-ports, no tunnels.txt)' : never.length ? `changed: ${never.join(', ')}` : stray.length ? `still listening: ${stray.join(', ')}` : `${runPorts.length} run port(s) closed`)

  const newD = [...newDialogs(dialogShaped(before.rows), dialogShaped(after.rows, after.nowMs / 1000)).map((d) => d.what), ...dialogNamesInComm(after).filter((n) => !dialogNamesInComm(before).includes(n))]
  add('no-new-dialog', 'mac: no dialog or sound program is running that was not there at the gate', newD.length === 0, newD.length ? newD.slice(0, 3).join(' | ') : 'none new')

  // The Mac's own land and deploy pipeline (walnut-cloud's cache folders, the type-check records): a known source; its checkout counted by the script.
  // A call file of the pipeline's link relay (~/walnut-dev/bin/link.sh: in/, work/, out/<call>.json, each removed once taken) that
  // was gone by the time written-since.sh read its type is listed `o`: the same file as an `f` (run 312589 had one).
  const relayCall = new RegExp(`^o (${before.home.replace(/[.+^$()|/\\*?[\]{}]/g, '\\$&')}/\\.cache/walnut-cloud/link-relay/(?:in|work|out)/r-\\d+-\\d+-\\d+\\.json)$`)
  // Each file's mtime (written-since.sh `f|l <mtime> <path>`): printed beside a file of unknown source, and a quiet window's file is the operator's only within the window.
  const { mtimes, rest: listed } = splitMtimes(f['written-since.txt']!)
  const writtenText = listed.split('\n').map((l) => l.trimEnd().replace(relayCall, 'f $1')).join('\n')
  const split = splitPipelineCounts(writtenText, before.home)
  const pipeline = macPipelinePatterns(before.home)
  // A file in a per-user temp folder is neither known nor a finding: the sandbox does not deny writes there, so it may be the run's
  // (a process that took the system's TMPDIR) or another program's, and only a person can tell. Each is named in a NOTE (in-temp.txt).
  const inTemp: string[] = []
  // The operator's own quiet window: exactly its files, written within a window of operator-steps.txt, a NOTE of their own
  // (mac-written.ts). The same file at another time, or with no mtime, stays of unknown source, said so.
  const steps = operatorStepTimes(f['operator-steps.txt'])
  const byOperator: string[] = []
  const notInWindow = new Map<string, 'outside' | 'no-mtime'>()
  // The run's own guarantees: the cleanup done and no write of the run denied (with the self test's denials seen). Only with them is anything proved
  // to be other work's.
  const denials = f['sandbox-denials.txt'] !== undefined ? judgeSandboxDenials(f['sandbox-denials.txt']) : null
  const mayProve = cleanedUp && denials?.noWrite === true
  // A crash report (ReportCrash writes one for any crashing process), taken before any list or proof could pass it, by its own
  // process first (sandbox-denials.sh read its pid and path from it): the run's (a run pid, or a path under the root) is a FAIL;
  // not the run's is other work's with the run's guarantees; else, named for a program the run runs (bun, B's daemon, node, ...), a FAIL.
  const runCrash = macRunCrashReport(before.home)
  const crashOf = crashReportsOf(f['sandbox-denials.txt'])
  const crashes: string[] = []
  const byOtherCrash: Array<{ file: string; pid: number; path: string }> = []
  const rest = split.rest.split('\n').filter((l) => {
    const m = /^f (.+)$/.exec(l.trimEnd())
    const crash = m ? crashOf.get(m[1]!) : undefined
    if (crash?.verdict === 'run') { crashes.push(m![1]!); return false }
    if (crash?.verdict === 'not-run' && mayProve) { byOtherCrash.push({ file: m![1]!, pid: crash.pid!, path: crash.path! }); return false }
    if (m && runCrash.test(m[1]!)) { crashes.push(m[1]!); return false }
    // A link or another kind of entry there is the same case as a file (run 6aeaf8: 437 links of a deploy's build clone read as unknown).
    const any = /^([a-z]) (.+)$/.exec(l.trimEnd())
    // One whose name carries a run's (wrb-<run>) may be left by the run: never here, it stays of unknown source.
    if (any && MAC_USER_TEMP.test(any[2]!) && !/wrb-[0-9a-f]+/.test(any[2]!)) { inTemp.push(any[1] === 'f' ? any[2]! : `${any[2]!} (type ${any[1]})`); return false }
    const op = m ? byOperatorStep(m[1]!, mtimes.get(m[1]!), before.home, steps, Number.isFinite(after.nowMs) ? Math.floor(after.nowMs / 1000) : undefined) : null
    if (op === 'window') { byOperator.push(m![1]!); return false }
    if (op === 'outside' || op === 'no-mtime') notInWindow.set(m![1]!, op)
    return true
  }).join('\n')
  const sorted = sortWritten(rest, [...pipeline, ...(o.known ?? [])])
  // A file of unknown source that other work wrote, with the proof (otherWorkProof); only when the run's own guarantees hold (mayProve).
  // The sandbox denies the run's processes every write outside the root but MAC_RUN_WRITABLE_OUTSIDE_ROOT, and the self test showed it
  // refusing one (prepare.sh, S5: a decoy file outside the root, with its control). With that line and no denied write of the run, a file written
  // anywhere else outside the root is no sandboxed run process's: it is a process's outside the sandbox (other work on the Mac, the
  // operator's own steps, the ssh master, the ps broker: env -i, it writes only its socket and pid file in the root). Old evidence
  // (no such self-test line) is judged as before.
  const writesRefused = mayProve && selftestRefusedWrite(f['selftest.txt'])
  // A system service's write for a process (macServiceWritten) is no file write of the process: the sandbox's refusal proves nothing
  // there. Only the self test's own preference decoy (this run's root's name) is named, when the self test refused that preference.
  const service = macServiceWritten(before.home)
  const prefsRefused = mayProve && selftestRefusedPref(f['selftest.txt'])
  const prefDecoy = before.root && prefsRefused ? selfTestDecoys(before.root).prefPlist(before.home) : null
  const byOther: Array<{ entry: string; file: string; proof: string }> = []
  const byUnsandboxed: Array<{ entry: string; file: string; decoy: boolean }> = []
  const bySelfTest: string[] = []
  // A preference: the run's sandboxed processes can neither ask cfprefsd to write one (user-preference-write is denied) nor write a
  // plist themselves (file-write* is denied there), and an attempt is a logged denial. So with the cleanup done, S5's preference
  // refusal and its control, and no denied write of the run, a changed plist is other work's; one whose domain names the run never is.
  const prefFile = macPrefFile(before.home)
  const byOtherPref: string[] = []
  // A crash report left here is neither the run's by its process or name nor proved other work's: of unknown source, with why.
  const crashFile = macCrashReportFile(before.home)
  const reasonOf = new Map<string, string>()
  const w = { ...sorted, unknown: sorted.unknown.filter((e) => {
    const file = e.replace(/ \(type \w\)$/, '')
    if (MAC_USER_TEMP.test(file)) { reasonOf.set(file, '; its name carries a run\'s name (wrb-<run>)'); return true }
    if (file === prefDecoy) { bySelfTest.push(file); return false }
    if (prefFile.test(file)) {
      if (prefNamesRun(file)) { reasonOf.set(file, '; a preference whose domain names the run'); return true }
      if (prefsRefused) { byOtherPref.push(file); return false }
      return true
    }
    if (crashFile.test(file)) {
      const p = crashOf.get(file)
      reasonOf.set(file, p ? (p.verdict === 'unknown' ? '; a crash report with no pid and process path read from it' : '') : '; a crash report sandbox-denials.sh did not read (no pid and process path read from it)')
      return true
    }
    const proof = mayProve && !notInWindow.has(file) ? otherWorkProof(file, before, after, mtimes.get(file)) : null
    if (proof) { byOther.push({ entry: e, file, proof }); return false }
    // A name that carries a run's name (wrb-<run>, but the self test's own write decoy) may be a file of the run however it came there.
    if (writesRefused && /wrb-[0-9a-f]+/.test(file) && !SELFTEST_WRITE_DECOY.test(file)) { reasonOf.set(file, '; a file whose name carries a run\'s name (wrb-<run>), never taken as written outside the sandbox'); return true }
    if (writesRefused && file.startsWith('/') && !MAC_RUN_WRITABLE_OUTSIDE_ROOT.test(file) && !service.test(file)) { byUnsandboxed.push({ entry: e, file, decoy: SELFTEST_WRITE_DECOY.test(file) }); return false }
    return true
  }) }
  // What only the operator's own known-written list took as another program's (review r1: a wide glob there could hide a file of
  // the run's): every one is named, in the NOTE below and in known-by-list.txt (judge-evidence.ts).
  const byList = w.known.filter((file) => !pipeline.some((re) => re.test(file)))
  // A list the host cut lost its start: what is left proves nothing about what was cut, so it never passes.
  const cut = /\[Walnut cut/.test(f['written-since.txt']!)
  // Each file of unknown source with its mtime, so a person can match it with other work at that time.
  const when = (file: string) => { const t = mtimes.get(file); return t === undefined ? 'mtime unknown' : `mtime ${new Date(t * 1000).toISOString().replace(/\.000Z$/, 'Z')}` }
  const why = (file: string) => {
    const r = notInWindow.get(file)
    if (r === 'no-mtime') return '; a file of the quiet window with no mtime in the list: its time cannot be matched with the window'
    if (r === 'outside') return `; a file of the quiet window, but not written within a quiet window of operator-steps.txt (quiet-on to quiet-off, ${OPERATOR_STEP_WINDOW_S} s either side)`
    return reasonOf.get(file) ?? ''
  }
  const unknownFiles = w.unknown.map((e) => { const file = e.replace(/ \(type \w\)$/, ''); return `${e} (${when(file)}${why(file)})` })
  const unknown = [...(cut ? ['the host cut the list, so it is incomplete (a long answer loses its start)'] : []), ...unknownFiles, ...w.notes, ...split.unbacked]
  if (f['written-since.txt'] !== undefined) {
    out.push({ id: 'no-crash', name: 'mac: no program the run runs crashed while it ran (no crash report in ~/Library/Logs/DiagnosticReports whose own pid is the run\'s or whose path is under its root, nor, where its process could not be told from the run\'s, one named for bun, B\'s daemon, node, git, ssh, a shell or a Walnut program)', ok: crashes.length === 0,
      detail: crashes.length ? `${crashes.length} crash report(s) of a program the run runs, written while it ran: ${crashes.slice(0, 4).map((x) => `${x} (${when(x)})`).join(' | ')}; read each on the Mac to see whose process crashed (crash-reports.txt)` : 'none',
      ...(crashes.length ? { files: crashes.map((x) => `${x} (${when(x)})`), filesFile: 'crash-reports.txt' } : {}) })
  }
  out.push({ id: 'nothing-written-outside', name: 'mac: this account wrote nothing outside the run\'s root but known components (written-since.txt; ~/.open-walnut and ~/.claude are not walked, of ~/Library only Logs/DiagnosticReports and Preferences)', ok: unknown.length === 0,
    detail: unknown.length ? `${unknown.length - (cut ? 1 : 0)} of unknown source${cut ? ' and a cut list' : ''}: ${unknown.slice(0, 4).join(' | ')}${unknownFiles.length > 4 ? ' (every one with its mtime: unknown-written.txt)' : ''}` : `${w.known.length} known file(s)${split.counted.length ? `, the land's checkout counted (${split.counted.map((l) => l.trim().split(' ').pop()).join(', ')} file(s))` : ''}`,
    ...(unknownFiles.length ? { files: unknownFiles, filesFile: 'unknown-written.txt' } : {}) })

  if (byOther.length) out.push({ id: 'written-by-other-work', name: `mac: ${byOther.length} file(s) written by other work while the run ran, not a finding (each with its proof: a process the gates list, which is none of the run's, writes the file by its command and had started by its mtime, or names its Claude Code session exactly, or the file is in a folder the run's sandbox denies, with no denied write of the run), each in other-work-written.txt: ${byOther.slice(0, 3).map((x) => x.file).join(' | ')}${byOther.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byOther.map((x) => `${x.entry} (${when(x.file)}): ${x.proof}`), filesFile: 'other-work-written.txt' })
  if (byUnsandboxed.length) out.push({ id: 'written-outside-sandbox', name: `mac: ${byUnsandboxed.length} file(s) written outside the run's root and outside the folders its sandbox lets it write, not a finding: the sandbox refuses a run process every such write (the self test showed it refused, and the run's processes had 0 denials), so each is a process's outside the sandbox: other work on the Mac, the operator's own steps, the ssh master or the ps broker (which writes only its socket and pid file in the root), or the self test's own control write (/private/tmp/wrb-<run>-decoy-w, which the cleanup removes); the known-written list only names the writer for a person; each in unsandboxed-written.txt: ${byUnsandboxed.slice(0, 3).map((x) => x.file).join(' | ')}${byUnsandboxed.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byUnsandboxed.map((x) => `${x.entry} (${when(x.file)}${why(x.file)})${x.decoy ? ': the self test\'s control write (prepare.sh, outside the sandbox), left by the cleanup' : ''}`), filesFile: 'unsandboxed-written.txt' })
  if (byOperator.length) out.push({ id: 'written-by-operator', name: `mac: ${byOperator.length} file(s) written by the operator's own quiet window (walnut-cloud quiet on to off), not a finding, each named in operator-written.txt: ${byOperator.slice(0, 3).join(' | ')}${byOperator.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byOperator.map((x) => `${x} (${when(x)})`), filesFile: 'operator-written.txt' })
  if (byOtherPref.length) out.push({ id: 'preferences-by-other-work', name: `mac: ${byOtherPref.length} preference(s) written by other work (the run's sandbox denies preference writes; no write of the run was denied), not a finding, each in other-work-preferences.txt: ${byOtherPref.slice(0, 3).join(' | ')}${byOtherPref.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byOtherPref.map((x) => `${x} (${when(x)})`), filesFile: 'other-work-preferences.txt' })
  if (byOtherCrash.length) out.push({ id: 'crashes-of-other-work', name: `mac: ${byOtherCrash.length} crash report(s) of other work (each process's own pid, read from the report, is none of the run's, and its path is not under the root; no write of the run was denied), not a finding, each in other-work-crashes.txt: ${byOtherCrash.slice(0, 3).map((x) => x.file).join(' | ')}${byOtherCrash.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byOtherCrash.map((x) => `${x.file} (${when(x.file)}): pid ${x.pid} (${x.path})`), filesFile: 'other-work-crashes.txt' })
  if (bySelfTest.length) out.push({ id: 'selftest-preference-decoy', name: `mac: the self test's preference decoy (S5: its control's key, set outside the sandbox and cleared again; this run's root's name), not a finding: ${bySelfTest.join(' | ')}`, ok: true, detail: '', note: true, files: bySelfTest.map((x) => `${x} (${when(x)})`), filesFile: 'selftest-written.txt' })
  if (inTemp.length) out.push({ id: 'written-in-temp', name: `mac: ${inTemp.length} file(s) written in a per-user temp folder, neither known nor a finding (the sandbox does not deny writes there): a person reads each in in-temp.txt: ${tempGroups(inTemp).join(' | ')}`, ok: true, detail: '', note: true, files: inTemp, filesFile: 'in-temp.txt' })
  if (byList.length) out.push({ id: 'known-by-list', name: `mac: ${byList.length} file(s) written outside the root were taken as another program's by the operator's known-written list, each named in known-by-list.txt: ${byList.slice(0, 3).join(' | ')}${byList.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byList, filesFile: 'known-by-list.txt' })

  if (f['selftest.txt'] !== undefined) {
    const st = judgeSelfTest(f['selftest.txt'])
    add('sandbox-selftest', 'mac: the sandbox self test held (decoy data folder, decoy port, decoy program, loopback ok)', st.ok, st.ok ? 'all passed' : `failed ${st.failed.join(', ') || '-'}; missing ${st.missing.join(', ') || '-'}`)
  }
  if (f['sandbox-denials.txt'] !== undefined) {
    const d = judgeSandboxDenials(f['sandbox-denials.txt'])
    add('sandbox-no-run-denials', 'mac: the sandbox denied nothing to the run\'s own processes (their pids from run-pids.sh; an attempt is a finding)', d.ok, d.detail)
    if (d.unattributed > 0) out.push({ id: 'unattributed-denials', name: `mac: ${d.unattributed} sandbox denial(s) of processes outside the run's pid list on production paths (a person reads them: unattributed.txt)`, ok: true, detail: '', note: true })
    // Every other program's own sandbox in the window (run 31b55c: ecosystemd, logd_helper): not the run's processes, never a finding.
    const others = /^other sandboxed processes:\s*(\d+)/m.exec(f['sandbox-denials.txt'])
    if (others && Number(others[1]) > 0) out.push({ id: 'other-programs-denials', name: `mac: ${others[1]} sandbox denial(s) of other programs in the window (not processes of the run's pid list: counted apart in sandbox-denials.txt, never a finding)`, ok: true, detail: '', note: true })
    // The rehearsal's own checks' lsof (the production snapshot's cwd and program of each process): its reads of other processes'
    // file metadata, denied, are the check's own (Mac run c7a0ba), never the run's.
    const checks = /^the run's own checks \(lsof\) reading other processes' file metadata:\s*(\d+) denial\(s\) of (\d+)/m.exec(f['sandbox-denials.txt'])
    if (checks && Number(checks[1]) > 0) out.push({ id: 'own-checks-denials', name: `mac: ${checks[1]} denial(s) of the rehearsal's own checks (${checks[2]} lsof run(s) reading the production's processes: their open files' metadata), counted apart in sandbox-denials.txt, not a finding`, ok: true, detail: '', note: true })
    // A listed pid denied while it was another process (before its start second, or ended and by none of its names): the Mac gave
    // the pid to someone else (review r2 M1). A person reads their lines (sandbox-denials.txt), never a finding.
    const other = /^denials of a listed pid by another process \(another name, or before that pid's start: not counted\):\s*(\d+)/m.exec(f['sandbox-denials.txt'])
    if (other && Number(other[1]) > 0) out.push({ id: 'reused-pid-denials', name: `mac: ${other[1]} denial(s) of a pid the run listed, by another process (another name, or before that pid's start: the pid was reused), counted apart in sandbox-denials.txt (a person reads their lines), not a finding`, ok: true, detail: '', note: true })
  }
  if (f['nat.txt'] !== undefined) add('nat-closed', 'mac: no connect from clouddev to the Mac\'s own addresses opened (nat.txt, kept out of the repo)', !/open: (?!none)/.test(f['nat.txt']), 'see nat.txt')
  const gate = judgeMacGate(before, { rejudge: true, ...(o.task ? { quietBy: o.task } : {}) })
  add('gate-said-go', 'mac: the gate of this run said go (not refused, nothing to wait for)', gate.verdict === 'go', gate.verdict === 'go' ? 'go' : [...gate.refuse, ...gate.wait].slice(0, 3).join(' | '))
  return out
}

/**
 * Why a file of unknown source is other work's, or null (then it stays of unknown source, a FAIL). The caller asks only when the
 * run's own guarantees hold: the cleanup ended every process of the run by pid and its root is gone, and the sandbox denied the run's
 * processes no write (runDenialsAreNoWrites, the self test seen). Then no process either gate lists is the run's (the preflight gate ran before
 * the run made anything, the post gate after the cleanup ended all of it), and a proof is one of:
 *   - a process a gate lists writes the file by its command, and had started by the file's mtime (both in true UTC: a gate whose
 *     starts are not, or a file with no mtime, proves nothing this way). Writes by its command: the file (a whole word, /tmp and
 *     /private/tmp alike) is an argument of `tee`, the word after `>` or `>>` (or attached to it), the value of `-o` or `--output`
 *     (`--output=`), `of=` of dd, the last argument of cp, mv, install or rsync, or an argument of touch. A command that only names
 *     the file (`tail -F`, `cat`) reads it: no proof;
 *   - the file is in a Claude Code session's folder (/private/tmp/claude-<uid>/<working folder>/<session id>/), and the command of a
 *     process a gate lists holds that session id as a whole word (the run never runs Claude Code: prepare.sh's stand-in). The
 *     working folder's name is no proof (its encoding is lossy: /a/b-c and /a/b/c are one name);
 *   - the file is in a folder the run's sandbox profile denies to every process of the run (mac-sandbox.ts denyFolders): a sandboxed
 *     process of the run trying to write there is denied and counted, and the count is 0; the run's processes outside the sandbox
 *     (the ps broker, the ssh master, caffeinate, the gate, prepare.sh, the cleanup) write nothing there.
 * A path alone (a folder some program is known to use, a name that looks like a tool's) is no proof.
 */
export function otherWorkProof(file: string, before: GateFacts, after: GateFacts, mtime?: number): string | null {
  const norm = (p: string) => p.replace(/^\/tmp\//, '/private/tmp/').replace(/^\/var\//, '/private/var/')
  const target = norm(file)
  const beforeKeys = new Set(before.rows.map((r) => `${r.pid} ${r.start}`))
  const listed = [...before.rows.map((r) => ({ r, by: 'the gate', utc: before.startsUtc })), ...after.rows.filter((r) => !beforeKeys.has(`${r.pid} ${r.start}`)).map((r) => ({ r, by: 'the post gate', utc: after.startsUtc }))]
  const started = (x: (typeof listed)[number]) => x.utc && mtime !== undefined && x.r.start <= mtime
  const writer = listed.find((x) => started(x) && writesByCommand(x.r.cmd, (w) => w.startsWith('/') && norm(w) === target))
  if (writer) return `pid ${writer.r.pid} (${writer.r.cmd.slice(0, 120)}), listed by ${writer.by} and started by the file's mtime, writes it by its command`
  const m = /^\/private\/tmp\/claude-(\d+)\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//.exec(target)
  if (m && Number(m[1]) === before.uid) {
    const whole = new RegExp(`(^|[^0-9a-f-])${m[3]}([^0-9a-f-]|$)`)
    const bySession = listed.find(({ r }) => whole.test(r.cmd))
    if (bySession) return `a Claude Code session's folder of session ${m[3]}, which pid ${bySession.r.pid} (listed by ${bySession.by}) runs`
  }
  // Not in a place a system service writes for a process (~/Library/Keychains: securityd): the service, outside the sandbox, writes it.
  const denied = macServiceWritten(before.home).test(target) ? undefined : denyFolders(before.home).find((d) => isUnder(target, d) || isUnder(file, d))
  if (denied) return `in ${denied}, a folder the run's sandbox denies to every run process (no write of the run was denied)`
  return null
}

/**
 * Whether a command line writes a file `is` names, by its shape: an argument of tee or touch, the word after `>` or `>>` (or attached:
 * `>/x`), the value of `-o` or `--output` (or `--output=/x`), dd's `of=/x`, the last argument of cp, mv, install or rsync.
 */
export function writesByCommand(cmd: string, is: (word: string) => boolean): boolean {
  const w = cmd.split(/\s+/).filter(Boolean).map((x) => x.replace(/^['"]|['"]$/g, ''))
  const prog = (x: string | undefined) => (x ?? '').slice((x ?? '').lastIndexOf('/') + 1)
  for (let i = 0; i < w.length; i++) {
    const x = w[i]!
    if ((x === '>' || x === '>>' || x === '-o' || x === '--output') && w[i + 1] !== undefined && is(w[i + 1]!)) return true
    const attached = /^(?:>>?|--output=|of=)(.+)$/.exec(x)?.[1]
    if (attached && is(attached)) return true
  }
  // The program's own arguments: the first word, or the word after a wrapper (env, nohup, sudo is never the run's).
  const at = w.findIndex((x) => ['tee', 'touch', 'cp', 'mv', 'install', 'rsync'].includes(prog(x)))
  if (at < 0) return false
  const p = prog(w[at])
  // The arguments up to a pipe or a list separator.
  const rest: string[] = []
  for (const x of w.slice(at + 1)) { if (['|', '||', '&&', ';', '&'].includes(x)) break; rest.push(x) }
  // Each program's options as this reads them: flags with no value, and options whose value is the next word (skipped). Any other
  // option (cp/mv -t, install -d, rsync -e, a long option) changes which word is written: not sure, so no proof.
  const shape = OPTION_SHAPES[p]!
  const args: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const x = rest[i]!
    if (x === '--') { args.push(...rest.slice(i + 1)); break }
    if (!x.startsWith('-') || x === '-') { args.push(x); continue }
    if (shape.value.includes(x)) { i++; continue }
    if (shape.attached.some((a) => x.startsWith(a))) continue
    if (!shape.flags.test(x)) return false
  }
  if (p === 'tee' || p === 'touch') return args.some(is)
  return args.length >= 2 && is(args[args.length - 1]!)
}

/** The options writesByCommand reads per program (macOS and GNU spellings alike); anything else is a shape it is not sure of. */
const OPTION_SHAPES: Record<string, { flags: RegExp; value: string[]; attached: string[] }> = {
  tee: { flags: /^(?:-[ai]+|--append|--ignore-interrupts)$/, value: [], attached: [] },
  touch: { flags: /^(?:-[acfhm]+|--no-create)$/, value: ['-r', '-t', '-d', '-A'], attached: ['--reference=', '--date='] },
  cp: { flags: /^-[finpRrvaLPHXcx]+$/, value: [], attached: [] },
  mv: { flags: /^-[finv]+$/, value: [], attached: [] },
  install: { flags: /^-[cpvCs]+$/, value: ['-m', '-o', '-g'], attached: [] },
  rsync: { flags: /^-[aAvzrlptgoDhHPXqcuSWxn]+$/, value: [], attached: [] },
}

/** The files a person reads, in order (design/mac-step-commands.md section 8). */
export const EVIDENCE_READ_ORDER = ['preflight.txt', 'procs-diff.txt', 'written-since.txt', 'cleanup.txt', 'tunnels.txt', 'isolation.txt', 'nat.txt', 'sandbox.txt', 'listeners.txt'] as const

export { parseDeployShape }
