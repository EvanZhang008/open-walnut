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
 *   - a file under a Walnut home or a data-copy folder (`.open-walnut*`, `datacopy/`, an ephemeral copy),
 *     except what a subagent put in its run's out folder to be sent back (RUN_OUT): its place says
 *     nothing about what it is, so only the other rules here judge it;
 *   - a conversation store's file (src/providers/conversation-stores.ts: Claude Code's projects and
 *     history, Codex, Gemini, goose, opencode, pi, Walnut's streams and session folders);
 * and, when the source is this machine, also by what it is:
 *   - a file inside a folder that looks like a Walnut data home (a store file and another home name);
 *   - a SQLite database with a Walnut store's tables, whatever its name;
 *   - a session transcript or stream (JSON lines with a session id), whatever its name;
 *   - an archive (tar, tar.gz, zip) holding any of the above, by its entry names, and an archive
 *     whose names cannot be read (another compression, nested, corrupt, too slow);
 *   - a text file naming EXPORT_MIN_TASKS (10) or more of the user's own tasks by id in its first
 *     megabyte: an export of their data (a task list, a lead's sessions, their inbox) under any name.
 * The way to test or walk on the user's data is a walk on a copy that stays on their
 * machine; elsewhere, made-up data made where the test runs.
 *
 * Limits: a large SQLite store whose schema pages moved past the first megabyte is known only by its
 * name. A command host_exec runs that sends the data away or saves Walnut's answers on a machine
 * without the data is refused by refuseUserDataExport (the rules: providers/user-data-export-rules.ts).
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { homeEntries, COPY_SUFFIX } from '../home-manifest/index.js'
import { CONVERSATION_STORES } from '../../providers/conversation-stores.js'
import { archiveKind, gunzipHead, isOpaque, scanArchiveNames } from './archive-names.js'
import { HostExecError } from './host-exec.js'
import { exportGuardOn, judgeExport } from '../../providers/user-data-export-rules.js'
import { clause } from '../../utils/format.js'

/** The host alias of the machine the Walnut server runs on, where the user's data lives. */
const DATA_HOST = '__local__'

/**
 * Top-level names of a data home that only Walnut writes (beside its SQLite stores, which all count):
 * a file of this name, or a file under a folder of this name inside a home, is the user's data. Each
 * is a manifest path (tests/core/hosts/user-data-copy-ratchet.test.ts judges every top-level entry).
 */
export const DATA_HOME_FILES: readonly string[] = [
  // The pre-SQLite session store of a data home (not a session daemon's registry of that name).
  'sessions.json', 'session-message-queue.json', 'session-saved-messages.json', 'session-requests.json',
  'hint-registry-since.json', 'session-audit.jsonl', 'chat-history.json', 'notifications.json', 'cron-jobs.json', 'cron-jobs.steps.jsonl',
  'host-exec-grants.json', 'subagent-runs.json', 'subagents-open.json', 'subtask-notices-held.json',
  'source-task-claims.json', 'status-check-told.json', 'locked-notes-key-backup.json',
]
export const DATA_HOME_DIRS: readonly string[] = [
  'human-inbox', 'user-asks', 'side-questions', 'voice-archive', 'conversation-bodies', 'org-reflection',
  'private-tasks', 'kept-asks', 'session-message-queue.json.spool', 'offline-conflicts', 'topic-mail', 'pods-saved',
]
/** Two-part paths of a home whose first part alone is a common word (tasks/, org/, memory/). */
export const DATA_HOME_TAILS: readonly string[] = ['tasks/tasks.json', 'memory/USER.md', 'org/threads', 'local/session-requests-settled.json']

/**
 * A folder that is a Walnut home or a copy of one, by its name: `.open-walnut` and its siblings
 * (the host server's `.open-walnut-host`, a copy made by hand beside it; never `.open-walnut-worktrees`, code), an
 * ephemeral or snapshot copy, and the names agents gave data copies (12-15 and 12-19 sweeps).
 */
const HOME_FOLDER = /^(\.open-walnut(?!-worktrees$)[^/]*|open-walnut-(eph|snapshot)[^/]*|datacopy|data-copy|data_copy)$/i

/**
 * The out folder of one subagent's run (core/subagents/work-copy.ts), beside a data home by its name:
 * the one folder there that is made to be copied to the caller's machine. The rest of the run's folder
 * (the caller's work, its packs) and every other transfer stay data, and so does one inside a home
 * or a data copy. A host server's own data folder is `.open-walnut-host/data`.
 */
const RUN_OUT = /(?:^|\/)(?:\.open-walnut-host\/data|[^/]+)-transfers\/xf-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/out\//

/** The stores of conversation-stores.ts as JS patterns (their ERE uses no backslash, so it reads as is). */
const STORE_PATTERNS = CONVERSATION_STORES.map((s) => ({ id: s.id, re: new RegExp(s.re), claudeProjects: s.claudeProjects === true, underHome: s.underHome === true }))

/** Tables only Walnut's stores create (sessions, threads, tasks, search, notes, mail, places, health, usage). */
export const WALNUT_STORE_TABLES: readonly string[] = [
  'session_turn_ends', 'session_host_lines', 'session_store_versions', 'session_migrations',
  'thread_messages', 'thread_nodes', 'task_row_changes', 'task_remote_links', 'task_project_tombstones',
  'doc_vec', 'replica_tag', 'spelling_fix', 'attachment_text', 'notes_fts', 'mail_sort_labels', 'message_tasks',
  'mail_group_summaries', 'router_items', 'place_labels', 'sleep_ready', 'series_chunks', 'usage_rollup_origin',
  'usage_pairs_owed', 'response_usage', 'archived_response', 'companion_batches', 'create_remap', 'regen_log', '_walnut_plugin_migrations',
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

/** Which conversation store a path is in, or null (a Claude Code project's memory notes are not one). */
function conversationStore(rel: string): string | null {
  const p = `/${rel}`
  for (const s of STORE_PATTERNS) {
    const m = s.re.exec(p)
    if (!m) continue
    // An engine's own store sits under a home: some folder at or before it is a hidden one.
    if (s.underHome && !/\/\.[^/]+\//.test(p.slice(0, m.index + m[0].length + 1))) continue
    if (s.claudeProjects && !/\.jsonl(\.gz)?$/.test(p)) continue
    return s.id
  }
  return null
}

/** Why this path, by its name alone, is the user's data, or null. */
export function dataByName(p: string): string | null {
  const segs = p.split('/').filter(Boolean)
  if (!segs.length) return null
  const rel = segs.join('/')
  const store = conversationStore(rel)
  if (store) return `a conversation store's file (${store})`
  const base = baseOf(segs[segs.length - 1]!)
  if (storeFileNames().has(base)) return `a Walnut store (${base})`
  if (DATA_HOME_FILES.includes(base)) return `a Walnut data file (${base})`
  const dirs = (segs.includes('..') ? rel : rel.replace(RUN_OUT, '/')).split('/').slice(0, -1)
  const home = dirs.findIndex((s) => HOME_FOLDER.test(s))
  if (home >= 0) return `a file of a Walnut home or data copy (${dirs[home]}/)`
  const tail = DATA_HOME_TAILS.find((t) => rel === t || rel.endsWith(`/${t}`) || rel.includes(`/${t}/`) || rel.startsWith(`${t}/`))
  if (tail) return `a Walnut data file (${tail})`
  return null
}

let topSet: Set<string> | null = null
function topNames(): Set<string> {
  if (!topSet) topSet = new Set(homeEntries().filter((e) => !e.path.includes('/') && e.path !== '').map((e) => e.path))
  return topSet
}

/**
 * A folder of a data home holds a store file (or a folder and a file only Walnut writes) and one more
 * home name; a source tree has folders of those names (src/core/human-inbox) but none of those files.
 */
async function looksLikeHome(dir: string): Promise<boolean> {
  let ents
  try { ents = await fsp.readdir(dir, { withFileTypes: true }) } catch { return false }
  const stores = storeFileNames()
  const store = ents.some((e) => e.isFile() && stores.has(e.name))
    // A home trimmed of its stores still has a folder and a file only Walnut writes.
    || (ents.some((e) => e.isDirectory() && DATA_HOME_DIRS.includes(e.name)) && ents.some((e) => e.isFile() && DATA_HOME_FILES.includes(e.name)))
  if (!store) return false
  return ents.filter((e) => topNames().has(e.name)).length >= 2
}

const SQLITE_MAGIC = Buffer.from('SQLite format 3\u0000', 'latin1')
/** The schema of a small store sits in its first pages; 1 MB covers a store with every table Walnut makes. */
const SCHEMA_BYTES = 1024 * 1024
const SNIFF_LINES = 20
// sessionRecordIn reads the whole head it is given (1 MB here), so a long first line still leaves the next ones.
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

/**
 * Whether a text's first lines hold a session record: a JSON line with a record type and a session id
 * (Claude Code's transcripts and stream-json, which may open with a summary or a file snapshot line;
 * Codex's session_meta).
 */
export function sessionRecordIn(head: Buffer): boolean {
  const text = head.toString('utf8').replace(/^﻿/, '')
  for (const raw of text.split('\n', SNIFF_LINES)) {
    const line = raw.trim()
    if (!line.startsWith('{')) continue
    // A line may be cut at the sniff size: look at its keys, not a parse.
    if (!/"type"\s*:\s*"/.test(line)) continue
    if (/"(sessionId|session_id)"\s*:\s*"/.test(line) || /"type"\s*:\s*"session_meta"/.test(line)) return true
  }
  return false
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

/**
 * A text file naming this many of the user's own tasks is an export of their data. A brief or a plan
 * names a few (its lead, its parent, its subtasks); a task list, a history or an inbox dump names many.
 */
export const EXPORT_MIN_TASKS = 10
/** A task id: a UUID, or the short form (letters and digits, a dash, four hex digits). One pass, in order. */
const TASK_ID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-z]{6,12}-[0-9a-f]{4}\b/gi
/** At most this many distinct ids are looked up. */
const MAX_IDS = 5000

/** How many distinct tasks of the user a text file's first bytes name (0 for a binary file). One linear scan, then one lookup. */
async function tasksNamed(head: Buffer): Promise<number> {
  if (head.subarray(0, 8192).includes(0)) return 0
  const ids = new Set<string>()
  for (const m of head.toString('utf8').matchAll(TASK_ID_RE)) {
    ids.add(m[0].toLowerCase())
    if (ids.size >= MAX_IDS) break
  }
  if (ids.size < EXPORT_MIN_TASKS) return 0
  const { listTasksByIds } = await import('../task-manager.js')
  return (await listTasksByIds([...ids])).length
}

function expandHome(p: string): string {
  return p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
}

const a = (why: string) => why.replace(/^an? /, 'a ')

/** What an archive on this machine holds, or why it cannot be told. */
async function archiveVerdict(file: string, head: Buffer): Promise<string | null> {
  let kind = archiveKind(head)
  if (!kind) return null
  if (isOpaque(kind)) return `an archive (${kind}) whose names cannot be read here: repack it as tar or tar.gz`
  if (kind === 'gzip') {
    // A tar.gz, or one compressed file: the inner file's first bytes tell which.
    const inner = await gunzipHead(file, SCHEMA_BYTES)
    if (!inner) return 'a gzip that cannot be read'
    const innerWhy = dataByContent(inner)
    if (innerWhy) return `a gzip of ${a(innerWhy)}`
    const innerKind = archiveKind(inner)
    if (!innerKind) return null
    if (innerKind !== 'tar') return `an archive inside a gzip (${innerKind}) whose names cannot be read here: repack it as tar or tar.gz`
    kind = 'gzip'
  }
  let hit: string | null = null
  const end = await scanArchiveNames(file, kind, (name) => {
    const why = dataByName(name.replace(/^\.\//, ''))
    if (why) hit = `an archive holding ${a(why)}: ${name}`
    return hit !== null
  }, ARCHIVE_DEADLINE_MS)
  if (hit) return hit
  if (end === 'timeout') return `an archive whose names could not all be read in ${ARCHIVE_DEADLINE_MS / 1000} s`
  if (end === 'unreadable') return 'an archive whose names cannot all be read (corrupt, zip64 or a tar extension)'
  return null
}

/** Why this file on this machine is the user's data (by name, place or content), or null. */
export async function dataOnThisMachine(p: string): Promise<string | null> {
  const abs = expandHome(p)
  const real = await fsp.realpath(abs).catch(() => abs)
  for (const q of real === abs ? [abs] : [abs, real]) {
    const why = dataByName(q)
    if (why) return why
  }
  // Only a regular file is read: a FIFO would hold the open (host_copy refuses anything else after).
  const st = await fsp.stat(real).catch(() => null)
  if (!st?.isFile()) return null
  // A file of a data home: any of its folders up the path holds the home's names.
  for (let dir = path.dirname(real), i = 0; i < 8 && dir !== path.dirname(dir); dir = path.dirname(dir), i++) {
    if (await looksLikeHome(dir)) return `a file of a Walnut data home (${dir})`
  }
  let head: Buffer
  try { head = await readHead(real, SCHEMA_BYTES) } catch { return null }
  const why = dataByContent(head) ?? await archiveVerdict(real, head)
  if (why) return why
  const named = await tasksNamed(head)
  return named >= EXPORT_MIN_TASKS ? `an export of the user's Walnut data (it names ${named} of their tasks)` : null
}

/**
 * Verdicts on files of this machine, kept 10 minutes by path, size and change time: a refused copy
 * asked again (its caller's call gave up while a large archive was read) gets the answer at once,
 * and two calls at once share one read.
 */
const verdicts = new Map<string, { at: number; verdict: Promise<string | null> }>()
const VERDICT_MS = 10 * 60_000

async function localVerdict(p: string): Promise<string | null> {
  const st = await fsp.stat(expandHome(p)).catch(() => null)
  const key = `${p}\u0000${st?.size ?? -1}\u0000${st?.ctimeMs ?? -1}`
  const now = Date.now()
  for (const [k, v] of verdicts) if (now - v.at > VERDICT_MS) verdicts.delete(k)
  const kept = verdicts.get(key)
  if (kept) return kept.verdict
  const verdict = dataOnThisMachine(p)
  verdicts.set(key, { at: now, verdict })
  if (verdicts.size > 500) verdicts.delete(verdicts.keys().next().value!)
  verdict.catch(() => verdicts.delete(key))
  return verdict
}

/** For tests: forget the kept verdicts. */
export function resetUserDataVerdictsForTest(): void {
  verdicts.clear()
}

/**
 * Refuses a copy of the user's data to a host other than the one it lives on (403 user_data_copy).
 * `fromHost` and `toHost` are resolved aliases; `from` is the source path as the copy reads it.
 */
export async function refuseUserDataCopy(fromHost: string, from: string, toHost: string): Promise<void> {
  if (toHost === DATA_HOST) return
  const why = fromHost === DATA_HOST ? await localVerdict(from) : dataByName(from)
  if (!why) return
  throw new HostExecError(
    `host_copy never takes the user's Walnut data or a copy of it to another machine: ${fromHost}:${from} is ${clause(why)}. Nothing was copied. `
    + 'Their data stays on the machine Walnut runs on. To test or walk on it, run the walk there on a copy that stays there and bring back '
    + `only results that show none of it; to test on ${toHost}, make the data up there.`,
    403, 'user_data_copy', { path: from, reason: why },
  )
}

/**
 * Refuses a shell line host_exec would run (403 user_data_export) that sends the user's data to or from
 * another machine, or, on a machine that does not hold it (`onDataMachine` false), saves an answer of
 * Walnut to a file: the rule every session's Bash hook holds it to (user-data-export-guard-hook.ts).
 */
export function refuseUserDataExport(line: string, onDataMachine: boolean): void {
  if (!exportGuardOn()) return
  const verdict = judgeExport(line, onDataMachine)
  if (!verdict) return
  throw new HostExecError(`Walnut refused this command: ${verdict.reason} Nothing ran.`, 403, 'user_data_export', { rule: verdict.rule })
}
