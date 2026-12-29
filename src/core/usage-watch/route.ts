/**
 * Where a real-use alarm goes, and how it gets there without noise.
 *
 * Owner: the armed watch covering the alarm's target whose ship is the latest (production runs
 * the latest ship), or the open task its `who` names. A complete owner is never reopened by an
 * automated note: its project's lead hears it, named, or the Walnut project's when it has none. No
 * watch: the Walnut project's lead. No lead or the org off: Walnut Health's fix-task path.
 *
 * Delivery: one note row per recipient and day sequence, written before it is sent. The first
 * of a day goes at once; later alarms that day join the next row, sent 4 hours after the one
 * before. A row is marked sent only after the session took it; a failed send is tried again
 * every 10 minutes, 6 times, then its note is filed as a task (tried for a day); rows survive a restart, and a resend
 * uses the row's id, so a row is never delivered twice. A row waits up to 4 hours, so its recipient is
 * read again as it is sent: one that completed or was deleted meanwhile hands its items to who hears
 * them now (handOn), and an alarm that is a state and has ended wakes nobody (RouteDeps.over).
 */
import { randomUUID } from 'node:crypto'
import { log } from '../../logging/index.js'
import { usageDb, readEvents } from './store.js'
import { armedWatchesFor, getWatch, type Watch } from './watches.js'
import type { UsageKind } from './agg.js'

const HOUR_MS = 3_600_000
export const BATCH_GAP_MS = 4 * HOUR_MS
const RETRY_MS = 10 * 60_000
const MAX_TRIES = 6
/** A note that could not be filed either is tried again as long as this many tries take, a day. */
const GIVE_UP_TRIES = MAX_TRIES + 24 * HOUR_MS / RETRY_MS
/** Walnut's own tools and pages belong to the Walnut project's lead when no watch names them. */
export const TOOLS_PROJECT = 'Walnut'

export interface UsageAlarm {
  /** The Health alarm instance id (`usage.op.cut{op=thread_update}`). */
  alarmId: string
  /** When this episode began: with alarmId, the item's identity. */
  since: number
  title: string
  kind: UsageKind
  name: string
  /** One line with the numbers, read only once someone is to be told. */
  line: string | (() => string)
}

export interface NoteItem { key: string; title: string; name: string; target: string; line: string; at: number; shipped?: string; watch?: string; ownerTask?: string; ownerTitle?: string; ownerComplete?: boolean }

export type RouteResult =
  | { handled: true; delivered: boolean; taskId: string; detail: string }
  | { handled: false; fallback: boolean; detail: string }

export interface RouteDeps {
  enabled: () => Promise<boolean>
  taskInfo: (id: string) => Promise<{ id: string; title: string; project?: string; complete: boolean } | null>
  leadOf: (project: string) => Promise<{ id: string; title: string } | null>
  /** `gone`: there is no such task any more (never said for a task that could not be read). */
  deliver: (taskId: string, text: string, rowId: string) => Promise<{ ok: boolean; detail: string; gone?: boolean }>
  /**
   * This alarm (its instance id) is a state, not something that happened, and has ended: a share of
   * wrong calls back under its line. Its note is not sent. A count's (cuts, errors) always is: its
   * calls did fail, however quiet the hour since. Never said when it is not known.
   */
  over: (alarmId: string) => Promise<boolean>
  /** Keeps an alarm's note nobody is there to hear on that alarm's one task, filed if it has none (nothing runs); its id. */
  fileTask: (t: { alarmId: string; title: string; brief: string }) => Promise<string>
  now?: () => number
}

export function targetOf(kind: UsageKind, name: string): string {
  return kind === 'op' ? `op:${name}` : kind === 'http' ? `route:${name}` : `page:${name}`
}

function dayOf(t: number): string {
  return new Date(t).toISOString().slice(0, 10)
}

interface SendRow { id: string; recipient: string; day: string; seq: number; dueAt: number; items: NoteItem[]; state: 'pending' | 'sent' | 'failed'; tries: number; sentAt?: number; detail?: string }

/** How a row whose every alarm had ended says that nobody was told (the Real Use page reads it). */
const ALL_OVER = 'over before it was sent'

const alarmIdOf = (i: NoteItem): string => i.key.slice(0, i.key.lastIndexOf('@'))

function readRows(recipient: string, day: string): SendRow[] {
  return usageDb([], (d) => (d.prepare('SELECT * FROM sends WHERE recipient = ? AND day = ? ORDER BY seq').all(recipient, day) as Array<Record<string, unknown>>).map(toRow))
}

function toRow(r: Record<string, unknown>): SendRow {
  let items: NoteItem[] = []
  try { items = JSON.parse(String(r.items)) as NoteItem[] } catch { /* none */ }
  return {
    id: String(r.id), recipient: String(r.recipient), day: String(r.day), seq: Number(r.seq), dueAt: Number(r.due_at), items,
    state: String(r.state) as SendRow['state'], tries: Number(r.tries), ...(r.sent_at != null ? { sentAt: Number(r.sent_at) } : {}), ...(r.detail ? { detail: String(r.detail) } : {}),
  }
}

function writeRow(r: SendRow): void {
  usageDb(undefined, (d) => {
    d.prepare(`INSERT OR REPLACE INTO sends (id, recipient, family, day, seq, due_at, items, state, tries, sent_at, detail) VALUES (?, ?, 'all', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.id, r.recipient, r.day, r.seq, r.dueAt, JSON.stringify(r.items), r.state, r.tries, r.sentAt ?? null, r.detail ?? null)
  })
}

/** Rows a send is under way for: their items are what the note said, so nothing joins them. */
const sending = new Set<string>()

/**
 * Puts an item in the recipient's next note: the day's first goes now, later ones 4 hours after
 * the one before. A row a send was tried for is frozen (its message id names those items), so a
 * new item joins only a row never tried.
 */
function enqueue(recipient: string, item: NoteItem, now: number): SendRow {
  const day = dayOf(now)
  const rows = readRows(recipient, day)
  if (rows.some((r) => r.items.some((i) => i.key === item.key))) return rows.find((r) => r.items.some((i) => i.key === item.key))!
  const open = rows.find((r) => r.state === 'pending' && r.tries === 0 && !sending.has(r.id))
  if (open) {
    open.items.push(item)
    writeRow(open)
    return open
  }
  const last = rows[rows.length - 1]
  // A note that went to nobody is no reason to wait.
  const before = rows.filter((r) => r.detail !== ALL_OVER).pop()
  const row: SendRow = {
    id: `us-${randomUUID().slice(0, 12)}`, recipient, day, seq: (last?.seq ?? 0) + 1,
    dueAt: before ? Math.max(now, (before.sentAt ?? before.dueAt) + BATCH_GAP_MS) : now,
    items: [item], state: 'pending', tries: 0,
  }
  writeRow(row)
  return row
}

/** The lead who hears what a project's finished task no longer can: the project's own, else the Walnut project's. */
export async function leadFor(project: string | undefined, deps: Pick<RouteDeps, 'leadOf'>): Promise<{ id: string; title: string } | null> {
  return (project ? await deps.leadOf(project) : null) ?? await deps.leadOf(TOOLS_PROJECT)
}

/**
 * Who hears an alarm now, and its note item: the open task its watch names, else the open task that set
 * the watch, else a lead (leadFor). Null: nobody does. Asked as it rings and again as its note is sent
 * (handOn), so both say the same.
 */
async function hearerOf(w: Watch | null, base: NoteItem, deps: RouteDeps): Promise<{ recipient: string; item: NoteItem } | null> {
  if (w) {
    const named = w.who !== 'this task' ? await deps.taskInfo(w.who) : null
    const owner = named && !named.complete ? named : await deps.taskInfo(w.taskId)
    // A deleted owner is nobody's to reopen: its alarm reads as one no watch names.
    if (owner) {
      const item: NoteItem = { ...base, watch: w.id, ownerTask: owner.id, ownerTitle: owner.title, ownerComplete: owner.complete, ...(w.shipAt ? { shipped: new Date(w.shipAt).toISOString() } : {}) }
      if (!owner.complete) return { recipient: owner.id, item }
      const lead = await leadFor(owner.project, deps)
      return lead ? { recipient: lead.id, item } : null
    }
  }
  const lead = await leadFor(undefined, deps)
  return lead ? { recipient: lead.id, item: base } : null
}

/** The recipient of an alarm on (kind, name), and the note item for it. */
async function ownerOf(a: UsageAlarm, deps: RouteDeps, now: number): Promise<{ recipient: string; item: NoteItem } | null> {
  const base: NoteItem = { key: `${a.alarmId}@${a.since}`, title: a.title, name: a.name, target: targetOf(a.kind, a.name), line: typeof a.line === 'string' ? a.line : a.line(), at: now }
  return hearerOf(armedWatchesFor(a.kind, a.name, now, a.alarmId)[0] ?? null, base, deps)
}

/** Routes one alarm episode: delivers the day's first note at once, queues the rest. */
export async function routeUsageAlarm(a: UsageAlarm, deps: RouteDeps): Promise<RouteResult> {
  const now = deps.now?.() ?? Date.now()
  if (!(await deps.enabled())) return { handled: false, fallback: false, detail: 'real-use watch is off (Settings › Experimental): recorded, nobody told' }
  const owner = await ownerOf(a, deps, now)
  if (!owner) return { handled: false, fallback: true, detail: 'no watch and no project lead to tell' }
  const row = enqueue(owner.recipient, owner.item, now)
  const who = await deps.taskInfo(owner.recipient)
  const name = who ? `"${who.title}"` : owner.recipient
  if (row.state === 'sent') return { handled: true, delivered: true, taskId: owner.recipient, detail: `delivered to ${name}` }
  if (sending.has(row.id)) return { handled: true, delivered: false, taskId: owner.recipient, detail: `being sent to ${name}` }
  if (row.dueAt > now) return { handled: true, delivered: false, taskId: owner.recipient, detail: `queued for ${name}: its next note at ${new Date(row.dueAt).toISOString().slice(11, 16)} UTC` }
  const sent = await sendRow(row, deps, now)
  return { handled: true, delivered: sent, taskId: owner.recipient, detail: sent ? `delivered to ${name}` : `queued for ${name}: ${row.detail ?? 'the send failed'}; tried again in 10 minutes` }
}

function readRow(id: string): SendRow | null {
  return usageDb(null, (d) => {
    const r = d.prepare('SELECT * FROM sends WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return r ? toRow(r) : null
  })
}

/**
 * Sends one row once at a time: the Health alarm's route and the minute tick may both reach it.
 * It reads the row afresh (an item may have joined since it was listed) and writes back only how
 * the send went, never the items.
 */
async function sendRow(listed: SendRow, deps: RouteDeps, now: number): Promise<boolean> {
  if (sending.has(listed.id)) return false
  sending.add(listed.id)
  try {
    const row = readRow(listed.id) ?? listed
    if (row.state !== 'pending') return row.state === 'sent'
    let r: { ok: boolean; detail: string }
    try {
      const ended = new Set<string>()
      for (const i of row.items) if (await deps.over(alarmIdOf(i))) ended.add(i.key)
      row.items = row.items.filter((i) => !ended.has(i.key))
      if (!row.items.length) r = { ok: true, detail: ALL_OVER }
      else {
        const was = await deps.taskInfo(row.recipient)
        const told = was?.complete ? null : await deps.deliver(row.recipient, noteText(row.items), row.id)
        r = told && !told.gone ? told : await handOn(row, was, deps, now)
        if (r.ok && ended.size) r = { ok: true, detail: `${r.detail}; ${ended.size} left out, over by then` }
      }
    } catch (err) {
      r = { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
    const tries = row.tries + 1
    // An open recipient nobody can reach (it has no session) hears nothing for an hour: the note is kept as a task.
    if (!r.ok && tries >= MAX_TRIES) {
      try {
        r = { ok: true, detail: `${r.detail}: filed as ${await fileNotes(row.items, deps)}` }
      } catch (err) {
        r = { ok: false, detail: `${r.detail}; not filed: ${err instanceof Error ? err.message : String(err)}` }
      }
    }
    const state: SendRow['state'] = r.ok ? 'sent' : tries >= GIVE_UP_TRIES ? 'failed' : 'pending'
    const dueAt = r.ok || state === 'failed' ? row.dueAt : now + RETRY_MS
    Object.assign(listed, { tries, state, dueAt, detail: r.detail.slice(0, 300), ...(r.ok ? { sentAt: now } : {}) })
    usageDb(undefined, (d) => {
      d.prepare('UPDATE sends SET tries = ?, state = ?, due_at = ?, sent_at = ?, detail = ? WHERE id = ?')
        .run(tries, state, dueAt, r.ok ? now : row.sentAt ?? null, listed.detail ?? null, row.id)
    })
    log.obs.info('usage watch: note', { recipient: row.recipient, row: row.id, items: row.items.length, ok: r.ok, tries })
    return r.ok
  } finally {
    sending.delete(listed.id)
  }
}

/**
 * A row whose recipient completed, or was deleted, while it waited: each item joins the next note of
 * whoever hears that alarm now (hearerOf). What nobody hears is filed as a task (fileNotes).
 */
async function handOn(row: SendRow, was: { title: string } | null, deps: RouteDeps, now: number): Promise<{ ok: boolean; detail: string }> {
  const why = was ? `"${was.title}" is complete` : 'its task is gone'
  const to = new Set<string>()
  const unheard: NoteItem[] = []
  for (const old of row.items) {
    const { watch, ownerTask: _t, ownerTitle: _n, ownerComplete: _c, shipped: _s, ...base } = old
    const next = await hearerOf(watch ? getWatch(watch) : null, base, deps)
    if (!next || next.recipient === row.recipient) { unheard.push(was && old.ownerTask ? { ...old, ownerComplete: true } : base); continue }
    // Kept for certain before this row counts as sent: a store that could not write says so here, and it is tried again.
    if (!readRow(enqueue(next.recipient, next.item, now).id)?.items.some((i) => i.key === next.item.key)) return { ok: false, detail: `${why}, and the note for ${next.recipient} could not be kept` }
    to.add(next.recipient)
  }
  const went = to.size ? [`handed to ${[...to].join(', ')}`] : []
  if (unheard.length) went.push(`filed as ${await fileNotes(unheard, deps)}`)
  return { ok: true, detail: `${why}: ${went.join(', ')}` }
}

/**
 * Files what nobody can be told, each alarm on its own task (one problem, one task); their ids. Walnut
 * Health handed these alarms over when they rang and sends an episode no second time.
 */
async function fileNotes(items: readonly NoteItem[], deps: RouteDeps): Promise<string> {
  const ids = new Set<string>()
  for (const i of items) ids.add(await deps.fileTask({ alarmId: alarmIdOf(i), title: `Real use: ${i.title}: ${i.name}`, brief: filedText(i) }))
  return [...ids].join(', ')
}

/** Sends every row that is due (each minute). */
export async function sendDueNotes(deps: RouteDeps): Promise<void> {
  const now = deps.now?.() ?? Date.now()
  if (!(await deps.enabled())) return
  const due = usageDb([], (d) => (d.prepare("SELECT * FROM sends WHERE state = 'pending' AND due_at <= ? ORDER BY due_at LIMIT 20").all(now) as Array<Record<string, unknown>>).map(toRow))
  for (const row of due) await sendRow(row, deps, now)
}

/** The notes the Real Use page lists (newest first). */
export function recentNotes(limit = 50): Array<Omit<SendRow, 'items'> & { items: number; titles: string[] }> {
  return usageDb([], (d) => (d.prepare('SELECT * FROM sends ORDER BY due_at DESC LIMIT ?').all(Math.min(limit, 200)) as Array<Record<string, unknown>>).map(toRow))
    .map((r) => ({ ...r, items: r.items.length, titles: r.items.map((i) => `${i.title}: ${i.name}`) }))
}

/** What rang, one line each, under a line that counts them. */
function rangLines(items: readonly NoteItem[]): string[] {
  return [
    items.length === 1 ? 'Real use: an alarm rang.' : `Real use: ${items.length} alarms rang.`,
    ...items.map((i) => `- ${i.title}: ${i.name}. ${i.line} (${i.at ? new Date(i.at).toISOString().slice(11, 16) : ''} UTC)`),
  ]
}

/** A filed note's text (fileNotes): its reader is whoever opens the task, not the one it was meant for. */
function filedText(i: NoteItem): string {
  return [
    ...rangLines([i]),
    i.ownerTask ? `"${i.ownerTitle ?? i.ownerTask}" (${i.ownerTask}) shipped ${i.target} and watches it.` : `No armed watch names ${i.target}.`,
    'It is filed here because nobody could be told. Next: fix it here, or hand it to the task that owns that code. Numbers: Settings › Diagnostics › Real Use.',
  ].join('\n')
}

/** The note's text: what rang with its numbers, why this reader hears it, and what to do. */
export function noteText(items: readonly NoteItem[]): string {
  const owned = items.filter((i) => i.ownerTask && !i.ownerComplete)
  const handed = items.filter((i) => i.ownerTask && i.ownerComplete)
  const loose = items.filter((i) => !i.ownerTask)
  const out = rangLines(items)
  if (owned.length) {
    out.push(`You hear it because your watch names ${[...new Set(owned.map((i) => i.target))].join(', ')} (usage_watch ${[...new Set(owned.map((i) => i.watch))].join(', ')}).`)
    out.push('Next: fix it (make the answer fit, the call succeed or the page work), then reply with what you changed. Numbers: Settings › Diagnostics › Real Use, or usage_watch {"action":"report","target":"<target>"}.')
  }
  if (handed.length) {
    for (const i of handed) out.push(`"${i.ownerTitle ?? i.ownerTask}" (${i.ownerTask}) shipped ${i.target} and watches it, but is complete: reopen it with task_send force:true and a reason, or hand the alarm to another task.`)
  }
  if (loose.length) {
    out.push(`No armed watch names ${[...new Set(loose.map((i) => i.target))].join(', ')}, so it comes to you as the lead of the ${TOOLS_PROJECT} project: hand it to the task that owns that code, or open one.`)
  }
  out.push('Alarms after this one today arrive together, at most one note every 4 hours. Mute or turn an alarm off in Settings › Diagnostics › Walnut Health.')
  return out.join('\n')
}

/** The most codes an alarm's line names, the most frequent first. */
const CODES_TOLD = 3

/**
 * What an alarm line says beside its count, from the problem events it counted (`problems`, the
 * newest `counted` of them since `since`): the error codes, each with its share, or a cut's or a slow
 * read's own numbers (`27,446 characters through MCP`). `sample`: the events are a few of what it
 * counted, so the codes come without counts.
 */
export function eventsLine(kind: UsageKind, name: string, problems: readonly string[], o: { counted: number; since: number; sample?: boolean }): string | null {
  const events = readEvents({ kind, name, problems, since: o.since, limit: Math.max(1, o.counted) })
  const [e] = events
  if (!e) return null
  if (e.problem === 'cut') {
    const via = e.code === 'cut_cli' ? 'the walnut CLI' : e.code === 'cut_mcp' ? 'MCP' : 'an agent'
    return e.chars ? `Claude Code saved an answer of ${e.chars.toLocaleString("en-US")} ${e.code === "cut_cli" ? "bytes" : "characters"} to a file instead of passing it on (through ${via})` : `Claude Code saved an answer to a file instead of passing it on (through ${via})`
  }
  if (e.problem === 'slow') { const ms = Math.max(...events.map((x) => x.ms ?? 0)); return ms ? `the slowest took ${(ms / 1000).toFixed(1)} s` : null }
  const codes = new Map<string, number>()
  for (const x of events) if (x.code) codes.set(x.code, (codes.get(x.code) ?? 0) + 1)
  const told = [...codes].sort((a, b) => b[1] - a[1])
  if (!told.length) return null
  if (told.length === 1) return `error code ${told[0]![0]}`
  const left = told.length - CODES_TOLD
  return `error codes ${told.slice(0, CODES_TOLD).map(([c, n]) => (o.sample ? c : `${c} ${n}`)).join(', ')}${left > 0 ? ` and ${left} more` : ''}`
}

export function _sendsForTesting(): SendRow[] {
  return usageDb([], (d) => (d.prepare('SELECT * FROM sends ORDER BY due_at').all() as Array<Record<string, unknown>>).map(toRow))
}
