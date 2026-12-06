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
  /** Every TCP listener of this machine with its pid (only the account's own are visible on macOS). */
  listeners(): Array<{ pid: number; addr: string }>
}

type Run = (file: string, args: string[], o?: { maxBuffer?: number }) => string

const realRun: Run = (file, args, o) => {
  try { return execFileSync(file, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: o?.maxBuffer ?? 1 << 20, stdio: ['ignore', 'pipe', 'ignore'] }) } catch (err) { return String((err as { stdout?: string }).stdout ?? '') }
}

export function darwinProvider(run: Run = realRun): ProcProvider {
  return {
    name: 'darwin',
    list: () => parsePs(run('/bin/ps', ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'uid=', '-o', 'tty=', '-o', 'command='], { maxBuffer: 64 << 20 })),
    paths: (pids) => (pids.length ? parseLsofPaths(run('/usr/sbin/lsof', ['-a', '-p', pids.join(','), '-d', 'cwd,txt', '-Fpfn'], { maxBuffer: 64 << 20 })) : new Map()),
    listeners: () => parseLsofListen(run('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { maxBuffer: 64 << 20 })),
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
    listeners: () => {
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
        if (!/^\d+$/.test(e)) continue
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
  return p.list().find((r) => r.pid === pid)?.start ?? null
}

/** Is `p` the folder `root` or inside it. */
export const isUnder = (p: string | undefined, root: string): boolean => !!p && (p === root || p.startsWith(`${root.replace(/\/+$/, '')}/`))

/** Does the process's working directory or program lie under `root` (resolved). */
export function underRoot(pid: number, root: string, p: ProcProvider = platformProvider()): boolean {
  const e = p.paths([pid]).get(pid)
  return !!e && (isUnder(e.cwd, root) || isUnder(e.exe, root))
}

/** Every TCP listener of a process under `root` (cwd or program there): what the rehearsal's processes open. */
export function listenersUnderRoot(root: string, p: ProcProvider = platformProvider()): Array<{ pid: number; addr: string; cmd: string }> {
  const all = p.listeners()
  const pids = [...new Set(all.map((l) => l.pid))]
  const paths = p.paths(pids)
  const cmds = new Map(p.list().map((r) => [r.pid, r.cmd]))
  return all.filter((l) => { const e = paths.get(l.pid); return !!e && (isUnder(e.cwd, root) || isUnder(e.exe, root)) }).map((l) => ({ pid: l.pid, addr: l.addr, cmd: (cmds.get(l.pid) ?? '').slice(0, 160) }))
}
