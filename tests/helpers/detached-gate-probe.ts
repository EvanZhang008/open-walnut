/**
 * What a command started behind the detached wrapper's gate sees and does, under one shell
 * (src/providers/detached-run.ts GATE): the same command is run by the wrapper with no gate (its
 * stdin is /dev/null, as every detached run had it), then by the gated wrapper told to go, then by
 * the gated wrapper whose pipe is closed without the word, with another word, and whose starter
 * is killed (SIGKILL) while it waits.
 *
 * The command is a login shell that runs a line and then a script given on fd 3, as a plugin
 * script is run (host-exec-script.ts). The login profile, the line and the script each write what
 * their stdin is to a file of their own.
 *
 * Used by tests/providers/host-script-gate.test.ts (the shells of the machine the tests run on)
 * and by tests/e2e/browser/detached-gate-check.ts (a Mac's /bin/sh, which is bash 3.2).
 *
 * MACHINE SAFETY: every path is under the folder given; the commands are sh builtins; the only
 * signal is a SIGKILL of the holder process this module started, by its handle.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { wrapperArgv } from '../../src/providers/detached-run.js'

const HOLDER = fileURLToPath(new URL('./detached-gate-holder.ts', import.meta.url))
export const MARK = 'walnut-gate-probe-mark'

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
  /** No gate: the wrapper as every detached run had it, its stdin /dev/null. */
  plain: GateRun
  /** The gate, told to go. */
  told: GateRun
  /** The gate, its pipe closed without a word. */
  closed: GateRun
  /** The gate, told another word. */
  other: GateRun
  /** The gate, its starter killed while the wrapper waited: whether the wrapper went, and whether anything ran. */
  killed: { wrapperGone: boolean; ran: boolean }
}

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

/** The wrapper started on a folder: `gate` with a pipe for its stdin, else with none. `wrapperShell` runs the wrapper's own text. */
export function startWrapper(o: { wrapperShell: string; loginShell: string; dir: string; gate: boolean }) {
  const f = gateFolder(o.dir)
  const [out, err, script] = [fs.openSync(f.out, 'a'), fs.openSync(f.err, 'a'), fs.openSync(f.script, 'r')]
  const w = wrapperArgv(o.loginShell, ['-l', '-c', LINE], f.exit, { gate: o.gate })
  try {
    return spawn(o.wrapperShell, w.args, {
      cwd: o.dir, detached: true, stdio: [o.gate ? 'pipe' : 'ignore', out, err, script],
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
async function runOnce(o: { wrapperShell: string; loginShell: string; dir: string; gate: boolean; say?: string }): Promise<GateRun> {
  const child = startWrapper(o)
  const ended = new Promise<[number | null, string | null]>((resolve) => child.once('exit', (code, signal) => resolve([code, signal])))
  if (o.gate) {
    child.stdin!.on('error', () => {})
    if (o.say === undefined) child.stdin!.end()
    else child.stdin!.end(o.say)
  }
  const [code, signal] = await ended
  return seen(o.dir, code, signal)
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' } }

/** The gated wrapper started by a process of its own, which is then killed: whether the wrapper went within `waitMs`. */
async function killedStarter(o: { wrapperShell: string; loginShell: string; dir: string }, waitMs: number): Promise<GateProbe['killed']> {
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
    const gone = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
    holder.kill('SIGKILL')
    await gone
    // Its wrapper reads the end of the pipe once the process that held the other end is gone.
    const by = Date.now() + waitMs
    while (alive(pid) && Date.now() < by) await new Promise((r) => setTimeout(r, 20))
    return { wrapperGone: !alive(pid), ran: text(path.join(o.dir, 'home', 'profile.txt')) !== null || text(path.join(o.dir, 'exit')) !== null }
  } finally {
    try { holder.kill('SIGKILL') } catch { /* gone */ }
  }
}

/** Every case under one pair of shells; `dir` is a folder of this probe's own (made here, one sub-folder per case). */
export async function probeGate(o: { wrapperShell: string; loginShell: string; dir: string; waitMs?: number }): Promise<GateProbe> {
  const at = (name: string) => { const d = path.join(o.dir, name); fs.mkdirSync(d, { recursive: true }); return d }
  const shells = { wrapperShell: o.wrapperShell, loginShell: o.loginShell }
  return {
    ...shells,
    plain: await runOnce({ ...shells, dir: at('plain'), gate: false }),
    told: await runOnce({ ...shells, dir: at('told'), gate: true, say: 'go\n' }),
    closed: await runOnce({ ...shells, dir: at('closed'), gate: true }),
    other: await runOnce({ ...shells, dir: at('other'), gate: true, say: 'stop\n' }),
    killed: await killedStarter({ ...shells, dir: at('killed') }, o.waitMs ?? 15_000),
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
