/**
 * Operations of machine-ops.ts for the org-node rehearsals (org-follow-rehearsal.ts, org-follow-faults.ts), run on
 * the machine they name: a file's sha256, the mock CLI's own logs there (its runs, its emulated cron fires), the pid
 * that listens on a port, and a process of the rehearsal paused and resumed (SIGSTOP and SIGCONT, never another
 * signal), at once or the moment a new session of a task appears in that machine's sessions store.
 *
 * A signal goes only to a process whose HOME is under the machine's own folder (every process the world starts
 * there has it: a daemon, a server, a mock CLI), never to pid 1 or below or to this process.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

/** The inodes of the TCP sockets that listen on this machine, with their address (Linux /proc; elsewhere none). */
export function tcpListeners(): Map<string, string> {
  const byInode = new Map<string, string>()
  for (const [file, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]] as const) {
    let lines: string[] = []
    try { lines = fs.readFileSync(file, 'utf8').split('\n').slice(1) } catch { continue }
    for (const l of lines) {
      const f = l.trim().split(/\s+/)
      if (f.length < 10 || f[3] !== '0A') continue
      const [ip, port] = f[1]!.split(':') as [string, string]
      const host = v6
        ? (/^0{32}$/.test(ip) ? '[::]' : ip === '00000000000000000000000001000000' ? '[::1]' : /^0{16}FFFF0000/.test(ip) ? `[::ffff:${[6, 4, 2, 0].map((i) => parseInt(ip.slice(24 + i, 26 + i), 16)).join('.')}]` : `[${ip}]`)
        : [6, 4, 2, 0].map((i) => parseInt(ip.slice(i, i + 2), 16)).join('.')
      byInode.set(f[9]!, `${host}:${parseInt(port, 16)}`)
    }
  }
  return byInode
}

const link = (pid: number, n: string) => { try { return fs.readlinkSync(`/proc/${pid}/${n}`) } catch { return null } }

/** The HOME a process runs with (Linux), or null. */
function homeOf(pid: number): string | null {
  try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((l) => l.startsWith('HOME='))?.slice(5) ?? null } catch { return null }
}

/** The lines of a JSON-lines file, parsed (a line that does not parse is left out). */
function jsonLines(file: string): Array<Record<string, any>> {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l) as Record<string, any>] : [] } catch { return [] } })
}

/** A log's last words for a message: its crash lines (a panic, a signal) when it has them, else its last line. */
function logEnd(file: string): string {
  let lines: string[] = []
  try { lines = fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).slice(-200) } catch { return '(no log)' }
  const crash = lines.filter((l) => /panic|Bus error|Segmentation fault|SIGBUS|SIGSEGV|Bun has crashed/.test(l))
  return (crash.length ? crash.slice(-3) : lines.slice(-1)).join(' | ').slice(0, 400) || '(empty)'
}

/** A sessions store opened read only (the repo's sqlite wrapper, src/lib/sqlite.ts). */
async function openReadOnly(file: string) {
  const { default: Database } = await import('../../src/lib/sqlite.js')
  return new Database(file, { readonly: true, fileMustExist: true })
}

/** The ids of every session of a task in a sessions store. */
function sessionIdsOf(db: Awaited<ReturnType<typeof openReadOnly>>, taskId: string): string[] {
  return (db.prepare('SELECT claude_session_id AS sid FROM sessions WHERE task_id = ?').all(taskId) as Array<{ sid: string }>).map((r) => r.sid)
}

/** SIGSTOP or SIGCONT to one process of the machine under `under` (its HOME there); whether it was sent. */
function pauseSignal(pid: number, sig: 'SIGSTOP' | 'SIGCONT' | 'SIGTERM', under: string): boolean {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) throw new Error(`refused to signal pid ${pid}`)
  const home = homeOf(pid)
  if (!home || (home !== under && !home.startsWith(`${under}${path.sep}`))) throw new Error(`refused to signal pid ${pid}: its HOME ${home ?? 'unknown'} is not under ${under}`)
  try { process.kill(pid, sig); return true } catch { return false }
}

export const FAULT_OPS = {
  /** A file's sha256 (hex), or null when there is none. */
  sha256: (p: string): string | null => { try { return createHash('sha256').update(fs.readFileSync(p)).digest('hex') } catch { return null } },
  /** The mock CLI's emulated cron fires under the account home `home` (replica-mock-cli.cjs): {at, slot, id, sid, pid, cwd}. */
  cronFires: (home: string) => jsonLines(path.join(home, 'mock-cron-fires.log')),
  /** The mock CLI's runs under the account home `home`, one line at each start and exit: {at, pid, sid, what, cwd?}. */
  mockRuns: (home: string) => jsonLines(path.join(home, 'mock-cli-runs.log')),
  /** The pid listening on TCP `port` on this machine (Linux /proc), or null. */
  listenerPid: (port: number): number | null => {
    const inodes = new Set([...tcpListeners()].filter(([, addr]) => addr.endsWith(`:${port}`)).map(([inode]) => inode))
    if (inodes.size === 0) return null
    for (const e of fs.readdirSync('/proc')) {
      const pid = Number(e)
      if (!Number.isInteger(pid)) continue
      let fds: string[] = []
      try { fds = fs.readdirSync(`/proc/${pid}/fd`) } catch { continue }
      if (fds.some((fd) => { const m = /^socket:\[(\d+)\]$/.exec(link(pid, `fd/${fd}`) ?? ''); return !!m && inodes.has(m[1]!) })) return pid
    }
    return null
  },
  /** The ids of every session of task `taskId` in the sessions store `db` (read only). */
  taskSessionIds: async (db: string, taskId: string): Promise<string[]> => {
    const d = await openReadOnly(db)
    try { return sessionIdsOf(d, taskId) } finally { d.close() }
  },
  /** SIGSTOP (`pause`) or SIGCONT (`resume`) one process whose HOME is under `under`. */
  pausePid: (pid: number, under: string): boolean => pauseSignal(pid, 'SIGSTOP', under),
  resumePid: (pid: number, under: string): boolean => pauseSignal(pid, 'SIGCONT', under),
  /** A mock CLI under `under` ends as an idle timeout or a restart ends it (SIGTERM; its HOME must be under `under`). */
  endPid: (pid: number, under: string): boolean => pauseSignal(pid, 'SIGTERM', under),
  /**
   * Pause `pid` (SIGSTOP) the moment a session of task `taskId` other than `known` appears in the sessions store
   * `db` (a start writes its row before it asks its daemon to spawn the CLI: task-start.ts), read every 5 ms on this
   * machine. Its id and when, or `timedOut`; the watch ends without a pause once the file `cancel` exists.
   * With `server` (the server that writes that store), it also ends once nothing has listened on its port for 3 s:
   * no new session can come then, and the why names the end of its log (2026-12-05: a server that died of SIGBUS
   * in SQLite read as a 900 s wait for a row, and the next scenarios as ECONNREFUSED).
   */
  pauseAtNewSession: async (o: { db: string; taskId: string; known: string[]; pid: number; under: string; timeoutMs: number; cancel: string; server?: { port: number; log: string } }): Promise<{ sid?: string; at?: string; timedOut?: true; why?: string }> => {
    const deadline = Date.now() + o.timeoutMs
    const known = new Set(o.known)
    let lookAt = 0
    let goneSince: number | null = null
    while (Date.now() < deadline) {
      if (fs.existsSync(o.cancel)) return { timedOut: true, why: 'the watch was ended before a new session appeared' }
      if (o.server && Date.now() >= lookAt) {
        lookAt = Date.now() + 500
        const listens = [...tcpListeners().values()].some((addr) => addr.endsWith(`:${o.server!.port}`))
        goneSince = listens ? null : goneSince ?? Date.now()
        if (goneSince !== null && Date.now() - goneSince >= 3_000) return { timedOut: true, why: `no new session of ${o.taskId} in ${o.db}: the server that writes it is gone (nothing listens on port ${o.server.port}); its log ${o.server.log} ends: ${logEnd(o.server.log)}` }
      }
      let db: Awaited<ReturnType<typeof openReadOnly>> | null = null
      let fresh: string | undefined
      try {
        db = await openReadOnly(o.db)
        fresh = sessionIdsOf(db, o.taskId).find((sid) => sid && !known.has(sid))
      } catch { /* not there yet (before the promotion), or mid-write */ } finally { db?.close() }
      if (fresh) {
        pauseSignal(o.pid, 'SIGSTOP', o.under)
        return { sid: fresh, at: new Date().toISOString() }
      }
      await new Promise((r) => setTimeout(r, 5))
    }
    return { timedOut: true, why: `no new session of ${o.taskId} in ${o.db} within ${o.timeoutMs} ms` }
  },
} as const
