/**
 * The strip pass that finds its rows off the loop thread (session-prompt-jobs.ts runPromptPass,
 * session-db.ts promptPassRowidsOffLoop) leaves a store of a real user's size row for row as the
 * pass before it did, with renames, deletes and writes landing between its batches; and on a
 * store already stripped it takes the write lock for no batch at all, where the pass before read
 * every payload in its first batch. Each batch takes at most its batch of rows, by rowid.
 *
 * The store: tests/helpers/real-size-home.ts fillSessions (8,344 rows, made-up texts), then a few
 * hundred rows given their texts back in the payload, as a build before the split writes them
 * (some with no prompt_text_refs column value, as such a build leaves it). Each seed runs the same
 * random operations twice from the same file: once beside the pass as it is, once beside a model of
 * the pass before (every row after the cursor a candidate, the row's text tested in the batch's own
 * transaction, so it also sees a row written during the pass). After both, the next open's pass
 * runs, and the two stores must hold the same rows and prompt rows, timestamps aside.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-strip-random'))

import { WALNUT_HOME } from '../../src/constants.js'
import {
  closeDb, getDb, keepPromptTextsInPayload, letPromptTextsLeavePayload, PROMPT_TEXT_REFS_COLUMN, stripPromptBatch, type PromptBatch,
} from '../../src/core/session-db.js'
import { HAS_PROMPT_TEXT } from '../../src/core/session-prompts.js'
import { runPromptPass } from '../../src/core/session-prompt-jobs.js'
import {
  _dropSessionStoreCacheForTesting, _resetSessionTrackerForTesting, deleteSessionRecords, listSessions, renameSessionId, runLockedSessionRowJob, updateSessionRecord,
} from '../../src/core/session-tracker.js'
import { settleBackgroundWork } from '../helpers/background-work.js'
import { fillSessions, rng, text } from '../helpers/real-size-home.js'

const SEEDS = [1218, 31337, 4242]
const OLD_SHAPE_ROWS = 400
const OPS = 160
const BATCH_ROWS = 25

let file = ''
let ids: string[] = []

/** The store file as built, before any pass (its WAL checkpointed into it). */
const snapshot = () => `${file}.before`

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  ids = await fillSessions()
  file = getDb()!.name
  // A build before the split writes these rows: their texts back in the payload.
  keepPromptTextsInPayload()
  const r = rng(7)
  const picked = new Set<number>()
  while (picked.size < OLD_SHAPE_ROWS) picked.add(Math.floor(r() * ids.length))
  for (const i of picked) await updateSessionRecord(ids[i]!, { appliedAppendSystemPrompt: `older build ${i}\n${text(r, 3000)}` })
  // Some of them as such a build leaves the column: unset.
  getDb()!.prepare(`UPDATE sessions SET ${PROMPT_TEXT_REFS_COLUMN} = NULL WHERE rowid % 3 = 0 AND ${HAS_PROMPT_TEXT}`).run()
  await settleBackgroundWork()
  fs.rmSync(snapshot(), { force: true })
  getDb()!.exec(`VACUUM INTO '${snapshot().replaceAll("'", "''")}'`)
}, 900_000)

afterAll(() => { closeDb(); _resetSessionTrackerForTesting() })

/**
 * The store as built, back in place: every table's rows (their rowids too) copied from the
 * snapshot through the store's own connection. The file is never replaced under a connection a
 * worker may still hold (that open failed with a disk I/O error).
 */
async function reopen(): Promise<void> {
  await settleBackgroundWork()
  const db = getDb()!
  db.exec(`ATTACH DATABASE '${snapshot().replaceAll("'", "''")}' AS snap`)
  try {
    const tables = db.prepare("SELECT name FROM snap.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[]
    db.transaction(() => {
      for (const t of tables) {
        const cols = (db.prepare(`SELECT name FROM pragma_table_info('${t}', 'snap')`).pluck().all() as string[]).map((c) => `"${c}"`).join(', ')
        db.exec(`DELETE FROM main."${t}"`)
        db.exec(`INSERT INTO main."${t}" (rowid, ${cols}) SELECT rowid, ${cols} FROM snap."${t}"`)
      }
    })()
  } finally {
    db.exec('DETACH DATABASE snap')
  }
  // The store's snapshot read again, as a server holds it before its pass: no batch pays for the load.
  _dropSessionStoreCacheForTesting()
  await listSessions()
  // The gate opened: writes leave only the stubs.
  letPromptTextsLeavePayload()
}

/** The operations of one seed, the same list for both passes. */
type Op = { kind: 'rename'; from: string; to: string } | { kind: 'delete'; id: string } | { kind: 'title'; id: string; title: string }
  | { kind: 'prompt'; id: string; prompt: string } | { kind: 'olderBuild'; id: string; prompt: string }
/**
 * The operations of one seed, and the ids an older build wrote a text into during them (as they are
 * named at the end): the only rows the pass may leave with a text, for the next open's pass.
 */
function opsOf(seed: number): { ops: Op[]; olderBuildIds: Set<string> } {
  const r = rng(seed)
  const live = [...ids]
  const pick = () => live[Math.floor(r() * live.length)]!
  const out: Op[] = []
  const older = new Set<string>()
  for (let i = 0; i < OPS; i++) {
    const x = r()
    if (x < 0.2) {
      const from = pick(); const to = `${from}-r${i}`; live[live.indexOf(from)] = to; out.push({ kind: 'rename', from, to })
      if (older.delete(from)) older.add(to)
    } else if (x < 0.35) { const id = pick(); live.splice(live.indexOf(id), 1); older.delete(id); out.push({ kind: 'delete', id }) }
    else if (x < 0.6) out.push({ kind: 'title', id: pick(), title: `title ${seed}-${i}` })
    else if (x < 0.8) { const id = pick(); older.delete(id); out.push({ kind: 'prompt', id, prompt: `prompt ${seed}-${i}\n${text(r, 2000)}` }) }
    else { const id = pick(); older.add(id); out.push({ kind: 'olderBuild', id, prompt: `older build ${seed}-${i}\n${text(r, 2000)}` }) }
  }
  return { ops: out, olderBuildIds: older }
}

async function apply(op: Op): Promise<void> {
  if (op.kind === 'rename') await renameSessionId(op.from, op.to)
  else if (op.kind === 'delete') await deleteSessionRecords(new Set([op.id]), 'test: random strip')
  else if (op.kind === 'title') await updateSessionRecord(op.id, { title: op.title })
  else if (op.kind === 'prompt') await updateSessionRecord(op.id, { appliedAppendSystemPrompt: op.prompt })
  else {
    // A build before the split writes while the pass runs: its text in the payload.
    keepPromptTextsInPayload()
    try { await updateSessionRecord(op.id, { appliedAppendSystemPrompt: op.prompt }) } finally { letPromptTextsLeavePayload() }
  }
}

/** The pass before this change, as a model: every row after the cursor a candidate, tested in the batch. */
async function modelPass(onBatch: () => void): Promise<void> {
  for (let cursor = 0; ;) {
    const b: PromptBatch = await runLockedSessionRowJob((h) => {
      const all = (h.prepare('SELECT rowid FROM sessions WHERE rowid > ? ORDER BY rowid').pluck().all(cursor) as number[]).map(Number)
      return stripPromptBatch(h, all, cursor, BATCH_ROWS)
    })
    onBatch()
    cursor = b.lastRowid
    if (b.done) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** Both stores as rows to compare: every column, payload parsed, ISO times masked. */
function dump(): { sessions: unknown[]; prompts: unknown[] } {
  const db = getDb()!
  const mask = (v: unknown) => (typeof v === 'string' ? v.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, '<time>') : v)
  const sessions = (db.prepare('SELECT * FROM sessions ORDER BY claude_session_id').all() as Array<Record<string, unknown>>).map((row) => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(row)) {
      if (k === 'payload' && typeof v === 'string') out[k] = JSON.parse(mask(v.trimEnd()) as string)
      else if (k === 'status_revision') continue
      else out[k] = mask(v)
    }
    return out
  })
  const prompts = db.prepare('SELECT claude_session_id, field, body, sha256 FROM session_prompts ORDER BY claude_session_id, field').all()
  return { sessions, prompts }
}

describe('the strip pass beside random writes, on a store of a real user\'s size', () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}: the same rows as the pass before it, and no lock taken on the stripped store`, async () => {
      const { ops, olderBuildIds } = opsOf(seed)
      const per = Math.ceil(ops.length / (OLD_SHAPE_ROWS / BATCH_ROWS))
      const run = async (pass: (onBatch: () => void) => Promise<void>) => {
        await reopen()
        let next = 0
        let chain = Promise.resolve()
        // After each batch the next few operations are asked for: they wait for the write lock
        // with the pass's next batch.
        await pass(() => {
          const these = ops.slice(next, next + per)
          next += these.length
          chain = chain.then(async () => { for (const op of these) await apply(op) })
        })
        await chain
        for (const op of ops.slice(next)) await apply(op)
      }
      await run(async (onBatch) => { await runPromptPass('strip', { batchRows: BATCH_ROWS, onBatch }) })
      // Every row the store held with a text was moved, but those an older build wrote during the pass.
      const leftWithText = getDb()!.prepare(`SELECT claude_session_id FROM sessions WHERE ${HAS_PROMPT_TEXT}`).pluck().all() as string[]
      expect(leftWithText.filter((id) => !olderBuildIds.has(id)), 'rows the pass left with a text').toEqual([])
      // The next open: the rows a build before the split wrote during the pass are moved now.
      await runPromptPass('strip', { batchRows: BATCH_ROWS })
      const settled = await runPromptPass('strip', { batchRows: BATCH_ROWS })
      expect(settled.batches, 'a stripped store: no batch takes the write lock').toBe(0)
      const now = dump()

      await run(modelPass)
      await modelPass(() => {})
      const before = dump()

      // This pass alone on the store as built: each batch moves at most its batch of rows.
      await reopen()
      const batches: Array<{ rows: number; ms: number }> = []
      await runPromptPass('strip', { batchRows: BATCH_ROWS, onBatch: (b) => batches.push({ rows: b.rows, ms: b.ms }) })
      console.info(`seed ${seed}: ${ops.length} operations; this pass alone ${batches.length} batches, ${batches.reduce((n, b) => n + b.rows, 0)} rows, longest ${Math.max(...batches.map((b) => b.ms)).toFixed(1)} ms`)
      expect(batches.every((b) => b.rows <= BATCH_ROWS)).toBe(true)
      expect(now.sessions.length).toBe(before.sessions.length)
      for (let i = 0; i < now.sessions.length; i++) expect(now.sessions[i], `row ${i}`).toEqual(before.sessions[i])
      expect(now.prompts).toEqual(before.prompts)
    }, 900_000)
  }
})
