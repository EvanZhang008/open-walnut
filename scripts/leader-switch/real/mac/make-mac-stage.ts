/**
 * D1: make what the Mac pulls, on clouddev (in the dev container, from a worktree at the landed commit):
 *
 *   bun scripts/leader-switch/real/mac/make-mac-stage.ts <the shared folder $SD (0700)> --gate <gate-facts.json> --cd <ssh alias> \
 *     --evidence <dir outside any repo> --freeze-repo <the Mac's production checkout> [--task <the rehearsal's task id>] [--ports 30000-65535] [--no-node-modules] \
 *     [--sqlite <a folder holding libsqlite3.dylib and stamp.json built on a Mac; default vendor/sqlite/darwin of this checkout>]
 *
 * `--gate` is the gate's facts, made on the Mac (real/mac/gate-facts.ts): a raw gate output (the Mac's process list, which never
 * leaves the Mac) is refused.
 *
 * Writes code.tgz (git archive of the commit), dist.tgz (the web build, the darwin daemon, no Linux daemons, and Walnut's own SQLite
 * for macOS at vendor/sqlite/darwin: stage-sqlite.ts; refused when missing or not the pinned build), nm.tgz,
 * bun (the pinned darwin runtime from clouddev's cross-compile cache), run.tgz (plan.json, rehearsal.sb, token 0600,
 * bun.version, decoy-port), manifest.txt, plan.json, token and sheet.md. Prints the sheet.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { factsClockRefusal, readGateFacts } from '../../mac-gate-facts.js'
import { evidenceInRepo } from '../../mac-evidence.js'
import { ephemeralRange } from '../../../lib/free-port.mjs'
import { fixedRange, planRange, runLockPort } from '../../mac-dial.js'
import { distTarArgs, sqliteStageRefusal, STAGE_SQLITE_DIR, STAGE_SQLITE_FILES } from './stage-sqlite.js'
import { buildPlan, manifestText, pickPort, profileFor, renderSheet, taskIdFor, type StageInput } from './stage.js'

const REPO = path.resolve(import.meta.dirname, '../../../..')
const args = process.argv.slice(2)
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined }
const sd = path.resolve(args.find((a) => !a.startsWith('--') && a !== flag('--gate') && a !== flag('--cd') && a !== flag('--evidence') && a !== flag('--ports') && a !== flag('--freeze-repo') && a !== flag('--task') && a !== flag('--sqlite')) ?? '')
if (!flag('--gate') || !flag('--cd') || !flag('--evidence') || !flag('--freeze-repo') || !fs.existsSync(sd)) { console.error('usage: make-mac-stage.ts <the shared folder (0700), the stage is made in it as mac-<run>> --gate <file> --cd <alias> --evidence <dir> --freeze-repo <the Mac\'s production checkout> [--task <id>] [--ports lo-hi] [--no-node-modules] [--sqlite <dir>]'); process.exit(2) }
if ((fs.statSync(sd).mode & 0o077) !== 0) { console.error(`${sd} is open to other users: the shared folder must be 0700 (it holds the run token)`); process.exit(2) }
// The rehearsal's own task id: the gate takes a quiet window that task opened as the run's own (mac-judge.ts); never a default made up here.
if (args.includes('--task') && (!flag('--task') || flag('--task')!.startsWith('--'))) { console.error('--task names no task id (it must be followed by one)'); process.exit(2) }
const task = taskIdFor(flag('--task'), process.env.WALNUT_TASK_DIR)
if (!task) { console.error('no task id: pass --task <the rehearsal\'s task id> (or run where $WALNUT_TASK_DIR is the task\'s folder named by its id)'); process.exit(2) }
// B must run on Walnut's own SQLite, as production does (stage-sqlite.ts): never pack without it.
if (args.includes('--sqlite') && (!flag('--sqlite') || flag('--sqlite')!.startsWith('--'))) { console.error('--sqlite names no folder (it must be followed by one)'); process.exit(2) }
const sqliteDir = path.resolve(flag('--sqlite') ?? path.join(REPO, STAGE_SQLITE_DIR))
const sqliteRefused = sqliteStageRefusal(sqliteDir)
if (sqliteRefused) { console.error(`--sqlite: ${sqliteRefused}`); process.exit(2) }
const inRepo = evidenceInRepo(path.resolve(flag('--evidence')!))
if (inRepo) { console.error(`--evidence is ${inRepo}: never`); process.exit(2) }
// The gate's facts first (a raw gate output is refused before anything else is looked at).
const read = (() => { try { return readGateFacts(fs.readFileSync(flag('--gate')!, 'utf8')) } catch (err) { return { why: (err as Error).message } } })()
if ('why' in read) { console.error(`--gate: ${read.why}`); process.exit(2) }
const gate = read.facts
if (!gate.home.startsWith('/')) { console.error('the gate has no home: run gate.sh first'); process.exit(2) }
// Its process starts must be true UTC (the Mac's zone printed): the driver and S0 refuse such a gate too, so a stage made from it would only be refused later.
const clock = factsClockRefusal(gate)
if (clock) { console.error(`--gate: ${clock}`); process.exit(2) }
const git = (a: string[]) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim()
if (git(['status', '--porcelain', '--untracked-files=no'])) { console.error('the tree has changes: the Mac runs a landed commit only'); process.exit(2) }
const commit = git(['rev-parse', 'HEAD'])
try { execFileSync('git', ['-C', REPO, 'merge-base', '--is-ancestor', commit, 'refs/trunk/main']) } catch { console.error(`the commit ${commit} is not on trunk`); process.exit(2) }
const freezeRepo = flag('--freeze-repo')!
if (!freezeRepo.startsWith(`${gate.home}/`) || freezeRepo.split('/').includes('..')) { console.error(`--freeze-repo must be a folder under the Mac's home ${gate.home}: ${freezeRepo}`); process.exit(2) }
const run = randomBytes(3).toString('hex')
const stg = path.join(sd, `mac-${run}`)
// The tunnel range holds every port either computer's OS picks for a listener: this computer's (the world's proxies and fronts) and
// the Mac's (its daemon), from the gate, and below both the fixed ports (A's, B's, the decoy's: mac-dial.ts fixedRange). `--ports`
// overrides the range (the driver still refuses a run whose ports fall outside, or whose fixed part an OS picks from).
if (!gate.ephemeral) { console.error('the gate has no ephemeral port range of the Mac (gate.sh reads it now): run S1 again'); process.exit(2) }
const here = ephemeralRange() as [number, number]
const [lo, hi] = flag('--ports') ? flag('--ports')!.split('-').map(Number) as [number, number] : planRange(here, gate.ephemeral)
const fixed = fixedRange([lo, hi], here, gate.ephemeral)
if (!fixed) { console.error(`the range ${lo}-${hi} has no part below both ephemeral ranges (this computer ${here.join('-')}, the Mac ${gate.ephemeral.join('-')}) for the fixed ports`); process.exit(2) }
const bunVersion = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).packageManager.replace(/^bun@/, '') as string
// The control port and the decoy port are the Mac's own loopback ports: made up here (control below the tunnel range, 20000 to 29999;
// the decoy in its fixed part, where the driver never picks A's or B's port), not held on the Mac at the gate, never the production's. This computer's ports do not matter for them.
const heldOnMac = new Set(gate.listenPorts)
const pick = (from: number, to: number, not: number[] = []): number => pickPort(from, to, heldOnMac, not)
// B's daemon listens on its instance-lock port too (a port the product derives from the user id and the daemon's folder, 17000 to 28999):
// the control port, which the Mac's master listens on, must not be it.
const lockPort = runLockPort(gate.uid, `/private/tmp/wrb-${run}`)
const control = pick(20000, 29999, [lockPort])
const decoyPort = pick(fixed[0], fixed[1], [control])
const input: StageInput = { run, root: `/private/tmp/wrb-${run}`, sd, cd: flag('--cd')!, home: gate.home, commit, control, range: [lo, hi], fixed, decoyPort, bunVersion, evidence: path.resolve(flag('--evidence')!), freezeRepo, task }
const plan = buildPlan(input)
fs.mkdirSync(stg, { recursive: true, mode: 0o700 })
fs.mkdirSync(path.join(input.evidence), { recursive: true })

const tgz = (name: string, cmd: string, a: string[], cwd = REPO) => new Promise<void>((resolve, reject) => {
  const out = fs.createWriteStream(path.join(stg, name), { mode: 0o600 })
  const p = spawn(cmd, a, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
  const z = spawn('gzip', ['-1'], { stdio: ['pipe', 'pipe', 'inherit'] })
  p.stdout.pipe(z.stdin); z.stdout.pipe(out)
  // Done only when the archiver exited 0 AND the file is written: a failed tar must not leave a partial archive with a valid hash.
  let archived = false
  let written = false
  const done = () => { if (archived && written) resolve() }
  out.on('finish', () => { written = true; done() })
  p.on('error', reject); z.on('error', reject)
  p.on('close', (c) => { if (c !== 0) reject(new Error(`${cmd} ${a[0]} exited ${c}`)); else { archived = true; done() } })
})
await tgz('code.tgz', 'git', ['archive', '--format=tar', commit])
// The library goes in beside dist (unpacked into <root>/code, it is <root>/code/vendor/sqlite/darwin), copied from --sqlite as checked above.
const sqliteStage = path.join(stg, 'sqlite')
fs.rmSync(sqliteStage, { recursive: true, force: true })
fs.mkdirSync(path.join(sqliteStage, STAGE_SQLITE_DIR), { recursive: true, mode: 0o700 })
for (const f of STAGE_SQLITE_FILES) fs.copyFileSync(path.join(sqliteDir, f), path.join(sqliteStage, STAGE_SQLITE_DIR, f))
await tgz('dist.tgz', 'tar', distTarArgs(REPO, sqliteStage))
fs.rmSync(sqliteStage, { recursive: true, force: true })
console.error(`SQLite packed: ${sqliteDir}/libsqlite3.dylib sha256 ${createHash('sha256').update(fs.readFileSync(path.join(sqliteDir, 'libsqlite3.dylib'))).digest('hex')}`)
if (args.includes('--no-node-modules')) await tgz('nm.tgz', 'tar', ['-c', '-C', REPO, '--files-from=/dev/null'])
else await tgz('nm.tgz', 'tar', ['-c', '-C', REPO, '--exclude=node_modules/.cache', '--exclude=node_modules/onnxruntime-node', '--exclude=node_modules/onnxruntime-web', '--exclude=node_modules/@huggingface', '--exclude=node_modules/playwright-core/.local-browsers', 'node_modules'])
const cache = path.join(os.homedir(), '.bun', 'install', 'cache', `bun-darwin-aarch64-v${bunVersion}`)
if (!fs.existsSync(cache)) { console.error(`no ${cache}: the darwin cross-compile of the daemon downloads it (scripts/build-daemon.sh does)`); process.exit(2) }
fs.copyFileSync(cache, path.join(stg, 'bun'))
// The run folder: staged on the Mac into <root>/run, the token 0600.
const runDir = path.join(stg, 'run')
fs.rmSync(runDir, { recursive: true, force: true })
fs.mkdirSync(runDir, { mode: 0o700 })
const token = randomBytes(32).toString('hex')
fs.writeFileSync(path.join(runDir, 'token'), `${token}\n`, { mode: 0o600 })
fs.writeFileSync(path.join(runDir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`)
fs.writeFileSync(path.join(runDir, 'rehearsal.sb'), profileFor(input))
fs.writeFileSync(path.join(runDir, 'bun.version'), `${bunVersion}\n`)
fs.writeFileSync(path.join(runDir, 'decoy-port'), `${input.decoyPort}\n`)
await new Promise<void>((resolve, reject) => { const p = spawn('tar', ['-czf', path.join(stg, 'run.tgz'), '-C', runDir, '.'], { stdio: 'inherit' }); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`tar run exited ${c}`)))) })
fs.copyFileSync(path.join(runDir, 'plan.json'), path.join(stg, 'plan.json'))
fs.copyFileSync(path.join(runDir, 'token'), path.join(stg, 'token'))
const names = ['code.tgz', 'dist.tgz', 'nm.tgz', 'run.tgz', 'bun']
fs.writeFileSync(path.join(stg, 'manifest.txt'), manifestText(names.map((name) => ({ name, sha256: createHash('sha256').update(fs.readFileSync(path.join(stg, name))).digest('hex') }))))
const sheet = renderSheet(input, plan, [...names, 'manifest.txt'])
fs.writeFileSync(path.join(stg, 'sheet.md'), sheet)
console.log(sheet)
