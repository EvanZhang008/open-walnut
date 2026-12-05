/**
 * Reads of a file another part of this process may hold fcntl locks on (a SQLite database or its
 * -shm), through one handle kept open for as long as the path names that same file.
 *
 * Why never a fresh open and close: POSIX drops every fcntl lock a process holds on a file when the
 * process closes ANY descriptor of it, whichever thread opened it, SQLite's own included. With its
 * lock gone, the next process to open the database thinks it is alone, truncates the -shm, and this
 * one dies of SIGBUS on its next read of the mapping (2026-12-05: the Mac's server, three times in
 * 13 hours, from a header read of each -shm every 10 s).
 *
 * A handle is closed only once its path names another file or none (deleted, or deleted and made
 * again): the inode it is open on is then no one's path, so no SQLite connection that opens the path
 * later uses it. Calls for one path run one at a time, so a handle is never opened twice and lost.
 * That holds while nobody moves a directory above a database whose process still runs (the leader
 * switch moves a home only after its server stopped): moved, the inode lives on under another path.
 * A stat that fails for another reason than "no such file" keeps the handle.
 */
import fs from 'node:fs'

interface Held { fh: fs.promises.FileHandle; dev: number; ino: number }
const held = new Map<string, Held>()
const queues = new Map<string, Promise<unknown>>()

function serial<T>(file: string, run: () => Promise<T>): Promise<T> {
  const prev = queues.get(file) ?? Promise.resolve()
  const next = prev.then(run, run)
  const tail = next.catch(() => {})
  queues.set(file, tail)
  void tail.then(() => { if (queues.get(file) === tail) queues.delete(file) })
  return next
}

async function closeHeld(file: string): Promise<void> {
  const h = held.get(file)
  if (!h) return
  held.delete(file)
  await h.fh.close().catch(() => {})
}

/** Whether a stat's error says the path names no file. */
function gone(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** The handle `file` names now, opened once; null when there is no such file. */
async function handleFor(file: string): Promise<Held | null> {
  let st: fs.Stats
  try { st = await fs.promises.stat(file) } catch (err) {
    if (!gone(err)) throw err
    await closeHeld(file)
    return null
  }
  const cur = held.get(file)
  if (cur && cur.dev === st.dev && cur.ino === st.ino) return cur
  // Another file at this path now (or none read yet): the old inode is no one's path.
  await closeHeld(file)
  const fh = await fs.promises.open(file, 'r')
  const fst = await fh.stat()
  const h = { fh, dev: fst.dev, ino: fst.ino }
  held.set(file, h)
  return h
}

/** Up to `length` bytes of `file` from `position`, through its kept handle; null when the file is not there. */
export function readHeld(file: string, length: number, position = 0): Promise<Buffer | null> {
  return serial(file, async () => {
    const h = await handleFor(file)
    if (!h) return null
    const buf = Buffer.alloc(length)
    const { bytesRead } = await h.fh.read(buf, 0, length, position)
    return buf.subarray(0, bytesRead)
  })
}

/** Closes the handles whose path names no file now, or another one than they hold. */
export function releaseStaleHeld(): Promise<void> {
  return Promise.all([...held.keys()].map((file) => serial(file, async () => {
    const h = held.get(file)
    if (!h) return
    try {
      const st = await fs.promises.stat(file)
      if (st.dev === h.dev && st.ino === h.ino) return
    } catch (err) {
      if (!gone(err)) return
    }
    await closeHeld(file)
  }))).then(() => {})
}

/** The paths a handle is kept open for (tests). */
export function heldPaths(): string[] { return [...held.keys()] }
