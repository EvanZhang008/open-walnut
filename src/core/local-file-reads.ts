/**
 * This machine's own files read straight from its disk (async fs only), with `~` as this user's
 * home: the reads a host replica makes of its own engine config (claude-launch-mode.ts). There
 * the link refuses '__local__' (other_hosts_need_mac), and the follower link answers the engine's
 * own config dir as not found, since it is no session's cwd (follower-reads-core.ts): a read
 * through it would say "no setting" where the user named one (2026-12-16 review). The replica runs
 * on that host as its user, so its own disk is the host's.
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

function expand(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p
}

const missing = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** The part of DaemonFileReader the launch mode reads with, answered the same way. */
export const localFileReads = {
  /** Its size and mtime, null when nothing is there; any other failure throws. */
  async stat(p: string): Promise<{ size: number; mtimeMs: number } | null> {
    try {
      const st = await fsp.stat(expand(p))
      return { size: st.size, mtimeMs: st.mtimeMs }
    } catch (err) {
      if (missing(err)) return null
      throw err
    }
  },
  /** Its bytes, null when nothing is there; a file over `maxBytes` (or a folder) throws. */
  async readFileBytes(p: string, maxBytes: number): Promise<Buffer | null> {
    const st = await localFileReads.stat(p)
    if (!st) return null
    if (st.size > maxBytes) throw new Error(`file is ${st.size} bytes, larger than the ${maxBytes}-byte limit for this read (EFBIG)`)
    try {
      return await fsp.readFile(expand(p))
    } catch (err) {
      if (missing(err)) return null
      throw err
    }
  },
}
