/**
 * A Walnut home of a real user's size, for tests that hold synchronous SQLite to the loop budget
 * (tests/core/loop-sqlite-budget.test.ts). The sizes are a heavy user's own counts (2026-12-12):
 * sessions.sqlite 8,344 sessions (133 MB), tasks.sqlite 8,930 tasks (59 MB), threads in about 200
 * nodes, the applied-ops ledger tens of thousands of rows, a search index of about 22,000 docs.
 * The text is made up, from a seeded generator: the same home on every run.
 *
 * Every store is written through its own module, so the schema, the indexes and the payload shape
 * are the code's; only the search index's FTS rows are written straight into doc_fts (tokenized by
 * SQLite itself), because the index's own tokenizer would take minutes on this much text, and its
 * vocabulary is what the spelling lookups read.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Seeded PRNG (an LCG): the same numbers every run. */
export function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}

const WORDS = ('the session reads the task and writes a plan then runs tests on the host and reports back with a summary '
  + 'of the change it made to the code review build server worker loop index query write read commit lock queue '
  + 'leader replica design memory note search budget page cache disk file thread reply status project folder').split(' ')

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

/** tasks.sqlite: TASK_ROWS tasks with the text fields a long-used store holds (about 50 MB). */
export async function fillTasks(): Promise<void> {
  const tm = await import('../../src/core/task-manager.js')
  const r = rng(7)
  const projects = Array.from({ length: 60 }, (_, i) => `project-${i}`)
  const now = Date.now()
  const tasks = Array.from({ length: TASK_ROWS }, (_, i) => ({
    title: `Task ${i} ${text(r, 40)}`, project: projects[Math.floor(r() * projects.length)]!,
    status: r() < 0.8 ? 'done' : 'todo', phase: r() < 0.8 ? 'COMPLETE' : 'IN_PROGRESS', priority: 'none', source: 'local', category: '',
    created_at: new Date(now - (TASK_ROWS - i) * 3_600_000).toISOString(), updated_at: new Date(now - (TASK_ROWS - i) * 3_000_000).toISOString(),
    note: text(r, size(r, 1500)), summary: text(r, size(r, 250)), description: text(r, size(r, 500)),
    conversation_log: r() < 0.5 ? text(r, size(r, 1200)) : undefined,
    session_ids: Array.from({ length: Math.floor(r() * 4) }, (_, j) => `s-${i}-${j}`), tags: [],
  }))
  for (let i = 0; i < tasks.length; i += 500) await tm.addTasksBulk(tasks.slice(i, i + 500) as never)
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
 * A search index whose vocabulary has the user's posting lists: SEARCH_DOCS rows in doc_fts, the
 * common words in nearly every one, a long tail of rare ones, and a few typos. Written in small
 * transactions, so the FTS index has the segments of an index that grew a write at a time.
 */
export const SEARCH_DOCS = 22_000
export async function fillSearchIndex(file: string): Promise<void> {
  const { createSearchIndex } = await import('../../src/lib/hybrid-search/index.js')
  const index = createSearchIndex({ dbPath: file })
  const db = index.db
  const r = rng(11)
  const rare = Array.from({ length: 4000 }, (_, i) => `term${i.toString(36)}x`)
  const insert = db.prepare('INSERT INTO doc_fts (rowid, title, summary, note) VALUES (?, ?, ?, ?)')
  for (let b = 0; b < SEARCH_DOCS; b += 64) {
    db.transaction(() => {
      for (let i = b; i < Math.min(SEARCH_DOCS, b + 64); i++) {
        const tail = Array.from({ length: 12 }, () => rare[Math.floor(r() * rare.length)]).join(' ')
        insert.run(i + 1, text(r, 60), text(r, 200), `${text(r, size(r, 3000))} ${tail}${i % 97 === 0 ? ' permisison sesion' : ''}`)
      }
    })()
  }
  index.close()
}
