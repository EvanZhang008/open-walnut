/**
 * Whether the CLI wrote a session's transcript on its host, for its `cwd` (DaemonFileReader
 * ownSessionPath and probeSessionPath): its path, null only when proven absent, undefined when
 * that cannot be told. Every "cannot be told" names its reason in TRANSCRIPT_UNKNOWN_REASONS, so
 * the line a caller writes says which check could not answer and whether the host was asked at all.
 *
 * Proven absent: every transcripts root exists, the transcript's own path (where the CLI writes it
 * for this cwd, through any symlink) is ENOENT, no archive manifest sits there, and a find over the
 * roots holds no copy. A find skips symlinked and unreadable folders and still answers ok, so an
 * empty find alone proves nothing (2026-11-05 review).
 *
 * 2026-12-16: on clouddev every resume probe of its own sessions answered "could not be told" in
 * 0 to 1 ms (323 lines in three days): the reads went by '__local__', which a host replica's link
 * refuses at once, and the reason was swallowed. The spawn now reads by the host's own name
 * (session-row-owner.ts spawnReadHost), and each unknown says why here.
 * Guard: tests/core/transcript-lookup-reasons.test.ts (one case per reason, no unnamed unknown).
 */
import path from 'node:path'
import { TRANSCRIPT_FIND_DEPTH } from './claude-config-dir.js'
import { encodeProjectPath, isSafeForProjectEncoding, sessionFolderPrefix } from './session-file-reader.js'
import { MANIFEST_SUFFIX } from '../providers/transcript-archive-names.js'

/** Why a lookup could not tell, each said in the words a log line carries. */
export const TRANSCRIPT_UNKNOWN_REASONS = {
  'long-cwd': 'the folder of a long cwd carries a hash this side cannot compute, and no find was asked or the find held no copy',
  'no-link': 'no link to the host within the deadline, so nothing was asked',
  'root-unseen': 'a transcripts root does not show as a folder on the host (missing, or out of this reader\'s scope)',
  'stat-failed': 'a stat on the host failed',
  'archive-kept': 'an archive manifest sits at its own path: its history is kept in remote storage',
  'find-failed': 'the find over the transcripts roots failed',
  'no-answer': 'a command to the host failed or got no answer within the deadline',
  'scoped-miss': 'an owner-scoped reader (a host\'s follower link) answers another Walnut\'s file as absent, so a miss at its own path proves nothing without the find',
} as const

export type TranscriptUnknownReason = keyof typeof TRANSCRIPT_UNKNOWN_REASONS

/** Filled by a lookup that could not tell: its reason, and the root or error behind it. */
export interface TranscriptUnknownNote { why?: TranscriptUnknownReason; detail?: string }

type Answer = Record<string, unknown> & { ok: boolean }
export interface LookupLink { send(cmd: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Answer> }

export interface LookupInput {
  /** The host's link, its dial bounded by the caller's deadline. */
  open: () => Promise<LookupLink>
  roots: readonly string[]
  sessionId: string
  cwd: string
  timeoutMs?: number
  /** Also walk the roots (probeSessionPath); else only the own path (ownSessionPath). */
  find: boolean
  /** The link answers what is not this Walnut's as absent (a host's follower link, replica/self-host.ts). */
  scoped?: boolean
  note?: TranscriptUnknownNote
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The one way a lookup answers "cannot be told": its reason written into the caller's note. */
function noter(note: TranscriptUnknownNote | undefined) {
  return (why: TranscriptUnknownReason, detail?: string): undefined => {
    if (note) { note.why = why; if (detail) note.detail = detail }
    return undefined
  }
}

export async function lookupTranscript(o: LookupInput): Promise<string | null | undefined> {
  const unknown = noter(o.note)
  const safe = isSafeForProjectEncoding(o.cwd)
  if (!safe && !o.find) return unknown('long-cwd')
  const started = Date.now()
  let link: LookupLink
  try {
    link = await o.open()
  } catch (err) {
    return unknown('no-link', said(err))
  }
  // Each command gets what is left of the one deadline, so the whole lookup stays inside it.
  const conn = { send: (cmd: string, params: Record<string, unknown>): Promise<Answer> => {
    if (o.timeoutMs === undefined) return link.send(cmd, params)
    const left = o.timeoutMs - (Date.now() - started)
    if (left <= 0) throw new Error(`no answer within the lookup's ${o.timeoutMs} ms`)
    return link.send(cmd, params, left)
  } }
  const name = `${o.sessionId}.jsonl`
  try {
    if (safe) {
      for (const root of o.roots) {
        const rootStat = await conn.send('fs.stat', { path: root })
        if (!rootStat.ok) return unknown('stat-failed', root)
        const own = path.posix.join(root, encodeProjectPath(o.cwd), name)
        if (!rootStat.exists) {
          // A scoped reader (a host's follower link, follower-reads-core.ts) may see its own
          // session's transcript at its own path, though not the root above it.
          const seen = await conn.send('fs.stat', { path: own })
          return seen.ok && seen.exists ? own : unknown('root-unseen', root)
        }
        const ownStat = await conn.send('fs.stat', { path: own })
        if (!ownStat.ok) return unknown('stat-failed', own)
        if (ownStat.exists) return own
        // An archive's manifest there proves the CLI wrote it, even while its files are only in
        // remote storage and could not be fetched: never absent (transcript-archive.ts).
        if (o.find) {
          const kept = await conn.send('fs.stat', { path: own.slice(0, -'.jsonl'.length) + MANIFEST_SUFFIX })
          if (!kept.ok) return unknown('stat-failed', own)
          if (kept.exists) return unknown('archive-kept', own)
        }
      }
      // A scoped reader's miss may be a refusal: only the find (which refuses another Walnut's outright) proves absence.
      if (!o.find) return o.scoped ? unknown('scoped-miss') : null
    }
    // A long cwd's own path is not known here: the find still sees its copy, never its absence.
    const dirPrefix = safe ? undefined : sessionFolderPrefix(o.cwd)
    for (const root of o.roots) {
      const result = await conn.send('fs.find', { path: root, name: o.sessionId + '.jsonl', maxDepth: TRANSCRIPT_FIND_DEPTH, ...(dirPrefix ? { dirPrefix } : {}) })
      if (!result.ok) return unknown('find-failed', root)
      const files = result.files as string[] | undefined
      if (files?.length) return files[0]
    }
    return safe ? null : unknown('long-cwd')
  } catch (err) {
    return unknown('no-answer', said(err))
  }
}
