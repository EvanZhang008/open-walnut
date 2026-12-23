/**
 * The leader-switch rehearsal on one Linux dev box (docs/reference/leader-switch.md,
 * "Rehearsal"): real servers on synthetic homes, three local witnesses, the real
 * `walnut leader switch` command. Prints one line per check; exits 1 when one fails.
 *
 *   bun scripts/leader-switch-rehearsal.ts <work dir> [--gb N] [--kills] [--stops] [--trials] [--flag-off (also: on with no witnesses)] [--restarts] [--paths] [--console [--as-installed] [--away-seconds N]] [--takeover [kill,cut,sleep,off]] [--all] [--keep]
 *   bun scripts/leader-switch-rehearsal.ts <work dir> --remote [--only <scenario,...>] [--gb N [--filler tracked|ignored] [--slow-copy-back]] [--in-process-daemon default|off] [--git-watch <log>] [--keep]
 *   bun scripts/leader-switch-rehearsal.ts <work dir> --remote --real <host> --real-socket <ssh control socket> --real-root <folder there> [--real-known-written <file>] [--real-production-update <file>] [--real-evidence <dir>] [--keep-real-root] [the --remote flags]
 *   bun scripts/leader-switch-rehearsal.ts <work dir> --remote --real-fake <folder here> [--real-evidence <dir>] [--keep-real-root] [the --remote flags]
 *   bun scripts/leader-switch-rehearsal.ts [<work dir>] --remote --real-dial mac --real-plan <plan.json> --real-token-file <file> --real-gate <the gate facts JSON (real/mac/gate-facts.ts, made on the Mac)> --real-evidence <dir outside any repo> [--real-production-update <Mac deploy shape>] [--real-wait-minutes N] --only mac-shaped [--s0]
 *   bun scripts/leader-switch-rehearsal.ts [<work dir>] --remote --real-dial-fake <folder here> [--real-evidence <dir>] --only mac-shaped
 *
 * With a Mac that dials in (or its fake) the work dir may be left out: the driver makes a short one under /tmp, and it refuses a
 * given one at once, before anything else, when a unix socket of the run would not fit under it (socket-room.ts; B's root is
 * judged the same way). `--s0` runs the real Mac's exact command against the fake Mac (the operator's step S0, s0-record.ts);
 * the real run refuses unless S0 passed with the same arguments, commit and plan.
 *
 * Without a scenario flag it runs the main one: A leads, a standby copy to B, load through
 * A's API, the switch to B, every check, A started again by hand (online and offline), writes
 * on B, the switch back; then a home moved to another HOME prefix (`--paths` runs only that). `--gb N` puts N GB of filler in A's home first (the downtime of a
 * real-sized home; the first standby batch of 20 GB takes about 20 minutes). `--kills` kills
 * the command at each step and resumes it (`--no-back`: no switch back, for a large home on a full disk); `--trials` breaks the copy three ways.
 * `--stops` runs the switch stop's cases (leader-switch/stop-rehearsal.ts): a writer after the first final batch, a
 * signal and a kill during it, the old leader's own cancel when no stop comes, a launcher that restarts the home, `--status`.
 * `--console` runs the old leader's console after the switch (leader-switch/console-rehearsal.ts):
 * the Mac app's handling replayed the whole time, B cut off for `--away-seconds` (default 60),
 * A's home checked by its manifest classes; `--as-installed` keeps A's daemon state where an
 * installed one does (inside the home). It needs the built app (`bun run build`). Everything
 * stays inside <work dir>; nothing reads ~/.open-walnut or uses :3456.
 * `--plugin-backend` runs a plugin backend on the machine that led before, in the console's world
 * (leader-switch/plugin-backend-rehearsal.ts, experiment plugin_backend_on_host): its routes, tool,
 * writes and sends through B, A cut off, moving back refused, the flag off. Not part of `--all`.
 * `--remote` is rehearsal (a) of the switch between machines (leader-switch/remote-rehearsal.ts): three
 * machines with their own HOME, machine id and real daemon, the companion, every link a proxy the run cuts
 * or slows; it is not part of `--all` (`--only` picks scenarios, `--gb N` the size for the downtime runs). It runs
 * the default configuration (each server runs its machine's daemon in its own process, experiment
 * `in_process_daemon`); `--in-process-daemon off` pins the daemon program of its own (the legacy shape).
 * The header and every TIME line name the setting. After its scenarios (a) runs `mac-shaped` in a world of its own
 * (B keeps no witness and nobody dials it: it commits through the companion's witness relay with A's server stopped);
 * `--only mac-shaped` runs that alone (with `--real` or `--real-fake` too, and then only that alone: B on another machine, as a real Mac is, with nothing
 * tunnelled to its server and the proofs of leader-switch/isolation.ts). Then the automatic takeover, each fault in a world of its own with the takeover on
 * (leader-switch/remote-takeover.ts: `takeover-kill`, `takeover-cut`, `takeover-sleep`; `--only takeover` runs the three
 * alone; with `--real` only when `--only` names them). `--git-watch <log>` (diagnostics) puts a git shim first on every
 * machine's PATH and logs each git on a machine's home there, and who wrote a home's empty tree object (leader-switch/git-watch.ts).
 * `--slow-copy-back` (with `--remote`, for `--only measure`): the copy link back is slowed to 20 Mbit/s before the first
 * switch of the measure, so the whole home the new leader copies back (the first batch after a switch) runs at 20 Mbit/s;
 * its TIME line gives the batch's duration, bytes and MB/s, and the bound used (the whole home at 2.5 MB/s, by the filler size).
 * Without it the whole home is waited for unslowed and only the final catch-up is slowed. The main scenario and the measure
 * also print each witness's renew round trip per machine (TIME `witness renew round trip ...`; the leader status's `permit.renewRtt`).
 * `--real-known-written <file>` names the other machine's own host components' files (globs under /tmp, one a line,
 * real-world.ts knownWrittenPatterns): listed apart in written-since.txt; every other file it lists fails the run.
 * `--real-production-update <file>` gives the shape of the production's own update there (production-watch.ts
 * updateShapePatterns): an update of that whole shape during the run voids it (exit 4, never a pass), else ABORT.
 * `--real <host>` is rehearsal (b) (leader-switch/real-world.ts): the same scenarios with machine B on that host, every
 * link an ssh tunnel through the control socket of a master connection a person opened on the clouddev host
 * (leader-switch/real/ssh-master.sh), B's root `--real-root` made fresh there and removed at the end
 * (`--keep-real-root` keeps it; every process of the run there is ended either way). It runs only a clean tree whose
 * commit is on trunk. `--real-fake <folder>` runs the same driver with B in `<folder>/b2b-real` on this computer (the
 * driver's own test: no other machine, any commit). With `--real-confined` (only with `--real-fake`) it then lists every
 * file of this computer created or changed during the run outside B's root and A's own places (the work dir, the
 * evidence, the driver's HOME and TMPDIR, which must then be folders of their own): B's environment writes nothing
 * outside its root, or the check fails naming what it wrote.
 */
import fs from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { declareOwnKills } from './leader-switch/own-kills.js'
import { rehearseConsole } from './leader-switch/console-rehearsal.js'
import { rehearseLateWriter, rehearseLauncherRace, rehearseServerKilledInFinalBatch, rehearseSignalInFinalBatch, rehearseStopWait } from './leader-switch/stop-rehearsal.js'
import { KILL_POINTS, TRIAL_FAILURES, rehearseCancel, rehearseCancelAfterCommit, rehearseFlagOff, rehearseHomePrefix, rehearseNoWitnesses, rehearseRestart, rehearseLedgerControl, rehearseKill, rehearseSwitchAndBack, rehearseTrialFailure, type Check } from './leader-switch/rehearsal.js'

import { PICKED_MARGIN_BYTES, SOCKET_MAX_BYTES, longest, macRunSockets, pickWorkRoot, runStamp, socketRoomProblem, REMOTE_DIR } from './leader-switch/socket-room.js'

declareOwnKills()
const args = process.argv.slice(2)
const flagOf = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
// A run with a Mac that dials in, its fake, or its S0: the work dir may be left out (the driver picks a short one), and every
// unix socket path of both worlds is judged before anything else (socket-room.ts; run 312589 found a long one only after the dial).
const dialRun = flagOf('--real-dial') === 'mac' || args.includes('--real-dial-fake')
const s0 = args.includes('--s0')
if (s0 && flagOf('--real-dial') !== 'mac') { console.error('--s0 is the real Mac run\'s own command (--real-dial mac ...) run against the fake Mac'); process.exit(2) }
const given = args[0] && !args[0].startsWith('--') ? args[0] : null
if (!given && !dialRun) {
  console.error('usage: bun scripts/leader-switch-rehearsal.ts <work dir> [--gb N [--filler tracked|ignored] [--slow-copy-back (with --remote)]] [--kills] [--stops] [--trials] [--flag-off] [--restarts] [--paths] [--console] [--plugin-backend] [--all] [--no-back] [--port-base N] [--keep]')
  process.exit(2)
}
const flagArgs = given ? args.slice(1) : args
const stamp = runStamp()
const root = given ?? pickWorkRoot(stamp)
const work = path.resolve(root, stamp)
// The run's own folders that hold no file at its end (a refusal or a failure before anything was written): gone at exit,
// so KEPT (keptLine) names only what holds evidence.
if (dialRun) process.on('exit', () => { for (const p of ownPlaces()) if (noFileIn(p)) fs.rmSync(p, { recursive: true, force: true }) })
function noFileIn(dir: string): boolean {
  try { return fs.readdirSync(dir, { withFileTypes: true }).every((e) => e.isDirectory() && noFileIn(path.join(dir, e.name))) } catch { return true }
}
if (dialRun) {
  // B's roots: the Mac's (the plan's), the fake Mac's folder here, and S0's own fake Mac (in the work dir: s0FakeDir).
  const bRoots: string[] = []
  const planFile = flagOf('--real-plan')
  const refuse = (why: string) => { console.error(`REFUSED  ${why}; nothing was done (no stage, no ssh, nothing on the Mac)`); if (!given) fs.rmSync(root, { recursive: true, force: true }); process.exit(2) }
  // A plan that does not read is refused below with the other arguments (realWorld), still before anything is done.
  if (planFile) { try { bRoots.push(String((JSON.parse(fs.readFileSync(planFile, 'utf8')) as { root: unknown }).root)) } catch { /* realWorld refuses it */ } }
  if (flagOf('--real-dial-fake')) bRoots.push(path.join(path.resolve(flagOf('--real-dial-fake')!), 'b2b-real'))
  if (s0) bRoots.push(path.join(s0FakeDir(root), 'b2b-real'))
  const why = socketRoomProblem(path.resolve(root, stamp), bRoots)
  if (why) refuse(`the work dir ${root} is too deep for the run's unix sockets: ${why}; give a shorter one, or none (the driver picks one)`)
  const l = longest(macRunSockets(path.resolve(root, stamp), '/').here)
  console.log(`WORK  ${root} (${given ? 'given' : `picked by the driver, ${PICKED_MARGIN_BYTES} bytes under the limit at least`}); the longest unix socket of this computer's side is ${l.bytes} bytes of ${SOCKET_MAX_BYTES}: ${l.path}`)
}
/** S0's fake Mac: a folder of the work dir (short, as the work dir is). */
function s0FakeDir(r: string): string { return path.join(path.resolve(r), 'f') }
const has = (f: string) => args.includes(f)
const gbAt = args.indexOf('--gb')
const gb = gbAt >= 0 ? Number(args[gbAt + 1]) : 0
// The large filler under artifacts/ (git tracks it: the pressure case) or voice-archive/ (git ignores it).
const fillerAt = args.indexOf('--filler')
const filler = fillerAt >= 0 ? args[fillerAt + 1] : 'tracked'
if (filler !== 'tracked' && filler !== 'ignored') { console.error('--filler is tracked or ignored'); process.exit(2) }
const all = has('--all')
// What ran, first in the log: its commit and whether the tree had changes beside it (an evidence log names its code).
{
  const repo = path.resolve(import.meta.dirname, '..')
  const git = (a: string[]) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }) } catch { return '' } }
  const changed = git(['status', '--porcelain', '--untracked-files=no']).split('\n').filter((l) => l.trim())
  console.log(`REHEARSAL  commit ${git(['rev-parse', 'HEAD']).trim() || 'unknown'}, tree ${changed.length ? `with ${changed.length} changed file(s): ${changed.slice(0, 5).map((l) => l.slice(3)).join(', ')}` : 'clean'}; args ${flagArgs.join(' ')}; in_process_daemon ${process.env.WALNUT_IN_PROCESS_DAEMON === '1' || process.env.WALNUT_IN_PROCESS_DAEMON === '0' ? `forced ${process.env.WALNUT_IN_PROCESS_DAEMON === '1'} by WALNUT_IN_PROCESS_DAEMON` : 'as each rehearsal config says (default true)'}; ${new Date().toISOString()}`)
}
fs.mkdirSync(work, { recursive: true })

let failed = 0
// Set when a production self-update began during the part (rule A): the part ends void (exit 4), unless a check failed.
let voidedBy = ''
const print = (c: Check) => {
  if (!c.ok) failed++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`)
}
const log = (s: string) => { if (process.env.REHEARSAL_VERBOSE) console.log(s) }

const baseAt = args.indexOf('--port-base')
let port = baseAt >= 0 ? Number(args[baseAt + 1]) : 4800
const ports = () => { port += 2; return { portA: port, portB: port + 1 } }

if (has('--slow-copy-back') && !has('--remote')) { console.error('--slow-copy-back needs --remote'); process.exit(2) }
if (has('--remote')) {
  const { rehearseRemote } = await import('./leader-switch/remote-rehearsal.js')
  const real = await realWorld()
  const onlyAt = args.indexOf('--only')
  const ipdAt = args.indexOf('--in-process-daemon')
  const ipd = ipdAt >= 0 ? args[ipdAt + 1] : 'default'
  if (ipd !== 'default' && ipd !== 'off') { console.error('--in-process-daemon default|off'); process.exit(2) }
  const { inProcessDaemonLabel } = await import('./leader-switch/remote-world.js')
  // Every result of this run is under this setting: the header says it, and so does every measured line.
  console.log(`REMOTE  under ${inProcessDaemonLabel(ipd)}`)
  const r = await rehearseRemote(path.join(work, REMOTE_DIR), print, { portA: port + 2, portB: port + 3, fillerGb: gb, filler, log, inProcessDaemon: ipd, ...(has('--slow-copy-back') ? { slowCopyBack: true } : {}), ...(args.includes('--git-watch') ? { gitWatch: path.resolve(String(args[args.indexOf('--git-watch') + 1])) } : {}), ...(onlyAt >= 0 ? { only: String(args[onlyAt + 1]).split(',') } : {}), ...(real ? { world: real.make, onWorld: real.onWorld } : {}) })
  for (const n of r.notes) console.log(`NOTE  ${n}`)
  for (const [k, v] of Object.entries(r.times)) console.log(`TIME  ${k}: ${v} (under ${r.inProcessDaemon})`)
  await real?.after()
  finish()
}

/**
 * `--real <host>` / `--real-fake <folder>`: rehearsal (b)'s world (real-world.ts), and what the run prints and checks
 * of the other machine itself once it ended: its cleanup there, and its production processes before and after.
 * A changed production process there, SIGINT or SIGTERM: the world is stopped (cleanup there first) and the run ends.
 */
async function realWorld(): Promise<{ make: import('./leader-switch/remote-rehearsal.js').MakeWorld; onWorld: (w: import('./leader-switch/remote-world.js').RemoteWorld) => void; after: () => void | Promise<void> } | null> {
  const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
  const host = flag('--real')
  const fakeDir = flag('--real-fake') ?? flag('--real-dial-fake') ?? (s0 ? s0FakeDir(root) : undefined)
  // A Mac that dials in (mac-dial.ts): the operator makes the root and starts the agent; the driver waits for the dial.
  // `--s0`: the same command run against the fake Mac (s0-record.ts), the operator's step S0 before anything on the Mac.
  const macDial = flag('--real-dial') === 'mac' && !s0
  const dialFake = !!flag('--real-dial-fake') || s0
  if (macDial && flag('--real-dial-fake')) { console.error('--real-dial mac and --real-dial-fake are two runs: give one'); process.exit(2) }
  const { productionIsThisComputer } = await import('./leader-switch/s0-record.js')
  // The fake Mac's "production" is this shared computer's other sessions: logged only. The real Mac's watch stays an ABORT (s0-record.ts).
  const sharedHere = productionIsThisComputer({ realDial: flag('--real-dial'), dialFake: flag('--real-dial-fake'), s0, host })
  if (!host && !fakeDir && !macDial) return null
  const { makeRealWorld, RealRefused } = await import('./leader-switch/real-world.js')
  const { knownWrittenPatterns, updateShapePatterns, UPDATE_BEGAN_REASON } = await import('./leader-switch/production-watch.js')
  const { FakeTransport, SshTransport } = await import('./leader-switch/transport.js')
  const repo = path.resolve(import.meta.dirname, '..')
  const git = (a: string[]) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim() } catch { return '' } }
  const commit = git(['rev-parse', 'HEAD'])
  let transport
  let bRoot: string
  let knownWritten: RegExp[] = []
  let productionUpdate: import('./leader-switch/production-watch.js').UpdateShape | undefined
  let dialOpts: import('./leader-switch/real-world.js').RealOptions['dial']
  if (macDial || dialFake) {
    const { DialTransport } = await import('./leader-switch/mac-dial.js')
    const { randomBytes } = await import('node:crypto')
    // The real Mac's arguments, judged the same way for its run and for its S0 (only the transport differs).
    let realPlan: import('./leader-switch/mac-dial.js').DialPlan | null = null
    let realGate: import('./leader-switch/mac-gate-facts.js').GateFactsPayload | null = null
    if (macDial || s0) {
      const what = s0 ? '--real-dial mac --s0' : '--real-dial mac'
      // One run only (Evan's word: run it once). A VOID or an ABORT cleans up and stops: there is no ledger and no automatic rerun.
      if (flag('--real-void-ledger')) { console.error('--real-void-ledger is gone: a Mac run is made once, a VOID or an ABORT stops it and the lead is told'); process.exit(2) }
      const need = ['--real-plan', '--real-token-file', '--real-gate', '--real-evidence'].filter((f) => !flag(f))
      if (need.length) { console.error(`${what} needs ${need.join(', ')}`); process.exit(2) }
      const { S0_FLAG, s0Key, s0Refusal, writeS0 } = await import('./leader-switch/s0-record.js')
      let planText = ''
      try { planText = fs.readFileSync(flag('--real-plan')!, 'utf8'); JSON.parse(planText) } catch (err) { console.error(`--real-plan ${flag('--real-plan')}: ${(err as Error).message}`); process.exit(2) }
      const evidenceRoot = path.resolve(flag('--real-evidence')!)
      const key = s0Key(flagArgs, commit, planText)
      const dirty = git(['status', '--porcelain', '--untracked-files=no'])
      if (!s0) {
        // Nothing of the real run starts before S0 passed with exactly these arguments, this commit from a clean tree, and this plan.
        const why = s0Refusal(evidenceRoot, key, commit)
        if (why) { console.error(`--real-dial mac: refused: ${why}`); process.exit(2) }
      }
      // The Mac runs only a commit that is on trunk, from a clean tree, and its evidence never goes into a repository (nat.txt holds the Mac's addresses).
      // S0 runs any commit (its record names it and whether the tree was clean; the real run then needs both to be its own).
      const onTrunk = (() => { try { execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, 'refs/trunk/main']); return true } catch { return false } })()
      if (!s0 && (dirty || !onTrunk)) { console.error(`--real-dial mac: refused: the commit ${commit} ${dirty ? 'has a changed tree' : 'is not on trunk (refs/trunk/main)'}; the Mac runs only a landed commit`); process.exit(2) }
      const { evidenceInRepo } = await import('./leader-switch/mac-evidence.js')
      const inRepo = evidenceInRepo(evidenceRoot)
      if (inRepo) { console.error(`--real-evidence ${flag('--real-evidence')} is ${inRepo}: the evidence of a Mac run (nat.txt holds its addresses) stays in the task folder, never in a repository`); process.exit(2) }
      realPlan = JSON.parse(planText) as import('./leader-switch/mac-dial.js').DialPlan
      const { judgePlan } = await import('./leader-switch/mac-dial.js')
      const bad = judgePlan(realPlan)
      if (bad) { console.error(`--real-plan ${flag('--real-plan')}: ${bad}`); process.exit(2) }
      // The token and the gate are read as the real run reads them (the gate's verdict is the real run's: it is read again after F1).
      for (const f of ['--real-token-file', '--real-gate']) { try { if (!fs.readFileSync(flag(f)!, 'utf8').trim()) throw new Error('empty') } catch (err) { console.error(`${f} ${flag(f)}: ${(err as Error).message}`); process.exit(2) } }
      // The gate is its facts, made on the Mac (real/mac/gate-facts.ts): a raw gate output (the Mac's process list) is refused, as is
      // any key outside the facts' whitelist (mac-gate-facts.ts readGateFacts).
      // A gate whose process starts are not true UTC (gate.sh too old, or no zone) is refused here, for the run and its S0 alike: the
      // agent's snapshots are UTC, so the mid-run watch would see every long-running production process as gone and back.
      {
        const { factsClockRefusal, readGateFacts } = await import('./leader-switch/mac-gate-facts.js')
        const read = readGateFacts(fs.readFileSync(flag('--real-gate')!, 'utf8'))
        if ('why' in read) { console.error(`${what}: refused: --real-gate ${flag('--real-gate')}: ${read.why}`); process.exit(2) }
        const g = read.facts
        realGate = g
        const clock = factsClockRefusal(g)
        if (clock) { console.error(`${what}: refused: --real-gate ${flag('--real-gate')}: ${clock}`); process.exit(2) }
        // The real run is judged against a gate read after S0 ended (the sheet's S1r, right before this driver starts).
        // ... and at most a few minutes before this start (gateAgeRefusal: the Mac's clock against this computer's, with a margin).
        const { gateAgeRefusal, gateBeforeS0Refusal } = await import('./leader-switch/s0-record.js')
        const stale = s0 ? null : gateBeforeS0Refusal(evidenceRoot, g.nowMs) ?? gateAgeRefusal(g.nowMs, Date.now())
        if (stale) { console.error(`${what}: refused: --real-gate ${flag('--real-gate')}: ${stale}`); process.exit(2) }
        // The real run's gate was read with this run's own root (gate-facts.ts --run); S0 takes the first gate's too (no run had an id yet).
        if (!s0 && g.root !== realPlan.root) { console.error(`${what}: refused: --real-gate ${flag('--real-gate')}: it was not read for this run's root ${realPlan.root} (S1r: gate-facts.ts --run)`); process.exit(2) }
      }
      // S0's verdict, whatever ends the process from here (a finished run, an ABORT): PASS only when it exits 0. Only after every
      // argument was judged: a refused one (an evidence folder in a repository) writes nothing.
      if (s0) process.on('exit', (code) => writeS0(evidenceRoot, { verdict: code === 0 ? 'PASS' : 'FAIL', exit: code, key, commit, clean: dirty === '', args: flagArgs.filter((a) => a !== S0_FLAG), at: new Date().toISOString(), evidence: path.join(evidenceRoot, 's0', path.basename(work)) }))
    }
    if (macDial) {
      const plan = realPlan!
      bRoot = plan.root
      transport = new DialTransport({ plan, token: fs.readFileSync(flag('--real-token-file')!, 'utf8').trim(), log: (l) => console.log(`DIAL  ${l}`) })
      const { parseDeployShape } = await import('./leader-switch/mac-judge.js')
      let deploy = null
      const pu = flag('--real-production-update')
      if (pu) { try { deploy = parseDeployShape(fs.readFileSync(pu, 'utf8')) } catch (err) { console.error(`--real-production-update ${pu}: ${(err as Error).message}`); process.exit(2) } }
      const evidenceDir = path.resolve(flag('--real-evidence')!, path.basename(work))
      dialOpts = { gate: realGate!, deploy, waitMs: Number(flag('--real-wait-minutes') ?? 30) * 60_000, natFile: path.join(evidenceDir, 'nat.txt'), ports: [plan.control], ...(plan.task ? { task: plan.task } : {}) }
    } else {
      // The driver's own test: the Mac is a folder of this computer, its agent a local process that dials, the stand-in `-L` a relay here.
      bRoot = path.join(path.resolve(fakeDir!), 'b2b-real')
      const sd = path.join(path.resolve(fakeDir!), 'sd')
      fs.mkdirSync(sd, { recursive: true, mode: 0o700 })
      // The plan as a real stage makes it (make-mac-stage.ts): the range and its fixed part from both computers' ephemeral ranges
      // (here both are this computer's), the control port in 20000 to 29999 and not the daemon's instance-lock port.
      const { ephemeralRange, freePort } = await import('./lib/free-port.mjs')
      const { fixedRange, planRange, runLockPort } = await import('./leader-switch/mac-dial.js')
      const eph = ephemeralRange() as [number, number]
      const range = planRange(eph, eph)
      const fixed = fixedRange(range, eph, eph)
      if (!fixed) { console.error(`this computer's ephemeral range ${eph.join('-')} leaves no fixed ports below it in the plan's range ${range.join('-')}`); process.exit(2) }
      const lock = runLockPort(process.getuid!(), bRoot, true)
      let control = await freePort({ range: [20000, 29999] })
      while (control === lock) control = await freePort({ range: [20000, 29999] })
      // S0: the real plan's ports (its range, fixed part, production ports and decoy), with the fake Mac's folders and control port.
      const plan: import('./leader-switch/mac-dial.js').DialPlan = realPlan
        ? { ...realPlan, run: 's0', root: bRoot, sd, cd: 'fake', control }
        : { run: 'fake', root: bRoot, sd, cd: 'fake', control, range, fixed, never: [3456, 3457, 3491] }
      transport = new DialTransport({ plan, token: randomBytes(32).toString('hex'), inner: new FakeTransport(), fakeControlRelay: true, log: (l) => console.log(`DIAL  ${l}`) })
    }
  } else if (host) {
    // The other machine runs only a commit that is on trunk, from a clean tree.
    const dirty = git(['status', '--porcelain', '--untracked-files=no'])
    const onTrunk = (() => { try { execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, 'refs/trunk/main']); return true } catch { return false } })()
    if (dirty || !onTrunk) { console.error(`--real: refused: the commit ${commit} ${dirty ? 'has a changed tree' : 'is not on trunk (refs/trunk/main)'}; the other machine runs only a landed commit`); process.exit(2) }
    const socket = flag('--real-socket')
    bRoot = flag('--real-root') ?? ''
    if (!socket || !bRoot) { console.error('--real <host> needs --real-socket <the master\'s control socket> and --real-root <the folder there>'); process.exit(2) }
    // The host's own components' files (written-since.txt's known section), from a file outside this repo.
    const kw = flag('--real-known-written')
    if (kw) {
      try { knownWritten = knownWrittenPatterns(fs.readFileSync(kw, 'utf8')) } catch (err) { console.error(`--real-known-written ${kw}: ${(err as Error).message}`); process.exit(2) }
      console.log(`REAL  known-source files there (${kw}): ${knownWritten.map((r) => r.source).join('  ') || 'none'}`)
    }
    // The shape of the production's own update (production-watch.ts judgeUpdate), from a file outside this repo.
    const pu = flag('--real-production-update')
    if (pu) {
      try { productionUpdate = updateShapePatterns(fs.readFileSync(pu, 'utf8')) } catch (err) { console.error(`--real-production-update ${pu}: ${(err as Error).message}`); process.exit(2) }
      console.log(`REAL  the production's own update there (${pu}): scripts ${productionUpdate.scripts.join(' ')}; programs ${productionUpdate.programs.join(' ')}; files ${productionUpdate.files.join(' ')}`)
    }
    const ssh = new SshTransport({ host, socket })
    const up = await ssh.check()
    if (!up.ok) { console.error(`--real: no ssh master for ${host} at ${socket} (${up.why}). On the clouddev host: sh scripts/leader-switch/real/ssh-master.sh open ${host} ${socket}`); process.exit(2) }
    transport = ssh
  } else {
    bRoot = path.join(path.resolve(fakeDir!), 'b2b-real')
    transport = new FakeTransport()
  }
  const operator = macDial
  // The other machine's own evidence (its preflight, process snapshots, the agent's log, the cleanup's output): a
  // folder that outlives the dev container (`--real-evidence`), else beside the run.
  const evidence = path.resolve(flag('--real-evidence') ?? path.join(work, 'real'), ...(s0 ? ['s0'] : []), path.basename(work))
  console.log(`REAL  B on ${transport.label}, its root ${bRoot}; commit ${commit}${host ? ' (on trunk)' : ' (the driver\'s own test: any commit)'}; no way c link of its own: after w-b's one-time setup over a setup-only link, A reaches w-b by its door and, once B has led, over its daemon link to B's host replica (every cut severs both and is checked); evidence ${evidence}`)
  // `--real-confined`: the time before anything of B starts, and A's own places (each a folder of its own).
  const confined = has('--real-confined')
  const marker = path.join(work, 'confined-since')
  const aPlaces = [path.resolve(work), evidence, path.resolve(process.env.HOME ?? '/'), path.resolve(os.tmpdir())]
  if (confined) {
    if (host) { console.error('--real-confined runs only with --real-fake (it lists the files of this computer)'); process.exit(2) }
    const shallow = aPlaces.filter((p) => p.split('/').filter(Boolean).length < 2)
    if (shallow.length) { console.error(`--real-confined: HOME and TMPDIR must be folders of their own for this run (not ${shallow.join(', ')}): set them, e.g. HOME=/tmp/rb-a-home TMPDIR=/tmp/rb-a-tmp`); process.exit(2) }
    fs.writeFileSync(marker, '')
  }
  // `--real-confined`: this driver's own children (the companion, the TLS fronts' helpers: A's side, which in (b)
  // runs in the dev container), every few seconds, to tell their lines in a machine-wide file from B's.
  const aChildren = new Map<number, string>()
  const childTimer = confined ? setInterval(() => {
    for (const d of (() => { try { return fs.readdirSync('/proc') } catch { return [] } })()) {
      if (!/^\d+$/.test(d) || aChildren.has(Number(d))) continue
      try {
        const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8')
        if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) === process.pid) aChildren.set(Number(d), fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').join(' ').slice(0, 160))
      } catch { /* gone */ }
    }
  }, 2_000) : null
  childTimer?.unref()
  let world: Awaited<ReturnType<typeof makeRealWorld>> | null = null
  // Until the world is built, what ends the run on the other machine (its cleanup), once its root is made.
  let stopThere: (() => Promise<void>) | null = null
  let updateOf: (() => import('./leader-switch/real-world.js').UpdateResult | null) | null = null
  let ending = false
  let fakeChangeSeen = false
  // `update`: the production there is updating itself; the part stops the same way, then the update is judged once it
  // is over: voided (exit 4, never a pass) when it had the update's whole shape, else the usual ABORT (exit 3).
  const abort = async (why: string, code: number, update = false) => {
    if (ending) return
    ending = true
    console.log(`${update ? 'UPDATE' : 'ABORT '}  ${why}: stopping the world (cleanup there first)${update ? ', then judging the update once it is over' : ''}`)
    failed++
    // The other machine first (its agent, its cleanup, its snapshot, the update's wait, the ssh master), then A's side here.
    const capped = (p: Promise<unknown> | undefined, ms: number) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]).catch(() => {})
    await capped(stopThere?.(), 1_200_000)
    if (world) await capped(world.stop(), 120_000)
    const out = (() => { try { return fs.readFileSync(path.join(evidence, 'cleanup.txt'), 'utf8') } catch { return 'none ran (nothing was made there)' } })()
    console.log(`REAL  cleanup there:\n${out.trim()}`)
    if (operator) console.log(`OPERATOR  the agent is closed and this side is stopped: run C0, C1 and C2 on the Mac now (the stage's sheet), every output saved in the Mac's own evidence folder, then judge them there with real/mac/judge-evidence.ts ${await macJudgePorts()}; ${exit0(code, update)}`)
    let exit = code
    if (update) {
      const u = updateOf?.() ?? null
      if (u?.voided) { console.log(updateLine(u)); exit = 4 }
      else { console.log(`ABORT  not the production's own update: ${u ? u.why.slice(0, 6).join('; ') : 'not judged'} (production-update.txt)`); exit = 3 }
    }
    makeWritable(work)
    console.log(keptLine())
    process.exit(exit)
  }
  // The run's tunnel ports (tunnels.txt here), for the Mac's own judge: the only part of this side's evidence it needs (its port check).
  // One that cannot be read is said so, never as none: the judge refuses the word (its port check would pass on nothing).
  const macJudgePorts = async () => (await import('./leader-switch/mac-evidence.js')).runPortsFlag(path.join(evidence, 'tunnels.txt'))
  const exit0 = (code: number, update: boolean) => (update ? 'a deploy of the Mac\'s production voided this run (exit 4): it is cleaned up and stopped, it proves nothing, and it is NOT run again: report to the lead' : `exit ${code}`)
  const updateLine = (u: import('./leader-switch/real-world.js').UpdateResult) => `VOIDED  production updated, voided (never a pass): daemon ${u.daemonBefore} -> ${u.daemonAfter}; runtime -> ${u.runtimeAfter.join(' ') || 'none'}; ${u.recovered} (production-update.txt)`
  // An error nothing caught ends the run the same way: the other machine is cleaned up before this process goes.
  process.on('uncaughtException', (err) => { console.error(err); void abort(`an uncaught error: ${err instanceof Error ? err.message : String(err)}`, 1) })
  process.on('unhandledRejection', (err) => { console.error(err); void abort(`an unhandled rejection: ${err instanceof Error ? err.message : String(err)}`, 1) })
  process.on('SIGINT', () => { void abort('SIGINT', 130) })
  process.on('SIGTERM', () => { void abort('SIGTERM', 143) })
  return {
    make: async (root, o) => {
      try {
        world = await makeRealWorld(root, { ...o, transport, bRoot, evidence, fillerGb: gb, keepRoot: has('--keep-real-root'), knownWritten, productionUpdate, dial: dialOpts,
          ...(host ? {} : { notProduction: [repo, path.resolve(work)] }),
          onStop: (stop, update) => { stopThere = stop; updateOf = update },
          // The fake Mac's "production" is this computer's other processes (other sessions of a shared dev box): logged, never an ABORT.
          // The real Mac's watch is unchanged (real-world.ts productionVerdict).
          onWatchLost: (why) => { void abort(why, 3) },
          onProductionChange: (why, kind) => { if (sharedHere) { if (!fakeChangeSeen) console.log(`NOTE  real-fake: ${why.slice(0, 400)} (a process of this shared computer, not of the run: logged in procs-during.txt, not judged)`); fakeChangeSeen = true; return } void abort(why, 3, kind === 'update') } })
        return world
      } catch (err) {
        // A Mac that is busy with its own work (a test run, a simulator, a high load): wait for it, never push in (exit 5, no failure, not a void).
        if (err instanceof RealRefused && err.message.includes('WAIT, not refused')) { console.log(`WAIT  ${err.message}`); process.exit(5) }
        if (err instanceof RealRefused) { console.log(`FAIL  real: the other machine allows the run  (${err.message})`); failed++; finish() }
        throw err
      }
    },
    onWorld: () => {},
    after: async () => {
      if (!world) return
      const out = world.cleanupOut()
      if (operator) console.log(`NOTE  the cleanup, the process diff, the files written, the launchd and listener diffs, and the dialog check of the Mac are the operator's C0 to C2 steps, judged on the Mac by real/mac/judge-evidence.ts ${await macJudgePorts()} (nothing of them is in this report, and none of their files leaves the Mac)`)
      else print({ name: `real: the cleanup on ${transport.label} ended every process of the run there by pid${has('--keep-real-root') ? '' : ' and removed its root'}`, ok: /\[exit 0\]\s*$/.test(out), detail: out.trim().split('\n').filter((l) => /^(TERM|KILL|LEFT|cleanup:)/.test(l)).slice(-6).join(' | ') })
      if (!host) {
        const hits = world.localAccess()
        print({ name: 'real-fake: the driver never read or wrote a file of B itself (each one through the agent, as over ssh)', ok: hits.length === 0, detail: hits.length ? hits.slice(0, 3).join(' | ') : 'none' })
        for (const c of world.sandboxChecks()) print(c)
      }
      const l = world.listeners()
      // At least B's daemon and its host replica (w-b's door) were seen listening: a sampler that saw nothing proves nothing.
      // The Mac shape has no host replica on B: its daemon, and its server once a switch started it.
      const macB = world.shape === 'mac'
      print({ name: `real: every port the run's processes on ${transport.label} listened on was on its loopback (at least B's daemon and ${macB ? 'its server' : 'w-b\'s door'} seen)`, ok: l.samples > 0 && l.seen >= 2 && l.open.length === 0, detail: `${l.samples} sample(s), ${l.seen} port(s)${l.open.length ? `; not on loopback: ${l.open.slice(0, 4).join('; ')}` : ''}` })
      if (host) {
        // The host's own components (--real-known-written) are listed apart in written-since.txt; any other file stops here.
        const u = world.writtenUnknown()
        print({ name: `real: this account wrote nothing on ${transport.label} since the preflight outside its Walnut dirs but the host's own known components (written-since.txt)`, ok: u.length === 0, detail: u.length ? `${u.length} of unknown source: ${u.slice(0, 4).join(' | ')}` : path.join(evidence, 'written-since.txt') })
        // An update's own files with no update judged: the update began (rule A), the part is void, not failed.
        const began = world.updateBegan()
        if (began.length) { voidedBy = `${UPDATE_BEGAN_REASON} (${began.length} file(s), e.g. ${began[0]}; written-since.txt)`; console.log(`VOIDED  ${voidedBy}`) }
      }
      // The Mac shape: nobody can dial B (isolation.ts). The dials from this computer to B's server port are made, with each
      // probe, over a real transport only: in the fake one both machines are one loopback, where B's server listens.
      if (world.isolation) {
        const { isolationVerdicts } = await import('./leader-switch/isolation.js')
        const verdicts = isolationVerdicts({ label: transport.label, real: !!host || operator, tunnels: world.tunnelLog(), plan: world.isolation.plan, probes: world.probes(), bServerPort: world.isolation.bServerPort })
        for (const v of verdicts) print({ name: v.name, ok: v.ok, detail: v.detail })
        if (!host) console.log('NOTE  real-fake: both machines are one loopback, so a dial from this computer to B\'s server port and the doors a Mac cannot reach are not judged here (isolation.txt lists what the probes did)')
      }
      const tf = world.tunnelFailures()
      print({ name: `real: every tunnel the run asked for opened`, ok: tf.length === 0, detail: tf.length ? tf.slice(0, 4).join(' | ') : 'all (tunnels.txt)' })
      // Every transport whose links bind a port: no port one computer chose is bound under its number on the other (run c509f8).
      const sameNumber = (await import('./leader-switch/isolation.js')).sameNumberVerdict(world.tunnelLog(), transport)
      if (sameNumber) print(sameNumber)
      else console.log('NOTE  real-fake: the links bind no port (both machines are one loopback, no tunnel stand-in), so which numbers they bind is not judged here (--real-dial-fake judges it)')
      // Every change is in procs-diff.txt with its class; only the production daemon's own workers and sessions are logged only.
      if (operator) return
      const diff = (() => { try { return fs.readFileSync(path.join(evidence, 'procs-diff.txt'), 'utf8').trim() } catch { return '' } })()
      const u = world.update()
      // An update seen only in the last snapshot: voided, never a pass.
      if (u) print({ name: u.voided ? updateLine(u) : `real: not the production's own update (production-update.txt)`, ok: false, detail: u.why.slice(0, 6).join(' | ') })
      const pc = diff ? world.productionChanges() : ['no snapshot after']
      if (!u && sharedHere) console.log(`NOTE  real-fake: ${transport.label}'s processes before and after the run are this shared computer's, not judged here (${pc.length} changed; procs-diff.txt)`)
      else if (!u) print({ name: `real: ${transport.label}'s production processes are the same before and after the run (but the production daemon's own workers and sessions, logged only)`, ok: pc.length === 0, detail: pc.length ? pc.slice(0, 6).join(' | ') : diff.split('\n').slice(0, 6).join(' | ') })
      if (confined) {
        // Every file (not a folder: a folder's time moves with what is made or removed in it) created or changed
        // since the marker, outside B's root and A's places (and /proc, /sys, /dev), each place by every name it has
        // here (this account's home is mounted as /home/<user> and /local/home/<user>). The places other sessions
        // write too (the repo's shared git dir, this task's folder, the account's real home) are listed apart, not counted.
        const aliases = (p: string): string[] => {
          const r = (() => { try { return fs.realpathSync(p) } catch { return p } })()
          return [...new Set([p, r].flatMap((x) => [x, x.startsWith('/local/home/') ? x.slice('/local'.length) : x.startsWith('/home/') ? `/local${x}` : x]))]
        }
        const skip = [...new Set(['/proc', '/sys', '/dev', bRoot, ...aPlaces].flatMap(aliases))]
        // The task folder the evidence is in (<task>/evidence/...): the task's other sessions write there.
        const taskDir = (() => {
          const e = flag('--real-evidence')
          const parts = e ? path.resolve(e).split('/') : []
          const i = parts.lastIndexOf('evidence')
          const d = i > 0 ? parts.slice(0, i).join('/') : ''
          return d.split('/').filter(Boolean).length >= 3 ? d : ''
        })()
        // The driver's own checkout too: B runs its staged copy, so a file there is A's or another session's.
        // The account's real home (from its user record: Bun's os.userInfo() follows $HOME, and no process of B has
        // it as HOME), which every dev container of this account shares (their npm logs, the Playwright cache).
        const accountHome = (() => { try { return execFileSync('getent', ['passwd', String(process.getuid?.() ?? '')], { encoding: 'utf8' }).split(':')[5]!.trim() } catch { return '' } })()
        const shared = [...new Set([repo, ...(accountHome ? [accountHome] : []), (() => { const d = git(['rev-parse', '--git-common-dir']); return d ? path.resolve(repo, d) : '' })(), taskDir].filter(Boolean).flatMap(aliases))]
        const prune = [...skip, ...shared].flatMap((p, i) => [...(i ? ['-o'] : []), '-path', p])
        const sharedPrune = skip.flatMap((p, i) => [...(i ? ['-o'] : []), '-path', p])
        const list = (roots: string[], pr: string[]) => {
          let out = ''
          try { out = execFileSync('find', [...roots, '(', ...pr, ')', '-prune', '-o', '!', '-type', 'd', '-newer', marker, '-print'], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }) } catch (err) { out = String((err as { stdout?: string }).stdout ?? '') }
          return out.split('\n').filter(Boolean)
        }
        if (childTimer) clearInterval(childTimer)
        // The machine-wide exit trace (/tmp/open-walnut-exit.log, server.ts exitTraceFile): A's when every line's
        // pid is a child of this driver (in (b) it is the dev container's own /tmp), else B's.
        const exitTrace = '/tmp/open-walnut-exit.log'
        const traceOf = (f: string) => f === exitTrace ? (() => { const pids = [...(fs.readFileSync(f, 'utf8').matchAll(/ pid=(\d+)/g))].map((m) => Number(m[1])); return { pids, mine: pids.length > 0 && pids.every((p) => aChildren.has(p)) } })() : null
        const ofA: string[] = []
        const found = list(['/'], prune).filter((f) => {
          const t = (() => { try { return traceOf(f) } catch { return null } })()
          if (!t?.mine) return true
          ofA.push(`${f}: pid(s) ${t.pids.map((p) => `${p} (${aChildren.get(p)})`).join(', ')}, each a child of this driver`)
          return false
        })
        for (const l of ofA) console.log(`OF-A  ${l}`)
        fs.writeFileSync(path.join(evidence, 'confined-of-a.txt'), `${ofA.join('\n')}\n`)
        const onShared = list(shared.filter((p) => fs.existsSync(p)), sharedPrune)
        // Who wrote it: each one's first and last lines (a small file), for the record.
        const heads = found.map((f) => {
          let body = ''
          try { const st = fs.statSync(f); body = st.isFile() && st.size <= 256 << 10 ? (() => { const l = fs.readFileSync(f, 'utf8').split('\n'); return [...l.slice(0, 5), ...(l.length > 10 ? ['...'] : []), ...l.slice(Math.max(5, l.length - 5))].join('\n') })() : `(${st.size} bytes)` } catch (err) { body = `(${err instanceof Error ? err.message : String(err)})` }
          return `== ${f}\n${body}`
        })
        fs.writeFileSync(path.join(evidence, 'confined-outside.txt'), `${found.join('\n')}\n${heads.length ? `\n${heads.join('\n')}\n` : ''}`)
        fs.writeFileSync(path.join(evidence, 'confined-shared.txt'), `${onShared.join('\n')}\n`)
        for (const f of found.slice(0, 50)) console.log(`OUTSIDE  ${f}`)
        for (const f of onShared.slice(0, 20)) console.log(`SHARED  ${f}`)
        print({ name: `real-fake: no file was written outside B's root (${bRoot}) and A's own places during the run`, ok: found.length === 0, detail: `${found.length} file(s) outside (left out: ${skip.join(', ')}); list in ${path.join(evidence, 'confined-outside.txt')}; ${onShared.length} on places other sessions write too (${shared.join(', ')}), in confined-shared.txt` })
      }
    },
  }
}

const main = !has('--kills') && !has('--stops') && !has('--trials') && !has('--flag-off') && !has('--restarts') && !has('--paths') && !has('--console') && !has('--takeover') && !has('--plugin-backend')
if (main || all) {
  await rehearseLedgerControl(path.join(work, 'ledger-control'), print, ports())
  const r = await rehearseSwitchAndBack(path.join(work, 'main'), print, { ...ports(), fillerGb: gb, filler, noBack: has('--no-back'), log })
  console.log(`DOWNTIME  switch ${r.downtimeMs !== undefined ? (r.downtimeMs / 1000).toFixed(1) : '?'} s, back ${r.backDowntimeMs !== undefined ? (r.backDowntimeMs / 1000).toFixed(1) : '?'} s${gb ? ` (home with ${gb} GB filler, ${filler})` : ''}`)
}
if (main || all || has('--paths')) await rehearseHomePrefix(path.join(work, 'home-prefix'), print, ports())
if (has('--kills') || all) {
  for (const p of KILL_POINTS) await rehearseKill(path.join(work, `kill-${p}`), p, print, ports())
  await rehearseCancel(path.join(work, 'cancel'), print, ports())
  await rehearseCancelAfterCommit(path.join(work, 'cancel-after-commit'), print, ports())
}
if (has('--stops') || all) {
  await rehearseLateWriter(path.join(work, 'late-writer'), print, ports())
  await rehearseSignalInFinalBatch(path.join(work, 'signal-in-final-batch'), print, ports())
  await rehearseServerKilledInFinalBatch(path.join(work, 'server-killed-in-final-batch'), print, ports())
  await rehearseStopWait(path.join(work, 'stop-wait'), print, ports())
  await rehearseLauncherRace(path.join(work, 'launcher-race'), print, ports())
}
if (has('--trials') || all) for (const k of TRIAL_FAILURES) await rehearseTrialFailure(path.join(work, `trial-${k}`), k, print, ports())
if (has('--restarts') || all) {
  const r = await rehearseRestart(path.join(work, 'restarts'), print, ports())
  console.log(`DOORS CLOSED  planned restart ${r.plannedMs !== undefined ? (r.plannedMs / 1000).toFixed(1) : '?'} s, crash ${r.crashMs !== undefined ? (r.crashMs / 1000).toFixed(1) : '?'} s`)
}
if (has('--console') || all) {
  const awayAt = args.indexOf('--away-seconds')
  const dir = path.join(work, has('--as-installed') ? 'console-as-installed' : 'console')
  await rehearseConsole(dir, print, { ...ports(), asInstalled: has('--as-installed'), awaySeconds: awayAt >= 0 ? Number(args[awayAt + 1]) : 60, log, ...(await consoleExtras(dir)) })
}
if (has('--plugin-backend')) {
  const { rehearsePluginBackend } = await import('./leader-switch/plugin-backend-rehearsal.js')
  await rehearsePluginBackend(path.join(work, 'plugin-backend'), print, { ...ports(), log })
}
if (has('--flag-off') || all) {
  await rehearseFlagOff(path.join(work, 'flag-off'), print, ports())
  await rehearseNoWitnesses(path.join(work, 'no-witnesses'), print, ports())
}
// `--takeover [kill,cut,sleep]`: the automatic takeover (leader-switch/takeover-rehearsal.ts), each fault once, and its control.
if (has('--takeover') || all) {
  const { TAKEOVER_FAULTS, rehearseTakeover, rehearseTakeoverOff } = await import('./leader-switch/takeover-rehearsal.js')
  const pick = args[args.indexOf('--takeover') + 1]
  const faults = pick && !pick.startsWith('--') ? pick.split(',').filter((f): f is typeof TAKEOVER_FAULTS[number] => (TAKEOVER_FAULTS as readonly string[]).includes(f)) : [...TAKEOVER_FAULTS]
  for (const f of faults) {
    const r = await rehearseTakeover(path.join(work, `takeover-${f}`), f, print, ports(), log)
    for (const [k, v] of Object.entries(r.times)) console.log(`TIME  takeover ${k}: ${v}`)
  }
  if (!pick || pick.startsWith('--') || pick.includes('off')) await rehearseTakeoverOff(path.join(work, 'takeover-off'), print, ports())
}
// The standby copies and the promoted homes are read-only on purpose (src/core/standby/), so a
// plain `rm -rf` of the work dir fails and leaves gigabytes behind: make the tree writable again,
// and drop it when every check passed (--keep keeps it); a failed run keeps it as evidence.
finish()

function finish(): never {
  makeWritable(work)
  const voided = !failed && voidedBy !== ''
  const passed = !failed && !voided
  if (passed && !has('--keep')) for (const p of ownPlaces()) fs.rmSync(p, { recursive: true, force: true })
  console.log(failed ? `${failed} check(s) FAILED; evidence in ${work} (writable, remove it with rm -rf)` : voided ? `VOID, not passed: ${voidedBy}; evidence in ${work}` : `all checks passed; ${has('--keep') ? `evidence in ${work}` : `${ownPlaces().join(' and ')} removed (--keep keeps it)`}`)
  if (!passed || has('--keep')) console.log(keptLine())
  process.exit(failed ? 1 : voided ? 4 : 0)
}

/** The folders this run made of its own: the picked work dir (S0's fake Mac inside it), or the run's folder and S0's fake Mac in a given one. */
function ownPlaces(): string[] { return given ? [work, ...(s0 ? [s0FakeDir(root)] : [])] : [root] }
function keptLine(): string {
  const kept = ownPlaces().filter((p) => !noFileIn(p))
  return kept.length ? `KEPT  ${kept.join(' and ')} (this run's own folders, kept as evidence; remove with rm -rf)` : 'KEPT  nothing (the run wrote no file in its own folders; they are removed)'
}

/**
 * `--browser`: a person's browser on A's console the whole time (console-browser.ts), recorded;
 * `--scale`: A's home at a real density first, and the worst load of `/` and of a session page,
 * five times each at the console and at the leader (console-scale.ts).
 */
async function consoleExtras(dir: string): Promise<Partial<Parameters<typeof rehearseConsole>[2]>> {
  if (!has('--browser') && !has('--scale')) return {}
  const { ConsoleBrowser, makeWalkData } = await import('./leader-switch/console-browser.js')
  const { SCALE, measureLoads, seedLargeHome } = await import('./leader-switch/console-scale.js')
  let b: InstanceType<typeof ConsoleBrowser> | null = null
  let data: Awaited<ReturnType<typeof makeWalkData>> | null = null
  let kept: string | null = null
  return {
    ...(has('--scale') ? { seedHome: (home: string, env: Record<string, string>) => seedLargeHome(home, env, dir) } : {}),
    online: async (cw, c) => {
      data = await makeWalkData(cw)
      if (has('--scale')) {
        for (const r of await measureLoads(cw, { id: data.board.id, answer: 'echo: hello from the leader' }, path.join(dir, 'loads'))) {
          console.log(`LOAD  ${r.where}, ${r.page}: worst ${r.worst} ms of ${r.ms.join(', ')} (home: ${SCALE.tasks} tasks, ${SCALE.sessions} sessions, ${SCALE.notes} notes)`)
          c.add(`load at scale: ${r.where}, ${r.page}, ${r.ms.length} of 5 loads`, !r.error && r.ms.length === 5, r.error ?? `worst ${r.worst} ms`)
        }
      }
      if (!has('--browser')) return
      b = new ConsoleBrowser(cw, path.join(dir, 'browser'), data)
      await b.open()
      await b.checkOnLeader(c, await b.walkOnline(c))
    },
    away: async (_cw, c) => { if (b) kept = (await b.walkAway(c)).keptTitle },
    back: async (_cw, c) => {
      if (!b) return
      await b.afterBack(c, kept)
      const errors = b.errors.filter((e) => !/ResizeObserver/.test(e))
      c.add('browser: no page error the whole time', errors.length === 0, errors.slice(0, 3).join(' | '))
      const video = await b.close()
      console.log(`VIDEO  ${video ?? 'none'}`)
    },
  }
}

function makeWritable(dir: string): void {
  try { fs.chmodSync(dir, fs.statSync(dir).mode | 0o700) } catch { return }
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) makeWritable(p)
    else if (e.isFile()) { try { fs.chmodSync(p, fs.statSync(p).mode | 0o600) } catch { /* gone */ } }
  }
}
