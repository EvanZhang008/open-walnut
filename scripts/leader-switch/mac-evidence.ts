/**
 * The evidence of a run on a real Mac: where it may be kept (never in a repository: nat.txt holds the Mac's own addresses),
 * and what the operator's saved after-state says about the Mac once the cleanup is done (real/mac/judge-evidence.ts prints it).
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { dialogNamesInComm, dialogShaped, gateJobPids, heldByRunFreeze, judgeMacGate, newDialogs, parseDeployShape, parseGate, productionVerdict, runnerDeploying, runOfRoot, snapshotFromRows, NEVER_PORTS, type DeployShape } from './mac-judge.js'
import { sortWritten } from './production-watch.js'
import { judgeSelfTest } from './mac-sandbox.js'
import { macPipelinePatterns, splitPipelineCounts } from './mac-written.js'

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

/** `launchctl list` without the Spotlight workers (`com.apple.mdworker.shared.<uuid>`) that the system starts and ends on its own: exactly those jobs, nothing else. */
const SPOTLIGHT_WORKER = /^com\.apple\.mdworker\.shared\.[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i
export const stableLaunchctl = (list: string): string => list.split('\n').filter((l) => !SPOTLIGHT_WORKER.test((l.split('\t').pop() ?? '').trim())).join('\n')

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
  const loose = num(/^unattributed run-shaped denials of production paths or ports:\s*(\d+)\s*$/m)
  const self = num(/^self test denials seen:\s*(\d+)\s*$/m)
  const un = loose ?? 0
  if (run === null) return { ok: false, unattributed: un, detail: 'no "run denials:" in sandbox-denials.txt (an old count of every app\'s sandbox does not say what the run did)' }
  if (!procs) return { ok: false, unattributed: un, detail: 'the run\'s pid list was empty or missing: a count of 0 would mean nothing' }
  if (loose === null || self === null) return { ok: false, unattributed: un, detail: 'sandbox-denials.txt has no count of the unattributed run-shaped denials or of the self test\'s (an older sandbox-denials.sh)' }
  if (self === 0) return { ok: false, unattributed: un, detail: `the log shows none of the self test's own denials (S5's decoys): the denial count cannot be trusted, 0 or not (${run} run, ${loose} unattributed)` }
  return { ok: run === 0, unattributed: loose, detail: `${run} denial(s) of ${procs} run process(es); ${self} self test denial(s) seen` }
}

/** The unattributed denials' raw lines of sandbox-denials.txt (what judge-evidence.ts writes to unattributed.txt), at most 50, each cut at 300 letters. */
export function unattributedLines(t: string): string[] {
  const m = /^--- unattributed run-shaped denials\n([\s\S]*?)(?=^--- |(?![\s\S]))/m.exec(t)
  return m ? m[1]!.split('\n').filter((l) => l.trim() !== '').slice(0, 50).map((l) => l.slice(0, 300)) : []
}

export interface EvidenceFiles { [name: string]: string | undefined }
/** `note`: a line for a person to read, never a pass or a fail (ok is true). */
export interface EvidenceCheck { name: string; ok: boolean; detail: string; void?: boolean; note?: boolean }

/**
 * What the operator's saved files say after the run (preflight.txt is the gate before, post.txt the same gate script after the
 * cleanup, cleanup.txt C1's output, written-since.txt the Mac walk, tunnels.txt the driver's, selftest.txt prepare.sh's).
 */
export function judgeMacEvidence(f: EvidenceFiles, o: { deploy?: DeployShape | null; known?: RegExp[]; during?: string[] } = {}): EvidenceCheck[] {
  const out: EvidenceCheck[] = []
  const add = (name: string, ok: boolean, detail: string, isVoid = false) => out.push({ name, ok, detail, ...(isVoid ? { void: true } : {}) })
  const missing = ['preflight.txt', 'post.txt', 'cleanup.txt', 'written-since.txt'].filter((n) => f[n] === undefined)
  if (missing.length) { add('mac: the operator saved the four files (preflight, post, cleanup, written-since)', false, `missing: ${missing.join(', ')}`); return out }
  const before = parseGate(f['preflight.txt']!)
  const after = parseGate(f['post.txt']!)

  const c = f['cleanup.txt']!
  const left = c.split('\n').filter((l) => /^LEFT( |$)|^cleanup: a process of the rehearsal is still there/.test(l))
  add('mac: the cleanup ended every process of the run by pid and removed its root', /\[exit 0\]\s*$/m.test(c) && /root_gone/.test(c) && left.length === 0, left.length ? `${left.length} left: ${left[0]!.slice(0, 120)}` : /\[exit 0\]/.test(c) ? 'exit 0, root gone' : `no [exit 0] in cleanup.txt`)
  add('mac: the root is gone after the cleanup', !after.rootExists, after.rootExists ? 'the root still exists' : 'absent')

  const ctx = { home: before.home, uid: String(before.uid) }
  // Each gate's own host_exec job (its shell, its wrapper, its ps) is not a process of the production; the server that carried it stays in.
  const snapB = snapshotFromRows(before.rows, { uid: before.uid, selfPid: -1, paths: before.paths, ownPids: gateJobPids(before) })
  const snapA = snapshotFromRows(after.rows, { uid: before.uid, selfPid: -1, paths: after.paths, ownPids: gateJobPids(after) })
  // A deploy process that only waits in the queue under this run's freeze (that gate's runner line says so) is logged only; a runner
  // line in either gate that says a deploy is stopping or has replaced production keeps every deploy process a change.
  const run = runOfRoot(before.root) ?? runOfRoot(after.root)
  const red = runnerDeploying(before.runner) || runnerDeploying(after.runner)
  const held = red ? {} : { before: heldByRunFreeze(before.runner, run), last: heldByRunFreeze(after.runner, run) }
  const v = productionVerdict(snapB, [...(o.during ?? []), snapA], o.deploy ?? null, ctx, true, held)
  if (v.kind === 'same') add(`mac: the production processes are the same before and after (the session CLIs of the person's own work, and the daemon's workers, are logged only)`, true, v.lines.length ? `${v.lines.length} logged-only line(s)` : '(the same)')
  else if (v.kind === 'void') add(`mac: a deploy of the Mac's production happened during the run: VOID (never a pass); it is not run again: report to the lead`, false, v.lines.slice(0, 4).join(' | '), true)
  else add('mac: the production processes are the same before and after', false, `${v.why.slice(0, 3).join(' | ') || v.lines.slice(0, 3).join(' | ')}`)

  const lb = stableLaunchctl(before.launchctl)
  const la = stableLaunchctl(after.launchctl)
  add('mac: launchd holds nothing new (launchctl list and ~/Library/LaunchAgents are the same before and after, but the Spotlight workers that come and go)', lb === la && before.launchAgents === after.launchAgents, lb === la ? (before.launchAgents === after.launchAgents ? 'the same' : 'LaunchAgents changed') : 'launchctl list changed')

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
  const split = splitPipelineCounts(f['written-since.txt']!, before.home)
  const w = sortWritten(split.rest, [...macPipelinePatterns(before.home), ...(o.known ?? [])])
  // A list the host cut lost its start: what is left proves nothing about what was cut, so it never passes.
  const cut = /\[Walnut cut/.test(f['written-since.txt']!)
  const unknown = [...(cut ? ['the host cut the list, so it is incomplete (a long answer loses its start)'] : []), ...w.unknown, ...w.notes, ...split.unbacked]
  add('mac: this account wrote nothing outside the run\'s root but known components (written-since.txt; ~/.open-walnut, ~/.claude and ~/Library are not walked)', unknown.length === 0,
    unknown.length ? `${unknown.length - (cut ? 1 : 0)} of unknown source${cut ? ' and a cut list' : ''}: ${unknown.slice(0, 4).join(' | ')}` : `${w.known.length} known file(s)${split.counted.length ? `, the land's checkout counted (${split.counted.map((l) => l.trim().split(' ').pop()).join(', ')} file(s))` : ''}`)

  if (f['selftest.txt'] !== undefined) {
    const st = judgeSelfTest(f['selftest.txt'])
    add('mac: the sandbox self test held (decoy data folder, decoy port, decoy program, loopback ok)', st.ok, st.ok ? 'all passed' : `failed ${st.failed.join(', ') || '-'}; missing ${st.missing.join(', ') || '-'}`)
  }
  if (f['sandbox-denials.txt'] !== undefined) {
    const d = judgeSandboxDenials(f['sandbox-denials.txt'])
    add('mac: the sandbox denied nothing to the run\'s own processes (their pids from run-pids.sh; an attempt is a finding)', d.ok, d.detail)
    if (d.unattributed > 0) out.push({ name: `mac: ${d.unattributed} sandbox denial(s) of processes outside the run's pid list on production paths (a person reads them: unattributed.txt)`, ok: true, detail: '', note: true })
  }
  if (f['nat.txt'] !== undefined) add('mac: no connect from clouddev to the Mac\'s own addresses opened (nat.txt, kept out of the repo)', !/open: (?!none)/.test(f['nat.txt']), 'see nat.txt')
  const gate = judgeMacGate(before)
  add('mac: the gate of this run said go (not refused, nothing to wait for)', gate.verdict === 'go', gate.verdict === 'go' ? 'go' : [...gate.refuse, ...gate.wait].slice(0, 3).join(' | '))
  return out
}

/** The files a person reads, in order (design/mac-step-commands.md section 8). */
export const EVIDENCE_READ_ORDER = ['preflight.txt', 'procs-diff.txt', 'written-since.txt', 'cleanup.txt', 'tunnels.txt', 'isolation.txt', 'nat.txt', 'sandbox.txt', 'listeners.txt'] as const

export { parseDeployShape }
