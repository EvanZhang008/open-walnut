/**
 * What rehearsal (b)'s driver and its cleanup read about processes on the machine they run on, one interface with two
 * providers: macOS (`ps` and `lsof`, no /proc) and Linux (/proc, which is also how the logic is tested on clouddev).
 * The parsers are pure and fed saved output in tests/scripts/mac-proc.test.ts; what only a real Mac shows is listed in
 * design/mac-step-commands.md (the lstart format of this macOS, lsof's -F output, a sandboxed `ps`).
 *
 * A process is named by its pid and its start key: a number that stays the same for one process and differs for the
 * pid's next user (Linux: the start tick since boot, macOS: the start second read from `ps -o lstart=`).
 */
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { psProgram } from '../../src/utils/ps-program.js'

export interface ProcRow {
  pid: number
  ppid: number
  /** Start key: equal while it is the same process; larger for a later start (Linux ticks and macOS epoch seconds are never compared with each other). */
  start: number
  uid: number
  /** Controlling terminal, '' when none. */
  tty: string
  cmd: string
}

/** macOS `ps -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command=` (one -o per column; LC_ALL=C: `Thu Dec  4 13:33:50 2026`, tty `??` for none;
 * uid -2 is macOS's nobody, as the first real gate showed for distnoted and IPConfigurationHelper). */
export function parsePs(raw: string): ProcRow[] {
  const out: ProcRow[] = []
  for (const l of raw.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(-?\d+)\s+(\S+)\s+(.*)$/.exec(l)
    if (!m) continue
    const t = Date.parse(m[3]!.replace(/\s+/g, ' '))
    if (!Number.isFinite(t)) continue
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), start: Math.floor(t / 1000), uid: Number(m[4]), tty: m[5] === '??' || m[5] === '?' || m[5] === '-' ? '' : m[5]!, cmd: m[6]!.trimEnd() })
  }
  return out
}

/** `lsof -a -d cwd,txt -Fpfn` (`p<pid>`, `f<fd>`, `n<name>`): the first txt entry is the program. */
export function parseLsofPaths(raw: string): Map<number, { cwd?: string; exe?: string }> {
  const out = new Map<number, { cwd?: string; exe?: string }>()
  let pid = 0
  let fd = ''
  for (const l of raw.split('\n')) {
    if (l.startsWith('p')) { pid = Number(l.slice(1)); fd = ''; if (!out.has(pid)) out.set(pid, {}) }
    else if (l.startsWith('f')) fd = l.slice(1)
    else if (l.startsWith('n') && pid) {
      const e = out.get(pid)!
      if (fd === 'cwd') e.cwd = l.slice(1)
      else if (fd === 'txt' && e.exe === undefined) e.exe = l.slice(1)
    }
  }
  return out
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpn`: one `n<addr:port>` per listener under its `p<pid>`. */
export function parseLsofListen(raw: string): Array<{ pid: number; addr: string }> {
  const out: Array<{ pid: number; addr: string }> = []
  let pid = 0
  for (const l of raw.split('\n')) {
    if (l.startsWith('p')) pid = Number(l.slice(1))
    else if (l.startsWith('n') && pid && /:\d+$/.test(l)) out.push({ pid, addr: l.slice(1) })
  }
  return out
}

export interface ProcProvider {
  readonly name: 'darwin' | 'linux'
  list(): ProcRow[]
  /** Working directory and program of each pid (resolved paths); a pid it cannot read is left out. */
  paths(pids: number[]): Map<number, { cwd?: string; exe?: string }>
  /**
   * Every TCP listener with its pid (only the account's own are visible on macOS); with `pids`, only theirs (lsof then reads those
   * processes alone: under the Mac's sandbox, an lsof over every process is refused the metadata of other processes' open files).
   */
  listeners(pids?: number[]): Array<{ pid: number; addr: string }>
  /** One process's start key, read for that pid alone (`ps -o lstart= -p <pid>`); null when it is gone. */
  start?(pid: number): number | null
}

/** The start second of an lstart text (`Thu Dec  4 13:33:50 2026`, LC_ALL=C), in this process's time zone; null when it is not one. */
const lstartSecond = (t: string): number | null => { const ms = Date.parse(t.trim().replace(/\s+/g, ' ')); return Number.isFinite(ms) && t.trim() ? Math.floor(ms / 1000) : null }

/**
 * lsof by its path: macOS keeps it in /usr/sbin; a Linux standing in for the Mac (the fake Mac: Debian and Ubuntu put it in /usr/bin)
 * has it in one of the system folders, else it is looked up on PATH.
 */
export const lsofProgram = (exists: (p: string) => boolean = fs.existsSync): string =>
  process.platform === 'darwin' ? '/usr/sbin/lsof' : (['/usr/sbin/lsof', '/usr/bin/lsof', '/bin/lsof'].find((p) => exists(p)) ?? 'lsof')

/** `okCodes`: the exit codes that still carry an answer (lsof exits 1 when a pid of -p is gone or nothing matched). */
type Run = (file: string, args: string[], o?: { maxBuffer?: number; okCodes?: number[] }) => string

/**
 * A program that did not run, or exited with a code that carries no answer, is an error, never an empty answer: under the Mac's
 * sandbox the setuid /bin/ps is refused (EPERM), and an empty process list made every start key null (run 312589).
 */
const realRun: Run = (file, args, o) => {
  try { return execFileSync(file, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: o?.maxBuffer ?? 1 << 20, stdio: ['ignore', 'pipe', 'ignore'] }) } catch (err) {
    const e = err as { stdout?: string; status?: number | null; code?: string; signal?: string | null; message?: string }
    if (typeof e.status === 'number' && (o?.okCodes ?? [0]).includes(e.status)) return String(e.stdout ?? '')
    throw new Error(`${file} ${args.slice(0, 3).join(' ')} did not answer: ${e.code ?? (e.signal ? `signal ${e.signal}` : `exit ${e.status}`)}`)
  }
}

/** Where the rehearsal's own checks record the pid of each lsof they run (agentEnvFor: `<root>/run/check-pids`; unset: none). */
export const CHECK_PIDS_ENV = 'WALNUT_REHEARSAL_CHECK_PIDS'
/**
 * The file and argv that run `lsof args`: as they are, or, with $WALNUT_REHEARSAL_CHECK_PIDS set (the agent of a Mac rehearsal),
 * through /bin/sh, which appends its own pid there and execs lsof (the same pid). Under the Mac's sandbox an lsof over other
 * processes (the production snapshot's cwd and program of each Walnut-shaped process) is denied the metadata of their open files
 * (Mac run c7a0ba: 83 denials of three lsof runs): sandbox-denials.sh counts those of a listed check pid as the check's own.
 */
export function lsofCall(program: string, args: string[], env: NodeJS.ProcessEnv = process.env): { file: string; args: string[] } {
  const rec = env[CHECK_PIDS_ENV]
  if (!rec || !rec.startsWith('/')) return { file: program, args }
  return { file: '/bin/sh', args: ['-c', LSOF_RECORDER, rec, program, ...args] }
}
/** lsofCall's /bin/sh script: its own pid and start second appended to the check record, then lsof in its place (review r3 #5). */
export const LSOF_RECORDER = 'printf \'%s %s\\n\' "$$" "$(date +%s)" >> "$0" 2>/dev/null; exec "$@"'

/** The process list's program: psProgram (the rehearsal root's ps on a Mac, the ps broker's client: WALNUT_PS_PROGRAM; else /bin/ps). */
export function darwinProvider(run: Run = realRun): ProcProvider {
  const lsof = (args: string[]) => { const c = lsofCall(lsofProgram(), args); return run(c.file, c.args, { maxBuffer: 64 << 20, okCodes: [0, 1] }) }
  return {
    name: 'darwin',
    list: () => parsePs(run(psProgram(), ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'uid=', '-o', 'tty=', '-o', 'command='], { maxBuffer: 64 << 20 })),
    paths: (pids) => (pids.length ? parseLsofPaths(lsof(['-a', '-p', pids.join(','), '-d', 'cwd,txt', '-Fpfn'])) : new Map()),
    listeners: (pids) => (pids && !pids.length ? [] : parseLsofListen(lsof([...(pids ? ['-a', '-p', pids.join(',')] : []), '-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']))),
    // ps exits 1 when the pid is gone (an answer: null); a ps that did not run is an error, as list()'s.
    start: (pid) => lstartSecond(run(psProgram(), ['-o', 'lstart=', '-p', String(pid)], { okCodes: [0, 1] })),
  }
}

const linkOf = (pid: number, n: string): string | undefined => { try { return fs.readlinkSync(`/proc/${pid}/${n}`).replace(/ \(deleted\)$/, '') } catch { return undefined } }

export function linuxProvider(): ProcProvider {
  return {
    name: 'linux',
    list: () => {
      const out: ProcRow[] = []
      for (const e of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(e)) continue
        try {
          const s = fs.readFileSync(`/proc/${e}/stat`, 'utf8')
          const f = s.slice(s.lastIndexOf(')') + 2).split(' ')
          out.push({
            pid: Number(e), ppid: Number(f[1]), start: Number(f[19]), uid: fs.statSync(`/proc/${e}`).uid, tty: f[4] === '0' ? '' : `tty${f[4]}`,
            cmd: fs.readFileSync(`/proc/${e}/cmdline`, 'utf8').split('\0').join(' ').trim() || `[${s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'))}]`,
          })
        } catch { /* gone, or not readable */ }
      }
      return out
    },
    paths: (pids) => new Map(pids.flatMap((pid): Array<[number, { cwd?: string; exe?: string }]> => { const cwd = linkOf(pid, 'cwd'); const exe = linkOf(pid, 'exe'); return cwd || exe ? [[pid, { cwd, exe }]] : [] })),
    listeners: (pids) => {
      const only = pids ? new Set(pids) : null
      const out: Array<{ pid: number; addr: string }> = []
      const byInode = new Map<string, string>()
      for (const [file, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]] as const) {
        let lines: string[] = []
        try { lines = fs.readFileSync(file, 'utf8').split('\n').slice(1) } catch { continue }
        for (const l of lines) {
          const f = l.trim().split(/\s+/)
          if (f.length < 10 || f[3] !== '0A') continue
          const [ip, port] = f[1]!.split(':') as [string, string]
          const host = v6
            ? (/^0{32}$/.test(ip) ? '[::]' : ip === '00000000000000000000000001000000' ? '[::1]' : `[${ip}]`)
            : [6, 4, 2, 0].map((i) => parseInt(ip.slice(i, i + 2), 16)).join('.')
          byInode.set(f[9]!, `${host}:${parseInt(port, 16)}`)
        }
      }
      for (const e of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(e) || (only && !only.has(Number(e)))) continue
        let fds: string[] = []
        try { fds = fs.readdirSync(`/proc/${e}/fd`) } catch { continue }
        for (const fd of fds) {
          const m = /^socket:\[(\d+)\]$/.exec(linkOf(Number(e), `fd/${fd}`) ?? '')
          const addr = m ? byInode.get(m[1]!) : undefined
          if (addr) out.push({ pid: Number(e), addr })
        }
      }
      return out
    },
  }
}

/**
 * Does this process read processes the macOS way (ps and lsof): on a Mac, and in the fake Mac's agent (`WALNUT_REHEARSAL_PROC=darwin`,
 * fake-mac-sandbox.ts), which runs the Mac's code path on Linux (procps ps and lsof take the same flags) under the sandbox stand-in.
 */
export const usesDarwinProvider = (): boolean => process.platform === 'darwin' || process.env.WALNUT_REHEARSAL_PROC === 'darwin'
export const platformProvider = (): ProcProvider => (usesDarwinProvider() ? darwinProvider() : linuxProvider())

/** One process's start key on this machine, or null (gone, unreadable). */
export function startKeyOf(pid: number, p: ProcProvider = platformProvider()): number | null {
  if (p.name === 'linux') {
    try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); const t = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[19]); return Number.isFinite(t) ? t : null } catch { return null }
  }
  if (p.start) return p.start(pid)
  return p.list().find((r) => r.pid === pid)?.start ?? null
}

/** Is `p` the folder `root` or inside it. */
export const isUnder = (p: string | undefined, root: string): boolean => !!p && (p === root || p.startsWith(`${root.replace(/\/+$/, '')}/`))

/** Does the process's working directory or program lie under `root` (resolved). */
export function underRoot(pid: number, root: string, p: ProcProvider = platformProvider()): boolean {
  const e = p.paths([pid]).get(pid)
  return !!e && (isUnder(e.cwd, root) || isUnder(e.exe, root))
}

/**
 * The processes `listenersUnderRoot` asks lsof about: `self` (the agent) and every process below it, every pid the run recorded at its
 * start (`recorded`: $WALNUT_REHEARSAL_PIDS, still running) and every process below those, and any process whose command line names
 * the root (`roots`: as given and resolved). What it leaves out: a process the run never recorded, that has left every recorded tree
 * (its parent ended) and whose command line does not name the root; its cwd alone under the root no longer makes it seen.
 */
export function runCandidates(rows: ProcRow[], self: number, roots: string[], recorded: number[] = []): number[] {
  const live = new Set(rows.map((r) => r.pid))
  const want = new Set<number>([self, ...recorded.filter((p) => live.has(p))])
  const named = (cmd: string) => roots.some((r) => r && cmd.includes(r))
  for (const r of rows) if (named(r.cmd)) want.add(r.pid)
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (!want.has(r.pid) && want.has(r.ppid)) { want.add(r.pid); grew = true } }
  return [...want].sort((a, b) => a - b)
}

/** Every TCP listener of a process under `root` (cwd or program there): what the rehearsal's processes open. lsof reads only the run's candidates (runCandidates). */
export function listenersUnderRoot(root: string, p: ProcProvider = platformProvider(), o: { self?: number; given?: string; recorded?: number[] } = {}): Array<{ pid: number; addr: string; cmd: string }> {
  const rows = p.list()
  const all = p.listeners(runCandidates(rows, o.self ?? process.pid, [root, o.given ?? ''], o.recorded))
  const pids = [...new Set(all.map((l) => l.pid))]
  const paths = p.paths(pids)
  const cmds = new Map(rows.map((r) => [r.pid, r.cmd]))
  return all.filter((l) => { const e = paths.get(l.pid); return !!e && (isUnder(e.cwd, root) || isUnder(e.exe, root)) }).map((l) => ({ pid: l.pid, addr: l.addr, cmd: (cmds.get(l.pid) ?? '').slice(0, 160) }))
}
