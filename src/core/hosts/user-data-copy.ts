/**
 * host_copy never carries the user's Walnut data, or a copy of it, to another machine. The user's
 * data lives on the machine this Walnut server runs on (`__local__`); a copy of it on a dev host
 * outlives the job it was made for and holds their private conversations (2026-12: agents copied
 * whole data homes, a sessions database and session transcripts from the user's Mac into task
 * folders on a dev host for test walks; cleaning them up took a sweep of every folder there, twice).
 *
 * A copy is refused when its target is any host but `__local__` and its source is, by name (any
 * sending host):
 *   - a Walnut store file (every SQLite store of the home manifest, the session and chat files),
 *     its -wal, -shm or backup twin, or a gzip of one;
 *   - a file inside a store folder (the inbox, the user's unanswered asks, voice) or a data-copy folder;
 *   - an engine transcript (Claude Code's projects, Codex sessions);
 * and, when the source is this machine, also by what it is:
 *   - a file inside a folder that looks like a Walnut data home (a store and another home name);
 *   - a SQLite database with a Walnut store's tables, whatever its name;
 *   - a session transcript or stream (JSON lines with a session id), whatever its name;
 *   - an archive (tar, tar.gz, zip) holding any of the above, by its entry names.
 * The way to test or walk on the user's data is a test server on a copy that stays on their
 * machine; elsewhere, made-up data made where the test runs.
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { homeEntries, COPY_SUFFIX } from '../home-manifest/index.js'
import { archiveKind, gunzipHead, scanArchiveNames } from './archive-names.js'
import { HostExecError } from './host-exec.js'

/** The host alias of the machine the Walnut server runs on, where the user's data lives. */
const DATA_HOST = '__local__'

/**
 * Top-level names of a data home that only Walnut writes (beside its SQLite stores, which all count):
 * a file of this name, or a file under a folder of this name, is the user's data. Each is a manifest
 * path (tests/core/hosts/user-data-copy-ratchet.test.ts judges every top-level entry).
 */
export const DATA_HOME_FILES: readonly string[] = [
  'sessions.json', 'session-message-queue.json', 'session-saved-messages.json', 'session-requests.json',
  'hint-registry-since.json', 'session-audit.jsonl', 'chat-history.json', 'notifications.json', 'cron-jobs.json',
  'host-exec-grants.json', 'subagent-runs.json', 'subagents-open.json', 'subtask-notices-held.json',
  'source-task-claims.json', 'status-check-told.json', 'locked-notes-key-backup.json',
]
export const DATA_HOME_DIRS: readonly string[] = [
  'human-inbox', 'user-asks', 'side-questions', 'voice-archive', 'conversation-bodies', 'org-reflection',
  'private-tasks', 'kept-asks', 'session-message-queue.json.spool', 'offline-conflicts', 'topic-mail',
]
/** Two-part paths of a home whose first part alone is a common word (tasks/, org/, memory/). */
export const DATA_HOME_TAILS: readonly string[] = ['tasks/tasks.json', 'memory/USER.md', 'org/threads']

/** Folder names agents gave copies of the user's data (12-15 and 12-19 sweeps: datacopy/, data-copy-dot/, hostcopy/data). */
const COPY_FOLDER = /^(datacopy|data-copy|data_copy|datacopy-|walnut-data|open-walnut-eph|open-walnut-snapshot)/i
/** Engine transcripts: Claude Code's projects (any config dir) and Codex sessions. */
const TRANSCRIPT_PATH = /(^|\/)\.claude[^/]*\/projects\/[^/]+\/[^/]+\.jsonl(\.gz)?$|(^|\/)\.codex\/(archived_)?sessions\//

/** Tables only Walnut's stores create (sessions, threads, tasks, search, notes, mail, places, health, usage). */
export const WALNUT_STORE_TABLES: readonly string[] = [
  'session_prompts', 'session_turn_ends', 'session_host_lines', 'session_store_versions', 'session_migrations',
  'thread_messages', 'thread_nodes', 'task_row_changes', 'task_remote_links', 'task_project_tombstones',
  'doc_vec', 'replica_tag', 'spelling_fix', 'attachment_text', 'notes_fts', 'mail_sort_labels', 'message_tasks',
  'mail_group_summaries', 'router_items', 'place_labels', 'sleep_ready', 'series_chunks', 'usage_rollup_origin',
  'usage_pairs_owed', 'response_usage', 'companion_batches', 'create_remap', 'regen_log', '_walnut_plugin_migrations',
]

let sqliteNames: Set<string> | null = null
/** Every SQLite store's file name in the home manifest (sessions.sqlite, tasks.sqlite, threads.sqlite, ...). */
export function storeFileNames(): Set<string> {
  if (!sqliteNames) {
    sqliteNames = new Set(homeEntries().filter((e) => e.kind === 'sqlite').map((e) => path.posix.basename(e.path)))
    for (const legacy of ['sessions.db', 'tasks.db']) sqliteNames.add(legacy)
  }
  return sqliteNames
}

/** A file name with its copy, sqlite-sibling and gzip suffixes taken off. */
function baseOf(name: string): string {
  let b = name.replace(/\.gz$/i, '')
  b = b.replace(COPY_SUFFIX, '')
  b = b.replace(/-(wal|shm|journal)$/, '')
  return b
}

/** Why this path, by its name alone, is the user's data, or null. */
export function dataByName(p: string): string | null {
  const segs = p.split('/').filter(Boolean)
  if (!segs.length) return null
  const rel = segs.join('/')
  if (TRANSCRIPT_PATH.test(rel)) return 'an engine session transcript'
  const base = baseOf(segs[segs.length - 1]!)
  if (storeFileNames().has(base)) return `a Walnut store (${base})`
  if (DATA_HOME_FILES.includes(base)) return `a Walnut data file (${base})`
  const dirs = segs.slice(0, -1)
  const dir = dirs.find((s) => DATA_HOME_DIRS.includes(s))
  if (dir) return `a file of a Walnut data folder (${dir}/)`
  const tail = DATA_HOME_TAILS.find((t) => rel === t || rel.endsWith(`/${t}`) || rel.includes(`/${t}/`) || rel.startsWith(`${t}/`))
  if (tail) return `a Walnut data file (${tail})`
  const copy = dirs.find((s) => COPY_FOLDER.test(s))
  if (copy) return `a file of a data copy folder (${copy}/)`
  return null
}

let topSet: Set<string> | null = null
function topNames(): Set<string> {
  if (!topSet) topSet = new Set(homeEntries().filter((e) => !e.path.includes('/') && e.path !== '').map((e) => e.path))
  return topSet
}

/** The marker names a folder of a data home holds: one store, and one more home name. */
async function looksLikeHome(dir: string): Promise<boolean> {
  let names: string[]
  try { names = await fsp.readdir(dir) } catch { return false }
  const set = new Set(names)
  const store = [...storeFileNames()].some((n) => set.has(n)) || DATA_HOME_DIRS.some((n) => set.has(n))
  if (!store) return false
  return names.filter((n) => topNames().has(n)).length >= 2
}

const SQLITE_MAGIC = Buffer.from('SQLite format 3\u0000', 'latin1')
/** The schema of a small store sits in its first pages; 1 MB covers a store with every table Walnut makes. */
const SCHEMA_BYTES = 1024 * 1024
const SNIFF_BYTES = 16 * 1024
const ARCHIVE_DEADLINE_MS = 40_000

/** A Walnut store table named in a SQLite file's first bytes, or null. */
export function walnutTableIn(head: Buffer): string | null {
  if (head.length < 16 || !head.subarray(0, 16).equals(SQLITE_MAGIC)) return null
  const text = head.toString('latin1')
  const re = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?(\w+)/gi
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (WALNUT_STORE_TABLES.includes(m[1]!)) return m[1]!
  }
  return null
}

/** Whether a text's first line is a session record: JSON with a session id and a record type. */
export function sessionRecordIn(head: Buffer): boolean {
  const text = head.toString('utf8').replace(/^﻿/, '')
  const line = text.split('\n', 1)[0]!.trim()
  if (!line.startsWith('{')) return false
  // The first line may be cut at the sniff size: look at its keys, not a parse.
  const hasType = /"type"\s*:\s*"/.test(line)
  const sid = /"(sessionId|session_id)"\s*:\s*"/.test(line) || /"type"\s*:\s*"session_meta"/.test(line)
  return hasType && sid
}

async function readHead(file: string, n: number): Promise<Buffer> {
  const fh = await fsp.open(file, 'r')
  try {
    const buf = Buffer.alloc(n)
    const { bytesRead } = await fh.read(buf, 0, n, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

/** What a file's bytes say: a Walnut store, a transcript, or null. */
function dataByContent(head: Buffer): string | null {
  const table = walnutTableIn(head)
  if (table) return `a Walnut SQLite store (its table ${table})`
  if (sessionRecordIn(head)) return 'a session transcript or stream'
  return null
}

function expandHome(p: string): string {
  return p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
}

/** Why this file on this machine is the user's data (by name, place or content), or null. */
export async function dataOnThisMachine(p: string): Promise<string | null> {
  const abs = expandHome(p)
  const real = await fsp.realpath(abs).catch(() => abs)
  for (const q of real === abs ? [abs] : [abs, real]) {
    const why = dataByName(q)
    if (why) return why
  }
  // A file of a data home: any of its folders up the path holds the home's names.
  for (let dir = path.dirname(real), i = 0; i < 8 && dir !== path.dirname(dir); dir = path.dirname(dir), i++) {
    if (await looksLikeHome(dir)) return `a file of a Walnut data home (${dir})`
  }
  let head: Buffer
  try { head = await readHead(real, Math.max(SCHEMA_BYTES, SNIFF_BYTES)) } catch { return null }
  const direct = dataByContent(head)
  if (direct) return direct
  const kind = archiveKind(head)
  if (!kind) return null
  if (kind === 'gzip') {
    // A tar.gz, or one compressed file: the inner file's first bytes tell which.
    const inner = await gunzipHead(real, Math.max(SCHEMA_BYTES, 512))
    if (!inner) return null
    const innerWhy = dataByContent(inner)
    if (innerWhy) return `a gzip of ${innerWhy.replace(/^an? /, 'a ')}`
    if (!archiveKind(inner)) return null
  }
  let hit: string | null = null
  const end = await scanArchiveNames(real, kind === 'gzip' ? 'tar.gz' : kind, (name) => {
    const why = dataByName(name.replace(/^\.\//, ''))
    if (why) hit = `an archive holding ${why.replace(/^an? /, 'a ')}: ${name}`
    return hit !== null
  }, ARCHIVE_DEADLINE_MS)
  if (hit) return hit
  if (end === 'timeout') return `an archive whose names could not all be read in ${ARCHIVE_DEADLINE_MS / 1000} s`
  return null
}

/**
 * Refuses a copy of the user's data to a host other than the one it lives on (403 user_data_copy).
 * `fromHost` and `toHost` are resolved aliases; `from` is the source path as the copy reads it.
 */
export async function refuseUserDataCopy(fromHost: string, from: string, toHost: string): Promise<void> {
  if (toHost === DATA_HOST) return
  const why = fromHost === DATA_HOST ? await dataOnThisMachine(from) : dataByName(from)
  if (!why) return
  throw new HostExecError(
    `host_copy never takes the user's Walnut data or a copy of it to another machine: ${fromHost}:${from} is ${why}. Nothing was copied. `
    + 'Their data stays on the machine Walnut runs on. To test or walk on it, run the test server there on a copy that stays there and bring back '
    + `only results that show none of it; to test on ${toHost}, make the data up there.`,
    403, 'user_data_copy', { path: from, reason: why },
  )
}
