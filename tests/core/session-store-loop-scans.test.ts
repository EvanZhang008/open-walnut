/**
 * No statement of the session store's readers reads every row of the sessions table on the loop
 * thread, but the ones BASELINE names with their reason. The readers (FILES): the session tracker
 * (src/core/session-tracker.ts), every module of src/core/sessions/ that holds such a statement, and
 * the other files of src/ that do, but those NOT_JUDGED names with a reason. A file of src/ with a
 * statement on the table that is in neither fails, so a new reader anywhere is judged or named.
 *
 * Every route waits while such a read runs, and it reads the whole table whatever it keeps: on the
 * Mac (8.3k rows, about 130 MB) the folder read of the workspace checks (getSessionsInFolder, a LIKE
 * that starts with a wildcard) was 11 of the loop's 38 stalls in 2.5 hours, 3.7 s in all
 * (2026-12-17). The cost grows with the store, so the rule is the plan, not the clock: this finds
 * every SQL literal of FILES that reads FROM sessions (each one, whether a test drives its path or
 * not), builds it as its function does (the file's own constants, the stores' exported ones, RESOLVE
 * for the rest), and asks SQLite for its plan on the store's own schema with every index built. A
 * step that reads every row of the table (SCAN of the table or its alias, unless through a covering
 * index, or an index read in order with no filter and no sort, bounded by LIMIT) is a whole-table
 * read. A literal whose SQL goes to a read worker (siteOf) runs there and is only reported; any
 * other is judged as on the loop.
 *
 * A new whole-table read on the loop fails here. The fix is an index the read can seek, a covering
 * read, or the read on a worker (src/lib/sqlite-read-worker.ts; session-db.ts readSessionRowsOffLoop),
 * never a BASELINE entry. BASELINE may only shrink: an entry whose function reads no whole table on
 * the loop any more fails too. session-db.ts is named, not judged (the store's own load, copy and
 * prompt maintenance, held to the clock by tests/core/loop-sqlite-budget.test.ts and the boot budget
 * tests): its functions that hold such a statement are pinned by name (SESSION_DB_STATEMENTS), so a
 * new one there fails until it is judged or named too.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-store-loop-scans'))

import * as sessionDb from '../../src/core/session-db.js'
import * as sessionPrompts from '../../src/core/session-prompts.js'
import * as oneSessionPerTask from '../../src/core/sessions/one-session-per-task.js'
import * as engineSwitchMarker from '../../src/core/sessions/engine-switch-marker.js'
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js'
import { partialIndexesOf, planOf as planOfIn, readsWholeTable } from '../helpers/sessions-plan.js'
import { _resetSessionTrackerForTesting, createSessionRecord } from '../../src/core/session-tracker.js'

/** SQL's keywords in capitals, as the code writes them: a log line's "compiled from sessions" is no statement. */
const FROM_SESSIONS = /\b(?:FROM|JOIN)\s+sessions\b/
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SESSIONS_DIR = path.join(ROOT, 'src/core/sessions')
/** The files judged: those named here, and each module of src/core/sessions/ that reads the table. */
const FILES = ['src/core/session-tracker.ts', 'src/core/router/history-write.ts', 'src/core/task-manager.ts',
  'src/core/session-db-migration.ts', 'src/core/session-prompts.ts',
  ...fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.ts')).sort().map((f) => `src/core/sessions/${f}`)
    .filter((f) => FROM_SESSIONS.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))]

/** Files of src/ with a statement on the sessions table that are not judged, each with its reason. */
const NOT_JUDGED: Record<string, string> = {
  'src/core/session-db.ts': 'the store itself: its load, copy and prompt maintenance, held to the clock by the loop budget tests; its functions with such a statement are pinned (SESSION_DB_STATEMENTS)',
  'src/hooks/on-stop.ts': 'the stop hook, a process of its own: no server loop waits on it',
  'src/core/leader/switch/session-hosts.ts': 'the leader switch\'s move of the rows to their new homes, once, a step the user starts; its SQL is built from helpers',
}

/**
 * session-db.ts's top-level declarations that hold a statement on the sessions table. A new one
 * fails here: judge its file's reads the way FILES are, or name it with what it does and why it may
 * run where it runs.
 */
const SESSION_DB_STATEMENTS = [
  'applyCompanionSessionCopy', 'applyCopyIn', 'claimStartingRow', 'columnsThatDiffer', 'companionSessionCopyIds',
  // The companion's copy, by its key: 200 rows a turn of the loop, kept until the copy is written; and one task's rows, by the task index.
  'companionSessionPlaces', 'companionTaskSessions', 'fillTextRefsBatch',
  'handOwnRowBack', 'hostJudgedRuntimesInStore', 'JUDGED_HOST_LATE_INDEX', 'loadCopyRows', 'orphanPromptSessionIdsOffLoop',
  'ownRowsTheLeaderDisowns', 'ownRowWriter', 'ownSessionIdsSql', 'PAYLOAD_LATE_INDEXES', 'plainRowsSql', 'promptBatch', 'promptPassRowidsOffLoop',
  'refreshPromptStubsIn', 'sessionCacheRows', 'sessionCacheRowsSql', 'sessionCopyKeysOffLoop', 'sessionIdentitiesInStore',
  'sessionIdsInStore', 'sessionJudgeInStore', 'sessionTaskAndEngineInStore', 'shadowCheck', 'STATUS_BACKFILL_LATE_INDEX',
  'statusBackfillNeeded', 'statusSnapshotRows', 'storedPromptState', 'sweepSessionPromptsOf', 'textRefsRowidsOffLoop', 'TEXT_ROWS_LATE_INDEX',
]

/** Every .ts file under `dir` (relative to ROOT), sorted. */
function tsFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...tsFilesUnder(rel))
    else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out.sort()
}

/** The top-level declarations of `src` that hold a string or template literal naming the sessions table in FROM or JOIN. */
function declarationsWithStatements(src: string): string[] {
  if (!FROM_SESSIONS.test(src)) return []
  const fns = topLevelOf(src)
  const names = new Set<string>()
  for (const lit of literalsOf(src)) {
    if (!FROM_SESSIONS.test(lit.parts.map((p) => (typeof p === 'string' ? p : '${}')).join(''))) continue
    names.add([...fns].reverse().find((f) => f.start <= lit.start)?.name ?? '(top of the file)')
  }
  return [...names].sort()
}

/** Of `files` (path and text), those with a statement on the sessions table that FILES does not judge and NOT_JUDGED does not name. */
function unlisted(files: ReadonlyArray<{ file: string; src: string }>): string[] {
  return files.filter((f) => !FILES.includes(f.file) && !(f.file in NOT_JUDGED) && declarationsWithStatements(f.src).length > 0).map((f) => f.file)
}

/**
 * Whole-table reads still on the loop, by `<file> <function>`: why each one may stay. DO NOT add one
 * (but for the commit that first judges a file, which names what it finds there, each with its reason).
 */
const BASELINE: Record<string, string> = {
  'src/core/session-tracker.ts loadStoreRows': 'the store\'s full load with the store cache turned off (WALNUT_STORE_CACHE=0, a debugging switch); with the cache, a server loads it on a worker',
  'src/core/session-tracker.ts scrubInheritedSessionPids': 'an ephemeral server only (IS_EPHEMERAL), once before it serves: it must clear every pid its copied store holds',
  // Found when this guard first ran (2026-12-17), not fixed with it: the planner walks a payload
  // index's every row and sorts them, reading each payload. Once per ACP runtime id the API middleware
  // has not mapped yet (then held, or 10 s for one with no session). The fix needs an index on the
  // runtime id or an async caller lookup.
  'src/core/sessions/acp-caller-sid.ts recordOfRuntime': 'an ACP session\'s caller id seen for the first time (acp-caller-sid.ts caches each answer)',
  // Found when this file was first judged (2026-12-17): a count over every payload.
  'src/core/session-prompts.ts SPLIT_PROMPT_ROWS_SQL': 'the rollback check and the leader switch\'s candidate check (source-job.ts splitPromptRowsIn), once a check, on a read-only connection of their own',
}

/** Calls that hand SQL to a worker thread: a literal in a function that makes one runs there. */
const READ_WORKER_NAMES = 'readSessionRowsOffLoop|readRepeatedSessionRowsOffLoop|readSessionQueriesOffLoop|readOffThread|readSessionRowsOffThread'
const READ_WORKER_CALLS = new RegExp(`\\b(${READ_WORKER_NAMES})\\(`)

/**
 * Where a literal runs: on a worker when it is a late index's `warm:` read, an argument of a read
 * worker call, a `sql:` of a query its function hands to one, or a const its function passes to
 * one and never prepares; anywhere else on the loop.
 */
function siteOf(src: string, fn: Fn, lit: Literal): 'loop' | 'worker' {
  const before = src.slice(Math.max(0, lit.start - 80), lit.start)
  const body = src.slice(fn.start, fn.end)
  if (/\bwarm:\s*$/.test(before)) return 'worker'
  if (new RegExp(`\\b(${READ_WORKER_NAMES})\\(\\s*$`).test(before)) return 'worker'
  if (/\bsql:\s*$/.test(before) && READ_WORKER_CALLS.test(body)) return 'worker'
  const name = /\b(?:const|let)\s+(\w+)\s*=\s*$/.exec(before)?.[1]
  if (name && new RegExp(`\\b(${READ_WORKER_NAMES})\\([^;]*\\b${name}\\b`).test(body) && !new RegExp(`prepare(?:d\\([^,]+,)?\\(?\\s*${name}\\b`).test(body)) return 'worker'
  return 'loop'
}

/** Interpolations the files' constants do not answer, by `<function>: <expression>`: the SQL they stand for. */
const RESOLVE: Record<string, string> = {
  // The select list only: the payload fields the history check reads.
  "historyFieldsSelect: keys.map(field).join(', ')": 'NULL AS engine',
  // One host's rows (hostWhereArgs), on a worker thread.
  'recentOnHostQuery: where': 'host = ?',
}

// ── The file's literals ─────────────────────────────────────────────────────

type Part = string | { expr: string }
interface Literal { start: number; end: number; parts: Part[] }

/** Every string and template literal of `src`, outside comments and regular expressions. */
function literalsOf(src: string): Literal[] {
  const out: Literal[] = []
  const n = src.length
  const skipString = (i: number): number => {
    const q = src[i]
    for (i++; i < n && src[i] !== q; i++) if (src[i] === '\\') i++
    return i + 1
  }
  const readTemplate = (i: number): [number, Part[]] => {
    const parts: Part[] = []
    let buf = ''
    for (i++; i < n;) {
      const c = src[i]!
      if (c === '\\') { buf += src.slice(i, i + 2); i += 2; continue }
      if (c === '`') { parts.push(buf); return [i + 1, parts] }
      if (c === '$' && src[i + 1] === '{') {
        parts.push(buf)
        buf = ''
        const j = skipExpr(i + 2)
        parts.push({ expr: src.slice(i + 2, j).trim() })
        i = j + 1
        continue
      }
      buf += c
      i++
    }
    throw new Error(`a template literal at ${i} does not end`)
  }
  const skipExpr = (i: number): number => {
    for (let depth = 0; i < n; i++) {
      const c = src[i]
      if (c === '\'' || c === '"') { i = skipString(i) - 1; continue }
      if (c === '`') { i = readTemplate(i)[0] - 1; continue }
      if (c === '{') depth++
      else if (c === '}') { if (depth === 0) return i; depth-- }
    }
    throw new Error('an interpolation does not end')
  }
  for (let i = 0; i < n;) {
    const c = src[i]!
    if (src.startsWith('//', i)) { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue }
    if (c === '\'' || c === '"') { const j = skipString(i); out.push({ start: i, end: j, parts: [src.slice(i + 1, j - 1)] }); i = j; continue }
    if (c === '`') { const [j, parts] = readTemplate(i); out.push({ start: i, end: j, parts }); i = j; continue }
    if (c === '/') {
      // A regular expression where an operand starts (its quotes are not strings).
      const before = src.slice(Math.max(0, i - 8), i).trimEnd()
      if (/(^|[(,=:[!&|?{};]|\breturn)$/.test(before)) {
        let j = i + 1
        for (let inClass = false; j < n && src[j] !== '\n' && (src[j] !== '/' || inClass); j++) {
          if (src[j] === '\\') j++
          else if (src[j] === '[') inClass = true
          else if (src[j] === ']') inClass = false
        }
        i = j + 1
        continue
      }
    }
    i++
  }
  return out
}

interface Fn { name: string; start: number; end: number }

/** The file's top-level declarations (column 0), each to the next one. */
function topLevelOf(src: string): Fn[] {
  const re = /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*(\w+)|(?:const|let)\s+(\w+))/gm
  const found: Fn[] = []
  for (let m; (m = re.exec(src));) found.push({ name: (m[1] ?? m[2])!, start: m.index, end: src.length })
  for (let i = 0; i + 1 < found.length; i++) found[i]!.end = found[i + 1]!.start
  return found
}

const STATEMENT = /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE)\b/i

/** The SQL constants the files import. */
const IMPORTED: Record<string, string> = Object.fromEntries(
  [sessionDb, sessionPrompts, oneSessionPerTask, engineSwitchMarker].flatMap((m) => Object.entries(m)).filter(([, v]) => typeof v === 'string') as Array<[string, string]>,
)

function render(src: string, lits: Literal[], fns: Fn[], fn: Fn, lit: Literal, depth = 0): string {
  if (depth > 8) throw new Error(`${fn.name}: interpolations nest too deep`)
  return lit.parts.map((p) => (typeof p === 'string' ? unescape(p) : resolve(src, lits, fns, fn, lit.start, p.expr, depth))).join('')
}

/** A literal's text as the program sees it (the file holds its escapes). */
function unescape(raw: string): string {
  return raw.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
}

function resolve(src: string, lits: Literal[], fns: Fn[], fn: Fn, at: number, expr: string, depth: number): string {
  const manual = RESOLVE[`${fn.name}: ${expr}`]
  if (manual !== undefined) return manual
  // A list of placeholders: `ids.map(() => '?').join(', ')`.
  if (/^[\w.]+\.map\(\(\) => '\?'\)\.join\('[^']*'\)$/.test(expr)) return '?'
  const length = /^(\w+)\.length$/.exec(expr)
  if (length) return String(resolve(src, lits, fns, fn, at, length[1]!, depth).length)
  if (/^\w+$/.test(expr)) {
    // A const of the function, above the literal; then one of the file's top level; then an import.
    const local = constLiteral(src, lits, expr, fn.start, at)
    if (local) return render(src, lits, fns, fn, local, depth + 1)
    const top = fns.find((f) => f.name === expr)
    if (top) {
      const lit = constLiteral(src, lits, expr, top.start, top.end)
      if (lit) return render(src, lits, fns, top, lit, depth + 1)
    }
    if (IMPORTED[expr] !== undefined) return IMPORTED[expr]!
  }
  throw new Error(`${fn.name}: cannot build \${${expr}}: add it to RESOLVE as the SQL it stands for`)
}

/** The literal a `const <name> =` between `from` and `to` is set to, when it is one. */
function constLiteral(src: string, lits: Literal[], name: string, from: number, to: number): Literal | null {
  const re = new RegExp(`\\b(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*`, 'g')
  re.lastIndex = from
  let found: Literal | null = null
  for (let m; (m = re.exec(src)) && m.index < to;) {
    const lit = lits.find((l) => l.start === m!.index + m![0].length)
    if (lit) found = lit
  }
  return found
}

// ── Plans ───────────────────────────────────────────────────────────────────

interface Judged { file: string; fn: string; line: number; site: 'loop' | 'worker'; sql: string; plan: string; wholeTable: boolean }

function planOf(sql: string): string {
  return planOfIn(sessionDb.getDb()!, sql)
}

let judged: Judged[] = []

beforeAll(async () => {
  // The store's schema as a server opens it: every index of its open, the late ones built.
  await createSessionRecord('plan-a', 'task-a', 'proj', '/tmp/a')
  await buildLateIndexesNow()
  for (const file of FILES) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    const lits = literalsOf(src)
    const fns = topLevelOf(src)
    for (const lit of lits) {
      const raw = lit.parts.map((p) => (typeof p === 'string' ? p : '${}')).join('')
      if (!STATEMENT.test(raw) || !FROM_SESSIONS.test(raw)) continue
      const fn = [...fns].reverse().find((f) => f.start <= lit.start)
      if (!fn) throw new Error(`${file}: a statement before the file's first declaration`)
      const worker = siteOf(src, fn, lit) === 'worker'
      const line = src.slice(0, lit.start).split('\n').length
      let sql: string
      let plan: string
      try {
        // An exported constant that is the statement itself: its value, as the module built it.
        const exported = constLiteral(src, lits, fn.name, fn.start, fn.end) === lit ? IMPORTED[fn.name] : undefined
        sql = (exported ?? render(src, lits, fns, fn, lit)).replace(/\s+/g, ' ').trim()
        plan = planOf(sql)
      } catch (err) {
        // A read on a worker is not judged: its plan is only reported, when it can be built.
        if (!worker) throw err
        judged.push({ file, fn: fn.name, line, site: 'worker', sql: raw.replace(/\s+/g, ' ').trim(), plan: '(not built)', wholeTable: false })
        continue
      }
      judged.push({ file, fn: fn.name, line, site: worker ? 'worker' : 'loop', sql, plan, wholeTable: readsWholeTable(sql, plan, partialIndexesOf(sessionDb.getDb()!)) })
    }
  }
})

afterAll(() => {
  sessionDb.closeDb()
  _resetSessionTrackerForTesting()
  judged = []
})

describe('the session store readers\' statements on the sessions table', () => {
  it('finds them, and SQLite plans each one', () => {
    console.info(['Every statement judged (site, file:line function, plan):', ...judged.map((j) => `  ${j.site} ${j.file}:${j.line} ${j.fn}: ${j.plan}`)].join('\n'))
    // The tracker reads the table in a few dozen places; far fewer means the scan of the file broke.
    expect(judged.filter((j) => j.file === 'src/core/session-tracker.ts').length).toBeGreaterThan(30)
    expect(FILES.length).toBeGreaterThan(4)
    // The scan sees through an interpolation: the lane reads are built with the lane's expression.
    expect(judged.find((j) => j.fn === 'getSessionByLane')?.sql).toContain(sessionDb.PAYLOAD_LANE)
  })

  it('none reads the whole table on the loop thread but BASELINE\'s', () => {
    const whole = judged.filter((j) => j.wholeTable)
    console.info(['Whole-table reads of sessions (site, file:line function, plan):', ...whole.map((j) => `  ${j.site} ${j.file}:${j.line} ${j.fn}: ${j.plan}\n    ${j.sql.slice(0, 200)}`)].join('\n'))
    const onLoop = whole.filter((j) => j.site === 'loop')
    const key = (j: Judged) => `${j.file} ${j.fn}`
    const unnamed = onLoop.filter((j) => !(key(j) in BASELINE)).map((j) => `${j.file}:${j.line} ${j.fn}: ${j.plan}\n  ${j.sql}`)
    expect(unnamed, 'whole-table reads of sessions on the loop thread').toEqual([])
    const left = Object.keys(BASELINE).filter((k) => !onLoop.some((j) => key(j) === k))
    expect(left, 'BASELINE names a function that reads no whole table on the loop any more: remove it').toEqual([])
  })

  it('judges every file of src/ with a statement on the table, or names it', () => {
    const files = tsFilesUnder('src').map((file) => ({ file, src: fs.readFileSync(path.join(ROOT, file), 'utf8') }))
    expect(unlisted(files), 'files of src/ with a statement on the sessions table: add each to FILES, or to NOT_JUDGED with its reason').toEqual([])
    const withStatements = new Set(files.filter((f) => declarationsWithStatements(f.src).length > 0).map((f) => f.file))
    expect(FILES.filter((f) => !withStatements.has(f)), 'FILES names a file with no statement on the table').toEqual([])
    expect(Object.keys(NOT_JUDGED).filter((f) => !withStatements.has(f)), 'NOT_JUDGED names a file with no statement on the table: remove it').toEqual([])
    const sessionDbSrc = files.find((f) => f.file === 'src/core/session-db.ts')!.src
    expect(declarationsWithStatements(sessionDbSrc), 'session-db.ts declarations with a statement on the sessions table (SESSION_DB_STATEMENTS)').toEqual([...SESSION_DB_STATEMENTS].sort())
  })

  it('fails on what it must see come back: a new file with such a statement, a new one in session-db.ts', () => {
    const probe = { file: 'src/core/workspaces/zz-probe.ts', src: "export function probe() { return getDb()!.prepare(\"SELECT * FROM sessions WHERE cwd LIKE ?\").all('%/x') }" }
    const join = { file: 'src/web/routes/zz-probe.ts', src: "export const probe = () => db.prepare('SELECT t.id FROM tasks t JOIN sessions s ON s.task_id = t.id').all()" }
    const comment = { file: 'src/web/routes/zz-comment.ts', src: '// SELECT * FROM sessions in a comment is no statement\nexport const x = 1' }
    const prose = { file: 'src/web/routes/zz-prose.ts', src: "log.info('compiled from sessions', { n })" }
    expect(unlisted([probe, join, comment, prose])).toEqual([probe.file, join.file])
    const sessionDbSrc = fs.readFileSync(path.join(ROOT, 'src/core/session-db.ts'), 'utf8')
    const grown = `${sessionDbSrc}\nexport function zzProbe(): unknown { return getDb()!.prepare('SELECT cwd FROM sessions').all() }\n`
    expect(declarationsWithStatements(grown)).not.toEqual([...SESSION_DB_STATEMENTS].sort())
    expect(declarationsWithStatements(grown)).toContain('zzProbe')
  })

  it('judges what it would see come back: the folder read\'s LIKE, prepared on the loop, reads the whole table', () => {
    const sql = "SELECT * FROM sessions WHERE cwd LIKE ? ESCAPE '\\' OR cwd LIKE ? ESCAPE '\\'"
    expect(readsWholeTable(sql, planOf(sql), partialIndexesOf(sessionDb.getDb()!))).toBe(true)
  })

  it('judges the shapes a whole-table read may take: an alias, a filter in front of a LIMIT, a sort after the read', () => {
    const judge = (sql: string) => readsWholeTable(sql, planOf(sql), partialIndexesOf(sessionDb.getDb()!))
    expect(judge("SELECT s.claude_session_id FROM sessions s WHERE s.cwd LIKE '%/x'")).toBe(true)
    expect(judge("SELECT * FROM sessions WHERE cwd LIKE '%/x' ORDER BY last_active_at DESC LIMIT 2")).toBe(true)
    expect(judge("SELECT * FROM sessions WHERE json_valid(payload) ORDER BY title LIMIT 1")).toBe(true)
    // Bounded or seeking: the newest rows by their index, a key, an index's own column.
    expect(judge('SELECT * FROM sessions ORDER BY last_active_at DESC LIMIT 10')).toBe(false)
    expect(judge('SELECT * FROM sessions WHERE claude_session_id = ?')).toBe(false)
    expect(judge("SELECT claude_session_id FROM sessions WHERE claude_session_id LIKE 'ab%'")).toBe(false)
    // A rowid range a filter thins reads on until its LIMIT fills: every row after the cursor when
    // the filter matches none (the prompt strip's batch, as it was). A bare cursor or rowids by key do not.
    expect(judge(`SELECT rowid AS rid, * FROM sessions WHERE rowid > ? AND (${sessionPrompts.HAS_PROMPT_TEXT}) ORDER BY rowid LIMIT ?`)).toBe(true)
    expect(judge('SELECT rowid AS rid, * FROM sessions WHERE rowid > ? ORDER BY rowid LIMIT ?')).toBe(false)
    expect(judge(`SELECT rowid AS rid, * FROM sessions WHERE rowid IN (?, ?) AND (${sessionPrompts.HAS_PROMPT_TEXT}) ORDER BY rowid`)).toBe(false)
    // An open rowid range with no LIMIT is every row from cursor 0; bounded at both ends it is not.
    expect(judge('SELECT rowid FROM sessions WHERE rowid > ? ORDER BY rowid')).toBe(true)
    expect(judge('SELECT rowid FROM sessions WHERE rowid > ? AND rowid <= ? ORDER BY rowid')).toBe(false)
    // A range on any index that a filter thins, under a LIMIT, reads on as the rowid one does; with no
    // LIMIT it reads the rows its value lets in, which the plan cannot count.
    expect(judge("SELECT * FROM sessions WHERE last_active_at > ? AND instr(payload, 'x') > 0 ORDER BY last_active_at LIMIT 25")).toBe(true)
    expect(judge('SELECT * FROM sessions WHERE last_active_at > ? ORDER BY last_active_at LIMIT 25')).toBe(false)
    expect(judge("SELECT * FROM sessions WHERE last_status_change >= ? AND +process_status IN ('stopped', 'error')")).toBe(false)
    // A partial index holds the rows its WHERE lets in: the status backfill's check reads none on a store in use.
    expect(judge(`SELECT 1 FROM sessions INDEXED BY ${sessionDb.STATUS_BACKFILL_INDEX} WHERE coalesce(status_revision, 0) < 1 OR coalesce(status_updated_at, '') = '' LIMIT 1`)).toBe(false)
  })

  it('tells a read on a worker from one on the loop by where its SQL goes', () => {
    const src = [
      "async function a() { return readSessionRowsOffLoop('SELECT * FROM sessions') }",
      "async function b() { const sql = 'SELECT * FROM sessions'; return readOffThread(db, [{ sql }]) }",
      "async function c() { const sql = 'SELECT * FROM sessions'; await readSessionRowsOffLoop('SELECT 1'); return db.prepare(sql).all() }",
      "async function d() { await readSessionRowsOffLoop('SELECT 1'); return db.prepare('SELECT * FROM sessions').all() }",
    ].join('\n')
    const lits = literalsOf(src).filter((l) => FROM_SESSIONS.test(String(l.parts[0])))
    const fns = topLevelOf(src)
    const fnOf = (l: Literal) => [...fns].reverse().find((f) => f.start <= l.start)!
    expect(lits.map((l) => `${fnOf(l).name} ${siteOf(src, fnOf(l), l)}`)).toEqual(['a worker', 'b worker', 'c loop', 'd loop'])
  })
})
