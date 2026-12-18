/**
 * The strip pass that finds its rows off the loop thread (session-prompt-jobs.ts runPromptPass,
 * session-db.ts promptPassRowidsOffLoop) leaves a store of a real user's size as the rules of the
 * split say each row must end, with renames, deletes and writes landing between its batches.
 *
 * The store: tests/helpers/real-size-home.ts fillSessions (8,344 rows, made-up texts), then a few
 * hundred rows given their texts back in the payload, as a build before the split writes them
 * (some with no prompt_text_refs column value, as such a build leaves it), the row with the
 * largest rowid among them.
 *
 * The expected end is computed apart from the store's code: the rows as stored before the pass,
 * read with plain SQL (each row's title and texts, the payload's text first, else the prompt table's),
 * with each operation applied to that list as the rules say (a rename carries the row to its new id,
 * a delete removes it, a write sets its title or its text). After the pass and the next open's,
 * every row is checked against it: its title, its texts in the prompt table and none in its payload,
 * a stub of each text with the text's size, and for a row no operation touched, every other column
 * and every other payload field as it was.
 *
 * The cases between the list's read and a batch happen in every seed, each asserted from inside the
 * batch that reaches the row (its transaction, so the row as that batch sees it): a listed row given
 * a new title by a build before the split (its text stays in the payload: the batch moves it and
 * keeps the title), given a new text by this server (its writer moved the text: the batch passes the
 * row by), deleted, renamed, and deleted with a new row taking its rowid (the batch handles the new
 * row by its own id). Batches are cut by rows only (no time budget), so every
 * run of a seed has the same batches; half the random operations pick a listed row still ahead.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-strip-random'))

import { WALNUT_HOME } from '../../src/constants.js'
import type { Database } from '../../src/lib/sqlite.js'
import {
  closeDb, getDb, keepPromptTextsInPayload, letPromptTextsLeavePayload, promptPassRowidsOffLoop, PROMPT_TEXT_REFS_COLUMN, type PromptBatch,
} from '../../src/core/session-db.js'
import { HAS_PROMPT_TEXT } from '../../src/core/session-prompts.js'
import { runPromptPass } from '../../src/core/session-prompt-jobs.js'
import {
  _dropSessionStoreCacheForTesting, _resetSessionTrackerForTesting, createSessionRecord, deleteSessionRecords, listSessions, renameSessionId, updateSessionRecord,
} from '../../src/core/session-tracker.js'
import { settleBackgroundWork } from '../helpers/background-work.js'
import { fillSessions, rng, text } from '../helpers/real-size-home.js'

const SEEDS = [1218, 31337, 4242]
const OLD_SHAPE_ROWS = 400
const RANDOM_OPS_PER_BATCH = 16
const BATCH_ROWS = 25
/** No time budget: a batch is cut by its rows only, so a seed's batches are the same every run. */
const NO_TIME_CUT_MS = 1e9

let file = ''
let ids: string[] = []

/** The store file as built, before any pass (its WAL checkpointed into it). */
const snapshot = () => `${file}.before`

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  ids = await fillSessions()
  file = getDb()!.name
  // A build before the split writes these rows: their texts back in the payload. The row with the
  // largest rowid among them, for a new row to take its rowid once it is deleted.
  const last = getDb()!.prepare('SELECT claude_session_id FROM sessions ORDER BY rowid DESC LIMIT 1').pluck().get() as string
  keepPromptTextsInPayload()
  const r = rng(7)
  const picked = new Set<number>([ids.indexOf(last)])
  while (picked.size < OLD_SHAPE_ROWS) picked.add(Math.floor(r() * ids.length))
  for (const i of picked) await updateSessionRecord(ids[i]!, { appliedAppendSystemPrompt: `older build ${i}\n${text(r, 3000)}` })
  // Some of them as such a build leaves the column: unset.
  getDb()!.prepare(`UPDATE sessions SET ${PROMPT_TEXT_REFS_COLUMN} = NULL WHERE rowid % 3 = 0 AND ${HAS_PROMPT_TEXT}`).run()
  letPromptTextsLeavePayload()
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
  // The store's snapshot read again, as a server holds it before its pass.
  _dropSessionStoreCacheForTesting()
  await listSessions()
  // The gate opened: writes leave only the stubs.
  letPromptTextsLeavePayload()
}

// ── The expected end, apart from the store's code ──────────────────────────

/** A row as the rules see it: its title and its two texts. */
interface Expected { title: string | null; spawn?: string; persona?: string }
type Raw = Record<string, unknown>

const parse = (payload: unknown): Record<string, any> => (typeof payload === 'string' && payload !== '' ? JSON.parse(payload.trimEnd()) : {})

/** Every row as stored, read with plain SQL: its columns, its parsed payload, and its rows of the prompt table. */
function rawRows(db: Database): Map<string, { row: Raw; payload: Record<string, any>; table: Record<string, string> }> {
  const out = new Map<string, { row: Raw; payload: Record<string, any>; table: Record<string, string> }>()
  for (const row of db.prepare('SELECT rowid AS rid, * FROM sessions').all() as Raw[]) out.set(String(row.claude_session_id), { row, payload: parse(row.payload), table: {} })
  for (const p of db.prepare('SELECT claude_session_id AS sid, field, body FROM session_prompts').all() as Array<{ sid: string; field: string; body: string }>) {
    const at = out.get(p.sid)
    if (at) at.table[p.field] = p.body
  }
  return out
}

/** What each row holds now by the rules: the payload's text while it holds one (it is the newest), else the table's. */
function expectedOf(rows: ReturnType<typeof rawRows>): Map<string, Expected> {
  const out = new Map<string, Expected>()
  for (const [id, r] of rows) {
    const spawn = typeof r.payload.appliedAppendSystemPrompt === 'string' ? r.payload.appliedAppendSystemPrompt : r.table.appliedAppendSystemPrompt
    const persona = typeof r.payload.profile?.systemPrompt === 'string' ? r.payload.profile.systemPrompt : r.table['profile.systemPrompt']
    out.set(id, { title: (r.row.title as string | null) ?? null, ...(spawn !== undefined ? { spawn } : {}), ...(persona !== undefined ? { persona } : {}) })
  }
  return out
}

/** The payload without its texts and stubs: what a strip leaves as it was. */
function withoutPrompts(payload: Record<string, any>): Record<string, any> {
  const out = { ...payload }
  delete out.appliedAppendSystemPrompt
  delete out.appliedAppendSystemPromptRef
  if (out.profile && typeof out.profile === 'object') {
    const profile = { ...out.profile }
    delete profile.systemPrompt
    delete profile.systemPromptRef
    out.profile = profile
  }
  return out
}

/** Every difference of the store from the expected end, as lines (none: it is right). */
function differences(expected: ReadonlyMap<string, Expected>, before: ReturnType<typeof rawRows>, untouched: ReadonlySet<string>): string[] {
  const now = rawRows(getDb()!)
  const out: string[] = []
  for (const id of expected.keys()) if (!now.has(id)) out.push(`${id}: missing`)
  for (const [id, r] of now) {
    const want = expected.get(id)
    if (!want) { out.push(`${id}: a row the operations do not leave`); continue }
    if ((r.row.title ?? null) !== want.title) out.push(`${id}: title ${JSON.stringify(r.row.title)}, expected ${JSON.stringify(want.title)}`)
    for (const [key, field, text, ref] of [
      ['spawn', 'appliedAppendSystemPrompt', r.payload.appliedAppendSystemPrompt, r.payload.appliedAppendSystemPromptRef],
      ['persona', 'profile.systemPrompt', r.payload.profile?.systemPrompt, r.payload.profile?.systemPromptRef],
    ] as const) {
      const w = want[key]
      if (typeof text === 'string') out.push(`${id}: ${field} still in its payload`)
      if (r.table[field] !== w) out.push(`${id}: ${field} in the table ${r.table[field] === undefined ? 'none' : `${r.table[field].length} chars`}, expected ${w === undefined ? 'none' : `${w.length} chars`}`)
      if (w !== undefined && (!ref || ref.bytes !== Buffer.byteLength(w, 'utf8') || ref.inline)) out.push(`${id}: ${field}'s stub ${JSON.stringify(ref)} does not stand for its text (${Buffer.byteLength(w, 'utf8')} bytes)`)
    }
    if (untouched.has(id)) {
      const was = before.get(id)!
      for (const [k, v] of Object.entries(r.row)) {
        if (k === 'payload' || k === PROMPT_TEXT_REFS_COLUMN) continue
        if (v !== was.row[k]) out.push(`${id}: column ${k} ${JSON.stringify(v)}, was ${JSON.stringify(was.row[k])}`)
      }
      try { expect(withoutPrompts(r.payload)).toEqual(withoutPrompts(was.payload)) } catch { out.push(`${id}: its payload changed beside its prompts`) }
    }
  }
  return out
}

// ── The operations ─────────────────────────────────────────────────────────

/** A case between the list's read and the batch that reaches its row, asserted inside that batch. */
interface Race { kind: 'title' | 'prompt' | 'delete' | 'rename' | 'reuse'; rowid: number; id: string; to?: string; value?: string; landed?: boolean; handled?: boolean }

describe('the strip pass beside random writes, on a store of a real user\'s size', () => {
  for (const seed of SEEDS) {
    it(`seed ${seed}: every row ends as the rules say, and each case between the list and its batch happened`, async () => {
      await reopen()
      const db = getDb()!
      const before = rawRows(db)
      const expected = expectedOf(before)
      const untouched = new Set(expected.keys())
      const r = rng(seed)
      // The rows the pass lists, as it lists them (nothing writes between this read and its own).
      const listed = await promptPassRowidsOffLoop('strip')
      const idAt = new Map<number, string>([...before].map(([id, v]) => [Number(v.row.rid), id]))
      const maxRowid = Math.max(...idAt.keys())
      expect(listed.at(-1), 'the row with the largest rowid is listed').toBe(maxRowid)
      const live = new Set(expected.keys())
      const reserved = new Set<string>()
      const olderBuild = new Set<string>()
      const touch = (id: string) => { untouched.delete(id); reserved.add(id) }

      // The model of each operation: what it does to the expected end.
      const model = {
        rename(from: string, to: string) { expected.set(to, expected.get(from)!); expected.delete(from); live.delete(from); live.add(to); if (olderBuild.delete(from)) olderBuild.add(to) },
        delete(id: string) { expected.delete(id); live.delete(id); olderBuild.delete(id) },
        title(id: string, title: string) { expected.get(id)!.title = title },
        prompt(id: string, prompt: string, older: boolean) { expected.get(id)!.spawn = prompt; if (older) olderBuild.add(id); else olderBuild.delete(id) },
      }
      const olderBuildWrite = async (fn: () => Promise<unknown>) => {
        keepPromptTextsInPayload()
        try { await fn() } finally { letPromptTextsLeavePayload() }
      }

      // The directed cases, one at a time, each started at a batch's end: it lands before the next batch.
      const races: Race[] = []
      let cursor = 0
      const aheadOf = (after: number, skip: number) => listed.filter((rid) => rid > after && rid !== maxRowid && idAt.has(rid) && live.has(idAt.get(rid)!) && !reserved.has(idAt.get(rid)!)).slice(skip)
      const pickAhead = (after: number) => { const c = aheadOf(after, 2 * BATCH_ROWS); return c[Math.floor(r() * c.length)] }
      const directed: Array<() => Promise<unknown> | null> = [
        () => {
          // Rowid reuse: the listed row with the largest rowid deleted, then a new row (an older build's, its text in the payload) takes that rowid.
          const id = idAt.get(maxRowid)!
          touch(id)
          const race: Race = { kind: 'reuse', rowid: maxRowid, id: `reuse-${seed}`, value: `reused rowid ${seed}\n${text(r, 2000)}` }
          races.push(race)
          model.delete(id)
          expected.set(race.id, { title: null, spawn: race.value })
          live.add(race.id)
          olderBuild.add(race.id)
          reserved.add(race.id)
          return deleteSessionRecords(new Set([id]), 'test: random strip').then(() => olderBuildWrite(() => createSessionRecord(race.id, '', 'demo', '/w', { appliedAppendSystemPrompt: race.value })))
        },
        ...(['title', 'prompt', 'delete', 'rename'] as const).map((kind) => () => {
          const rowid = pickAhead(cursor)
          if (rowid === undefined) return null
          const id = idAt.get(rowid)!
          touch(id)
          const race: Race = { kind, rowid, id }
          races.push(race)
          // A title an older build writes: the row keeps its text in the payload, and the batch moves
          // it with the new title (a write of this server past the gate moves the text itself).
          if (kind === 'title') { race.value = `race title ${seed}`; model.title(id, race.value); return olderBuildWrite(() => updateSessionRecord(id, { title: race.value })) }
          if (kind === 'prompt') { race.value = `race prompt ${seed}\n${text(r, 2000)}`; model.prompt(id, race.value, false); return updateSessionRecord(id, { appliedAppendSystemPrompt: race.value }) }
          if (kind === 'delete') { model.delete(id); return deleteSessionRecords(new Set([id]), 'test: random strip') }
          race.to = `${id}-race`; model.rename(id, race.to); reserved.add(race.to)
          return renameSessionId(id, race.to)
        }),
      ]
      let pending: Promise<unknown> | null = null
      let chain: Promise<unknown> = Promise.resolve()
      let opCount = 0
      const randomOps = () => {
        for (let i = 0; i < RANDOM_OPS_PER_BATCH; i++) {
          // Half among the listed rows still ahead of the pass, half among all.
          const ahead = r() < 0.5 ? aheadOf(cursor, BATCH_ROWS) : []
          const pool = ahead.length > 0 ? ahead.map((rid) => idAt.get(rid)!) : [...live].filter((id) => !reserved.has(id))
          const id = pool[Math.floor(r() * pool.length)]
          if (!id || !live.has(id)) continue
          untouched.delete(id)
          const x = r()
          const n = opCount++
          let op: () => Promise<unknown>
          if (x < 0.2) { const to = `${id}-r${n}`; model.rename(id, to); op = () => renameSessionId(id, to) }
          else if (x < 0.35) { model.delete(id); op = () => deleteSessionRecords(new Set([id]), 'test: random strip') }
          else if (x < 0.6) { const t = `title ${seed}-${n}`; model.title(id, t); op = () => updateSessionRecord(id, { title: t }) }
          else if (x < 0.8) { const p = `prompt ${seed}-${n}\n${text(r, 2000)}`; model.prompt(id, p, false); op = () => updateSessionRecord(id, { appliedAppendSystemPrompt: p }) }
          else { const p = `older build ${seed}-${n}\n${text(r, 2000)}`; model.prompt(id, p, true); op = () => olderBuildWrite(() => updateSessionRecord(id, { appliedAppendSystemPrompt: p })) }
          chain = chain.then(op)
        }
      }

      let batches = 0
      const passedRows: number[] = []
      await runPromptPass('strip', {
        batchRows: BATCH_ROWS,
        budgetMs: NO_TIME_CUT_MS,
        // Inside the batch's own transaction: each race whose row this batch reached, as the batch saw it.
        inBatch: (h, b) => {
          for (const race of races) {
            if (race.landed !== undefined || race.rowid <= cursor || race.rowid > b.lastRowid) continue
            const at = h.prepare('SELECT claude_session_id AS id, title FROM sessions WHERE rowid = ?').get(race.rowid) as { id: string; title: string | null } | undefined
            const body = h.prepare("SELECT body FROM session_prompts WHERE claude_session_id = ? AND field = 'appliedAppendSystemPrompt'").pluck().get(race.id) as string | undefined
            race.landed = race.kind === 'title' ? at?.id === race.id && at.title === race.value
              : race.kind === 'prompt' ? at?.id === race.id && body === race.value
              : race.kind === 'reuse' ? at?.id === race.id
              : at === undefined
            race.handled = race.kind === 'title' || race.kind === 'reuse' ? b.ids.includes(race.id) : !b.ids.includes(race.id) && !(race.to && b.ids.includes(race.to))
          }
          for (const rid of listed) if (rid > cursor && rid <= b.lastRowid && !b.ids.includes(idAt.get(rid) ?? '')) passedRows.push(rid)
        },
        onBatch: (b: PromptBatch) => {
          batches += 1
          cursor = b.lastRowid
          if (pending === null && directed.length > 0) {
            const next = directed.shift()!()
            if (next) pending = next.then(() => { pending = null })
          } else if (pending === null) randomOps()
        },
      })
      await pending
      await chain
      // Every listed row was reached by a batch, and each race happened before its batch and was handled by the rules.
      expect(races.map((x) => x.kind).sort()).toEqual(['delete', 'prompt', 'rename', 'reuse', 'title'])
      expect(races.filter((x) => !x.landed).map((x) => `${x.kind} at rowid ${x.rowid}`), 'a race that landed after its batch, or never').toEqual([])
      expect(races.filter((x) => !x.handled).map((x) => `${x.kind} at rowid ${x.rowid}`), 'a race the batch did not handle as the rules say').toEqual([])
      expect(passedRows.length, 'listed rows a batch passed by (moved or gone since the read)').toBeGreaterThanOrEqual(3)
      // The reused rowid holds the new row.
      expect(db.prepare('SELECT rowid FROM sessions WHERE claude_session_id = ?').pluck().get(`reuse-${seed}`)).toBe(maxRowid)
      // Every row the store held with a text was moved, but those an older build wrote during the pass.
      const leftWithText = db.prepare(`SELECT claude_session_id FROM sessions WHERE ${HAS_PROMPT_TEXT}`).pluck().all() as string[]
      expect(leftWithText.filter((id) => !olderBuild.has(id)), 'rows the pass left with a text').toEqual([])
      // The next open: the rows a build before the split wrote during the pass are moved now.
      await runPromptPass('strip', { batchRows: BATCH_ROWS })
      const settled = await runPromptPass('strip', { batchRows: BATCH_ROWS })
      expect(settled.batches, 'a stripped store: no batch takes the write lock').toBe(0)
      const diff = differences(expected, before, untouched)
      console.info(`seed ${seed}: ${batches} batches, ${opCount} random operations, ${passedRows.length} listed rows passed by, races ${races.map((x) => `${x.kind}@${x.rowid}`).join(' ')}, ${untouched.size} rows untouched`)
      expect(diff.slice(0, 20), `${diff.length} rows differ from the expected end`).toEqual([])
    }, 900_000)
  }
})
