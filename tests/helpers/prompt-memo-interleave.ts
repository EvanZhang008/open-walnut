/**
 * Random interleavings of row writes to one session, from two processes, checked after each step
 * against a model that keeps no hash (tests/core/session-prompt-memo-interleave*.test.ts).
 *
 * The prompt hash memo (src/core/session-prompts.ts promptSha256) keeps the sha256 of the last
 * three texts a process hashed. Each process has its own memo and its own connection, so a write
 * here may follow a write there that this memo never saw. The steps mix status writes, a new text,
 * the same text again (an equal copy, another string object), the row's first text back, a rename
 * and a delete with a new row of the same id. Texts come from a small pool: equal texts, more than
 * three different ones (each push the others out of the memo), two of one length that differ only
 * in their last character (a memo keyed by less than the whole text answers the wrong hash), and
 * one over 1,048,576 characters (never kept). A run sets where texts live: the strip gate open (in
 * the prompt table, as on the Mac) or closed (in the row's payload).
 *
 * A plan is the steps with their expected row: the model applies each step to plain values, so
 * it says what any correct store holds after it, memo or not.
 */
import { Buffer } from 'node:buffer'

/** mulberry32: a small seeded generator, the same steps for the same seed on every machine. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The texts, the same in both processes. 0 is the row's first spawn prompt, 1 its first persona. */
export const POOL_SIZE = 9
export const FIRST_SPAWN = 0
export const FIRST_PERSONA = 1
export const BIG = 8
const SIZES = [24_000, 18_000, 30_000, 30_000, 26_000, 22_000, 28_000, 20_000]

/** Pool text `i` built anew: an equal text is another string object each call (no shared instance). */
export function poolText(i: number): string {
  if (i === BIG) return Buffer.from(`big:`.padEnd(8, '-') + 'z'.repeat(1024 * 1024 + 64), 'utf8').toString('utf8')
  // 4 is 2 with its last character changed: the same length, the same start.
  if (i === 4) return Buffer.from(poolText(2).slice(0, -1) + '!', 'utf8').toString('utf8')
  // 2 and 3 have the same contents: a write of one after the other is the same text.
  const tag = i === 3 ? 2 : i
  const unit = `text ${tag} line\n`
  return Buffer.from(`t${tag}:`.padEnd(8, '-') + unit.repeat(Math.ceil(SIZES[i]! / unit.length)), 'utf8').toString('utf8')
}

/** Which texts have the same contents (the model compares contents, never objects). */
export function sameText(a: number | undefined, b: number | undefined): boolean {
  const c = (i: number | undefined) => (i === 3 ? 2 : i)
  return c(a) === c(b)
}

export type Field = 'spawn' | 'persona'
export type Step =
  | { by: Side; kind: 'status'; id: string; status: string; activity: string }
  | { by: Side; kind: 'text'; id: string; field: Field; text: number }
  | { by: Side; kind: 'clear'; id: string; field: Field }
  | { by: Side; kind: 'same'; id: string; activity: string; spawn: number | null }
  | { by: Side; kind: 'rename'; id: string; to: string }
  | { by: Side; kind: 'recreate'; id: string; spawn: number | null; status: string; activity: string }
export type Side = 'here' | 'there'

/** The row as any correct store holds it after a step. Texts by pool index (contents compared). */
export interface Expected { id: string; gone: string | null; status: string; activity: string; spawn: number | null; persona: number | null }

const IDS = ['memo-a', 'memo-b']
const STATUSES = ['running', 'idle', 'stopped']
const ACTIVITIES = ['thinking', 'tool', 'waiting', 'none']

/** The first row both runs start from (created before step 1). */
export function firstRow(): Expected {
  return { id: IDS[0]!, gone: null, status: 'running', activity: 'none', spawn: FIRST_SPAWN, persona: FIRST_PERSONA }
}

/** `steps` steps for `seed`, each with the row it leaves. */
export function plan(seed: number, steps: number): Array<{ step: Step; expect: Expected }> {
  const r = seeded(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  let row = firstRow()
  const out: Array<{ step: Step; expect: Expected }> = []
  // The text each side last wrote to each field: writing it again after the other side wrote
  // another is the case a memo that stood for the row would get wrong.
  const last: Record<Side, Partial<Record<Field, number>>> = { here: {}, there: {} }
  for (let i = 0; i < steps; i++) {
    const by: Side = r() < 0.5 ? 'here' : 'there'
    const roll = r()
    let step: Step
    const next: Expected = { ...row, gone: null }
    if (roll < 0.28) {
      step = { by, kind: 'status', id: row.id, status: pick(STATUSES), activity: pick(ACTIVITIES) }
      next.status = step.status; next.activity = step.activity
    } else if (roll < 0.52) {
      // A text of the pool: the one this side wrote last a third of the time, the row's first text
      // back a fifth of the rest.
      const field: Field = r() < 0.7 ? 'spawn' : 'persona'
      const mine = last[by][field]
      const again = mine !== undefined && r() < 0.35
      const back = r() < 0.2
      const text = again ? mine : back ? (field === 'spawn' ? FIRST_SPAWN : FIRST_PERSONA) : Math.floor(r() * POOL_SIZE)
      last[by][field] = text
      step = { by, kind: 'text', id: row.id, field, text }
      if (field === 'spawn') next.spawn = text; else next.persona = text
    } else if (roll < 0.6) {
      const field: Field = r() < 0.7 ? 'spawn' : 'persona'
      step = { by, kind: 'clear', id: row.id, field }
      if (field === 'spawn') next.spawn = null; else next.persona = null
    } else if (roll < 0.78) {
      // A status write that hands the spawn prompt it holds again (an equal copy).
      step = { by, kind: 'same', id: row.id, activity: pick(ACTIVITIES), spawn: row.spawn }
      next.activity = step.activity
    } else if (roll < 0.9) {
      const to = IDS.find((id) => id !== row.id)!
      step = { by, kind: 'rename', id: row.id, to }
      next.id = to; next.gone = row.id
    } else {
      // The new row has no spawn prompt a third of the time.
      step = { by, kind: 'recreate', id: row.id, spawn: r() < 0.33 ? null : Math.floor(r() * POOL_SIZE), status: pick(STATUSES), activity: pick(ACTIVITIES) }
      next.spawn = step.spawn; next.persona = null; next.status = step.status; next.activity = step.activity
    }
    out.push({ step, expect: next })
    row = next
  }
  return out
}

/** What applies a step: session-tracker's own writers (here, or in the other process). */
export interface Writers {
  // Method signatures: session-tracker's own (narrower) parameter types pass as these.
  createSessionRecord(id: string, taskId: string, project: string, cwd?: string, extra?: Record<string, unknown>): Promise<unknown>
  updateSessionRecord(id: string, updates: Record<string, unknown>): Promise<unknown>
  renameSessionId(from: string, to: string): Promise<unknown>
  deleteSessionRecords(ids: Set<string>, reason?: string): Promise<number>
}

export async function createFirstRow(w: Writers): Promise<void> {
  const row = firstRow()
  await w.createSessionRecord(row.id, 'task-memo', 'proj', '/tmp', { appliedAppendSystemPrompt: poolText(FIRST_SPAWN), profile: { systemPrompt: poolText(FIRST_PERSONA) } })
  await w.updateSessionRecord(row.id, { process_status: row.status, activity: row.activity })
}

export async function applyStep(w: Writers, step: Step): Promise<void> {
  switch (step.kind) {
    case 'status':
      await w.updateSessionRecord(step.id, { process_status: step.status, activity: step.activity })
      return
    case 'text':
      await w.updateSessionRecord(step.id, step.field === 'spawn' ? { appliedAppendSystemPrompt: poolText(step.text) } : { profile: { systemPrompt: poolText(step.text) } })
      return
    case 'clear':
      // The key present with no value: the field is cleared (a JSON step drops undefined, so it is set here).
      await w.updateSessionRecord(step.id, step.field === 'spawn' ? { appliedAppendSystemPrompt: undefined } : { profile: undefined })
      return
    case 'same':
      await w.updateSessionRecord(step.id, { activity: step.activity, ...(step.spawn === null ? {} : { appliedAppendSystemPrompt: poolText(step.spawn) }) })
      return
    case 'rename':
      await w.renameSessionId(step.id, step.to)
      return
    case 'recreate':
      await w.deleteSessionRecords(new Set([step.id]), 'memo-interleave')
      await w.createSessionRecord(step.id, 'task-memo', 'proj', '/tmp', step.spawn === null ? {} : { appliedAppendSystemPrompt: poolText(step.spawn) })
      await w.updateSessionRecord(step.id, { process_status: step.status, activity: step.activity })
      return
  }
}

// ── The other process ─────────────────────────────────────────────────────────

/**
 * Another process on the same store: its own connection and its own memo (on or off as asked),
 * applying the steps it is sent over stdin, one JSON line each, and answering each on stdout.
 */
export interface Other { run: (what: Step | 'first') => Promise<void>; close: () => Promise<void> }

export type Gate = 'open' | 'closed'

/** The child's Walnut API: a port nothing listens on (tests/AGENTS.md: a spawned child names its server). */
const NO_SERVER = 'http://127.0.0.1:9'

export async function startOther(root: string, home: string, memo: boolean, gate: Gate): Promise<Other> {
  const { spawn } = await import('node:child_process')
  const { createInterface } = await import('node:readline')
  const path = await import('node:path')
  const mod = (p: string) => JSON.stringify(path.join(root, p))
  const child = spawn(process.execPath, ['-e', `
    const sdb = await import(${mod('src/core/session-db.ts')})
    const sp = await import(${mod('src/core/session-prompts.ts')})
    const st = await import(${mod('src/core/session-tracker.ts')})
    const h = await import(${mod('tests/helpers/prompt-memo-interleave.ts')})
    ${gate === 'open' ? 'sdb.letPromptTextsLeavePayload()' : 'sdb.keepPromptTextsInPayload()'}
    sp._keepPromptHashesForTesting(${memo})
    const { createInterface } = await import('node:readline')
    const say = (o) => process.stdout.write('@@' + JSON.stringify(o) + '\\n')
    say({ ready: true })
    for await (const line of createInterface({ input: process.stdin })) {
      if (!line) continue
      const what = JSON.parse(line)
      if (what === 'close') { sdb.closeDb(); say({ closed: true }); process.exit(0) }
      try { what === 'first' ? await h.createFirstRow(st) : await h.applyStep(st, what); say({ ok: true }) }
      catch (err) { say({ ok: false, error: String(err && err.stack || err) }) }
    }
  `], { env: { ...process.env, OPEN_WALNUT_HOME: home, NODE_ENV: 'test', OPEN_WALNUT_API_URL: NO_SERVER }, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += String(d); if (stderr.length > 20_000) stderr = stderr.slice(-20_000) })
  const answers: Array<(o: Record<string, unknown>) => void> = []
  const early: Array<Record<string, unknown>> = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.startsWith('@@')) return
    const o = JSON.parse(line.slice(2)) as Record<string, unknown>
    const take = answers.shift()
    if (take) take(o); else early.push(o)
  })
  let exited: string | null = null
  child.on('exit', (code, signal) => { exited = `exit ${code} ${signal ?? ''}`; for (const a of answers.splice(0)) a({ ok: false, error: `the other process ended (${exited}): ${stderr}` }) })
  const next = () => new Promise<Record<string, unknown>>((resolve) => {
    const o = early.shift()
    if (o) resolve(o)
    else if (exited) resolve({ ok: false, error: `the other process ended (${exited}): ${stderr}` })
    else answers.push(resolve)
  })
  const ready = await next()
  if (!ready.ready) throw new Error(`the other process did not start: ${String(ready.error ?? '')} ${stderr}`)
  return {
    run: async (what) => {
      child.stdin.write(JSON.stringify(what) + '\n')
      const o = await next()
      if (!o.ok) throw new Error(`the other process failed ${JSON.stringify(what)}: ${String(o.error)}`)
    },
    close: async () => {
      if (exited) return
      child.stdin.write(JSON.stringify('close') + '\n')
      await next()
    },
  }
}

// ── One run ──────────────────────────────────────────────────────────────────

/** What a run reads back: the store's row after each step, by what a reader of it gets. */
export interface Read {
  getSessionByClaudeId: (id: string) => Promise<{ process_status?: string; activity?: string; appliedAppendSystemPrompt?: string; profile?: { systemPrompt?: string } } | null>
  /** Every prompt row as stored, read on a connection of its own: its body and its sha256 column. */
  promptRows: () => Array<{ claude_session_id: string; field: string; body: string; sha256: string }>
  /** The sha256 of a text, computed with no memo. */
  sha256: (text: string) => string
}

/** A text read back, named by the pool text it equals (by contents), or by its length. */
function nameOf(text: string | undefined, pool: string[]): string {
  if (text === undefined) return 'none'
  const i = pool.findIndex((p) => p === text)
  return i < 0 ? `other(${text.length})` : `t${i === 3 ? 2 : i}`
}
const named = (i: number | null): string => (i === null ? 'none' : `t${i === 3 ? 2 : i}`)

/**
 * Runs `steps` of `seed`'s plan, each by its side, and returns what was read after each step and
 * every step where it differed from the model (empty when the store did what the model did).
 */
export async function runPlan(opts: {
  seed: number; steps: number; here: Writers; other: Other; read: Read; onHereWrite?: (on: boolean) => void
}): Promise<{ seen: string[]; wrong: string[] }> {
  const pool = Array.from({ length: POOL_SIZE }, (_, i) => poolText(i))
  const seen: string[] = []
  const wrong: string[] = []
  await opts.other.run('first')
  const check = async (label: string, want: Expected): Promise<void> => {
    const rec = await opts.read.getSessionByClaudeId(want.id)
    const got = rec
      ? `${want.id} ${rec.process_status}/${rec.activity} spawn=${nameOf(rec.appliedAppendSystemPrompt, pool)} persona=${nameOf(rec.profile?.systemPrompt, pool)}`
      : `${want.id} missing`
    const expected = `${want.id} ${want.status}/${want.activity} spawn=${named(want.spawn)} persona=${named(want.persona)}`
    seen.push(got)
    if (got !== expected) wrong.push(`${label}: read ${got}, the model ${expected}`)
    if (want.gone && await opts.read.getSessionByClaudeId(want.gone)) wrong.push(`${label}: ${want.gone} still reads after its rename`)
    for (const row of opts.read.promptRows()) {
      if (row.sha256 !== opts.read.sha256(row.body)) wrong.push(`${label}: the prompt row ${row.claude_session_id}/${row.field} has a sha256 that is not its body's`)
    }
  }
  await check('the first row', firstRow())
  const steps = plan(opts.seed, opts.steps)
  for (const [i, { step, expect }] of steps.entries()) {
    if (step.by === 'there') await opts.other.run(step)
    else {
      opts.onHereWrite?.(true)
      try { await applyStep(opts.here, step) } finally { opts.onHereWrite?.(false) }
    }
    const what = step.kind === 'text' ? ` ${step.field} t${step.text}` : step.kind === 'clear' ? ` ${step.field}` : ''
    await check(`seed ${opts.seed} step ${i + 1} (${step.by} ${step.kind}${what})`, expect)
  }
  return { seen, wrong }
}

// ── A seed, memo on or off ──────────────────────────────────────────────────

/** What a test file hands in: its (mocked) store modules and its home. */
export interface Store {
  root: string
  home: string
  tracker: Writers & { _resetSessionTrackerForTesting(): void }
  closeDb(): void
  letPromptTextsLeavePayload(): void
  keepPromptTextsInPayload(): void
  keepHashes(on: boolean): void
  read: Read
}

/** A store emptied: the other process closed, this one's connection closed, the home removed. */
export function seedRunner(store: Store) {
  let other: Other | null = null
  const fresh = async (gate: Gate = 'open'): Promise<void> => {
    await other?.close()
    other = null
    store.closeDb()
    store.tracker._resetSessionTrackerForTesting()
    const fsp = await import('node:fs/promises')
    await fsp.rm(store.home, { recursive: true, force: true })
    await fsp.mkdir(store.home, { recursive: true })
    if (gate === 'open') store.letPromptTextsLeavePayload(); else store.keepPromptTextsInPayload()
  }
  return {
    fresh: () => fresh(),
    /** One seed with the memo on or off in both processes, the strip gate open or closed in both. */
    async run(seed: number, steps: number, memo: boolean, gate: Gate, onHereWrite?: (on: boolean) => void) {
      await fresh(gate)
      store.keepHashes(memo)
      other = await startOther(store.root, store.home, memo, gate)
      try { return await runPlan({ seed, steps, here: store.tracker, other, read: store.read, onHereWrite }) } finally { await fresh(); store.keepHashes(true) }
    },
  }
}
