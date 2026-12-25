/**
 * Which real reads of a card the private-card brake would refuse (src/core/org/card-read-brake.ts),
 * counted from the server's own request log before the brake ships.
 *
 *   bun scripts/card-read-replay.ts [--logs <dir>] [--server <url>] [--json]
 *
 * Run by hand on the machine the server runs on. It writes nothing and prints ids only: never a
 * title, a word of a card or a search query. From the day logs it keeps each answered GET of one card,
 * of a task's cards, or of a card's holder that names a session; what the rule needs it asks the
 * server for, by reads that settle, store and start nothing:
 *   GET /api/tasks?fields=list         the tasks, each with the ids of its sessions
 *   GET /api/v1/projects               where each project syncs
 *   GET /api/v1/threads/:id/holder     a card's task and the tasks it lists (needs the server's
 *                                      `tasks` field), each card once
 * Never the card routes (a read there first settles what waits on it) nor GET /api/sessions/:id (it may
 * correct the session's record). It imports nothing that opens a store: another process has it open.
 *
 * What it cannot know: tasks and cards are judged as they are now, not as they were; a list read is
 * judged by the task it names, not by the cards of tasks below it; the answers of writes and search
 * hits are not in the log; and a trigger check's task is not either, unless its line names one.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { CARD_READ_ALLOWS, cardRefusal, cardRelation, privateOf, type CardReadContext, type CardRefusal } from '../src/core/org/card-read-brake.js'
import { orgPlaces } from '../src/core/org/thread-follow.js'
import type { ProjectRecord, Task } from '../src/core/types.js'

export interface ReplayOptions { logs: string; server: string; json: boolean }
type Read = 'card' | 'list' | 'holder'
interface LoggedRead { at: string; read: Read; op: string; sid: string; caller: string; task?: string; node?: string; card?: string }
interface JudgedCard { holder: string; tasks: string[] }
interface Tally { requests: number; by_relation: Record<string, number>; by_why: Record<string, number> }
interface RefusedRead { at: string; op: string; read: Read; sid: string; reader: string; relation: string; holder: string; card: string; why: string }

const DAY_LOG = /^open-walnut-\d{4}-\d{2}-\d{2}\.log$/
/** One answered request, as request-logger.ts words it. */
const REQUEST = /^GET (\/api\/v1\/(?:tasks|threads)\/[^\s?]+)\S* \u2192 [23]\d\d \(/
const ROUTES: Array<[Read, RegExp]> = [
  ['card', /^\/api\/v1\/tasks\/([^/]+)\/threads\/([^/]+)$/],
  ['list', /^\/api\/v1\/tasks\/([^/]+)\/threads$/],
  ['holder', /^\/api\/v1\/threads\/()([^/]+)\/holder$/],
]
const CARD_ID = /^th-[a-f0-9]{6,32}$/
/** A segment that is an id and nothing else may be printed. */
const ID = /^[A-Za-z0-9._:-]{1,128}$/
const HEADERS = { 'x-walnut-caller': 'script:card-read-replay' }
const BUSY_TRIES = 3

export function optionsOf(args: readonly string[]): ReplayOptions {
  const out: ReplayOptions = { logs: path.join(os.homedir(), '.local/state/open-walnut/logs/server'), server: 'http://127.0.0.1:3456', json: false }
  for (let i = 0; i < args.length; i++) {
    const value = args[i + 1]
    if (args[i] === '--json') out.json = true
    else if (args[i] === '--logs' && value) { out.logs = value; i++ }
    else if (args[i] === '--server' && value) { out.server = value.replace(/\/+$/, ''); i++ }
    else throw new Error(`Unknown or incomplete argument ${args[i]}. Usage: bun scripts/card-read-replay.ts [--logs <dir>] [--server <url>] [--json]`)
  }
  return out
}

/** The card read a log line is, or null for any other line. */
function readOf(line: string): (Omit<LoggedRead, 'sid'> & { sid?: string }) | null {
  // Most lines are no such read: tell them apart before parsing.
  if (!line.includes('"GET /api/v1/t')) return null
  let e: Record<string, unknown>
  try { e = JSON.parse(line) as Record<string, unknown> } catch { return null }
  const url = REQUEST.exec(String(e.message ?? ''))?.[1]
  if (!url) return null
  const text = (k: string): string | undefined => (typeof e[k] === 'string' && e[k] ? e[k] as string : undefined)
  for (const [read, route] of ROUTES) {
    const m = route.exec(url)
    if (!m) continue
    const [node, card] = [m[1] || undefined, m[2]]
    return { at: text('time') ?? '-', read, op: text('op') ?? '-', caller: text('caller') ?? '-', sid: text('sid'), task: text('task'), node, card }
  }
  return null
}

async function readLogs(dir: string) {
  const files = fs.readdirSync(dir).filter((f) => DAY_LOG.test(f)).sort()
  const span: { from?: string; to?: string } = {}
  const reads: LoggedRead[] = []
  const no_session = { requests: 0, unnamed: 0 }
  let lines = 0
  for (const file of files) {
    for await (const line of readline.createInterface({ input: fs.createReadStream(path.join(dir, file)), crlfDelay: Infinity })) {
      if (!line) continue
      lines++
      const at = /"time":"([^"]+)"/.exec(line)?.[1]
      if (at) { if (!span.from || at < span.from) span.from = at; if (!span.to || at > span.to) span.to = at }
      const r = readOf(line)
      if (!r) continue
      if (r.sid) reads.push({ ...r, sid: r.sid })
      else { no_session.requests++; if (r.caller === 'unnamed') no_session.unnamed++ }
    }
  }
  return { files: files.length, lines, span, reads, no_session }
}

/** The answer of one GET, or its status when it is not one of `ok`. */
async function get(server: string, url: string, answered: readonly number[] = []): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${server}${url}`, { headers: HEADERS, signal: AbortSignal.timeout(60_000) })
  if (!res.ok && !answered.includes(res.status)) throw new Error(`GET ${url.split('?')[0]} answered ${res.status}`)
  return { status: res.status, body: await res.json().catch(() => null) }
}

async function tasksOf(server: string, ids?: readonly string[]): Promise<Task[]> {
  return ((await get(server, `/api/tasks?fields=list${ids ? `&ids=${ids.map(encodeURIComponent).join(',')}` : ''}`)).body as { tasks: Task[] }).tasks
}

/** Where a card lives and what it lists; `gone` when nothing holds it now, `failed` when the server stayed busy. */
async function cardOf(server: string, id: string): Promise<JudgedCard | 'gone' | 'failed'> {
  for (let i = 0; i < BUSY_TRIES; i++) {
    const { status, body } = await get(server, `/api/v1/threads/${id}/holder`, [404, 503])
    if (status === 404) return 'gone'
    // The server goes on with a lookup it answered `busy`, so the next ask finds it done.
    if (status === 503) continue
    const { task_id, tasks } = body as { task_id: string; tasks?: unknown }
    if (!Array.isArray(tasks)) throw new Error('This server is older than the script: its holder answer has no `tasks`. Run it once the server is updated.')
    return { holder: task_id, tasks: tasks.filter((t): t is string => typeof t === 'string') }
  }
  return 'failed'
}

const add = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1 }
const whyOf = (r: CardRefusal): string => (r.state ? `${r.why}:${r.state}` : r.why)

export async function replay(o: Pick<ReplayOptions, 'logs' | 'server'>) {
  const { reads, ...log } = await readLogs(o.logs)
  const tasks = await tasksOf(o.server)
  const projects = Object.fromEntries(((await get(o.server, '/api/v1/projects')).body as { projects: Array<{ name: string; source: ProjectRecord['source'] }> }).projects.map((p) => [p.name, { source: p.source }]))
  const cards = new Map<string, JudgedCard | 'gone' | 'failed'>()
  // One at a time: a lookup may read many files on the server.
  for (const r of reads) if (r.card && CARD_ID.test(r.card) && !cards.has(r.card)) cards.set(r.card, await cardOf(o.server, r.card))

  // A task in no general list (a plugin's own) is answered when asked for by its id.
  const known = new Set(tasks.map((t) => t.id))
  const missing = [...new Set([...cards.values()].flatMap((c) => (typeof c === 'string' ? [] : [c.holder, ...c.tasks])))].filter((id) => !known.has(id) && ID.test(id))
  for (let i = 0; i < missing.length; i += 100) tasks.push(...await tasksOf(o.server, missing.slice(i, i + 100)))

  const byId = new Map(tasks.map((t) => [t.id, t] as const))
  const taskOfSid = new Map<string, string>()
  for (const t of tasks) for (const sid of [t.session_id, t.exec_session_id, t.plan_session_id, ...(t.session_ids ?? [])]) if (sid && !taskOfSid.has(sid)) taskOfSid.set(sid, t.id)
  const ctx: CardReadContext = { byId, projects, places: orgPlaces(tasks) }

  const tally = (): Tally => ({ requests: 0, by_relation: {}, by_why: {} })
  const refused = { as_written: tally(), ask_other_way: tally(), below_other_way: tally() }
  const ways: Array<[Tally, CardReadContext]> = [
    [refused.as_written, ctx],
    [refused.ask_other_way, { ...ctx, allows: { ask: !CARD_READ_ALLOWS.ask } }],
    [refused.below_other_way, { ...ctx, allows: { below: !CARD_READ_ALLOWS.below } }],
  ]
  const not_judged = { card_gone: 0, lookup_failed: 0, check_task_unknown: 0 }
  const judged = { requests: 0, private: 0 }
  const by_relation: Record<string, number> = {}
  const refusals: RefusedRead[] = []
  for (const r of reads) {
    const stored = r.card && CARD_ID.test(r.card) ? cards.get(r.card)! : undefined
    if (stored === 'failed') { not_judged.lookup_failed++; continue }
    // A list, and a task's own line (`line:...`, no stored card), are the named task's.
    const card = stored ?? (r.node && byId.has(r.node) ? { holder: r.node, tasks: [] } : 'gone')
    if (card === 'gone') { not_judged.card_gone++; continue }
    const check = r.caller.startsWith('trigger-check')
    // An archived session is on no task's list, and a check names no session: the task its own program
    // named stands in. Any other outside caller has no task, whatever its program says.
    const named = r.sid !== 'external' || check ? r.task : undefined
    const reader = byId.get(taskOfSid.get(r.sid) ?? named ?? '') ?? null
    // The server reads a check as its trigger's task; judged as a caller with none it would count a refusal that never comes.
    if (!reader && check) { not_judged.check_task_unknown++; continue }
    judged.requests++
    if (!privateOf([card.holder, ...card.tasks], byId, projects).length) continue
    judged.private++
    add(by_relation, cardRelation(reader, card, ctx))
    for (const [t, c] of ways) {
      const no = cardRefusal(reader, card, c)
      if (!no) continue
      t.requests++
      add(t.by_relation, no.relation)
      add(t.by_why, whyOf(no))
      if (c === ctx) refusals.push({ at: r.at, op: r.op, read: r.read, sid: r.sid, reader: reader?.id ?? '-', relation: no.relation, holder: no.holder, card: r.card && ID.test(r.card) ? r.card : '-', why: whyOf(no) })
    }
  }
  return { ...log, not_judged, judged, by_relation, refused, refusals }
}

export function asText(r: Awaited<ReturnType<typeof replay>>): string {
  const counts = (m: Record<string, number>): string => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'
  const way = (name: string, t: Tally): string => `${name}: ${t.requests} refused; by relation: ${counts(t.by_relation)}; by why: ${counts(t.by_why)}`
  const on = (v: boolean): string => (v ? 'allowed' : 'refused')
  return [
    `Log: ${r.span.from ?? '-'} to ${r.span.to ?? '-'}, ${r.files} files, ${r.lines} lines`,
    `Card reads with no session (the user; not judged): ${r.no_session.requests}, of them ${r.no_session.unnamed} by a caller that named nothing`,
    `Card reads by a session: ${r.judged.requests} judged, ${r.judged.private} of a private card; not judged: ${counts(r.not_judged)}`,
    `Reads of a private card, by relation: ${counts(r.by_relation)}`,
    way(`As written (ask ${on(CARD_READ_ALLOWS.ask)}, below ${on(CARD_READ_ALLOWS.below)})`, r.refused.as_written),
    way(`With ask ${on(!CARD_READ_ALLOWS.ask)}`, r.refused.ask_other_way),
    way(`With below ${on(!CARD_READ_ALLOWS.below)}`, r.refused.below_other_way),
    '',
    'time op read session reader relation holder card why',
    ...r.refusals.map((x) => [x.at, x.op, x.read, x.sid, x.reader, x.relation, x.holder, x.card, x.why].join(' ')),
  ].join('\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const o = optionsOf(process.argv.slice(2))
    const r = await replay(o)
    console.log(o.json ? JSON.stringify(r) : asText(r))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  }
}
