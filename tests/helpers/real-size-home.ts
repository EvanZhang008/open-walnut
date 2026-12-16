/**
 * A Walnut home of a real user's size, for tests that hold synchronous SQLite to the loop budget
 * (tests/core/loop-sqlite-budget.test.ts). The sizes are a heavy user's own counts (2026-12-12):
 * sessions.sqlite 8,344 sessions (133 MB), tasks.sqlite 8,930 tasks (59 MB), threads in about 200
 * nodes, the applied-ops ledger tens of thousands of rows, a search index of about 22,000 docs.
 * The text is made up, from a seeded generator: the same home on every run.
 *
 * Every store is written through its own module, so the schema, the indexes and the payload shape
 * are the code's; only the search index's rows are written straight into doc and doc_fts (tokenized
 * by SQLite itself), because the index's own writer would take minutes on this much text, and its
 * vocabulary and posting lists are what the spelling lookups and the searches read.
 */
import fs from 'node:fs'
import path from 'node:path'

/**
 * Drop `files` from the OS cache (Linux), as a start on a loaded Mac finds them: the next read of
 * each page is fetched from storage. Flushed first: a dirty page stays cached. True only when a
 * read of each file afterwards was fetched from storage; false where it cannot (another OS, no
 * glibc or bun:ffi, a filesystem that keeps its pages, such as tmpfs).
 */
export async function evictFromOsCache(files: readonly string[]): Promise<boolean> {
  if (process.platform !== 'linux') return false
  let libc: { symbols: { posix_fadvise: (...a: number[]) => number }; close: () => void }
  try {
    const { dlopen, FFIType } = await import('bun:ffi')
    libc = dlopen('libc.so.6', { posix_fadvise: { args: [FFIType.i32, FFIType.i64, FFIType.i64, FFIType.i32], returns: FFIType.i32 } }) as never
  } catch {
    return false
  }
  const fetched = (): number => Number(/\nread_bytes:\s*(\d+)/.exec(fs.readFileSync('/proc/thread-self/io', 'utf8'))?.[1] ?? NaN)
  try {
    const POSIX_FADV_DONTNEED = 4
    for (const file of files) {
      if (!fs.existsSync(file)) continue
      const fd = fs.openSync(file, 'r+')
      try {
        fs.fsyncSync(fd)
        if (libc.symbols.posix_fadvise(fd, 0, 0, POSIX_FADV_DONTNEED) !== 0) return false
        if (fs.fstatSync(fd).size === 0) continue
        // Its last page, read now, must come from storage (and is the one page left cached).
        const at = Math.max(0, Math.floor((fs.fstatSync(fd).size - 1) / 4096) * 4096)
        const before = fetched()
        fs.readSync(fd, Buffer.alloc(4096), 0, 4096, at)
        if (!(fetched() > before)) return false
      } finally {
        fs.closeSync(fd)
      }
    }
    return true
  } finally {
    libc.close()
  }
}

/** Seeded PRNG (an LCG): the same numbers every run. */
export function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}

const WORDS = ('the session reads the task and writes a plan then runs tests on the host and reports back with a summary '
  + 'of the change it made to the code review build server worker loop index query write read commit lock queue '
  + 'leader replica design memory note search budget page cache disk file thread reply status project folder').split(' ')

/**
 * Made-up CJK words (as escapes): the words a user who writes Chinese puts in a prompt or a title.
 * A text with them holds characters past Latin-1, as a real host's rows do: such a string is 16-bit
 * in the engine and 3 bytes a character in UTF-8, where an English one is 8-bit and 1 byte.
 */
export const CJK_WORDS = [
  '\u4efb\u52a1', '\u8ba1\u5212', '\u6d4b\u8bd5', '\u4ee3\u7801', '\u5ba1\u67e5', '\u670d\u52a1\u5668',
  '\u4f1a\u8bdd', '\u5185\u5b58', '\u7b14\u8bb0', '\u641c\u7d22', '\u9875\u9762', '\u8fdb\u5ea6',
]

export function text(r: () => number, chars: number): string {
  let out = ''
  while (out.length < chars) out += WORDS[Math.floor(r() * WORDS.length)] + (r() < 0.1 ? '.\n' : ' ')
  return out.slice(0, chars)
}

/** A skewed size around `median`: most small, a few large. */
export function size(r: () => number, median: number): number {
  const z = Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r())
  return Math.max(0, Math.round(median * Math.exp(z * 1.2)))
}

export const SESSION_ROWS = 8_344
export const TASK_ROWS = 8_930
export const SESSION_HOSTS = ['', 'devbox-a', 'devbox-b', 'box-1', 'box-2', 'box-3', 'gpu-1', 'gpu-2', 'mini', 'studio', 'lab-1', 'lab-2']
/** The host most rows are on (half of them). */
export const BUSY_HOST = 'devbox-a'

/** sessions.sqlite: SESSION_ROWS rows over a dozen hosts, prompt texts in session_prompts (the split store). */
export async function fillSessions(): Promise<string[]> {
  const sdb = await import('../../src/core/session-db.js')
  sdb.letPromptTextsLeavePayload()
  const db = sdb.getDb()!
  const r = rng(42)
  const now = Date.now()
  const prompts = Array.from({ length: 40 }, (_, i) => text(r, 4000 + i * 300))
  const personas = Array.from({ length: 10 }, () => text(r, 3000))
  const statuses = ['stopped', 'stopped', 'stopped', 'stopped', 'stopped', 'error', 'idle', 'running']
  const ids: string[] = []
  for (let b = 0; b < SESSION_ROWS; b += 200) {
    db.transaction(() => {
      for (let i = b; i < Math.min(SESSION_ROWS, b + 200); i++) {
        // About 300 rows active in the last week, 1,500 in the last month, the rest up to five months old.
        const ageDays = i % 28 === 0 ? r() * 7 : i % 5 === 0 ? r() * 30 : 7 + r() * 143
        const last = new Date(now - ageDays * 86_400_000).toISOString()
        const host = SESSION_HOSTS[i % 4 === 0 ? 0 : i % 4 !== 3 ? 1 : 2 + (i % 10)]!
        const ps = statuses[Math.floor(r() * statuses.length)]!
        const id = `sess-${i.toString(16).padStart(8, '0')}-4abc-8def-${(i * 7919).toString(16).padStart(12, '0')}`
        ids.push(id)
        const rec = {
          claudeSessionId: id, taskId: `task-${Math.floor(i / 4)}`, project: ['Walnut', 'Infra', 'Home', 'Research'][i % 4],
          process_status: ps, mode: 'bypass', provider: 'claude-code', engine: i % 17 === 0 ? 'codex' : 'claude-code',
          type: 'exec', activity: text(r, 60), last_status_change: last, startedAt: last, lastActiveAt: last,
          messageCount: Math.floor(r() * 400), cwd: `/home/user/work/tasks/${Math.floor(i / 4)}/wt-${i % 9}`, host: host || undefined,
          title: text(r, 50), description: text(r, 200), pid: ps === 'running' || ps === 'idle' || r() < 0.2 ? 10_000 + i : undefined,
          outputFile: `/tmp/out/${i}.jsonl`, model: 'opus', archived: r() < 0.3,
          status_history: Array.from({ length: 10 }, (_, k) => ({ at: new Date(now - ageDays * 86_400_000 + k * 60_000).toISOString(), from: 'idle', to: 'running', reason: 'turn_started', by: 'daemon' })),
          ...(i % 5 < 2 ? { overview: text(r, 400) } : {}),
          usage: { input: 1234, output: 456, cacheRead: 789_000, cacheWrite: 12_000 },
        } as Record<string, unknown>
        // About half the rows hold a prompt text (4,238 of 8,344 rows on the user's store).
        const changes: Record<string, string> = {}
        if (i % 2 === 0) { rec.appliedAppendSystemPrompt = prompts[i % prompts.length]; changes.appliedAppendSystemPrompt = prompts[i % prompts.length]! }
        if (i % 7 === 0) { rec.profile = { systemPrompt: personas[i % personas.length] }; changes.systemPrompt = personas[i % personas.length]! }
        sdb.putSessionRow(db, rec as never, changes as never, { insert: true })
      }
    })()
  }
  db.pragma('wal_checkpoint(TRUNCATE)')
  return ids
}

/**
 * A host replica's sessions.sqlite as a busy dev host holds it (clouddev, 2026-12-13): the leader's
 * copy of every session plus the host's own. Its own host has HOST_OWN_ROWS rows holding
 * HOST_OWN_PAYLOAD_BYTES of payload, HOST_JUDGED_ROWS of them judged by the host; the rest of the
 * rows (other hosts and none) hold HOST_OTHER_PAYLOAD_BYTES.
 */
export const HOST_SESSION_ROWS = 8_300
export const HOST_OWN_ROWS = 4_981
export const HOST_JUDGED_ROWS = 872
export const HOST_OWN_PAYLOAD_BYTES = 37_612_467
export const HOST_OTHER_PAYLOAD_BYTES = 7_412_153
/** The host's key in that store. */
export const REPLICA_HOST = 'devbox-a'

/** One row of the host replica's store, `payloadChars` of text in its payload. */
function hostRow(i: number, r: () => number, now: number, opts: { host?: string; judged: boolean; payloadChars: number }): Record<string, unknown> {
  const ageDays = i % 28 === 0 ? r() * 7 : 7 + r() * 143
  const last = new Date(now - ageDays * 86_400_000).toISOString()
  const ps = i % 97 === 0 ? 'running' : i % 41 === 0 ? 'idle' : i % 13 === 0 ? 'error' : 'stopped'
  return {
    claudeSessionId: `hsess-${i.toString(16).padStart(8, '0')}-4abc-8def-${(i * 7919).toString(16).padStart(12, '0')}`,
    taskId: `task-${Math.floor(i / 4)}`, project: ['Walnut', 'Infra', 'Home', 'Research'][i % 4], process_status: ps, mode: 'bypass',
    provider: 'claude-code', type: 'exec', activity: text(r, 60), last_status_change: last, startedAt: last, lastActiveAt: last,
    messageCount: Math.floor(r() * 400), cwd: `/home/user/work/tasks/${Math.floor(i / 4)}`, host: opts.host, title: text(r, 50),
    model: 'opus', archived: i % 3 === 0,
    ...(opts.judged ? { judge: 'host' } : {}),
    status_history: Array.from({ length: 6 }, (_, k) => ({ at: new Date(now - ageDays * 86_400_000 + k * 60_000).toISOString(), from: 'idle', to: 'running', reason: 'turn_started', by: 'daemon' })),
    overview: text(r, opts.payloadChars),
  }
}

/**
 * Fill a host replica's sessions store (the server role a host replica, its host key REPLICA_HOST)
 * through the copy's own write (session-db.ts applySessionCopy). Returns the ids of the judged rows.
 */
export async function fillHostReplicaSessions(): Promise<{ judged: string[]; ids: string[] }> {
  const sdb = await import('../../src/core/session-db.js')
  const r = rng(61)
  const now = Date.now()
  const other = HOST_SESSION_ROWS - HOST_OWN_ROWS
  // About 1 KB of each payload is the fields besides the text.
  const ownChars = Math.round(HOST_OWN_PAYLOAD_BYTES / HOST_OWN_ROWS) - 1_000
  const otherChars = Math.round(HOST_OTHER_PAYLOAD_BYTES / other) - 670
  const rows: Record<string, unknown>[] = []
  const judged: string[] = []
  // The own host's rows spread evenly over the rows, HOST_OWN_ROWS of them; a judged one in each
  // HOST_OWN_ROWS / HOST_JUDGED_ROWS of those.
  let ownSoFar = 0
  for (let i = 0; i < HOST_SESSION_ROWS; i++) {
    const ownRow = Math.floor((i + 1) * HOST_OWN_ROWS / HOST_SESSION_ROWS) > Math.floor(i * HOST_OWN_ROWS / HOST_SESSION_ROWS)
    const isJudged = ownRow && Math.floor((ownSoFar + 1) * HOST_JUDGED_ROWS / HOST_OWN_ROWS) > Math.floor(ownSoFar * HOST_JUDGED_ROWS / HOST_OWN_ROWS)
    if (ownRow) ownSoFar++
    const row = hostRow(i, r, now, {
      host: ownRow ? REPLICA_HOST : (i % 3 === 0 ? 'devbox-b' : undefined), judged: isJudged,
      payloadChars: Math.max(0, Math.round((ownRow ? ownChars : otherChars) * (0.5 + r()))),
    })
    if (isJudged) judged.push(row.claudeSessionId as string)
    rows.push(row)
  }
  for (let b = 0; b < rows.length; b += 200) sdb.applySessionCopy({ rows: rows.slice(b, b + 200) as never })
  return { judged, ids: rows.map((x) => x.claudeSessionId as string) }
}

/**
 * tasks.sqlite: TASK_ROWS tasks with the text fields a long-used store holds (about 50 MB).
 * `sessionsOf`: the sessions task `i` links (ids of fillSessions, say), in place of made-up ids no
 * session store holds; every other field is the same either way.
 */
export async function fillTasks(sessionsOf?: (i: number) => string[]): Promise<void> {
  const tm = await import('../../src/core/task-manager.js')
  const r = rng(7)
  const projects = Array.from({ length: 60 }, (_, i) => `project-${i}`)
  const now = Date.now()
  const made = Array.from({ length: TASK_ROWS }, (_, i) => ({
    title: `Task ${i} ${text(r, 40)}`, project: projects[Math.floor(r() * projects.length)]!,
    status: r() < 0.8 ? 'done' : 'todo', phase: r() < 0.8 ? 'COMPLETE' : 'IN_PROGRESS', priority: 'none', source: 'local', category: '',
    created_at: new Date(now - (TASK_ROWS - i) * 3_600_000).toISOString(), updated_at: new Date(now - (TASK_ROWS - i) * 3_000_000).toISOString(),
    note: text(r, size(r, 1500)), summary: text(r, size(r, 250)), description: text(r, size(r, 500)),
    conversation_log: r() < 0.5 ? text(r, size(r, 1200)) : undefined,
    session_ids: Array.from({ length: Math.floor(r() * 4) }, (_, j) => `s-${i}-${j}`), tags: [],
  }))
  const tasks = sessionsOf ? made.map((task, i) => ({ ...task, session_ids: sessionsOf(i) })) : made
  for (let i = 0; i < tasks.length; i += 500) await tm.addTasksBulk(tasks.slice(i, i + 500) as never)
}

/**
 * The task store of a host restart's measurements (2026-12-13): MEASURED_TASK_ROWS tasks holding
 * MEASURED_TASK_TEXT_CHARS of text, about 3,950 characters a row split as a real row's are (a long
 * note, a description, a summary, a conversation log on half the rows). The characters written.
 */
export const MEASURED_TASK_ROWS = 8_853
export const MEASURED_TASK_TEXT_CHARS = 35_000_000
export async function fillMeasuredTaskStore(): Promise<number> {
  const tm = await import('../../src/core/task-manager.js')
  const r = rng(11)
  const per = Math.floor(MEASURED_TASK_TEXT_CHARS / MEASURED_TASK_ROWS)
  const now = Date.now()
  let written = 0
  for (let at = 0; at < MEASURED_TASK_ROWS; at += 500) {
    const batch = Array.from({ length: Math.min(500, MEASURED_TASK_ROWS - at) }, (_, k) => {
      const i = at + k
      const log = i % 2 === 0 ? text(r, Math.floor(per * 0.3)) : undefined
      const note = text(r, Math.floor(per * (log ? 0.45 : 0.75)))
      const row = {
        title: `Task ${i} ${text(r, 40)}`, project: `project-${i % 60}`, status: i % 5 ? 'done' : 'todo', phase: i % 5 ? 'COMPLETE' : 'IN_PROGRESS',
        priority: 'none', source: 'local', category: '',
        created_at: new Date(now - (MEASURED_TASK_ROWS - i) * 3_600_000).toISOString(), updated_at: new Date(now - (MEASURED_TASK_ROWS - i) * 3_000_000).toISOString(),
        note, description: text(r, Math.floor(per * 0.15)), summary: text(r, Math.floor(per * 0.1) - 40),
        conversation_log: log, session_ids: [`s-${i}`], tags: [],
      }
      written += row.title.length + note.length + row.description.length + row.summary.length + (log?.length ?? 0)
      return row
    })
    await tm.addTasksBulk(batch as never)
  }
  return written
}

/** The Threads database: about 200 nodes and 1,600 threads, one lead's node of 400 threads (about 5 MB). */
export async function fillThreads(): Promise<{ big: string; threadId: string }> {
  const sync = await import('../../src/core/org/threads-sync.js')
  const r = rng(3)
  const now = Date.now()
  const node = (taskId: string, threads: number, msgs: number) => ({
    version: 1, taskId,
    threads: Array.from({ length: threads }, (_, i) => ({
      id: `th-${taskId}-${i}`, title: text(r, 40), state: 'answered', reply: text(r, size(r, 300)),
      replyAt: new Date(now - i * 60_000).toISOString(), createdAt: new Date(now - i * 3_600_000).toISOString(), updatedAt: new Date(now - i * 60_000).toISOString(),
      messages: Array.from({ length: msgs }, (_, j) => ({ id: `m-${i}-${j}`, at: new Date(now - (i * msgs + j) * 60_000).toISOString(), text: text(r, size(r, 400)), via: 'web' })),
    })),
  })
  const write = (taskId: string, threads: number, msgs: number) => {
    const file = sync.threadsJsonFile(taskId)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(node(taskId, threads, msgs)))
  }
  write('lead-node', 400, 12)
  for (let n = 0; n < 200; n++) write(`node-${n}`, 6, 3)
  // The move of the files into the database (threads-backend.ts), once, as on a home that runs it.
  const store = await import('../../src/core/org/threads-store.js')
  for (const n of ['lead-node', ...Array.from({ length: 200 }, (_, i) => `node-${i}`)]) await store.readThreads(n)
  return { big: 'lead-node', threadId: 'th-lead-node-7' }
}

/**
 * The applied-ops ledger: `rows` rows over the last 30 days (the user's: 457,000, a few hundred past
 * the cutoff when a server starts), with `due` of them past it.
 */
export async function fillLedger(rows: number, due: number): Promise<string> {
  const ledger = await import('../../src/core/offline-merge/ledger.js')
  const { default: Database } = await import('../../src/lib/sqlite.js')
  const { WALNUT_HOME } = await import('../../src/constants.js')
  const r = rng(5)
  const now = Date.now()
  const day = 86_400_000
  const key = (i: number) => ({ hostKey: i % 50 ? 'local' : 'host-1', home: '/home/u/.open-walnut', opId: `op-${Math.floor(r() * 1e12).toString(36)}-${i}` })
  const outcome = () => ({ outcome: 'applied' as const, status: 200, body: JSON.stringify({ ok: true, note: text(r, size(r, 700)) }), source: 'http' as const, route: 'POST /api/files/exists' })
  // The rows of the last 30 days through the module (its prune finds none of them due)...
  for (let i = due; i < rows; i++) ledger.recordApplied(key(i), outcome(), now - Math.floor(r() * 29.9 * day))
  const file = path.join(WALNUT_HOME, 'cache', 'applied-ops.sqlite')
  // ...and the ones past the cutoff beside it, as an hour of writes that aged out since the last prune.
  const db = new Database(file)
  const put = db.prepare('INSERT INTO applied_ops (host_key, home, op_id, rev, applied_at, outcome) VALUES (?, ?, ?, 1, ?, ?)')
  db.transaction(() => {
    for (let i = 0; i < due; i++) {
      const k = key(i)
      put.run(k.hostKey, k.home, k.opId, now - 30 * day - 1 - Math.floor(r() * 3_600_000), JSON.stringify(outcome()))
    }
  })()
  db.close()
  // Closed, and its prune's timer with it: the server that opens it next is a start.
  ledger._setLedgerFileForTesting(null)
  return file
}

/**
 * Words a search or a spelling lookup of these tests types, first in the vocabulary (the commonest),
 * then a long tail of made-up words: SEARCH_VOCAB words drawn by Zipf's law, as a person's text is.
 */
const SEARCH_COMMON = ('the to and a of is in it that for this on with be not as you are at we can so if or but by from have was an do ' +
  'session task thread reply review build server worker loop index query write read commit lock queue leader replica design memory note search ' +
  'budget page cache disk file status project folder plan test tests host report summary change code please check before after then when what ' +
  'how does work works failed failure error fix fixed run runs running start stop sync update user agent message line time first next last ' +
  'one two new old open close closed done need needs make made use used call calls return value data store row rows table list item items ' +
  'path name type string number true false null undefined function const import export default async await promise result results ' +
  'should would could will just also only still now here there where which who why because about into over under every each other more ' +
  'most some any all none many much few less than like same different right left up down out off back way case point part side end ' +
  'permission permissions config tracker stall sqlite event events daemon process child spawn exec shell command output input stream ' +
  'request response route routes client browser window view panel button click text image video audio model prompt token tokens').split(' ')
const SEARCH_VOCAB = 40_000

/** A seeded writer of Zipf-distributed text over SEARCH_COMMON and made-up words, with a typo per few KB. */
function zipfWriter(r: () => number): (chars: number) => string {
  const syllables = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'ti', 'vo', 'de', 'pa', 'ri', 'gu', 'ba', 'fe', 'zo', 'xi', 'qu', 'ha', 'jo', 'wy', 'tr', 'st', 'pl', 'cr', 'ng']
  const vocab = [...new Set(SEARCH_COMMON)]
  const seen = new Set(vocab)
  while (vocab.length < SEARCH_VOCAB) {
    let w = ''
    const n = 2 + Math.floor(r() * 4)
    for (let i = 0; i < n; i++) w += syllables[Math.floor(r() * syllables.length)]
    if (!seen.has(w)) { seen.add(w); vocab.push(w) }
  }
  const cum = new Float64Array(vocab.length)
  let total = 0
  for (let i = 0; i < vocab.length; i++) { total += 1 / (i + 1); cum[i] = total }
  const word = (): string => {
    const x = r() * total
    let lo = 0
    let hi = cum.length - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid]! < x) lo = mid + 1; else hi = mid }
    return vocab[lo]!
  }
  return (chars) => {
    const out: string[] = []
    let n = 0
    while (n < chars) {
      let w = word()
      // About one typo per 2 KB, a transposition, as a fast typist's words quoted back in a transcript.
      if (w.length >= 6 && r() < 0.002) { const i = 1 + Math.floor(r() * (w.length - 2)); w = w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2) }
      out.push(w)
      n += w.length + 1
    }
    return out.join(' ')
  }
}

/**
 * The search index at the user's size (2026-12-12: 22,381 docs, 40,827 FTS pages of about 157 MB):
 * SEARCH_DOCS docs (two fifths tasks, two fifths session transcripts, a fifth notes) whose text is
 * Zipf-distributed over SEARCH_VOCAB words, here about 38,600 FTS pages of 153 MB. Each doc has its
 * `doc` row and its FTS row (lowercase words: the index's own tokenizer would give the same orig
 * stream and no sub stream, so SQLite tokenizes them), written 64 docs a transaction, so the FTS
 * index has the segments of an index that grew a write at a time. "permisison" and "sesion" are in
 * one doc in 97 (more than 100 docs: spelled right, for the stored-typo rule).
 */
export const SEARCH_DOCS = 22_000
export async function fillSearchIndex(file: string): Promise<void> {
  const { createSearchIndex } = await import('../../src/lib/hybrid-search/index.js')
  const index = createSearchIndex({ dbPath: file })
  const db = index.db
  const r = rng(11)
  const write = zipfWriter(r)
  const now = Date.now()
  const insertDoc = db.prepare('INSERT INTO doc (id, kind, ref, title, summary, note, meta, updated_at, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const insertFts = db.prepare('INSERT INTO doc_fts (rowid, title, summary, note) VALUES (?, ?, ?, ?)')
  for (let b = 0; b < SEARCH_DOCS; b += 64) {
    db.transaction(() => {
      for (let i = b; i < Math.min(SEARCH_DOCS, b + 64); i++) {
        const kind = i % 5 < 2 ? 'task' : i % 5 < 4 ? 'session' : 'note'
        const median = kind === 'session' ? 11_700 : kind === 'task' ? 1_560 : 3_900
        const note = write(size(r, median)) + (i % 97 === 0 ? ' permisison sesion' : '')
        const title = write(60)
        const summary = kind === 'note' ? '' : write(300)
        insertDoc.run(i + 1, kind, `${kind}-${i}`, title, summary, note, '', now - Math.floor(r() * 200 * 86_400_000), `h${i}`)
        insertFts.run(i + 1, title, summary, note)
      }
    })()
  }
  index.close()
}
