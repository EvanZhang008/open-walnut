/**
 * The evidence of a run on a real Mac: where it may be kept (never in a repository: nat.txt holds the Mac's own addresses),
 * and what the operator's saved after-state says about the Mac once the cleanup is done (real/mac/judge-evidence.ts prints it).
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { describeChanged, dialogNamesInComm, dialogShaped, gateJobPids, heldByRunFreeze, judgeMacGate, newDialogs, otherWorkChanges, parseDeployShape, parseGate, productionPids, productionVerdict, runOfRoot, snapshotFromRows, startWhen, NEVER_PORTS, type DeployShape, type GateFacts } from './mac-judge.js'
import { isUnder } from './mac-proc.js'
import { sortWritten } from './production-watch.js'
import { denyFolders, judgeSelfTest } from './mac-sandbox.js'
import { byOperatorStep, MAC_USER_TEMP, macPipelinePatterns, operatorStepTimes, OPERATOR_STEP_WINDOW_S, splitMtimes, splitPipelineCounts } from './mac-written.js'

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
 */
export function compareLaunchctl(before: string, after: string): { ok: boolean; added: string[]; removed: string[]; restarted: string[]; failed: string[] } {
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
  const failed = changed.filter((k) => ['0', '-', ''].includes(status(b.get(k)!)) && !['0', '-', ''].includes(status(a.get(k)!)))
  const walnut = changed.filter((k) => /walnut/i.test(k))
  const bad = [...new Set([...failed, ...walnut])].sort()
  return { ok: added.length === 0 && removed.length === 0 && bad.length === 0, added, removed, restarted: changed.filter((k) => !bad.includes(k)).map(say), failed: bad.map(say) }
}

/**
 * sandbox-denials.sh's counts (C2). Passes only when the run's own processes (the pid list, and their followed children) were denied
 * nothing, and the self test's own denials of S5 were seen in the same log (else the log reading saw nothing the sandbox surely
 * denied, and a 0 would mean nothing). The denials of a run-shaped process the pid list does not hold, on the production's paths or
 * ports, are not a finding: on a real Mac the person's own sandboxed sessions and other apps are denied those all day. They are
 * counted in `unattributed` for a NOTE and listed (unattributedLines) for a person to read.
 */
export function judgeSandboxDenials(t: string): { ok: boolean; detail: string; unattributed: number } {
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
  return { ok: run === 0, unattributed: loose, detail: `${run} denial(s) of ${procs} run process(es) (${recorded} recorded, ${byCwd ?? 0} by their cwd); ${self} self test denial(s) seen` }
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
/** `note`: a line for a person to read, never a pass or a fail (ok is true). */
export interface EvidenceCheck { name: string; ok: boolean; detail: string; void?: boolean; note?: boolean; files?: string[]; filesFile?: string }

/**
 * What the operator's saved files say after the run (preflight.txt is the gate before, post.txt the same gate script after the
 * cleanup, cleanup.txt C1's output, written-since.txt the Mac walk, tunnels.txt the driver's, selftest.txt prepare.sh's).
 */
export function judgeMacEvidence(f: EvidenceFiles, o: { deploy?: DeployShape | null; known?: RegExp[]; during?: string[]; task?: string } = {}): EvidenceCheck[] {
  const out: EvidenceCheck[] = []
  const add = (name: string, ok: boolean, detail: string, isVoid = false) => out.push({ name, ok, detail, ...(isVoid ? { void: true } : {}) })
  const missing = ['preflight.txt', 'post.txt', 'cleanup.txt', 'written-since.txt'].filter((n) => f[n] === undefined)
  if (missing.length) { add('mac: the operator saved the four files (preflight, post, cleanup, written-since)', false, `missing: ${missing.join(', ')}`); return out }
  const before = parseGate(f['preflight.txt']!)
  const after = parseGate(f['post.txt']!)

  const c = f['cleanup.txt']!
  const left = c.split('\n').filter((l) => /^LEFT( |$)|^cleanup: a process of the rehearsal is still there/.test(l))
  const cleanedUp = /\[exit 0\]\s*$/m.test(c) && /root_gone/.test(c) && left.length === 0 && !after.rootExists
  add('mac: the cleanup ended every process of the run by pid and removed its root', /\[exit 0\]\s*$/m.test(c) && /root_gone/.test(c) && left.length === 0, left.length ? `${left.length} left: ${left[0]!.slice(0, 120)}` : /\[exit 0\]/.test(c) ? 'exit 0, root gone' : `no [exit 0] in cleanup.txt`)
  add('mac: the root is gone after the cleanup', !after.rootExists, after.rootExists ? 'the root still exists' : 'absent')

  const ctx = { home: before.home, uid: String(before.uid) }
  // Each gate's own host_exec job (its shell, its wrapper, its ps) is not a process of the production; the server that carried it stays in.
  const snapB = snapshotFromRows(before.rows, { uid: before.uid, selfPid: -1, paths: before.paths, ownPids: gateJobPids(before) })
  const snapA = snapshotFromRows(after.rows, { uid: before.uid, selfPid: -1, paths: after.paths, ownPids: gateJobPids(after) })
  // A deploy whose whole tree has the waiting shape is logged only when BOTH gates' runner lines are this run's freeze lines (a freeze
  // that ended mid-run, then a deploy, leaves another line at post). The driver's during snapshots carry no line: post's stands for them.
  const run = runOfRoot(before.root) ?? runOfRoot(after.root)
  const later = [...(o.during ?? []), snapA]
  const both = heldByRunFreeze(before.runner, run) && heldByRunFreeze(after.runner, run)
  // The production: what holds its ports (3456, 3457, 3491) at either gate, its own programs and daemon, the holders' boot chain and
  // everything below them. Every other Walnut-shaped process that came or went is other work: a NOTE that names each (run c509f8).
  const production = productionPids(before, after)
  const v = productionVerdict(snapB, later, o.deploy ?? null, ctx, true, both ? { before: true, later: later.map(() => true) } : {}, production)
  // A start second is true UTC when both gates printed the Mac's zone; else it is the Mac's wall time, and said to be local time.
  const local = !(before.startsUtc && after.startsUtc)
  if (v.kind === 'same') add(`mac: the production processes are the same before and after (the session CLIs of the person's own work, and the daemon's workers, are logged only)`, true, v.lines.length ? `${v.lines.length} logged-only line(s)` : '(the same)')
  else if (v.kind === 'void') add(`mac: a deploy of the Mac's production happened during the run: VOID (never a pass); it is not run again: report to the lead`, false, v.lines.slice(0, 4).join(' | '), true)
  else add('mac: the production processes are the same before and after', false, [v.why.slice(0, 3).join(' | '), v.changed?.length ? `changed: ${describeChanged(v.changed, 6, { local })}` : v.lines.slice(0, 3).join(' | ')].filter(Boolean).join('; '))

  const other = otherWorkChanges(snapB, later, production)
  if (other.length) out.push({ name: `mac: ${other.length} Walnut-shaped process(es) of other work came or went (not the production: not what holds ${NEVER_PORTS.join(', ')}, its own programs, its daemon or a process below them), not a finding, each named in other-work-processes.txt: ${other.slice(0, 3).map((x) => `pid ${x.pid} ${x.what}`).join(' | ')}${other.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true,
    files: other.map((x) => `${x.sign === '+' ? 'came' : 'went'}: pid ${x.pid} started ${startWhen(x.tick, local)}: ${x.what} | ${x.cmd.slice(0, 200)}`), filesFile: 'other-work-processes.txt' })

  const lc = compareLaunchctl(before.launchctl, after.launchctl)
  const agentsSame = before.launchAgents === after.launchAgents
  const lcWhat = [...lc.added.map((l) => `new: ${l}`), ...lc.removed.map((l) => `gone: ${l}`), ...lc.failed.map((l) => `failed or a Walnut job: ${l}`)]
  add('mac: launchd holds nothing new (the jobs of launchctl list, by label, and ~/Library/LaunchAgents are the same before and after, but the Spotlight workers that come and go)', lc.ok && agentsSame,
    !lc.ok ? `launchctl list changed: ${lcWhat.slice(0, 4).join(' | ')}` : !agentsSame ? 'LaunchAgents changed' : lc.restarted.length ? `the same jobs; pid or status changed (the system's own, listed only): ${lc.restarted.slice(0, 4).join(' | ')}` : 'the same')

  // The production's ports: still held as before; none of the run's tunnel ports is left listening.
  const portOf = (a: string) => Number(a.slice(a.lastIndexOf(':') + 1))
  const heldB = new Set(before.listeners.map((l) => portOf(l.addr)))
  const heldA = new Set(after.listeners.map((l) => portOf(l.addr)))
  const never = NEVER_PORTS.filter((p) => heldB.has(p) !== heldA.has(p))
  const runPorts = [...(f['tunnels.txt'] ?? '').matchAll(/(?:forward|reverse) (\d+):/g)].map((m) => Number(m[1]))
  const stray = [...new Set(runPorts)].filter((p) => heldA.has(p) && !heldB.has(p))
  add(`mac: ports ${NEVER_PORTS.join(', ')} (the production's) are held as before, and no port of the run is left listening`, never.length === 0 && stray.length === 0, never.length ? `changed: ${never.join(', ')}` : stray.length ? `still listening: ${stray.join(', ')}` : `${runPorts.length} run port(s) closed`)

  const newD = [...newDialogs(dialogShaped(before.rows), dialogShaped(after.rows)).map((d) => d.what), ...dialogNamesInComm(after.comm).filter((n) => !dialogNamesInComm(before.comm).includes(n))]
  add('mac: no dialog or sound program is running that was not there at the gate', newD.length === 0, newD.length ? newD.slice(0, 3).join(' | ') : 'none new')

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
  const rest = split.rest.split('\n').filter((l) => {
    const m = /^f (.+)$/.exec(l.trimEnd())
    if (m && MAC_USER_TEMP.test(m[1]!)) { inTemp.push(m[1]!); return false }
    const op = m ? byOperatorStep(m[1]!, mtimes.get(m[1]!), before.home, steps, Number.isFinite(after.nowMs) ? Math.floor(after.nowMs / 1000) : undefined) : null
    if (op === 'window') { byOperator.push(m![1]!); return false }
    if (op === 'outside' || op === 'no-mtime') notInWindow.set(m![1]!, op)
    return true
  }).join('\n')
  const sorted = sortWritten(rest, [...pipeline, ...(o.known ?? [])])
  // A file of unknown source that other work wrote, with the proof (otherWorkProof); only when the run's own guarantees hold.
  const denials = f['sandbox-denials.txt'] !== undefined ? judgeSandboxDenials(f['sandbox-denials.txt']) : null
  const mayProve = cleanedUp && denials?.ok === true
  const byOther: Array<{ entry: string; file: string; proof: string }> = []
  const w = { ...sorted, unknown: sorted.unknown.filter((e) => {
    const file = e.replace(/ \(type \w\)$/, '')
    const proof = mayProve && !notInWindow.has(file) ? otherWorkProof(file, before, after) : null
    if (proof) byOther.push({ entry: e, file, proof })
    return !proof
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
    return ''
  }
  const unknownFiles = w.unknown.map((e) => { const file = e.replace(/ \(type \w\)$/, ''); return `${e} (${when(file)}${why(file)})` })
  const unknown = [...(cut ? ['the host cut the list, so it is incomplete (a long answer loses its start)'] : []), ...unknownFiles, ...w.notes, ...split.unbacked]
  out.push({ name: 'mac: this account wrote nothing outside the run\'s root but known components (written-since.txt; ~/.open-walnut, ~/.claude and ~/Library are not walked)', ok: unknown.length === 0,
    detail: unknown.length ? `${unknown.length - (cut ? 1 : 0)} of unknown source${cut ? ' and a cut list' : ''}: ${unknown.slice(0, 4).join(' | ')}${unknownFiles.length > 4 ? ' (every one with its mtime: unknown-written.txt)' : ''}` : `${w.known.length} known file(s)${split.counted.length ? `, the land's checkout counted (${split.counted.map((l) => l.trim().split(' ').pop()).join(', ')} file(s))` : ''}`,
    ...(unknownFiles.length ? { files: unknownFiles, filesFile: 'unknown-written.txt' } : {}) })

  if (byOther.length) out.push({ name: `mac: ${byOther.length} file(s) written by other work while the run ran, not a finding (each with its proof: a process the gates list, which is none of the run's, names the file or its session, or the file is in a folder the run's sandbox denies, with 0 run denials), each in other-work-written.txt: ${byOther.slice(0, 3).map((x) => x.file).join(' | ')}${byOther.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byOther.map((x) => `${x.entry} (${when(x.file)}): ${x.proof}`), filesFile: 'other-work-written.txt' })
  if (byOperator.length) out.push({ name: `mac: ${byOperator.length} file(s) written by the operator's own quiet window (walnut-cloud quiet on to off), not a finding, each named in operator-written.txt: ${byOperator.slice(0, 3).join(' | ')}${byOperator.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byOperator.map((x) => `${x} (${when(x)})`), filesFile: 'operator-written.txt' })
  if (inTemp.length) out.push({ name: `mac: ${inTemp.length} file(s) written in a per-user temp folder, neither known nor a finding (the sandbox does not deny writes there): a person reads each in in-temp.txt: ${inTemp.slice(0, 3).join(' | ')}${inTemp.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: inTemp, filesFile: 'in-temp.txt' })
  if (byList.length) out.push({ name: `mac: ${byList.length} file(s) written outside the root were taken as another program's by the operator's known-written list, each named in known-by-list.txt: ${byList.slice(0, 3).join(' | ')}${byList.length > 3 ? ' | ...' : ''}`, ok: true, detail: '', note: true, files: byList, filesFile: 'known-by-list.txt' })

  if (f['selftest.txt'] !== undefined) {
    const st = judgeSelfTest(f['selftest.txt'])
    add('mac: the sandbox self test held (decoy data folder, decoy port, decoy program, loopback ok)', st.ok, st.ok ? 'all passed' : `failed ${st.failed.join(', ') || '-'}; missing ${st.missing.join(', ') || '-'}`)
  }
  if (f['sandbox-denials.txt'] !== undefined) {
    const d = judgeSandboxDenials(f['sandbox-denials.txt'])
    add('mac: the sandbox denied nothing to the run\'s own processes (their pids from run-pids.sh; an attempt is a finding)', d.ok, d.detail)
    if (d.unattributed > 0) out.push({ name: `mac: ${d.unattributed} sandbox denial(s) of processes outside the run's pid list on production paths (a person reads them: unattributed.txt)`, ok: true, detail: '', note: true })
    // Every other program's own sandbox in the window (run 31b55c: ecosystemd, logd_helper): not the run's processes, never a finding.
    const others = /^other sandboxed processes:\s*(\d+)/m.exec(f['sandbox-denials.txt'])
    if (others && Number(others[1]) > 0) out.push({ name: `mac: ${others[1]} sandbox denial(s) of other programs in the window (not processes of the run's pid list: counted apart in sandbox-denials.txt, never a finding)`, ok: true, detail: '', note: true })
  }
  if (f['nat.txt'] !== undefined) add('mac: no connect from clouddev to the Mac\'s own addresses opened (nat.txt, kept out of the repo)', !/open: (?!none)/.test(f['nat.txt']), 'see nat.txt')
  const gate = judgeMacGate(before, o.task ? { quietBy: o.task } : {})
  add('mac: the gate of this run said go (not refused, nothing to wait for)', gate.verdict === 'go', gate.verdict === 'go' ? 'go' : [...gate.refuse, ...gate.wait].slice(0, 3).join(' | '))
  return out
}

/**
 * Why a file of unknown source is other work's, or null (then it stays of unknown source, a FAIL). The caller asks only when the
 * run's own guarantees hold: the cleanup ended every process of the run by pid and its root is gone, and the sandbox denied the run's
 * processes nothing (0 run denials, the self test seen). Then no process either gate lists is the run's (the preflight gate ran before
 * the run made anything, the post gate after the cleanup ended all of it), and a proof is one of:
 *   - the command of a process a gate lists names the file itself (a whole word, /tmp and /private/tmp alike: `tee /tmp/x/w.txt`);
 *   - the file is in a Claude Code session's folder (/private/tmp/claude-<uid>/<working folder>/<session id>/), and a process a gate
 *     lists names that session id, or has that working folder as its own (the run never runs Claude Code: prepare.sh's stand-in);
 *   - the file is in a folder the run's sandbox profile denies to every process of the run (mac-sandbox.ts denyFolders): a sandboxed
 *     process of the run trying to write there is denied and counted, and the count is 0; the run's processes outside the sandbox
 *     (the ps broker, the ssh master, caffeinate, the gate, prepare.sh, the cleanup) write nothing there.
 * A path alone (a folder some program is known to use, a name that looks like a tool's) is no proof.
 */
export function otherWorkProof(file: string, before: GateFacts, after: GateFacts): string | null {
  const norm = (p: string) => p.replace(/^\/tmp\//, '/private/tmp/').replace(/^\/var\//, '/private/var/')
  const target = norm(file)
  const beforeKeys = new Set(before.rows.map((r) => `${r.pid} ${r.start}`))
  const listed = [...before.rows.map((r) => ({ r, by: 'the gate', paths: before.paths })), ...after.rows.filter((r) => !beforeKeys.has(`${r.pid} ${r.start}`)).map((r) => ({ r, by: 'the post gate', paths: after.paths }))]
  const words = (cmd: string) => cmd.split(/\s+/).map((x) => x.replace(/^['"]|['"]$/g, ''))
  const named = listed.find(({ r }) => words(r.cmd).some((x) => x.startsWith('/') && norm(x) === target))
  if (named) return `the command of pid ${named.r.pid} (${named.r.cmd.slice(0, 120)}), listed by ${named.by}, names it`
  const m = /^\/private\/tmp\/claude-(\d+)\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//.exec(target)
  if (m && Number(m[1]) === before.uid) {
    const bySession = listed.find(({ r }) => r.cmd.includes(m[3]!))
    if (bySession) return `a Claude Code session's folder of session ${m[3]}, which pid ${bySession.r.pid} (listed by ${bySession.by}) runs`
    const encode = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, '-')
    const byCwd = listed.find(({ r, paths }) => { const cwd = paths.get(r.pid)?.cwd; return cwd !== undefined && encode(cwd) === m[2] })
    if (byCwd) return `a Claude Code session's folder for ${byCwd.paths.get(byCwd.r.pid)!.cwd}, the working folder of pid ${byCwd.r.pid} (listed by ${byCwd.by})`
  }
  const denied = denyFolders(before.home).find((d) => isUnder(target, d) || isUnder(file, d))
  if (denied) return `in ${denied}, a folder the run's sandbox denies to every run process (0 run denials)`
  return null
}

/** The files a person reads, in order (design/mac-step-commands.md section 8). */
export const EVIDENCE_READ_ORDER = ['preflight.txt', 'procs-diff.txt', 'written-since.txt', 'cleanup.txt', 'tunnels.txt', 'isolation.txt', 'nat.txt', 'sandbox.txt', 'listeners.txt'] as const

export { parseDeployShape }
