/**
 * What each conversation of a pod changed, with the text before and after, kept when the pod goes
 * (`pods-saved/<pod>/changes/<session>.json`). The Changes page reads a file's text from the checkout,
 * and that is not kept: its commits are elsewhere, which is what lets the pod go. Without this every file
 * a command edited is listed with an empty diff from then on.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../logging/index.js'
import { writeJsonFile } from '../../utils/fs.js'
import type { SessionChangesResult, SessionFileChange } from '../../providers/session-changes-core.js'
import { patience } from './patience.js'
import { isGonePod, savedRoot } from './saved.js'

/** Of one file (before and after together), of one conversation, and for all of a pod's: past it a file is listed without its text, marked partial. */
const FILE_MAX_CHARS = 4 * 1024 * 1024
const TOTAL_MAX_CHARS = 16 * 1024 * 1024
const SAVE_MAX_MS = 5 * 60_000
const SESSION_ID_RE = /^[0-9a-zA-Z-]{8,80}$/

const fileOf = (pod: string, sid: string) => path.join(savedRoot(pod), 'changes', `${sid}.json`)

// The page asks for its list and then for file after file: the last one read is kept while its file is the same.
let last: { file: string; at: string; kept: SessionChangesResult } | null = null
async function read(pod: string, sid: string): Promise<SessionChangesResult | null> {
  const file = fileOf(pod, sid)
  try {
    // Each write is a new file: two within one tick of its clock have the same time.
    const st = await fsp.stat(file)
    const at = `${st.ino}:${st.size}:${st.mtimeMs}`
    if (last?.file === file && last.at === at) return last.kept
    const kept = JSON.parse(await fsp.readFile(file, 'utf8')) as SessionChangesResult
    if (kept.sessionId !== sid || !Array.isArray(kept.groups)) return null
    last = { file, at, kept }
    return kept
  } catch { return null }
}

/** The list of a conversation with every file's text, read while the pod still answers. */
async function changesNow(pod: string, sid: string, time: { over(): boolean }): Promise<SessionChangesResult | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sid)
  if (!record) return null
  const { computeSessionChanges, fetchSessionFileChangeViaDaemon } = await import('../session-changes.js')
  const { noRecord, ...list } = await computeSessionChanges(sid, record.cwd, pod, record.outputFile, { noCache: true })
  if (noRecord) return null
  // Deleted once before and opened again in a new checkout: a diff that one still had is not to be had any more.
  const before = new Map((await read(pod, sid))?.groups.flatMap((g) => g.files).map((f): [string, SessionFileChange] => [f.filePath, f]))
  const empty = (f?: SessionFileChange) => !f || f.before === f.after
  let left = TOTAL_MAX_CHARS
  const groups: SessionChangesResult['groups'] = []
  for (const g of list.groups) {
    const files: SessionFileChange[] = []
    for (const f of g.files) {
      const now = !list.light ? f : !time.over() ? (await fetchSessionFileChangeViaDaemon(sid, record.cwd, pod, f.filePath))?.file : undefined
      const full = empty(now) ? before.get(f.filePath) ?? now : now
      const size = full ? full.before.length + full.after.length : 0
      const fits = !!full && size <= FILE_MAX_CHARS && size <= left
      if (fits) left -= size
      files.push(fits ? { ...f, ...full } : { ...f, before: '', after: '', partial: true })
    }
    groups.push({ ...g, files })
  }
  return { sessionId: sid, groups, fileCount: list.fileCount, anyPartial: groups.some((g) => g.files.some((f) => f.partial)) }
}

/** Kept for the page alone: one that cannot be had is no reason to keep the pod, its commits are elsewhere. */
export async function saveChanges(pod: string, sessions: readonly string[], maxMs = SAVE_MAX_MS): Promise<void> {
  const time = patience(maxMs)
  for (const sid of sessions) {
    if (!SESSION_ID_RE.test(sid)) continue
    try {
      const now = await changesNow(pod, sid, time)
      if (now) await writeJsonFile(fileOf(pod, sid), now, { mode: 0o600, durable: true })
    } catch (err) {
      log.session.warn('pods: what a conversation changed was not kept', { pod, sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    }
  }
}

/** What a conversation of a pod that is gone changed, or null (the pod is still a host, or it was not kept). */
export async function savedChanges(host: string | undefined, sid: string): Promise<SessionChangesResult | null> {
  return SESSION_ID_RE.test(sid) && await isGonePod(host) ? read(host!, sid) : null
}
