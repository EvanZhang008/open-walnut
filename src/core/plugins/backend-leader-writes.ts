/**
 * The leader's side of a placed plugin's writes (the experiment plugin_backend_on_host): route
 * `write` of the backend door (backend-leader-door.ts). The host a plugin's backend runs on sends
 * `{pluginId, call, args, opId, scope}` (plugin-write-forward.ts); this runs the same implementation
 * the plugin API runs for a plugin on this server (plugin-walnut-writes.ts, plugin-sync-writes.ts,
 * plugin-notice-writes.ts) as
 * that plugin, into this leader's stores. The door has already checked that the caller is the host the
 * plugin is held on now; nothing else about the request is trusted except the plugin's own claims
 * about itself (whether it keeps its tasks, whether it syncs), which only make its own writes stricter
 * or are checked here too.
 *
 * A repeated op id (the replica's resend after a lost answer) is answered from what was done, never
 * run twice. The answer is kept in memory for a while, and every write that went through is also kept
 * in the applied-ops ledger (offline-merge/ledger.ts, 30 days), so a resend after this leader
 * restarted is answered from there too (an answer too large or too secret to keep says that it went
 * through, and is never run again); a create is also idempotent on its own key. A write still running
 * when this leader stops holds its op id in the ledger's reservations (reserveOp, the shared path
 * the HTTP op-id middleware takes), so the stop marks it cut (ledger.ts markOpsCutByStop) and a resend
 * to the next leader is refused, never run a second time.
 * Route `write/status` says what became of an op id (`running`, `done` with its answer, or
 * `unknown`): the replica asks it before any resend, and while a long write runs past its wait.
 */
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { CUT_BY_STOP_DETAIL, lookupApplied, recordApplied, reserveOp, type LedgerKey, type LedgerOutcome } from '../offline-merge/ledger.js'
import { registerBackendLeaderRoute, type BackendCaller, type BackendLeaderAnswer, type BackendLeaderRoute } from './backend-leader-door.js'
import { PLUGIN_WRITES, type PluginWriteScope } from './plugin-walnut-writes.js'
import { SYNC_WRITES } from './plugin-sync-writes.js'
import { NOTICE_WRITES } from './plugin-notice-writes.js'
import { MAX_STAGED_CHARS, MAX_STAGED_TOTAL_CHARS, PART_CHARS, STAGE_IDLE_MS, decodeArgs } from './plugin-write-wire.js'

type Impl = (scope: PluginWriteScope, ...args: unknown[]) => Promise<unknown>

/** The implementation of `call`, looked up when it runs (one table each, never a copy of them). */
function implOf(call: string): Impl | undefined {
  const tables = [PLUGIN_WRITES, SYNC_WRITES, NOTICE_WRITES] as unknown as Array<Record<string, Impl>>
  for (const t of tables) if (Object.prototype.hasOwnProperty.call(t, call)) return t[call]
  return undefined
}

/** How long a finished call's answer is kept for a resend, and how many are kept. */
const KEEP_MS = 15 * 60_000
const KEEP_MAX = 2000

/** Each op id's call: its answer while it runs, and once settled the answer itself. */
const done = new Map<string, { at: number; answer: Promise<BackendLeaderAnswer>; settled?: BackendLeaderAnswer }>()

function remember(key: string, answer: Promise<BackendLeaderAnswer>): void {
  const now = Date.now()
  for (const [k, v] of done) {
    if (done.size < KEEP_MAX && now - v.at < KEEP_MS) break
    done.delete(k)
  }
  const entry: { at: number; answer: Promise<BackendLeaderAnswer>; settled?: BackendLeaderAnswer } = { at: now, answer }
  done.set(key, entry)
  void answer.then((a) => { entry.settled = a })
}

const opKey = (pluginId: string, call: string, opId: string) => `${pluginId}\u0000${call}\u0000${opId}`

/** The applied-ops ledger's row of a plugin write: by the host it came from, under its own op id. */
const ledgerKey = (from: BackendCaller, pluginId: string, call: string, opId: string): LedgerKey =>
  ({ hostKey: from.hostKey, home: WALNUT_HOME, opId: `plugin-backend:${pluginId}:${call}:${opId}` })

/** What the ledger says a write that went through answered (after a restart of this leader), or null. */
function fromLedger(key: LedgerKey): BackendLeaderAnswer | null {
  const row = lookupApplied(key)
  // Still running when the leader stopped: it may have applied in part; never run again.
  if (row?.outcome === 'cut') return { status: 409, json: { error: row.detail ?? CUT_BY_STOP_DETAIL, code: 'op_cut_by_restart' } }
  if (!row || row.outcome !== 'applied') return null
  if (row.body !== undefined) {
    try { return { status: 200, json: JSON.parse(row.body) as Record<string, unknown> } } catch { /* below */ }
  }
  return { status: 409, json: { error: 'this write went through on the leader already; its answer was not kept, and it is never run again', code: 'applied_answer_not_kept' } }
}

const routeOf = (call: string) => `plugin-backend ${call}`

/** Keep a write that went through in the ledger, so a resend after a restart is never run again. */
function keepApplied(key: LedgerKey, call: string, answer: BackendLeaderAnswer): LedgerOutcome | null {
  if (answer.status !== 200) return null
  const outcome: LedgerOutcome = { outcome: 'applied', status: 200, body: JSON.stringify(answer.json), source: 'http', route: routeOf(call) }
  recordApplied(key, outcome)
  return outcome
}
const opIdOf = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null)

/** The error as the plugin's own call would have thrown it: message, name, code and its plain fields. */
function failure(err: unknown): BackendLeaderAnswer {
  const e = err instanceof Error ? err : new Error(String(err))
  const fields: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(e)) {
    if (k !== 'code' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) fields[k] = v
  }
  const code = (e as { code?: unknown }).code
  return { status: 422, json: { error: e.message, name: e.name, ...(typeof code === 'string' ? { code } : {}), fields } }
}

/** Whether the plugin's manifest on this leader keeps its tasks (it is held here, discovered, not run). */
async function leaderKeepsTasks(pluginId: string): Promise<boolean> {
  try {
    const [{ registry }, { pluginsKeepingTasks }] = await Promise.all([import('../integration-registry.js'), import('../integration-loader.js')])
    return pluginsKeepingTasks(registry).has(pluginId)
  } catch {
    return false
  }
}

async function execute(pluginId: string, call: string, args: unknown[], claim: { keepsTasks?: unknown; syncs?: unknown }): Promise<BackendLeaderAnswer> {
  const impl = implOf(call)!
  const needsKeeps = call === 'tasks.create' || call === 'tasks.keepInPlugin'
  const scope: PluginWriteScope = {
    pluginId,
    keepsTasks: claim.keepsTasks === true || (needsKeeps && await leaderKeepsTasks(pluginId)),
    syncs: async () => {
      if (claim.syncs === true) return true
      const { pluginSyncs } = await import('../private-tasks/visibility.js')
      return pluginSyncs(pluginId)
    },
  }
  try {
    return { status: 200, json: { result: await impl(scope, ...args) } }
  } catch (err) {
    return failure(err)
  }
}

/** The staged parts of writes too big for one request (plugin-write-wire.ts), by plugin and op id. */
const staged = new Map<string, { count: number; parts: Array<string | undefined>; chars: number; at: number }>()
let stagedChars = 0

function dropStaged(key: string): void {
  const s = staged.get(key)
  if (!s) return
  stagedChars -= s.chars
  staged.delete(key)
}

function sweepStaged(now: number): void {
  for (const [k, v] of staged) if (now - v.at > STAGE_IDLE_MS) dropStaged(k)
}

/** One part of a write's arguments: kept until the write that names its parts, or STAGE_IDLE_MS with none. */
export const backendWritePartRoute: BackendLeaderRoute = async ({ pluginId, body }) => {
  const opId = opIdOf(body.opId)
  const { index, count, data } = body as { index?: unknown; count?: unknown; data?: unknown }
  if (!opId || !Number.isInteger(count) || !Number.isInteger(index) || typeof data !== 'string') return { status: 400, json: { error: 'a part names its op id, index, count and data' } }
  const n = count as number, i = index as number
  if (n < 1 || n * PART_CHARS > MAX_STAGED_CHARS + PART_CHARS || i < 0 || i >= n || data.length > PART_CHARS) {
    return { status: 413, json: { error: `a write's arguments are at most ${MAX_STAGED_CHARS / 1024 / 1024} MB as they cross`, code: 'too_large' } }
  }
  const now = Date.now()
  sweepStaged(now)
  const key = `${pluginId}\u0000${opId}`
  let s = staged.get(key)
  if (!s || s.count !== n) { dropStaged(key); s = { count: n, parts: new Array(n), chars: 0, at: now }; staged.set(key, s) }
  const before = s.parts[i]?.length ?? 0
  if (stagedChars - before + data.length > MAX_STAGED_TOTAL_CHARS) return { status: 503, json: { error: 'the leader holds as many staged writes as it takes now; try again in a moment', code: 'busy' } }
  s.parts[i] = data
  s.chars += data.length - before
  stagedChars += data.length - before
  s.at = now
  return { status: 200, json: { ok: true } }
}

/** The arguments of a write: its own, or its staged parts joined (null: not all of them are here). */
function argsOf(pluginId: string, opId: string | null, body: Record<string, unknown>): unknown[] | null | 'bad' {
  if (Array.isArray(body.args)) return body.args
  if (!opId || !Number.isInteger(body.parts)) return 'bad'
  sweepStaged(Date.now())
  const key = `${pluginId}\u0000${opId}`
  const s = staged.get(key)
  if (!s || s.count !== body.parts || s.parts.some((p) => p === undefined)) return null
  dropStaged(key)
  const args = JSON.parse(s.parts.join('')) as unknown
  return Array.isArray(args) ? args : 'bad'
}

export const backendWriteRoute: BackendLeaderRoute = async ({ from, pluginId, body }) => {
  const call = body.call
  if (typeof call !== 'string' || !implOf(call)) {
    return { status: 404, json: { error: `no such plugin write: ${String(call).slice(0, 80)}` } }
  }
  const claim = body.scope && typeof body.scope === 'object' ? body.scope as { keepsTasks?: unknown; syncs?: unknown } : {}
  const opId = opIdOf(body.opId)
  const key = opId ? opKey(pluginId, call, opId) : null
  const seen = key ? done.get(key) : undefined
  // Running or done: answered from it, never run twice. A failure (nothing written) runs again:
  // the same call after what failed is fixed; its status still reads until then.
  if (seen && (!seen.settled || seen.settled.status === 200)) return seen.answer
  // Not in memory (this leader restarted since): the ledger has every write that went through.
  const ledger = opId ? ledgerKey(from, pluginId, call, opId) : null
  const kept = !seen && ledger ? fromLedger(ledger) : null
  if (kept) return kept
  let args: ReturnType<typeof argsOf>
  try { args = argsOf(pluginId, opId, body) } catch { args = 'bad' }
  if (args === 'bad') return { status: 400, json: { error: 'args must be a list' } }
  if (args === null) return { status: 409, json: { error: 'some of this write\'s staged parts are not here (sent too long ago, or the leader restarted)', code: 'parts_missing' } }
  // Held in the ledger's reservations while it runs (a copy in this process is answered from `done`).
  const held = ledger ? reserveOp(ledger, { route: routeOf(call) }) : null
  // A copy whose first is still running here: its answer once it ends; a first that applied nothing
  // (it failed, so `done` let it run again) leaves this copy to run.
  if (held && !held.owner) {
    log.web.info('plugin backend write: a copy waits for its first copy, still running here', { pluginId, call, opId })
    return held.wait.then((first) => first
      ? fromLedger(ledger!) ?? { status: 409, json: { error: 'this write went through on the leader already; its answer was not kept, and it is never run again', code: 'applied_answer_not_kept' } }
      : backendWriteRoute({ from, pluginId, body }))
  }
  let answer: Promise<BackendLeaderAnswer>
  try {
    answer = execute(pluginId, call, decodeArgs(call, args), claim)
    if (key) remember(key, answer)
  } catch (err) {
    // Nothing ran: the id is free again, never held with no end.
    if (held?.owner) held.finish(null)
    throw err
  }
  if (ledger && held?.owner) void answer.then((a) => held.finish(keepApplied(ledger, call, a)), () => held.finish(null))
  return answer
}

/** What became of an op id: `running`, `done` (with the answer the write had), or `unknown`. */
export const backendWriteStatusRoute: BackendLeaderRoute = async ({ from, pluginId, body }) => {
  const opId = opIdOf(body.opId)
  if (!opId || typeof body.call !== 'string') return { status: 400, json: { error: 'a status read names the call and its op id' } }
  const seen = done.get(opKey(pluginId, body.call, opId))
  if (!seen) {
    const kept = fromLedger(ledgerKey(from, pluginId, body.call, opId))
    return { status: 200, json: kept ? { state: 'done', answer: kept } : { state: 'unknown' } }
  }
  if (!seen.settled) return { status: 200, json: { state: 'running' } }
  return { status: 200, json: { state: 'done', answer: seen.settled } }
}

/** Serve the plugins' writes on the leader's backend door, and their status. Returns their removal. */
/** Serve the write routes on the backend door; with `settlesOnly`, only write/status. Returns their removal. */
export function installBackendLeaderWrites(o: { settlesOnly?: boolean } = {}): () => void {
  const off = o.settlesOnly ? [registerBackendLeaderRoute('write/status', backendWriteStatusRoute, { settles: true })] : [
    registerBackendLeaderRoute('write', backendWriteRoute),
    registerBackendLeaderRoute('write/status', backendWriteStatusRoute, { settles: true }),
    registerBackendLeaderRoute('write/part', backendWritePartRoute),
  ]
  return () => { for (const f of off) f() }
}

export function _resetBackendWritesForTesting(): void {
  done.clear()
  staged.clear()
  stagedChars = 0
}
