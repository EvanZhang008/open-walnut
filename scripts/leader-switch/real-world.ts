/**
 * Rehearsal (b)'s world (docs/reference/leader-switch.md, "Rehearsal (b)"): machine B on ANOTHER computer, A, H and
 * the companion here in the dev container, every link between the two an ssh tunnel (transport.ts), synthetic
 * homes only. It is remote-world.ts's world with B's placement: B's processes run there through machine-agent.ts,
 * started over one ssh channel, and every read of B's files runs there; the links and their cuts stay proxies here.
 *
 * What it does on the other machine, in order (each a script of real/ run there, or the agent):
 *
 *   1. preflight.sh   read only: cores, load, free memory and disk, glibc, whether the root exists, its clock.
 *                     Refused below the stated limits (LIMITS); a large-home run is cut to the small-data scenarios
 *                     when only its own disk limit fails, and the run says so.
 *   2. snapshot.sh    this account's processes there that are not the rehearsal's, kept to compare during the run
 *                     (every minute: a changed service ends the run at once, cleanup first) and after it.
 *   3. make-root.sh   the root, fresh and owner only, with refusing stand-ins for crontab, systemctl, ssh, claude.
 *   4. staging        the tree of the commit (`git archive`), its dist (the daemon binary of that platform, the web
 *                     build), its node_modules (search's models left out), and this Bun, by `tar` over ssh into the root.
 *   5. the agent      `cd <root>/code && exec env -i <machine env> <root>/bin/bun scripts/leader-switch/machine-agent.ts`:
 *                     every place of its env inside the root. It starts B's daemon and host service and runs the
 *                     operations the scenarios ask for.
 *   6. tunnels        through the master's control socket, each at the same port on both machines (transport.ts).
 *   7. cleanup.sh     at every end (also after a failure, a signal, or a changed production process): every process
 *                     of the rehearsal there by pid (its cwd or program under the root, started after the root was
 *                     made), then the root; then the snapshot again, compared with the first.
 *
 * The FakeTransport runs the same steps against a folder of this computer: the driver's own test, with no other
 * machine (`--real-fake <dir>`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { buildRemoteWorld, type BPlacement, type MachineDaemon, type RemoteWorld, type WorldOptions } from './remote-world.js'
import { describeMachine, REPO } from './world.js'
import { AgentIO, registerMachineRoot } from './machine-io.js'
import { shq, type ShResult, type Transport } from './transport.js'
import type { Readable } from 'node:stream'

const REAL = path.join(REPO, 'scripts', 'leader-switch', 'real')
const script = (name: string) => fs.readFileSync(path.join(REAL, name), 'utf8')
const GIB = 1024 ** 3

/**
 * The limits a run needs on the other machine (it runs a production host service, and is small):
 *   load       its 1-minute load below its core count, else no run at all
 *   memory     at least 3 GiB available (MemAvailable), else no run at all
 *   disk       at least 3 times the data the run puts there: about 3 GiB for the small-data scenarios (the staged
 *              tree with its node_modules, the homes, standby-behind's 1.2 GB), else no run at all; with `--gb N`,
 *              3 GiB + 2 N GiB (the copy of the filler and the home it becomes): when that is not there the run
 *              goes on without the filler, the small-data scenarios only, and says so
 */
export const LIMITS = { memAvailGib: 3, smallDataGib: 3, diskFactor: 3 } as const

export interface Facts { [k: string]: string }

/** What the preflight allows: refused (why), or a run, small-data only (why) or as asked. */
export function judgeFacts(f: Facts, gb: number): { refused: string | null; smallOnly: string | null; needGib: number } {
  const nproc = Number(f.nproc)
  const load = Number(f.load1)
  const mem = Number(f.mem_avail_kb) * 1024
  const disk = Number(f.disk_avail_kb) * 1024
  const small = LIMITS.diskFactor * LIMITS.smallDataGib * GIB
  const large = LIMITS.diskFactor * (LIMITS.smallDataGib + 2 * gb) * GIB
  const fmt = (b: number) => `${(b / GIB).toFixed(1)} GiB`
  if (f.root_exists === 'yes') return { refused: `the root exists there (an earlier run's?): clean it first (real/cleanup.sh)`, smallOnly: null, needGib: 0 }
  if (!Number.isFinite(nproc) || !Number.isFinite(load) || load >= nproc) return { refused: `load ${f.load1} is not below its ${f.nproc} cores`, smallOnly: null, needGib: 0 }
  if (!Number.isFinite(mem) || mem < LIMITS.memAvailGib * GIB) return { refused: `${fmt(mem)} of memory available, under ${LIMITS.memAvailGib} GiB`, smallOnly: null, needGib: 0 }
  if (!Number.isFinite(disk) || disk < small) return { refused: `${fmt(disk)} of disk free, under ${fmt(small)} (3 x ${LIMITS.smallDataGib} GiB)`, smallOnly: null, needGib: 0 }
  if (gb > 0 && disk < large) return { refused: null, smallOnly: `${fmt(disk)} of disk free, under ${fmt(large)} (3 x (${LIMITS.smallDataGib} + 2 x ${gb}) GiB) for --gb ${gb}: no filler, small-data scenarios only`, needGib: large / GIB }
  return { refused: null, smallOnly: null, needGib: (gb > 0 ? large : small) / GIB }
}

export const parseFacts = (out: string): Facts => Object.fromEntries(out.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))

/** One process of a production snapshot (real/snapshot.sh). */
export interface SnapProc { pid: number; tick: string; chain: number[]; program: string; kind: string; cmd: string }

export const parseSnapshot = (snap: string): SnapProc[] => snap.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
  const f = l.split(' ')
  if (f.length < 6 || !/^\d+$/.test(f[0]!) || !/^\d+$/.test(f[1]!)) return []
  return [{ pid: Number(f[0]), tick: f[1]!, chain: f[2] === '-' ? [] : f[2]!.split(',').map(Number), program: f[3] === '-' ? '' : f[3]!, kind: f[4]!, cmd: f.slice(5).join(' ') }]
})

/**
 * What a change of each production process means (the lead's rule, rq-e1646c6ae427), by its parents and its
 * program, never its name:
 *   daemon-worker   its parent chain is under the machine's production daemon (a `<...>/versions/<id>/daemon
 *                   --service`) AND its program is under that daemon's own version directory (the daemon's query
 *                   embed worker: warmed and reaped by the daemon itself, about every 22 minutes): logged only;
 *   daemon-session  its parent chain is under that daemon AND it is a session CLI (`turn`): logged only;
 *   service         the production daemon itself, its boot script, walnut-net, a production server: any change ABORTs;
 *   other           anything else listed: any change ABORTs.
 */
export type ProcClass = 'service' | 'daemon-worker' | 'daemon-session' | 'other'
export const LOG_ONLY: ReadonlySet<ProcClass> = new Set(['daemon-worker', 'daemon-session'])

export function classifyProcs(procs: SnapProc[]): Map<number, ProcClass> {
  const daemons = new Map(procs.filter((p) => /\/versions\/[^/]+\/daemon$/.test(p.program) && / --service( |$)/.test(` ${p.cmd} `)).map((p) => [p.pid, path.dirname(p.program)]))
  const out = new Map<number, ProcClass>()
  for (const p of procs) {
    if (daemons.has(p.pid)) { out.set(p.pid, 'service'); continue }
    const under = p.chain.map((a) => daemons.get(a)).find((d) => d !== undefined)
    if (under !== undefined && p.program.startsWith(`${under}/`)) out.set(p.pid, 'daemon-worker')
    else if (under !== undefined && p.kind === 'turn') out.set(p.pid, 'daemon-session')
    else out.set(p.pid, p.kind === 'service' ? 'service' : 'other')
  }
  return out
}

/**
 * Every change between two snapshots (a process gone or new, by pid and start tick: a pid that changed is both),
 * each with its class; `abort` names the ones that end the run (every class but the log-only ones).
 */
export function compareSnapshots(before: string, after: string): { lines: string[]; abort: string[] } {
  const a = parseSnapshot(before)
  const b = parseSnapshot(after)
  const ca = classifyProcs(a)
  const cb = classifyProcs(b)
  const key = (p: SnapProc) => `${p.pid} ${p.tick}`
  const inB = new Set(b.map(key))
  const inA = new Set(a.map(key))
  const changes = [
    ...a.filter((p) => !inB.has(key(p))).map((p) => ({ sign: '-', p, cls: ca.get(p.pid)! })),
    ...b.filter((p) => !inA.has(key(p))).map((p) => ({ sign: '+', p, cls: cb.get(p.pid)! })),
  ]
  const line = (c: (typeof changes)[number]) => `${c.sign} ${c.p.pid} ${c.p.tick} [${c.cls}${LOG_ONLY.has(c.cls) ? ', logged only' : ', ABORT'}] ${c.p.cmd}`
  return { lines: changes.map(line), abort: changes.filter((c) => !LOG_ONLY.has(c.cls)).map(line) }
}

/**
 * The files of the other machine's own host components (its credential and telemetry agents) that its account
 * writes all the time: a host fact, so the list is not in this repo but in a file given by `--real-known-written`
 * (the lead's list, rq-e1646c6ae427). One glob a line (`#` starts a note); `*` matches within one folder name only;
 * each must be an absolute path under /tmp with no `..`, else the whole file is refused. Only regular files match.
 */
export function knownWrittenPatterns(text: string): RegExp[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((g) => {
    if (!g.startsWith('/tmp/') || g.split('/').includes('..') || /[?[\]{}\\\s]/.test(g)) throw new Error(`a known-written pattern must be a plain glob under /tmp/ (only * as a wildcard): ${g}`)
    return new RegExp(`^${g.split('*').map((x) => x.replace(/[.+^$()|/]/g, '\\$&')).join('[^/]*')}$`)
  })
}
/** written-since.sh's `<type> <path>` lines, sorted into known and unknown source (and its own notes). */
export function sortWritten(out: string, known: readonly RegExp[]): { known: string[]; unknown: string[]; notes: string[] } {
  const r = { known: [] as string[], unknown: [] as string[], notes: [] as string[] }
  for (const l of out.split('\n').map((x) => x.trimEnd()).filter(Boolean)) {
    if (l.startsWith('written-since:')) { r.notes.push(l); continue }
    const type = l.slice(0, l.indexOf(' '))
    const file = l.slice(l.indexOf(' ') + 1)
    if (type === 'f' && known.some((re) => re.test(file))) r.known.push(file)
    else r.unknown.push(`${file}${type === 'f' ? '' : ` (type ${type})`}`)
  }
  return r
}

export class RealRefused extends Error {}

/**
 * The fake transport's guard: B's root is a folder of this computer there, so a check that reads a B path itself
 * (instead of through the agent) would still pass, and fail only on the real machine. Every call of this process's
 * `fs` with a path under `root` is recorded (with where it came from), and the run fails when there is one. In (b)
 * proper the path does not exist here, and the check fails by itself.
 */
export function watchLocalAccess(root: string): { hits: () => string[]; stop: () => void } {
  const r = path.resolve(root)
  const hits: string[] = []
  const under = (p: unknown) => {
    const s = typeof p === 'string' ? p : p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString() : null
    return !!s && (path.resolve(s) === r || path.resolve(s).startsWith(`${r}${path.sep}`))
  }
  const restore: Array<() => void> = []
  const wrap = (obj: Record<string, unknown>, names: string[], label: string) => {
    for (const n of names) {
      const orig = obj[n]
      if (typeof orig !== 'function') continue
      obj[n] = function (this: unknown, ...a: unknown[]) {
        if ((under(a[0]) || under(a[1])) && hits.length < 50) hits.push(`${label}.${n}(${String(a[0])}) at ${new Error().stack?.split('\n').slice(2, 5).map((l) => l.trim()).join(' < ')}`)
        return (orig as (...x: unknown[]) => unknown).apply(this, a)
      }
      restore.push(() => { obj[n] = orig })
    }
  }
  wrap(fs as unknown as Record<string, unknown>, ['readFileSync', 'writeFileSync', 'appendFileSync', 'existsSync', 'readdirSync', 'statSync', 'lstatSync', 'openSync', 'renameSync', 'rmSync', 'mkdirSync', 'chmodSync', 'readlinkSync', 'accessSync', 'createReadStream', 'createWriteStream', 'readFile', 'writeFile', 'readdir', 'stat', 'lstat', 'open', 'rename', 'rm', 'mkdir', 'access'], 'fs')
  wrap(fs.promises as unknown as Record<string, unknown>, ['readFile', 'writeFile', 'appendFile', 'readdir', 'stat', 'lstat', 'open', 'rename', 'rm', 'mkdir', 'access', 'chmod', 'readlink'], 'fs.promises')
  return { hits: () => [...hits], stop: () => { for (const f of restore.splice(0)) f() } }
}

export interface RealOptions extends WorldOptions {
  transport: Transport
  /** B's rehearsal root there (an absolute folder there, made fresh). */
  bRoot: string
  /** Where the evidence goes (the snapshots, the cleanup's output). */
  evidence: string
  /** `--gb N` as asked: judged against the disk there. */
  fillerGb?: number
  /** Keep B's root at the end (cleanup still ends every process). */
  keepRoot?: boolean
  /** Folders whose processes are not the other machine's production (the FakeTransport's test: this computer's rehearsal). */
  notProduction?: string[]
  /** The files there of the host's own components, known source (knownWrittenPatterns); none when not given. */
  knownWritten?: RegExp[]
  /** Called once the root there is made, with what ends the run there (for a stop before the world is built: a signal, a changed production process). */
  onStop?: (stop: () => Promise<void>) => void
  /** Called when a production process there changed during the run (the run stops). */
  onProductionChange?: (why: string) => void
}

export interface RealWorld extends RemoteWorld {
  /** What the preflight read there, and what it allowed. */
  facts: Facts
  /** The commit staged there. */
  commit: string
  /** The cleanup's output there (after stop). */
  cleanupOut: () => string
  /** After stop: every production process change there that is not logged only (classifyProcs), each one a failure. */
  productionChanges: () => string[]
  /** After stop: every file this account wrote there whose source is not known (knownWritten), and a list that is partial: each one a failure. */
  writtenUnknown: () => string[]
  /** The fake transport only: this process's own reads and writes of B's files (none: every one goes through the agent). */
  localAccess: () => string[]
  /** The ports B's processes listened on, sampled every minute and at the stop: how many samples, and each one not on loopback. */
  listeners: () => { samples: number; seen: number; open: string[] }
  /** Every tunnel the run asked for that did not open (a port taken there or here). */
  tunnelFailures: () => string[]
}

async function must(r: Promise<ShResult>, what: string): Promise<ShResult> {
  const x = await r
  if (x.code !== 0) throw new Error(`${what} failed (exit ${x.code}): ${(x.err || x.out).trim().slice(-1500)}`)
  return x
}

/** A local producer's stdout as a stream, and its end: a failure (exit code, stderr read as it goes) is an error. */
function produce(cmd: string, args: string[], cwd = REPO): { out: Readable; done: Promise<void>; kill: () => void } {
  const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  p.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-4000) })
  const done = new Promise<void>((resolve, reject) => {
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.slice(0, 3).join(' ')} exited ${code}: ${err.trim()}`))))
  })
  return { out: p.stdout, done, kill: () => { try { p.kill('SIGTERM') } catch { /* gone */ } } }
}
/** One stream staged there: the unpacking there and the producing here both must end well. */
async function stage(t: Transport, dest: string, src: { out: Readable; done: Promise<void>; kill: () => void }, timeoutMs: number, what: string): Promise<void> {
  // A failed unpacking there ends the producer here too (it would wait on its pipe forever).
  const there = must(t.sh(`tar -x -C ${shq(dest)}`, { input: src.out, timeoutMs }), what).catch((e: Error) => { src.kill(); throw e })
  await Promise.all([there, src.done.catch((e: Error) => { throw new Error(`${what}: ${e.message}`) })])
}

export async function makeRealWorld(root: string, opts: RealOptions): Promise<RealWorld> {
  const t = opts.transport
  const log = opts.log ?? (() => {})
  const R = opts.bRoot.replace(/\/+$/, '')
  if (!path.isAbsolute(R) || R.split('/').filter(Boolean).length < 2) throw new RealRefused(`the root there must be an absolute folder at least two levels deep, not ${opts.bRoot}`)
  fs.mkdirSync(opts.evidence, { recursive: true })
  const evidence = (name: string, text: string) => fs.writeFileSync(path.join(opts.evidence, name), text)
  const commit = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  // The tree, before anything there: on another machine only the commit as it is (a tracked change refuses the run;
  // the CLI refused it already), staged as `git archive`; the fake transport's test of a tree with changes stages
  // what is in it (every tracked and new file, as it is).
  const changed = (untracked: 'no' | 'all') => execFileSync('git', ['-C', REPO, 'status', '--porcelain', `--untracked-files=${untracked}`], { encoding: 'utf8' }).trim() !== ''
  if (!t.sharedLoopback && changed('no')) throw new RealRefused(`the tree has changes: ${t.label} runs only the commit ${commit} as it is; nothing was done there`)
  const dirty = t.sharedLoopback && changed('all')

  // 1. What is there, read only.
  const pre = await must(t.sh(script('preflight.sh'), { args: [R], timeoutMs: 60_000 }), 'preflight there')
  const facts = parseFacts(pre.out)
  evidence('preflight.txt', pre.out)
  const judged = judgeFacts(facts, opts.fillerGb ?? 0)
  log(`preflight on ${t.label}: ${JSON.stringify(facts)}; ${judged.refused ? `REFUSED: ${judged.refused}` : judged.smallOnly ? `SMALL DATA ONLY: ${judged.smallOnly}` : 'ok'}`)
  if (judged.refused) throw new RealRefused(`${t.label}: ${judged.refused}; nothing was made there`)

  // 2. Its production processes before.
  const before = await must(t.sh(script('snapshot.sh'), { args: [R, ...(opts.notProduction ?? [])], timeoutMs: 60_000 }), 'snapshot there')
  evidence('procs-before.txt', before.out)

  // 3. The root.
  const runId = `${new Date().toISOString()}-${randomBytes(3).toString('hex')}`
  log((await must(t.sh(script('make-root.sh'), { args: [R, runId], timeoutMs: 60_000 }), 'make-root there')).out.trim())
  let agent: AgentIO | null = null
  let unregister = () => {}
  let watcher: NodeJS.Timeout | null = null
  let follower: NodeJS.Timeout | null = null
  let cleanupOut = ''
  // After the stop: the production changes that end the run, and the files written there sorted by source.
  let procsAbort: string[] = []
  let written: { known: string[]; unknown: string[]; notes: string[] } | null = null
  let stopped = false
  // Every port a process of the run there listened on not on its loopback (machine-ops.ts listenersUnder).
  const listen = { samples: 0, seen: new Set<string>(), open: new Set<string>() }
  const sampleListeners = async () => {
    if (!agent || agent.endedWhy) return
    const ls = await agent.op('listenersUnder', R).catch(() => null)
    if (!ls) return
    listen.samples++
    for (const l of ls) {
      listen.seen.add(l.addr)
      if (!/^(127\.\d+\.\d+\.\d+|\[::1\]|\[::ffff:127\.\d+\.\d+\.\d+\]):\d+$/.test(l.addr)) listen.open.add(`${l.addr} (pid ${l.pid}: ${l.cmd})`)
    }
  }
  // One stop, whoever asks (an abort, the world's own stop, a failed start): every caller waits for that same one,
  // so nothing exits while its cleanup there still runs.
  let stopping: Promise<void> | null = null
  const stopThere = (): Promise<void> => (stopping ??= stopOnce())
  const stopOnce = async (): Promise<void> => {
    stopped = true
    if (watcher) clearInterval(watcher)
    if (follower) clearInterval(follower)
    // The last sample, bounded: an agent that no longer answers must not hold the cleanup back.
    await Promise.race([sampleListeners().catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
    evidence('listeners.txt', `${listen.samples} sample(s); seen ${[...listen.seen].sort().join(' ')}\nnot on loopback: ${[...listen.open].join('\n') || 'none'}\n`)
    await agent?.close().catch(() => {})
    unregister()
    // Every process of the rehearsal there, by pid, then the root.
    const c = await t.sh(script('cleanup.sh'), { args: [R, ...(opts.keepRoot ? ['--keep-root'] : [])], timeoutMs: 180_000 }).catch((err: Error) => ({ code: -1, out: '', err: err.message }))
    cleanupOut = `${c.out}${c.err ? `\n[stderr] ${c.err}` : ''}\n[exit ${c.code}]\n`
    evidence('cleanup.txt', cleanupOut)
    log(`cleanup on ${t.label}: exit ${c.code}`)
    const after = await t.sh(script('snapshot.sh'), { args: [R, ...(opts.notProduction ?? [])], timeoutMs: 60_000 }).catch(() => null)
    // Every tunnel closed before the slow listing below (the master stays for it).
    await t.close().catch(() => {})
    // What this account wrote there since the preflight, outside the machine's own Walnut dirs (read only; the fake's
    // run lists this computer's files itself: --real-confined). Evidence for a person, not a check.
    const since = Math.floor(Number(facts.now_ms) / 1000) - 1
    if (!t.sharedLoopback && Number.isFinite(since)) {
      const w = await t.sh(script('written-since.sh'), { args: [String(since)], timeoutMs: 240_000 }).catch(() => null)
      if (w && w.code === 0) {
        written = sortWritten(w.out, opts.knownWritten ?? [])
        evidence('written-since.txt', [
          `# host components, known source (${written.known.length}):`, ...written.known,
          `# unknown source (${written.unknown.length}): each one stops the run here`, ...written.unknown,
          ...(written.notes.length ? ['# notes', ...written.notes] : []),
          ...(w.err ? ['# stderr', w.err.trim()] : []), `[exit ${w.code}]`, ''].join('\n'))
      } else {
        written = { known: [], unknown: [`(written-since did not run: ${w ? `exit ${w.code} ${w.err.trim()}` : 'no answer'})`], notes: [] }
        evidence('written-since.txt', `did not run${w ? ` (exit ${w.code}): ${w.out}${w.err}` : ''}\n`)
      }
    }
    if (after) {
      evidence('procs-after.txt', after.out)
      // The services only: a session's CLI (`turn`) comes and goes with the machine's own work.
      const d = compareSnapshots(before.out, after.out)
      procsAbort = d.abort
      evidence('procs-diff.txt', d.lines.length ? `${d.lines.join('\n')}\n` : '(the same)\n')
    }
    await t.close({ master: true }).catch(() => {})
    guard?.stop()
    if (guard?.hits().length) evidence('local-access.txt', `${guard.hits().join('\n')}\n`)
  }
  opts.onStop?.(stopThere)
  // From here every read of B's files is the agent's (the fake transport: B's root is a folder here, watched).
  const guard = t.sharedLoopback ? watchLocalAccess(R) : null
  try {
    // 4. The code of this commit (or the fake's working tree, above), its build and its packages, and this Bun.
    const code = `${R}/code`
    await stage(t, code, dirty
      ? produce('sh', ['-c', 'git ls-files -z --cached --others --exclude-standard | xargs -0 sh -c \'for f; do [ -e "$f" ] && printf "%s\\0" "$f"; done\' sh | tar -c --null -T -'])
      : produce('git', ['-C', REPO, 'archive', '--format=tar', commit]), 600_000, 'staging the tree')
    if (!fs.existsSync(path.join(REPO, 'dist', 'daemon-binaries'))) throw new Error(`no dist/daemon-binaries in ${REPO}: build first (bun run build, scripts/build-daemon.sh)`)
    await stage(t, code, produce('tar', ['-c', '-C', REPO, '--exclude=*.map', `--exclude=dist/daemon-binaries/daemon-darwin-*`, `--exclude=dist/daemon-binaries/daemon-linux-arm64*`, 'dist']), 900_000, 'staging dist')
    await stage(t, code, produce('tar', ['-c', '-C', REPO, '--exclude=node_modules/.cache', '--exclude=node_modules/onnxruntime-node', '--exclude=node_modules/onnxruntime-web', '--exclude=node_modules/@huggingface', '--exclude=node_modules/playwright-core/.local-browsers', 'node_modules']), 1_800_000, 'staging node_modules')
    await must(t.sh(`cat > ${shq(`${R}/bin/bun`)} && chmod 755 ${shq(`${R}/bin/bun`)} && ${shq(`${R}/bin/bun`)} --version`, { input: fs.createReadStream(process.execPath), timeoutMs: 300_000 }), 'staging bun')
    log(`staged ${dirty ? `the working tree on commit ${commit} (changed files as they are)` : `commit ${commit}`} in ${R}/code on ${t.label}`)

    // 5. The agent: B's hands there, every place of its env inside the root.
    const bDir = `${R}/machine`
    const agentEnv: Record<string, string> = {
      HOME: bDir, USERPROFILE: bDir, TMPDIR: `${R}/tmp`, LANG: 'C.UTF-8',
      XDG_STATE_HOME: `${bDir}/.local/state`, XDG_DATA_HOME: `${bDir}/.local/share`, XDG_CONFIG_HOME: `${bDir}/.config`, XDG_CACHE_HOME: `${bDir}/.cache`,
      PATH: `${R}/bin:/usr/local/bin:/usr/bin:/bin`, NODE_EXTRA_CA_CERTS: `${R}/tls/cert.pem`,
      WALNUT_REHEARSAL_ROOT: R, WALNUT_REHEARSAL_PIDS: `${R}/run/pids.jsonl`,
    }
    const envWords = Object.entries(agentEnv).map(([k, v]) => shq(`${k}=${v}`)).join(' ')
    const agentProc = t.spawn(`mkdir -p ${shq(bDir)} && cd ${shq(`${R}/code`)} && exec env -i ${envWords} ${shq(`${R}/bin/bun`)} scripts/leader-switch/machine-agent.ts`)
    const agentLog = fs.createWriteStream(path.join(opts.evidence, 'agent.log'), { flags: 'a' })
    agent = new AgentIO(t.label, agentProc, (s) => agentLog.write(`${new Date().toISOString()} ${s}\n`))
    const hello = await Promise.race([agent.hello, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no hello from the agent within 120 s')), 120_000))])
    log(`agent on ${t.label}: ${JSON.stringify(hello)}`)
    const io = agent
    unregister = registerMachineRoot(R, io)

    // Its clock and the link's round trip (an op through the agent, and an ssh command), five each.
    const times: Record<string, string> = {}
    const skews: number[] = []
    const rtts: number[] = []
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now()
      const there = await io.op('now')
      const t1 = Date.now()
      skews.push(there - (t0 + t1) / 2)
      rtts.push(t1 - t0)
    }
    const shRtt: number[] = []
    for (let i = 0; i < 5; i++) { const t0 = Date.now(); await t.sh('true'); shRtt.push(Date.now() - t0) }
    const med = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!
    times[`clock of ${t.label} minus this computer's (median of 5, agent round trip ${med(rtts)} ms)`] = `${med(skews).toFixed(0)} ms`
    times[`an ssh command's round trip to ${t.label} (median of 5)`] = `${med(shRtt)} ms`

    // B, its folder there.
    const b = describeMachine(bDir, 'b', opts.portB)
    await io.op('mkdir', bDir)
    await io.op('write', b.idFile, `${b.id}\n`)
    // The stand-in HOMEs a route's probe runs with (daemon-routes.ts runRemoteScript): B's of its hosts, A's of B.
    for (const id of ['machine-a', 'machine-h']) await io.op('mkdir', `${bDir}/hosts/${id}`)
    fs.mkdirSync(path.join(root, 'machines', 'hosts', b.id), { recursive: true })

    // 2b. Its production services, every minute: a change ends the run (the caller stops, cleanup first).
    watcher = setInterval(() => {
      void sampleListeners()
      void t.sh(script('snapshot.sh'), { args: [R, ...(opts.notProduction ?? [])], timeoutMs: 60_000 }).then((now) => {
        if (now.code !== 0 || stopped) return
        const d = compareSnapshots(before.out, now.out)
        if (d.lines.length) fs.appendFileSync(path.join(opts.evidence, 'procs-during.txt'), `${new Date().toISOString()}\n${d.lines.join('\n')}\n`)
        if (d.abort.length) {
          evidence('procs-changed.txt', now.out)
          opts.onProductionChange?.(`a production process on ${t.label} changed during the run: ${d.abort.join('; ')}`)
        }
      }).catch(() => {})
    }, 60_000)

    // The copy link follows B's daemon port as it moves (a server taking the daemon in process): read there every second.
    const followed = new Map<string, number>()
    const tunnelFailures: string[] = []
    const failedPorts = new Set<number>()
    const forwarded = new Set<number>()
    // Each tunnel, as it is opened (the evidence names every port the run opened there).
    const tunnel = (line: string) => fs.appendFileSync(path.join(opts.evidence, 'tunnels.txt'), `${new Date().toISOString()} ${line}\n`)
    const forward = async (port: number) => {
      if (forwarded.has(port)) return
      forwarded.add(port)
      try {
        await t.forward(port)
      } catch (err) {
        // Not open: asked again next time, and named (real: every tunnel the run asked for opened).
        forwarded.delete(port)
        const why = `forward ${port}: ${err instanceof Error ? err.message : String(err)}`
        // Named once per port (the follower asks again every second).
        if (!failedPorts.has(port)) { failedPorts.add(port); tunnelFailures.push(why); tunnel(`FAILED ${why}`) }
        throw err
      }
      tunnel(`forward ${port}: this computer's 127.0.0.1:${port} to ${t.label}'s 127.0.0.1:${port} (nothing listens there for it)`)
    }
    const place: BPlacement = {
      kind: 'two-machines', label: t.label, wayC: false, b, io,
      basePath: agentEnv.PATH!,
      // Every server of B listens on its loopback only (a server's default is every interface: web/bind-address.ts).
      // A listens on its loopback too: its door's reverse tunnel holds its port on the container's bridge address.
      envExtraA: { WALNUT_BIND_ADDRESS: '127.0.0.1' },
      envExtra: { WALNUT_BIND_ADDRESS: '127.0.0.1', TMPDIR: agentEnv.TMPDIR!, XDG_STATE_HOME: agentEnv.XDG_STATE_HOME!, XDG_DATA_HOME: agentEnv.XDG_DATA_HOME!, XDG_CONFIG_HOME: agentEnv.XDG_CONFIG_HOME!, XDG_CACHE_HOME: agentEnv.XDG_CACHE_HOME! },
      certOnB: async (cert) => { const f = `${R}/tls/cert.pem`; await io.op('write', f, fs.readFileSync(cert.certFile, 'utf8')); return f },
      routeHomeOnB: (id) => `${bDir}/hosts/${id}`,
      routeHomeOfB: path.join(root, 'machines', 'hosts', b.id),
      // Each machine's own walnut program (its daemon's bin, machine-ops.ts writeBin): the paths differ between the two.
      walnut: ['walnut-rehearsal'],
      forward, reverse: async (p) => {
        try { await t.reverse(p) } catch (err) { const why = `reverse ${p}: ${err instanceof Error ? err.message : String(err)}`; tunnelFailures.push(why); tunnel(`FAILED ${why}`); throw err }
        tunnel(`reverse ${p}: ${t.label}'s 127.0.0.1:${p} (a listener there) to this computer's 127.0.0.1:${p}`)
      },
      unforward: async (p) => { if (!forwarded.delete(p)) return; await t.unforward(p); tunnel(`closed forward ${p}`) },
      daemonPort: (d: MachineDaemon) => {
        followed.set(d.dir, d.port)
        if (!follower) {
          follower = setInterval(() => {
            for (const [dir, cur] of followed) {
              void io.op('daemonPort', dir).then(async (p) => { if (p && p !== cur) { await forward(p); followed.set(dir, p) } }).catch(() => {})
            }
          }, 1_000)
        }
        return () => followed.get(d.dir) ?? d.port
      },
      times,
      stop: stopThere,
    }
    const w = await buildRemoteWorld(root, opts, place)
    return Object.assign(w, { facts, noFiller: judged.smallOnly, commit: dirty ? `${commit} with the working tree's changes` : commit, cleanupOut: () => cleanupOut, productionChanges: () => [...procsAbort], writtenUnknown: () => (written ? [...written.unknown, ...written.notes] : ['(written-since did not run)']), localAccess: () => guard?.hits() ?? [], listeners: () => ({ samples: listen.samples, seen: listen.seen.size, open: [...listen.open] }), tunnelFailures: () => [...tunnelFailures] })
  } catch (err) {
    await stopThere()
    throw err
  }
}

