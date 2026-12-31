/**
 * The on-disk list of work this daemon started the new way (a host_exec run or a plugin script
 * with `detach`, an ACP worker with `survive`): work that outlives the daemon and that a daemon of
 * this version adopts after a restart, but an older one does not know. Before a launcher puts an
 * older version back (a rollback), it ends what is listed here with the shell script below
 * (STOP_SCRIPT, installed as `<dir>/stop-detached.sh`), whatever state the new version is in (it may
 * have crashed): the launcher needs no Walnut code and no JSON reader for it.
 *
 * One file per run, `<dir>/<kind>-<id>.run`, `key=value` lines (values on one line):
 *   kind       host-exec | host-script | acp
 *   id         the run's id
 *   pid        the process that leads the run (the wrapper, or the ACP worker)
 *   pgid       its process group (what a stop signals)
 *   lstart     what `LC_ALL=C TZ=UTC ps -ww -o lstart= -p <pid>` said when it started: the stop signals
 *              only while the same process holds the pid (a pid used again later is left alone)
 *   note_file  a file a stop appends `note` to (the run's log), may be empty
 *   note       one line saying why it ended
 *   line_file  a file a stop appends `line` to (the host_exec audit, an ACP journal), may be empty
 *   line       one line written as is (JSON the older version reads)
 * and, for a host_exec run, what a later daemon of this version adopts it from (the stop script
 * ignores them; the audit only records, so a run whose start line left the audit's tail is still
 * adopted, host-exec-core.ts):
 *   start      the run's start line (JSON)
 *   owner      the daemon that follows it now, and owner_start when it started (a reused pid is no owner)
 *   stopping   why a stop of it began (timeout, asked, blocked, daemon), if one did
 * An entry is written at the spawn (lstart empty until ps named it: a stop then leaves it alone).
 * A run's file is removed when its run ends (by the daemon that follows it), and by the stop script
 * once it handled it or found its process gone. Writes are whole (a temp file renamed) and async.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import { psProgramOr } from '../utils/ps-program.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import { removeTree } from '../utils/remove-tree.js'

export type DetachedKind = 'host-exec' | 'host-script' | 'acp'

export interface RegistryEntry {
  kind: DetachedKind
  id: string
  pid: number
  pgid: number
  lstart: string
  noteFile?: string
  note?: string
  lineFile?: string
  line?: string
  /** host_exec only: the run's start line (JSON), the daemon following it, why a stop of it began. */
  start?: string
  owner?: number
  /** When `owner` started (processStart): a pid another program holds since is no owner. */
  ownerStart?: string
  stopping?: string
}

const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/

/**
 * How this module starts its short helpers (ps, mkfifo): its caller's way (a process manager
 * hands its pool's, off the event loop: a child's start holds the thread that makes it), else
 * node's own.
 */
const helperOf = (use: ChildProcessUse<'execFile'>) => use.execFile ?? execFile

/**
 * What ps names as the start of `pid` (LC_ALL=C and TZ=UTC, so the stop script compares the same text
 * whatever the caller's time zone); null when it is gone or ps gave nothing (unknown, never "another process").
 */
export function processStart(pid: number, use: ChildProcessUse<'execFile'> = {}): Promise<string | null> {
  return psOf(pid, 'lstart=', { PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' }, use)
}

/** One column of the system's `ps` for `pid`; null when no process has it or ps gave nothing. */
function psOf(pid: number, column: string, env: Record<string, string>, use: ChildProcessUse<'execFile'>): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 1) return Promise.resolve(null)
  return new Promise((resolve) => {
    helperOf(use)(psProgramOr('ps'), ['-ww', '-o', column, '-p', String(pid)], { timeout: 5_000, env }, (error, stdout) => {
      const out = String(stdout ?? '').trim()
      resolve(error || !out ? null : out)
    })
  })
}

/**
 * The command line of the process that has `pid` now, its arguments joined by single spaces; null
 * when none has it or nothing could be read. Linux reads /proc (no process is started for it);
 * elsewhere `ps -ww -o command=`. What tells a run's wrapper from another program at its pid when
 * the start times differ (detached-run.ts isWrapperLine).
 */
export function processCommandLine(pid: number, use: ChildProcessUse<'execFile'> = {}): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 1) return Promise.resolve(null)
  if (process.platform === 'linux') {
    return fs.promises.readFile(`/proc/${pid}/cmdline`, 'utf8').then((raw) => raw.replace(/\0/g, ' ').trim() || null, () => null)
  }
  return psOf(pid, 'command=', { PATH: '/bin:/usr/bin', LC_ALL: 'C' }, use)
}

/**
 * How long the making of a gate's pipe waits for its caller's way of starting the helper before it
 * starts it itself: a pool whose thread is busy or stalled holds no detached start for it.
 */
export const FIFO_OFF_LOOP_MS = 1_000

/**
 * Makes a named pipe at `file` (0600), for a detached run's gate (detached-run.ts openGate): the
 * one helper a start needs that node has no call for. Rejects when it could not be made.
 *
 * Its caller's way of starting the helper comes first (a process manager hands its pool's, off
 * the event loop). A pool that does not get to it within `lateMs` awake, or cannot (it closed),
 * does not hold the start: the helper is then started here, as a detached start itself is when
 * the pool's thread never began it (host-exec-core.ts OFF_LOOP_START_MS). When the pool gets to
 * its own later, what that makes at the name (the pipe was opened and its name removed by then)
 * is removed again.
 */
export function makeFifo(file: string, use: ChildProcessUse<'execFile'> = {}, lateMs: number = FIFO_OFF_LOOP_MS): Promise<void> {
  const make = (run: ReturnType<typeof helperOf>): Promise<void> => new Promise((resolve, reject) => {
    run('mkfifo', ['-m', '600', file], { timeout: 5_000 }, (error) => (error ? reject(new Error(`mkfifo failed: ${error.message}`)) : resolve()))
  })
  if (!use.execFile) return make(helperOf(use))
  return new Promise((resolve, reject) => {
    /** Made here, once: true when this start made the pipe, false when the pool's had made it meanwhile. */
    let here: Promise<boolean> | null = null
    const madeHere = (): Promise<boolean> => (here ??= make(helperOf({})).then(() => true, async (err: Error) => {
      if (await fs.promises.stat(file).then((st) => st.isFIFO(), () => false)) return false
      throw err
    }))
    const late = setAwakeTimeout(() => { madeHere().then(() => resolve(), reject) }, lateMs).unref()
    make(helperOf(use)).then(() => {
      late.clear()
      if (!here) return resolve()
      // The pool came to it after the pipe was made here: what it made now is nobody's.
      void here.then((own) => (own ? fs.promises.unlink(file).catch(() => {}) : undefined), () => {})
    }, () => {
      late.clear()
      madeHere().then(() => resolve(), reject)
    })
  })
}

const oneLine = (v: string | undefined): string => (v ?? '').replace(/[\r\n]+/g, ' ')

export function registryFile(dir: string, kind: DetachedKind, id: string): string {
  return path.join(dir, `${kind}-${id}.run`)
}

/** The file's text for an entry (tests read it too). */
export function registryText(e: RegistryEntry): string {
  return [
    `kind=${e.kind}`, `id=${e.id}`, `pid=${e.pid}`, `pgid=${e.pgid}`, `lstart=${oneLine(e.lstart)}`,
    `note_file=${oneLine(e.noteFile)}`, `note=${oneLine(e.note)}`, `line_file=${oneLine(e.lineFile)}`, `line=${oneLine(e.line)}`,
    ...(e.start ? [`start=${oneLine(e.start)}`] : []), ...(e.owner ? [`owner=${e.owner}`] : []), ...(e.ownerStart ? [`owner_start=${oneLine(e.ownerStart)}`] : []), ...(e.stopping ? [`stopping=${oneLine(e.stopping)}`] : []),
  ].join('\n') + '\n'
}

/** Every entry of `kind` in the registry, as written (async; an unreadable one is left out). */
export async function readRegistry(dir: string, kind: DetachedKind): Promise<Array<RegistryEntry & { file: string }>> {
  let names: string[] = []
  try { names = await fs.promises.readdir(dir) } catch { return [] }
  const out: Array<RegistryEntry & { file: string }> = []
  for (const name of names) {
    if (!name.startsWith(`${kind}-`) || !name.endsWith('.run')) continue
    const file = path.join(dir, name)
    let text: string
    try { text = await fs.promises.readFile(file, 'utf8') } catch { continue }
    const kv = new Map<string, string>()
    for (const line of text.split('\n')) { const i = line.indexOf('='); if (i > 0) kv.set(line.slice(0, i), line.slice(i + 1)) }
    const id = kv.get('id') ?? ''
    const pid = Number(kv.get('pid'))
    if (kv.get('kind') !== kind || !ID_RE.test(id) || !Number.isInteger(pid) || pid <= 1) continue
    const owner = Number(kv.get('owner'))
    out.push({
      file, kind, id, pid, pgid: Number(kv.get('pgid')) || pid, lstart: kv.get('lstart') ?? '',
      ...(kv.get('start') ? { start: kv.get('start') } : {}), ...(Number.isInteger(owner) && owner > 0 ? { owner } : {}),
      ...(kv.get('owner_start') ? { ownerStart: kv.get('owner_start') } : {}),
      ...(kv.get('stopping') ? { stopping: kv.get('stopping') } : {}),
    })
  }
  return out
}

// Writes of one file go one after another (the last one asked wins); each through its own temp file.
const chains = new Map<string, Promise<unknown>>()
// A temp's count starts at this process's start time, so no two lives of one pid name a temp
// alike, and a temp with this process's pid and a lower count is an earlier life's (a container
// gives every process manager the same pid): removeStaleTemps takes it for left behind.
const tmpBase = Date.now() * 1000
let tmpSeq = tmpBase
function inTurn<T>(file: string, work: () => Promise<T>): Promise<T> {
  const next = (chains.get(file) ?? Promise.resolve()).then(work, work)
  chains.set(file, next)
  void next.finally(() => { if (chains.get(file) === next) chains.delete(file) }).catch(() => {})
  return next
}

/**
 * The temp a write of `file` goes through before it is renamed into place: beside it, named by this
 * process and a count, so no two writes share one (writeWhole; a detached script's folder is made
 * under such a name too, host-script-detached.ts).
 */
export function tempBeside(file: string): string {
  return `${file}.${process.pid}.${++tmpSeq}.t`
}
const TEMP_RE = /^.+\.(\d+)\.(\d+)\.t$/

/**
 * A write (or any step) a start or an end waits for, bounded: null once it is made, its error when
 * it could not be, 'late' past `ms` counted awake (the file pool is not answering). `written`
 * never rejects.
 */
export function writtenWithin(written: Promise<Error | null>, ms: number): Promise<Error | 'late' | null> {
  return new Promise((resolve) => {
    const t = setAwakeTimeout(() => resolve('late'), ms).unref()
    void written.then((failed) => { t.clear(); resolve(failed) })
  })
}

/**
 * Writes `text` as the whole of `file`: into a temp file beside it, then a rename over it. A file
 * the next process manager reads back (a run's entry here, a detached script's meta.json and
 * result.json, host-script-detached.ts) is written only this way: whoever reads it, at any moment
 * and after this process was killed at any point of the write, finds the last whole content or the
 * new one, never an empty or cut file. 2026-12-16: meta.json was rewritten where it stood
 * (writeFile: a truncate, then the write); a process manager killed between the two left it empty,
 * and the next one answered the same script asked again with EEXIST instead of its run.
 *
 * Writes of one file take turns in the order they were asked, so the last one asked is the content
 * that stays. `mkdir` makes the file's directory first (recursive, 0700); without it a directory
 * that is gone fails the write (a run's folder removed meanwhile is never made again). Rejects when
 * the write failed, its temp file removed. A killed process leaves its temp file: `*.t`, which no
 * reader takes for the file, removed by removeStaleTemps or with the folder it is in.
 *
 * Class guard: tests/providers/whole-state-writes-ratchet.test.ts.
 */
export function writeWhole(file: string, text: string | Uint8Array, o: { mode?: number; mkdir?: boolean } = {}): Promise<void> {
  return inTurn(file, async () => {
    const tmp = tempBeside(file)
    try {
      if (o.mkdir) await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await fs.promises.writeFile(tmp, text, { mode: o.mode ?? 0o600 })
      await fs.promises.rename(tmp, file)
    } catch (err) {
      try { await fs.promises.unlink(tmp) } catch { /* gone */ }
      throw err
    }
  })
}

/**
 * Removes the temps a killed process left in `dir` (tempBeside's names: files, folders, a gate's
 * pipe): one whose process is gone, or, its pid being some live program's by now, one older than
 * `olderThanMs`; and one that carries this process's pid from an earlier life of it. Never one of
 * this life: its own writes are under way. Returns how many went.
 *
 * Each is taken out of its name first (one rename), then removed. So when this is wrong about a
 * writer (it lives in another pid namespace on the same folder), that writer's own rename of its
 * temp into place either came first, and nothing is removed, or fails: its write fails as a whole
 * (a detached script is then not started, and says so), never half of it.
 */
export async function removeStaleTemps(dir: string, alive: (pid: number) => boolean, olderThanMs: number, now: number = Date.now()): Promise<number> {
  let names: string[] = []
  try { names = await fs.promises.readdir(dir) } catch { return 0 }
  let n = 0
  for (const name of names) {
    const m = TEMP_RE.exec(name)
    const pid = Number(m?.[1])
    if (!Number.isInteger(pid) || pid <= 1) continue
    const own = pid === process.pid
    if (own && Number(m![2]) > tmpBase) continue
    const p = path.join(dir, name)
    if (!own && alive(pid)) {
      const at = await fs.promises.stat(p).then((st) => st.mtimeMs, () => null)
      if (at === null || now - at <= olderThanMs) continue
    }
    const taken = tempBeside(p)
    try { await fs.promises.rename(p, taken) } catch { continue }
    try { await removeTree(taken); n++ } catch { /* the next look */ }
  }
  return n
}

/** Lists a run (or writes its entry again, a changed `line`); never throws: a run with no entry still runs. */
export async function registerRun(dir: string, e: RegistryEntry): Promise<boolean> {
  if (!ID_RE.test(e.id) || !Number.isInteger(e.pid) || e.pid <= 1 || !Number.isInteger(e.pgid) || e.pgid <= 1) return false
  return writeWhole(registryFile(dir, e.kind, e.id), registryText(e), { mkdir: true }).then(() => true, () => false)
}

export async function unregisterRun(dir: string, kind: DetachedKind, id: string): Promise<void> {
  if (!ID_RE.test(id)) return
  const file = registryFile(dir, kind, id)
  await inTurn(file, async () => { try { await fs.promises.unlink(file) } catch { /* gone */ } })
}

/**
 * Ends every listed run whose process still is the one listed (same pid, same start): SIGTERM to
 * its group, up to 5 s for it to go, then SIGKILL; appends its note and line (its `at` set to the
 * time it ended); removes its file.
 * Usage: stop-detached.sh <registry dir> [kind ...]: with kinds, only the runs of those kinds (a
 * service that cannot adopt one kind ends just that one); without, every run. Prints one
 * `stopped <kind> <id> <pid>` line per run it ended, `gone <kind> <id>` for one whose process had
 * already gone (or was another process), and `unchecked <kind> <id>` for one listed before ps named
 * its start (left alone, its entry kept).
 */
export const STOP_SCRIPT = `#!/bin/sh
# Ends the work a newer Walnut started that an older one cannot adopt (detached-registry.ts).
dir=$1
[ -n "$dir" ] && [ -d "$dir" ] || { echo "usage: $0 <registry dir> [kind ...]" >&2; exit 2; }
shift
kinds=" $* "
# The ps a start is read with: WALNUT_PS_PROGRAM when it names one (src/utils/ps-program.ts, the leader-switch rehearsal's plain
# copy on a Mac, whose sandbox refuses the setuid /bin/ps), else ps on /bin:/usr/bin.
ps_prog=ps
case \${WALNUT_PS_PROGRAM:-} in /*) ps_prog=$WALNUT_PS_PROGRAM ;; esac
for f in "$dir"/*.run; do
  [ -f "$f" ] || continue
  kind= id= pid= pgid= lstart= note_file= note= line_file= line=
  while IFS= read -r kv || [ -n "$kv" ]; do
    case $kv in
      kind=*) kind=\${kv#kind=} ;;
      id=*) id=\${kv#id=} ;;
      pid=*) pid=\${kv#pid=} ;;
      pgid=*) pgid=\${kv#pgid=} ;;
      lstart=*) lstart=\${kv#lstart=} ;;
      note_file=*) note_file=\${kv#note_file=} ;;
      note=*) note=\${kv#note=} ;;
      line_file=*) line_file=\${kv#line_file=} ;;
      line=*) line=\${kv#line=} ;;
    esac
  done < "$f"
  if [ "$kinds" != "  " ]; then case $kinds in *" $kind "*) ;; *) continue ;; esac; fi
  case $pid in ''|*[!0-9]*) rm -f "$f"; continue ;; esac
  case $pgid in ''|*[!0-9]*) pgid=$pid ;; esac
  if [ "$pid" -le 1 ] || [ "$pgid" -le 1 ]; then rm -f "$f"; continue; fi
  # No start time yet (listed at the spawn, before ps named it): never signalled, and its entry stays
  # (a later daemon of the version that wrote it adopts the run from it).
  if [ -z "$lstart" ]; then echo "unchecked $kind $id"; continue; fi
  now=$(LC_ALL=C TZ=UTC PATH=/bin:/usr/bin "$ps_prog" -ww -o lstart= -p "$pid" 2>/dev/null | sed 's/^ *//;s/ *$//')
  if [ -n "$now" ] && [ "$now" = "$lstart" ]; then
    kill -TERM -"$pgid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
    i=0
    while kill -0 "$pid" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
    kill -KILL -"$pgid" 2>/dev/null
    [ -n "$note_file" ] && [ -n "$note" ] && printf '\\n%s\\n' "$note" >> "$note_file"
    # The line was written when the run was listed: its time is now, when it ended.
    case $line in
      '{"at":"'*) rest=\${line#'{"at":"'}; rest=\${rest#*'"'}; line="{\\"at\\":\\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\\"$rest" ;;
    esac
    # A line file its writer left torn (killed mid-write) gets its newline first, so the line is one of its own.
    if [ -n "$line_file" ] && [ -n "$line" ]; then
      # The last byte in hex: a command substitution would drop a NUL (a zero-filled tail) and read it as whole.
      if [ -s "$line_file" ]; then
        case $(PATH=/bin:/usr/bin tail -c 1 "$line_file" | PATH=/bin:/usr/bin od -An -tx1) in *0a*) ;; *) printf '\\n' >> "$line_file" ;; esac
      fi
      printf '%s\\n' "$line" >> "$line_file"
    fi
    echo "stopped $kind $id $pid"
  else
    echo "gone $kind $id"
  fi
  rm -f "$f"
done
exit 0
`

/** Puts the stop script in the registry dir (`stop-detached.sh`), for a launcher; async, never throws. */
export async function installStopScript(dir: string): Promise<string | null> {
  const file = path.join(dir, 'stop-detached.sh')
  try {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
    let same = false
    try { same = (await fs.promises.readFile(file, 'utf8')) === STOP_SCRIPT } catch { /* none yet */ }
    if (!same) await writeWhole(file, STOP_SCRIPT, { mode: 0o700 })
    return file
  } catch {
    return null
  }
}

/**
 * The detached work a daemon of this version adopts after a swap (its capabilities): the
 * successor names them in its service.update / service.handover (`adopts`), and the daemon it
 * replaces ends any kind the list leaves out (an older successor names none: a rollback).
 */
export const ADOPTED_WORK_CAPABILITIES = ['host-exec-detach-v1', 'host-script-detach-v1', 'acp-survive-v1'] as const

/** The note every rollback stop leaves, for each kind's own record. */
export const ROLLBACK_NOTE = 'Walnut on this host was put back to an older version (a rollback), which cannot follow this run, so it was stopped. Run it again if it is still needed.'

/**
 * `<dir>/adopts`: the kinds of listed work the running service really adopts, one per line, written
 * by every service of this version once its modules loaded and before it says it is ready (the
 * launcher's `launcher/ready`). The launcher removes it before it starts any version and, once that
 * version is ready, runs the stop script when it is missing (a version older than this file cannot
 * adopt any of it). A service that adopts only some kinds ends the others itself (`stop-detached.sh
 * <dir> <kind>...`).
 */
export const ADOPTS_FILE = 'adopts'

export async function writeAdopts(dir: string, kinds: readonly DetachedKind[]): Promise<boolean> {
  return writeWhole(path.join(dir, ADOPTS_FILE), kinds.map((k) => `${k}\n`).join(''), { mkdir: true }).then(() => true, () => false)
}

export const DETACHED_KINDS: readonly DetachedKind[] = ['host-exec', 'host-script', 'acp']

type SpawnLike = (cmd: string, args: string[], opts: { stdio: ['ignore', 'pipe', 'ignore'] }) => import('node:child_process').ChildProcess

/**
 * A service's startup: says which kinds of listed work it adopts (`adopts`, for the launcher), and
 * ends the listed runs of every other kind itself (its stop script, those kinds only), since no one
 * will follow them. Resolves with whether `adopts` was written and the script's output (empty when
 * nothing was left to end); never throws. The service tells the launcher it is ready only after this.
 */
export async function settleAdoption(dir: string, adopted: readonly DetachedKind[], spawn: SpawnLike, timeoutMs = 60_000): Promise<{ wrote: boolean; said: string }> {
  const wrote = await writeAdopts(dir, adopted)
  const missing = DETACHED_KINDS.filter((k) => !adopted.includes(k))
  if (!missing.length) return { wrote, said: '' }
  let names: string[] = []
  try { names = await fs.promises.readdir(dir) } catch { return { wrote, said: '' } }
  if (!names.some((n) => missing.some((k) => n.startsWith(`${k}-`) && n.endsWith('.run')))) return { wrote, said: '' }
  const script = await installStopScript(dir)
  if (!script) return { wrote, said: '' }
  const said = await new Promise<string>((resolve) => {
    let out = ''
    try {
      const child = spawn('/bin/sh', [script, dir, ...missing], { stdio: ['ignore', 'pipe', 'ignore'] })
      const t = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, timeoutMs)
      t.unref?.()
      child.stdout?.on('data', (b: Buffer) => { out += b.toString('utf8') })
      child.once('error', () => { clearTimeout(t); resolve(out) })
      child.once('close', () => { clearTimeout(t); resolve(out) })
    } catch { resolve(out) }
  })
  return { wrote, said }
}
