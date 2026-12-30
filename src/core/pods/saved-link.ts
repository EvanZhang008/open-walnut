/**
 * The host of a pod that is gone, for reads: its files as this machine kept them (saved.ts), answered
 * by the same commands its Walnut server answered them with (providers/daemon-fs-read.ts), so a reader
 * of a session's files (daemon-file-reader.ts) finds the whole session there, whichever file of it a
 * page asks for: its conversation, subagents, workflow runs, archived ones too.
 *
 * Paths go in and come out as the pod's own. Only what the manifest lists is given, and only read.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createDaemonFsRead } from '../../providers/daemon-fs-read.js'
import type { DaemonCommandResult, DaemonConnection } from '../../providers/daemon-connection.js'
import { isGonePod, readManifest, savedRoot, type SavedManifest } from './saved.js'

/** What a read asks of a host's link: a pooled connection, or the copy of a pod that is gone (`gonePod`, its name). */
export type ReadLink = Pick<DaemonConnection, 'send'> & Partial<Pick<DaemonConnection, 'hasCapability' | 'readRangeInProcess'>> & { gonePod?: string }

const READS = ['fs.stat', 'fs.read', 'fs.readRange', 'fs.ls', 'fs.find']
/** Kept whole (closing-scripts.ts FILES_SCRIPT): what is not listed there was not on the pod when its copy was made. */
const WHOLE = ['.claude/projects', '.codex/sessions']

function linkTo(pod: string, m: SavedManifest): ReadLink {
  const here = path.join(savedRoot(pod), 'home')
  const { answers } = createDaemonFsRead<unknown>({
    HOME_DIR: here, CLAUDE_CONFIG_HOME: path.join(here, '.claude'), CLAUDE_PROJECTS_DIRS: [path.join(here, '.claude/projects')], childUse: {},
  })
  const files = new Set(m.files.map((f) => f.path))
  const dirs = new Set<string>([''])
  for (const f of files) for (let d = path.posix.dirname(f); d !== '.' && !dirs.has(d); d = path.posix.dirname(d)) dirs.add(d)
  /** An archived session's file is listed as its `.gz` and asked for by its own name (transcript-archive.ts). */
  const isFile = (rel: string) => files.has(rel) || files.has(`${rel}.gz`)
  const listed = (rel: string) => isFile(rel) || dirs.has(rel)
  const relOf = (asked: string): string | null => {
    const p = asked === '~' || asked.startsWith('~/') ? `${m.home}${asked.slice(1)}` : asked
    const rel = path.posix.relative(m.home, path.posix.normalize(p))
    return path.posix.isAbsolute(p) && rel !== '..' && !rel.startsWith('../') ? rel : null
  }
  const no = (cmd: string, why: string) => ({ ok: false, error: `${cmd} failed: ${why}` })

  const send = async (cmd: string, params: Record<string, unknown> = {}): Promise<DaemonCommandResult> => {
    if (!READS.includes(cmd)) return no(cmd, `${pod} was deleted: what was kept of it can only be read`)
    const asked = String(params.path || (cmd === 'fs.find' ? '~/.claude/projects' : ''))
    const rel = relOf(asked)
    if (rel === null || !listed(rel)) {
      if (rel === null || !WHOLE.some((d) => rel === d || rel.startsWith(`${d}/`))) return no(cmd, `${asked} was not kept when ${pod} was deleted`)
      return cmd === 'fs.stat' ? { ok: true, exists: false } : no(cmd, `no such file or directory, ${asked} (ENOENT)`)
    }
    // Its size is no file's: a download would be headers for bytes that never come.
    if (cmd !== 'fs.ls' && cmd !== 'fs.find' && !isFile(rel)) return no(cmd, `${asked} is a folder (ENOTFILE)`)
    const got = await answers[cmd]({ ...params, path: path.join(here, rel) }, undefined)
    if (!got.ok) return { ok: false, error: got.error.replaceAll(here, () => m.home) }
    const data = got.data
    if (cmd === 'fs.ls') {
      const entries = (data.entries as Array<{ name: string }>).filter((e) => listed(path.posix.join(rel, e.name)))
      return { ok: true, ...data, entries, resolvedPath: path.posix.join(m.home, rel) }
    }
    if (cmd === 'fs.find') {
      const found = (data.files as string[]).map((f) => path.relative(here, f)).filter(listed)
      return { ok: true, ...data, files: found.map((f) => path.posix.join(m.home, f)) }
    }
    return { ok: true, ...data }
  }
  return { send, hasCapability: () => false, gonePod: pod }
}

// One page asks for many files, and a manifest lists up to thousands: the last one read is kept while its file is the same.
let last: { pod: string; at: string; link: ReadLink } | null = null

/** The copy of `host` to read from, or null: it is no pod, it is still a host (awake or asleep), or nothing was kept. */
export async function savedLink(host: string): Promise<ReadLink | null> {
  if (!await isGonePod(host)) return null
  const st = await fsp.stat(path.join(savedRoot(host), 'manifest.json')).catch(() => null)
  if (!st) return null
  const at = `${st.ino}:${st.size}:${st.mtimeMs}`
  if (last?.pod === host && last.at === at) return last.link
  const m = await readManifest(host)
  if (!m) return null
  last = { pod: host, at, link: linkTo(host, m) }
  return last.link
}
