/**
 * What the detached wrapper's gate does under a shell (src/providers/detached-run.ts GATE), in two
 * probes used by tests/providers/host-script-gate.test.ts:
 *
 *   - gateUnder: the wrapper's own text run by each sh a machine may have (/bin/sh, dash,
 *     `bash --posix`, zsh as sh, busybox sh): told to go, its pipe closed without the word, told
 *     another word, the word with no newline, started with no pipe at all, refused with no folder
 *     to say so in, and ended by a signal while it waits; each with what it left beside its exit
 *     file (its own pid, when it ended at its gate) and what it printed. shellsHere says which of
 *     them this machine has, and which it lacks.
 *   - probeGate: a login shell behind the gate, as a plugin script is run (host-exec-script.ts):
 *     the login profile, the login shell's line and the script each write what their stdin is to
 *     a file of their own. probeKilledStarter: the wrapper's starter, a process of its own, is
 *     killed (SIGKILL) while the wrapper waits (tests/providers/host-script-gate-killed.test.ts).
 *
 * MACHINE SAFETY: every path is under the folder given; the commands are sh builtins; a signal
 * goes only to a process this module started, by its handle, or (the wrapper a holder process
 * started) through the caller's own-group check (tests/helpers/own-process-group.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { GATE_REFUSED, REFUSED_SUFFIX, wrapperArgv } from '../../src/providers/detached-run.js'
import { commandLineOf, type OwnGroups } from './own-process-group.js'

const HOLDER = fileURLToPath(new URL('./detached-gate-holder.ts', import.meta.url))
const MACHINE_PROBE = fileURLToPath(new URL('./detached-gate-mac-probe.sh', import.meta.url))
export const MARK = 'walnut-gate-probe-mark'
export { GATE_REFUSED }

// ── The wrapper's text under each sh ────────────────────────────────────────

export interface ShellHere { name: string; cmd: string; args: string[] }
/** How each sh is found and run so that it reads the text as sh does. */
const SHELLS: Array<{ name: string; program: string; args: string[] }> = [
  { name: '/bin/sh', program: 'sh', args: [] },
  { name: 'dash', program: 'dash', args: [] },
  { name: 'bash --posix', program: 'bash', args: ['--posix'] },
  { name: 'zsh --emulate sh', program: 'zsh', args: ['--emulate', 'sh'] },
  { name: 'busybox sh', program: 'busybox', args: ['sh'] },
]
const SHELL_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']

/** The shs of this machine the gate's text is run under, and the ones it has none of. */
export function shellsHere(): { found: ShellHere[]; missing: string[] } {
  const found: ShellHere[] = []
  const missing: string[] = []
  for (const s of SHELLS) {
    const cmd = SHELL_DIRS.map((d) => path.join(d, s.program)).find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true } catch { return false } })
    if (cmd) found.push({ name: s.name, cmd, args: s.args })
    else missing.push(s.name)
  }
  return { found, missing }
}

export interface GateCase {
  /** How the wrapper itself ended. */
  code: number | null
  signal: string | null
  /** The command's exit status as the wrapper wrote it; null: no exit file. */
  status: string | null
  /** What the command wrote of itself (it ran); null: it never ran. */
  ran: string | null
  /** What it left beside its exit file to say it ended at its gate: `own`, its own pid; `other`, anything else; null, nothing. */
  said: 'own' | 'other' | null
  /** What the wrapper printed (its stderr). */
  heard: string
}
export interface GateUnder {
  /** Told `go`: the command runs. */
  told: GateCase
  /** Its pipe closed with nothing said. */
  closed: GateCase
  /** Told another word. */
  other: GateCase
  /** The word with no newline after it, then the pipe's end. */
  noNewline: GateCase
  /** The word with a space after it. */
  padded: GateCase
  /** Started with no pipe: its stdin is /dev/null. */
  noPipe: GateCase
  /** Its pipe closed with nothing said, its exit file named in a folder that is not there (a script's, not in its place yet). */
  noFolder: GateCase
  /** SIGTERM while it waits. */
  signalled: GateCase
}

/**
 * The command behind the gate: it writes what it sees (its stdin, the variable the gate reads the
 * word into, a variable named `go` its starter exported) and exits 7.
 */
const SEEN = [
  't=no; [ -t 0 ] && t=yes',
  'if IFS= read -r l; then r="line:$l"; else r=eof; fi',
  'echo "tty=$t read=$r gate=${walnut_detached_gate-unset} go=${go-unset}" > "$1"',
  'exit 7',
].join('; ')

function oneCase(sh: ShellHere, dir: string, stdin: 'pipe' | 'ignore', then: (child: ChildProcess) => void, groups?: OwnGroups, exitIn = dir): Promise<GateCase> {
  fs.mkdirSync(dir, { recursive: true })
  const exit = path.join(exitIn, 'exit')
  const ran = path.join(dir, 'ran.txt')
  const heard = path.join(dir, 'heard.txt')
  const w = wrapperArgv('/bin/sh', ['-c', SEEN, 'seen', ran], exit)
  const err = fs.openSync(heard, 'a')
  // The text is the product's own, run by the sh under test in place of /bin/sh.
  let child: ChildProcess
  try {
    child = spawn(sh.cmd, [...sh.args, ...w.args], { cwd: dir, detached: true, stdio: [stdin, 'ignore', err], env: { PATH: process.env.PATH, go: 'the-starters-own' } })
  } finally { fs.closeSync(err) }
  groups?.started(child)
  child.stdin?.on('error', () => {})
  const text = (file: string): string | null => { try { return fs.readFileSync(file, 'utf8').trim() } catch { return null } }
  const said = (): GateCase['said'] => { const by = text(`${exit}${REFUSED_SUFFIX}`); return by === null ? null : by === String(child.pid) ? 'own' : 'other' }
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal, status: text(exit), ran: text(ran), said: said(), heard: text(heard) ?? '' }))
    then(child)
  })
}

/** Every case under one sh; `dir` is a folder of this probe's own. */
export async function gateUnder(sh: ShellHere, dir: string, groups?: OwnGroups): Promise<GateUnder> {
  const at = (name: string) => path.join(dir, name)
  return {
    told: await oneCase(sh, at('told'), 'pipe', (c) => c.stdin!.end('go\n'), groups),
    closed: await oneCase(sh, at('closed'), 'pipe', (c) => c.stdin!.end(), groups),
    other: await oneCase(sh, at('other'), 'pipe', (c) => c.stdin!.end('stop\n'), groups),
    noNewline: await oneCase(sh, at('no-newline'), 'pipe', (c) => c.stdin!.end('go'), groups),
    padded: await oneCase(sh, at('padded'), 'pipe', (c) => c.stdin!.end('go \n'), groups),
    noPipe: await oneCase(sh, at('no-pipe'), 'ignore', () => {}, groups),
    noFolder: await oneCase(sh, at('no-folder'), 'pipe', (c) => c.stdin!.end(), groups, path.join(at('no-folder'), 'not-there')),
    // Its own child, by its handle, once it is the shell (its command line is the wrapper's): it
    // has nothing to read, so it waits at the gate.
    signalled: await oneCase(sh, at('signalled'), 'pipe', (c) => {
      void (async () => {
        while (c.exitCode === null && c.signalCode === null && !commandLineOf(c.pid!).includes(at('signalled'))) await new Promise((r) => setTimeout(r, 5))
        c.kill('SIGTERM')
      })()
    }, groups),
  }
}

// ── A login shell behind the gate ───────────────────────────────────────────

/** One line that says what stdin is: a character device or not, a terminal or not, what a read of it gives, and (Linux) what fd 0 is. */
const STDIN = [
  'c=no; [ -c /dev/stdin ] && c=yes',
  't=no; [ -t 0 ] && t=yes',
  'if IFS= read -r l; then r="line:$l"; else r=eof; fi',
  'p=$(readlink /proc/self/fd/0 2>/dev/null) || p=-',
  'echo "chardev=$c tty=$t read=$r fd0=$p"',
].join('; ')
/** The script, read by `sh -s` from its stdin (fd 3 of the wrapper): its stdin is its own text, so it does not read it. */
const SCRIPT = [
  'c=no; [ -c /dev/stdin ] && c=yes',
  't=no; [ -t 0 ] && t=yes',
  'f=no; [ -f /dev/stdin ] && f=yes',
  'echo "chardev=$c tty=$t file=$f" > "$HOME/script.txt"',
  'echo out-1',
  'exit 7',
  '',
].join('\n')
const LINE = `printf '%s\\n' ${MARK}; { ${STDIN}; } > "$HOME/line.txt"; exec /bin/sh -s <&3 3<&-`

export interface GateRun {
  /** How the wrapper itself ended. */
  code: number | null
  signal: string | null
  /** The command's exit status as the wrapper wrote it; null: no exit file. */
  status: string | null
  /** What the login profile, the login shell's line and the script each said of their stdin; null: it never ran. */
  profile: string | null
  line: string | null
  script: string | null
  stdout: string
}
export interface GateProbe {
  wrapperShell: string
  loginShell: string
  /** Told to go. */
  told: GateRun
  /** Its pipe closed without a word. */
  closed: GateRun
}
/** The wrapper's starter killed while the wrapper waited: whether the wrapper went, and whether anything ran. */
export interface KilledStarter { wrapperGone: boolean; ran: boolean }

/** A folder for one run: a home with the profiles that record their stdin, and the script. */
export function gateFolder(dir: string): { home: string; script: string; exit: string; out: string; err: string } {
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  const profile = `{ ${STDIN}; } > "$HOME/profile.txt"\n`
  // sh, dash and bash read .profile; zsh reads .zprofile (ZDOTDIR is the home given).
  fs.writeFileSync(path.join(home, '.profile'), profile)
  fs.writeFileSync(path.join(home, '.zprofile'), profile)
  const script = path.join(dir, 'script')
  fs.writeFileSync(script, SCRIPT)
  return { home, script, exit: path.join(dir, 'exit'), out: path.join(dir, 'out'), err: path.join(dir, 'err') }
}

/** The wrapper started on a folder, a pipe for its stdin. `wrapperShell` runs the wrapper's own text. */
export function startWrapper(o: { wrapperShell: string; loginShell: string; dir: string }) {
  const f = gateFolder(o.dir)
  const [out, err, script] = [fs.openSync(f.out, 'a'), fs.openSync(f.err, 'a'), fs.openSync(f.script, 'r')]
  const w = wrapperArgv(o.loginShell, ['-l', '-c', LINE], f.exit)
  try {
    return spawn(o.wrapperShell, w.args, {
      cwd: o.dir, detached: true, stdio: ['pipe', out, err, script],
      // The PATH of the process that runs the probe (under vitest: the guarded one).
      env: { PATH: process.env.PATH, HOME: f.home, ZDOTDIR: f.home },
    })
  } finally {
    for (const fd of [out, err, script]) fs.closeSync(fd)
  }
}

const text = (file: string): string | null => { try { return fs.readFileSync(file, 'utf8').trim() } catch { return null } }
const seen = (dir: string, code: number | null, signal: string | null): GateRun => ({
  code, signal, status: text(path.join(dir, 'exit')),
  profile: text(path.join(dir, 'home', 'profile.txt')), line: text(path.join(dir, 'home', 'line.txt')), script: text(path.join(dir, 'home', 'script.txt')),
  stdout: text(path.join(dir, 'out')) ?? '',
})

/** One run to its end. `say`: what is written to the gate's pipe before it is closed (undefined: nothing). */
async function runOnce(o: { wrapperShell: string; loginShell: string; dir: string; say?: string; groups?: OwnGroups }): Promise<GateRun> {
  const child = startWrapper(o)
  o.groups?.started(child)
  const ended = new Promise<[number | null, string | null]>((resolve) => child.once('exit', (code, signal) => resolve([code, signal])))
  child.stdin!.on('error', () => {})
  if (o.say === undefined) child.stdin!.end()
  else child.stdin!.end(o.say)
  const [code, signal] = await ended
  return seen(o.dir, code, signal)
}

/** The gated wrapper started by a process of its own, which is then killed: whether the wrapper went within `waitMs`. `dir` is a folder of this probe's own. */
export async function probeKilledStarter(o: { wrapperShell: string; loginShell: string; dir: string; groups?: OwnGroups }, waitMs = 15_000): Promise<KilledStarter> {
  fs.mkdirSync(o.dir, { recursive: true })
  const holder = spawn(process.execPath, [HOLDER, o.wrapperShell, o.loginShell, o.dir], { stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    const pid = await new Promise<number>((resolve, reject) => {
      let buf = ''
      holder.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8')
        const m = /^HOLDER (\d+)$/m.exec(buf)
        if (m) resolve(Number(m[1]))
      })
      holder.once('exit', () => reject(new Error(`the holder process ended before it named its wrapper: ${buf}`)))
    })
    // The caller's cleanup ends it if it never goes (its command line names this folder).
    o.groups?.leader(pid)
    const gone = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
    holder.kill('SIGKILL')
    await gone
    // Its wrapper reads the end of the pipe once the process that held the other end is gone. It
    // still runs while a process has its pid whose command line names this run's exit file (one
    // that ended and is not reaped has none).
    const runs = () => commandLineOf(pid).includes(path.join(o.dir, 'exit'))
    const by = Date.now() + waitMs
    while (runs() && Date.now() < by) await new Promise((r) => setTimeout(r, 20))
    return { wrapperGone: !runs(), ran: text(path.join(o.dir, 'home', 'profile.txt')) !== null || text(path.join(o.dir, 'exit')) !== null }
  } finally {
    try { holder.kill('SIGKILL') } catch { /* gone */ }
  }
}

/** Every case under one pair of shells; `dir` is a folder of this probe's own (made here, one sub-folder per case). */
export async function probeGate(o: { wrapperShell: string; loginShell: string; dir: string; groups?: OwnGroups }): Promise<GateProbe> {
  const at = (name: string) => { const d = path.join(o.dir, name); fs.mkdirSync(d, { recursive: true }); return d }
  const shells = { wrapperShell: o.wrapperShell, loginShell: o.loginShell, groups: o.groups }
  return {
    wrapperShell: o.wrapperShell, loginShell: o.loginShell,
    told: await runOnce({ ...shells, dir: at('told'), say: 'go\n' }),
    closed: await runOnce({ ...shells, dir: at('closed') }),
  }
}

/** The pairs to probe on this machine: each sh here in front of itself, and /bin/sh in front of zsh where there is one. */
export function gateShells(): Array<[string, string]> {
  const has = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return true } catch { return false } }
  const pairs: Array<[string, string]> = []
  for (const sh of ['/bin/sh', '/bin/dash', '/bin/bash']) if (has(sh)) pairs.push([sh, sh])
  if (has('/bin/zsh')) pairs.push(['/bin/sh', '/bin/zsh'])
  return pairs
}

export interface MachineProbe { code: number | null; signal: string | null; lines: string[]; printed: string; left: string[] }

/**
 * The probe written for a machine no test runs on (detached-gate-mac-probe.sh), run here as it is
 * run there: by /bin/sh, with nothing of this process's environment but a PATH, and `tmp` (a
 * folder of the caller's own) as its temp dir. `left` is what it left in `tmp`.
 * On a Mac it was run by hand on 2026-12-18: all 40 checks passed on Darwin 25.6.0 arm64 with
 * bun 1.4.4 (docs/reference/session-daemon.md, the host_exec runs' gate).
 */
export function runMachineProbe(o: { tmp: string; home: string; path: string; bun?: string }): Promise<MachineProbe> {
  fs.mkdirSync(o.tmp, { recursive: true })
  return new Promise((resolve, reject) => {
    const p = spawn('/bin/sh', [MACHINE_PROBE], { cwd: o.tmp, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: o.path, HOME: o.home, TMPDIR: o.tmp, ...(o.bun ? { BUN: o.bun } : {}) } })
    let out = ''
    let printed = ''
    p.stdout!.on('data', (d: Buffer) => { out += d.toString('utf8') })
    p.stderr!.on('data', (d: Buffer) => { printed += d.toString('utf8') })
    p.once('error', reject)
    p.once('close', (code, signal) => resolve({ code, signal, lines: out.split('\n').filter(Boolean), printed, left: fs.readdirSync(o.tmp) }))
  })
}
