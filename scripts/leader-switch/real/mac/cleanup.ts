/**
 * Rehearsal (b)'s cleanup on a machine without /proc (macOS), and the same rules in TypeScript so Linux tests them with
 * real processes (real/cleanup.sh is the Linux shell twin; the two print the same lines). The operator runs it on the Mac
 * through the root's own bun, outside the agent's sandbox, at every end:
 *
 *   <root>/bin/bun <root>/code/scripts/leader-switch/real/mac/cleanup.ts <root> [--keep-root]
 *
 * Ends every process of the rehearsal by pid only, and removes <root>. A process is the rehearsal's when it belongs to this
 * account, its working directory or its program is under <root>, it started after <root>/run/started, and it has no
 * terminal. Every check is made again right before each signal, with the start key read before and after. The pids the
 * agent recorded (<root>/run/pids.jsonl) are checked too: one still running as recorded but no longer under <root> is named
 * and keeps <root>. No signal by name or command line, none to a group, none to this process or its parents.
 * Exit 0: clean; 3: a process is left (named), <root> kept; 2: refused.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isUnder, platformProvider, type ProcProvider, type ProcRow } from '../../mac-proc.js'
import { clearPrefDecoy, prefDecoyPlist, prefProbeRefusal } from './pref-probe.js'
import { selfTestDecoys } from '../../mac-written.js'
import { declareOwnKills } from '../../own-kills.js'
import { removeTreeSync } from '../../../../src/utils/remove-tree.js'

export interface CleanupOptions {
  keepRoot?: boolean
  provider?: ProcProvider
  kill?: (pid: number, sig: NodeJS.Signals) => void
  sleep?: (ms: number) => Promise<void>
  graceMs?: number
  selfPid?: number
  uid?: number
  /** Pids never signalled (the operator's own shell and the ssh master it keeps for the last step). */
  spare?: number[]
  /** Tests: S5's preference decoy (default: pref-probe.ts, a Mac's only). */
  prefDecoy?: { refused: (domain: string) => string | null; exists: (domain: string) => boolean; clear: (domain: string) => Promise<unknown> }
}

const PREF_DECOY = { refused: (d: string) => prefProbeRefusal(['clear', d]), exists: (d: string) => fs.existsSync(prefDecoyPlist(d)), clear: clearPrefDecoy }

export async function cleanupRoot(rootArg: string, o: CleanupOptions = {}): Promise<{ lines: string[]; code: number }> {
  const lines: string[] = []
  const say = (s: string) => lines.push(s)
  const provider = o.provider ?? platformProvider()
  const kill = o.kill ?? ((pid, sig) => process.kill(pid, sig))
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)))
  const grace = o.graceMs ?? 20_000
  const me = o.selfPid ?? process.pid
  const uid = o.uid ?? process.getuid?.() ?? -1
  const refuse = (why: string) => { say(`cleanup: ${why}`); return { lines, code: 2 } }

  if (!path.isAbsolute(rootArg) || rootArg.split('/').filter(Boolean).length < 2) return refuse(`refusing root '${rootArg}': an absolute folder at least two levels deep`)
  if (`/${rootArg}/`.includes('/./') || `/${rootArg}/`.includes('/../')) return refuse(`refusing root '${rootArg}': no . or .. parts`)
  if (!fs.existsSync(path.join(rootArg, 'run/started')) || !fs.existsSync(path.join(rootArg, 'run/id'))) return refuse(`${rootArg}/run/started or ${rootArg}/run/id is missing: not a root this rehearsal made; nothing done`)
  let root: string
  try { root = fs.realpathSync(rootArg) } catch { return refuse('cannot resolve the root') }
  if (root.split('/').filter(Boolean).length < 2) return refuse(`refusing root '${root}' (resolved): an absolute folder at least two levels deep`)
  const startedAt = Number(fs.readFileSync(path.join(root, 'run/started'), 'utf8').trim())
  if (!Number.isFinite(startedAt) || startedAt <= 0) return refuse(`${root}/run/started holds no start; nothing done`)

  const rows = () => new Map(provider.list().map((r) => [r.pid, r]))
  const ancestors = (() => { const m = rows(); const out = new Set<number>([me]); for (let p = m.get(me)?.ppid; p && p > 1 && !out.has(p); p = m.get(p)?.ppid) out.add(p); return out })()
  for (const s of o.spare ?? []) ancestors.add(s)
  const underNow = (pid: number) => { const e = provider.paths([pid]).get(pid); return !!e && (isUnder(e.cwd, root) || isUnder(e.exe, root)) }
  const describe = (pid: number, now = rows()) => { const r = now.get(pid); const e = provider.paths([pid]).get(pid); return `pid ${pid} started ${r?.start ?? ''} cwd ${e?.cwd ?? ''} exe ${e?.exe ?? ''} cmd ${(r?.cmd ?? '').slice(0, 200)}` }
  const gone = (pid: number) => !rows().has(pid) || isZombie(pid)
  // Every check for a signal, with the start key the same before and after: still the same process.
  const oursNow = (pid: number, key: number) => {
    const a = rows().get(pid)
    if (!a || a.start !== key || a.uid !== uid || a.tty !== '' || !underNow(pid)) return false
    return rows().get(pid)?.start === key
  }

  // Every candidate: each process of this account under <root>, and each recorded pid.
  const all = [...rows().values()].filter((r: ProcRow) => r.uid === uid && r.pid > 1 && !ancestors.has(r.pid))
  const paths = provider.paths(all.map((r) => r.pid))
  const cands = all.filter((r) => { const e = paths.get(r.pid); return !!e && (isUnder(e.cwd, root) || isUnder(e.exe, root)) })
  const candPids = new Set(cands.map((r) => r.pid))
  let recordedLeft = 0
  const recFile = path.join(root, 'run/pids.jsonl')
  let nRec = 0
  if (fs.existsSync(recFile)) {
    const seen = new Set<string>()
    // One process list for every record (a run has hundreds: the agent records each descendant): each is only named here, never signalled.
    const snap = rows()
    for (const l of fs.readFileSync(recFile, 'utf8').split('\n')) {
      let e: { pid?: number; tick?: number | null; what?: string }
      try { e = JSON.parse(l) } catch { continue }
      if (!Number.isInteger(e.pid)) continue
      // A record's names, or the second it was seen gone, as the agent saw them (machine-ops.ts recordDescendants): no start of its own.
      if (e.what !== 'seen' && e.what !== 'gone') nRec++
      const k = `${e.pid}:${e.tick}`
      if (seen.has(k) || candPids.has(e.pid!) || ancestors.has(e.pid!)) continue
      seen.add(k)
      const r = snap.get(e.pid!)
      if (!r) continue
      if (e.tick !== null && e.tick !== undefined && r.start === e.tick) { say(`LEFT ALONE (recorded and still running, but its cwd and program are not under ${root}): ${describe(e.pid!, snap)}`); recordedLeft++ }
      else say(`LEFT ALONE (a recorded pid now another process's): ${describe(e.pid!, snap)}`)
    }
  }

  const killed: Array<[number, number]> = []
  for (const r of cands) {
    if (r.start < startedAt) { say(`LEFT ALONE (under ${root} but started before the rehearsal, ${startedAt}): ${describe(r.pid)}`); continue }
    if (r.tty !== '') { say(`LEFT ALONE (a terminal's process: a person's): ${describe(r.pid)}`); continue }
    if (!oursNow(r.pid, r.start)) { say(`LEFT ALONE (changed while checked): pid ${r.pid}`); continue }
    say(`TERM ${describe(r.pid)}`)
    try { kill(r.pid, 'SIGTERM'); killed.push([r.pid, r.start]) } catch { say(`TERM failed: pid ${r.pid}`) }
  }
  for (let waited = 0; waited < grace && killed.some(([p]) => !gone(p)); waited += 1000) await sleep(1000)
  for (const [pid, key] of killed) {
    if (gone(pid)) continue
    if (oursNow(pid, key)) { say(`KILL ${describe(pid)}`); try { kill(pid, 'SIGKILL') } catch { say(`KILL failed: pid ${pid}`) } }
  }
  await sleep(1000)

  // Anything still there that is the rehearsal's (a zombie its parent has not reaped does not count: it runs nothing).
  const left = new Set<number>()
  const now = [...rows().values()].filter((r) => r.uid === uid && r.pid > 1 && !ancestors.has(r.pid))
  const nowPaths = provider.paths(now.map((r) => r.pid))
  for (const r of now) { const e = nowPaths.get(r.pid); if (e && (isUnder(e.cwd, root) || isUnder(e.exe, root)) && !/^\[.*\]$|^\(.*\)$|<defunct>/.test(r.cmd) && !isZombie(r.pid)) left.add(r.pid) }
  if (left.size || recordedLeft) {
    for (const pid of left) say(`LEFT ${describe(pid)}`)
    say(`cleanup: a process of the rehearsal is still there; ${root} kept`)
    return { lines, code: 3 }
  }
  say(`cleanup: ${nRec} recorded start(s), none still running as recorded; ${killed.length} signalled`)
  say('cleanup: no process of the rehearsal left')
  if (o.keepRoot) { say(`cleanup: ${root} kept (--keep-root)`); return { lines, code: 0 } }
  const writable = (p: string) => { try { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isSymbolicLink()) continue; try { fs.chmodSync(f, e.isDirectory() ? 0o700 : 0o600) } catch { /* gone */ } if (e.isDirectory()) writable(f) } fs.chmodSync(p, 0o700) } catch { /* gone */ } }
  writable(root)
  try { removeTreeSync(root) } catch { /* said below */ }
  if (fs.existsSync(root)) { say(`cleanup: ${root} could not be removed`); return { lines, code: 3 } }
  say(`cleanup: ${root} removed`)
  // S5's write decoy beside the root (prepare.sh makes and removes it; left only when prepare stopped in between).
  const decoys = selfTestDecoys(root)
  const dw = decoys.write
  if (fs.existsSync(dw)) { removeTreeSync(dw); say(`cleanup: ${dw} removed (the self test's write decoy)`) }
  // S5's preference decoy (prepare.sh clears it; left only when prepare stopped in between): a Mac's, of a run root's name only.
  const dp = decoys.prefDomain
  // A clear that throws (CoreFoundation's call) is said and fails the cleanup: every line above is kept.
  const pd = o.prefDecoy ?? PREF_DECOY
  if (pd.refused(dp) === null && pd.exists(dp)) {
    try { await pd.clear(dp) } catch (err) { say(`cleanup: preference decoy not cleared: ${err instanceof Error ? err.message : String(err)}`); return { lines, code: 4 } }
    say(`cleanup: the preference decoy ${dp} cleared (the self test's)`)
  }
  return { lines, code: 0 }
}

/** Linux: a zombie (state Z) runs nothing. Elsewhere unknown: false. */
function isZombie(pid: number): boolean {
  try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2, s.lastIndexOf(')') + 3) === 'Z' } catch { return false }
}

if (import.meta.main) {
  declareOwnKills()
  const args = process.argv.slice(2)
  const root = args.find((a) => !a.startsWith('--')) ?? ''
  // The only folder this ever removes is a run's root (the emergency script and prepare.sh check the same name).
  if (!/^\/private\/tmp\/wrb-[0-9a-f]+$/.test(root) && process.env.WALNUT_REHEARSAL_TEST !== '1') { console.log(`cleanup: refusing root '${root}': not /private/tmp/wrb-<run>`); process.exit(2) }
  const spare = args.filter((a) => a.startsWith('--spare=')).map((a) => Number(a.slice(8))).filter(Number.isInteger)
  const r = await cleanupRoot(root, { keepRoot: args.includes('--keep-root'), spare })
  for (const l of r.lines) console.log(l)
  process.exit(r.code)
}
