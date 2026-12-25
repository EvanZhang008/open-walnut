/**
 * The processes of this account on this machine whose current folder is a given folder or under it (by folder: `/a/b`
 * holds `/a/b/c`, never `/a/b-c`). A leader switch's stop reads it once its sessions in the data home were stopped
 * (core/leader/switch/home-sessions.ts): a session's process still there fails the stop, anything else is named. It
 * only reads (no process is signalled): Linux by /proc/<pid>/cwd and cmdline, macOS by `ps` for the processes and their command
 * lines and `lsof -a -d cwd -u <uid> -Fpcn` for their folders.
 *
 * It fails closed: a scan that could not read the processes throws (the stop must not pass on a list it never saw),
 * and so does a platform with no way to read them. A process whose folder it was refused is given back as `unread`.
 *
 * Leaf module: node built-ins and other leaf modules only.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from './spawn-off-thread.js'
import { lsofNamed, lsofProgram } from '../utils/lsof-program.js'
import { psProgram } from '../utils/ps-program.js'

export interface FolderProcess {
  pid: number
  name: string
  cwd: string
  /** Its command line, words joined by spaces ('' when it could not be read: a process that just ended). */
  args: string
  /** The system did not say its folder (`cwd` is ''): it may be in the folder or not. macOS only. */
  unread?: true
}

function inside(cwd: string, roots: readonly string[]): boolean {
  return roots.some((r) => {
    const rel = path.relative(r, cwd)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  })
}

/** Processes of this account whose cwd is one of `roots` or under it, this process excepted. Throws when it cannot read them. */
export async function processesInFolders(roots: readonly string[], o: { platform?: NodeJS.Platform; uid?: number } = {}): Promise<FolderProcess[]> {
  const platform = o.platform ?? process.platform
  const uid = o.uid ?? process.getuid?.() ?? -1
  const resolved = roots.map((r) => path.resolve(r))
  // A leader-switch rehearsal's machine B, on its Linux stand-in too, reads them as a Mac does (only a rehearsal names an lsof).
  const asMac = platform === 'darwin' || (o.platform === undefined && lsofNamed() !== null)
  if (asMac) return mac(resolved, uid)
  if (platform === 'linux') return linux(resolved, uid)
  throw new Error(`the processes of this machine cannot be read on ${platform}`)
}

async function linux(roots: readonly string[], uid: number): Promise<FolderProcess[]> {
  const out: FolderProcess[] = []
  const names = await fs.readdir('/proc')
  await Promise.all(names.filter((n) => /^\d+$/.test(n)).map(async (n) => {
    const pid = Number(n)
    if (pid === process.pid) return
    try {
      const st = await fs.stat(`/proc/${n}`)
      if (uid >= 0 && st.uid !== uid) return
      const cwd = await fs.readlink(`/proc/${n}/cwd`)
      if (!inside(cwd, roots)) return
      const name = (await fs.readFile(`/proc/${n}/comm`, 'utf8').catch(() => '')).trim()
      const args = (await fs.readFile(`/proc/${n}/cmdline`, 'utf8').catch(() => '')).split('\0').filter(Boolean).join(' ')
      out.push({ pid, name, cwd, args })
    } catch { /* gone, or not ours to read */ }
  }))
  return out.sort((a, b) => a.pid - b.pid)
}

function run(cmd: string, args: string[]): Promise<{ code: number | null; stdout: string; error?: Error }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ code, stdout: String(stdout ?? ''), ...(err ? { error: err } : {}) })
    })
  })
}

/** The words lsof puts after a path it could not look at: `/x/y (stat: Operation not permitted)`. */
const LSOF_NOTE = / \((?:stat|lstat|readlink): [^()]*\)$/

/** A path as lsof prints it: a byte it holds unprintable (by its locale: any letter past ASCII, a newline, a backslash) is escaped. */
function lsofPath(v: string): string {
  const s = v.replace(LSOF_NOTE, '')
  if (!s.includes('\\')) return s
  const one: Record<string, number> = { b: 8, t: 9, n: 10, f: 12, r: 13 }
  const parts = s.split(/(\\x[0-9a-fA-F]{2}|\\[btnfr])/).map((p, i) => (i % 2 ? Buffer.from([p[1] === 'x' ? parseInt(p.slice(2), 16) : one[p[1]!]!]) : Buffer.from(p)))
  return Buffer.concat(parts).toString('utf8')
}

/** Every process of `uid` that ps lists, with its command line; one that ended and waits for its parent (Z) is left out. */
async function psOf(uid: number): Promise<Map<number, string>> {
  const ps = await run(psProgram(), ['-ax', '-ww', '-o', 'pid=', '-o', 'uid=', '-o', 'stat=', '-o', 'args='])
  const got = new Map<number, string>()
  for (const line of ps.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(-?\d+)\s+(\S+)\s*(.*)$/.exec(line)
    if (m && Number(m[2]) === uid && !m[3]!.startsWith('Z')) got.set(Number(m[1]), m[4]!)
  }
  if (ps.code !== 0 || !got.has(process.pid)) throw new Error(`ps could not list the processes: ${ps.code === null && ps.error ? ps.error.message : `exit ${ps.code}, ${got.size} of this account`}`)
  return got
}

/**
 * lsof's exit code does not say whether its list is whole, and neither does the list: for a process whose folder it was refused it
 * prints an error where the path goes, or leaves the process out, and may exit 0 or 1 either way. So ps says which processes there
 * are, before lsof looks; one that still runs and got no folder from lsof is given back `unread`, never left out.
 */
async function mac(roots: readonly string[], uid: number): Promise<FolderProcess[]> {
  const before = await psOf(uid)
  const ls = await run(lsofProgram(process.env, 'darwin'), ['-a', '-d', 'cwd', '-u', String(uid), '-Fpcn'])
  const read = new Map<number, { name: string; cwd: string }>()
  let cur: { pid: number; name: string } | null = null
  for (const line of ls.stdout.split('\n')) {
    const tag = line[0]
    const v = line.slice(1)
    if (tag === 'p') cur = { pid: Number(v), name: '' }
    else if (tag === 'c' && cur) cur.name = v
    else if (tag === 'n' && cur && path.isAbsolute(v)) read.set(cur.pid, { name: cur.name, cwd: lsofPath(v) })
  }
  // lsof can always read this process itself: with its folder missing, or cut off, it gave no list at all.
  if (!read.has(process.pid) || (ls.code !== 0 && ls.code !== 1)) throw new Error(`lsof could not list the processes' folders: ${ls.error && ls.code === null ? ls.error.message : `exit ${ls.code}, ${read.has(process.pid) ? 'cut off' : 'this process is not in its list'}`}`)
  read.delete(process.pid)
  const out: FolderProcess[] = [...read].filter(([, p]) => inside(p.cwd, roots)).map(([pid, p]) => ({ pid, ...p, args: before.get(pid) ?? '' }))
  // One that started after ps looked: its command line now (one that ended in between has none).
  if (out.some((p) => !before.has(p.pid))) {
    const now = await psOf(uid)
    for (const p of out) p.args = now.get(p.pid) ?? p.args
  }
  for (const [pid, args] of before) if (pid !== process.pid && !read.has(pid) && alive(pid)) out.push({ pid, name: path.basename(args.split(' ')[0] ?? ''), cwd: '', args, unread: true })
  return out.sort((a, b) => a.pid - b.pid)
}

/** Whether the pid still runs (signal 0 sends nothing). */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}
