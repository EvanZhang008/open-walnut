/**
 * The sweep of a Threads view (experiment threads_sweep, core/org/thread-sweep.ts): the moment the
 * switch came on, and the one act that reads the cards left unread from before it.
 *
 *   POST /api/v1/org/threads-sweep/start                              -> { since: <ISO> | null }
 *   GET  /api/v1/org/threads-sweep/older?node=<task id>               -> { since, node, all, partial? }
 *   POST /api/v1/org/threads-sweep/older      { node, whole }         -> the same, less the cards kept for him (below)
 *   POST /api/v1/org/threads-sweep/ack-older  { scope: 'node' | 'all', node?, whole? } -> { batch, cards, answers, by, threads, partial? }
 *   POST /api/v1/org/threads-sweep/keep-one   { node, threads: [{ thread, keep?, covers? }], user_words } -> { batch, kept, skipped, by, threads }
 *   POST /api/v1/org/threads-sweep/undo       { batch }               -> { cards, answers, gone, reopened, by, threads }
 *
 * `threads`: the ids of the cards the write read or took back, so the page that sent it treats those
 * moves, and no other card's, as its own (web/src/api/own-thread-writes.ts answerNames).
 *
 * The moment is kept in config.yaml beside the switch (`experimental_on.threads_sweep`) and follows
 * it (core/org/thread-sweep-moment.ts): recorded by the write that turns the switch on, taken off by
 * the one that turns it off. `start` answers it, and records now when the switch is on with none (a
 * switch turned on by hand in the file); off, it answers null. Only the leader records it.
 *
 * A card is older when the server shows it to him and every word on it he has not seen was written
 * before that moment (thread-sweep.ts olderAcks, the rule the page counts by). `node`: the cards of
 * that node's Threads view, exactly the ones its list route answers as shown (viewOlder); `all`:
 * every node's. `whole` (a page of lighter cards, threads_light_card): by thread, the unread answers the page
 * had whole in front of him; a card with a longer one that is not among them stays unread, all of it, for he
 * has not opened that one (core/org/long-answer.ts holdsUnopened). `ack-older` marks exactly those words read (core/org/thread-sweep-batch.ts): it
 * closes nothing itself, changes no state, and leaves every decision his; the replies those words
 * are get his Acknowledge's mark too. A card whose every answer is then
 * seen may close at its node's next turn end, as when he acknowledges cards one by one
 * (thread-settle.ts). `undo` takes one batch back, each mark where it still stands as the batch
 * left it; a card Walnut closed as settled since is opened again first and counted with the rest
 * (`cards`; `reopened` says how many of them). A card he closed himself, one a node closed, and one
 * moved or merged away since stays as it is and is counted in `gone`. A batch is kept on disk for
 * 15 minutes (core/org/thread-sweep-batch-store.ts), so its Undo works across a restart of the server;
 * after that, or once taken back, `undo` answers 410 undo_gone and says which.
 *
 * `keep-one` leaves one reply to read on each thread named (core/org/thread-keep-one.ts): the newest, or
 * the box `keep` names; every other one is read, none deleted. A session quotes the message he asked
 * for it in (`user_words`, his whole message or a whole sentence of it, written in the last 24 hours in the node's Threads or chat, or
 * the caller's own); with none, or words that are not his, 409 user_words and nothing is written. A thread that waits on his
 * decision, where a result came after his message (unless `covers` names the kept reply's time: it is newer and holds all that one says), or that would not end with exactly one, is skipped and named. Its `batch` is taken back by the same `undo`.
 *
 * The user and a session call these alike; each write names its caller in its answer and in the log (`by`). Every
 * handler runs under its caller's deadline (org-threads-v1.ts route); the reads over every node go a
 * few files at a time and answer what they have, `partial: true`, when the time is up.
 */
import { randomUUID } from 'node:crypto'
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { ambientAnswerBy } from '../../lib/answer-by.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { isFollower } from '../../core/server-role.js'
import { doneForNothing } from '../../core/org/thread-groups.js'
import { sharedAnswers, shownToHim } from '../../core/org/thread-view.js'
import { withKnownAwaits } from '../../core/org/thread-ack.js'
import { keepOneIn, parseKeepOne, HIS_WORD_MS, KEEP_ONE_MAX, type HisWord } from '../../core/org/thread-keep-one.js'
import { olderAcks } from '../../core/org/thread-sweep.js'
import { holdsUnopened, type ShownWhole } from '../../core/org/long-answer.js'
import { status5Adder } from '../../core/org/thread-status5-served.js'
import { numbersDueIn, readOlderIn, undoOlderIn, type SweepRead, type SweepTarget } from '../../core/org/thread-sweep-batch.js'
import { findSweepBatch, keepSweepBatch, leaveSweepBatch, oneSweepUndo } from '../../core/org/thread-sweep-batch-store.js'
import { sweepSince } from '../../core/org/thread-sweep-moment.js'
import { nodeThreadsView } from '../../core/org/node-view.js'
import { readThreads, threadTaskIds, writeThreadsFor } from '../../core/org/threads-store.js'
import { carriedRows, poppedIndex, threadsPopUpOn, type PoppedThread } from '../../core/org/thread-popup.js'
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'
import { callerSidHeader, callerSidOrOutside } from './changed-by.js'
import { askerOf } from './thread-kept-gate.js'
import { keptFromTask } from '../../core/org/thread-kept-from.js'

export const orgThreadsSweepV1Router = Router()

/**
 * What a session's sweep passes over: the cards kept from its task (core/org/thread-kept-write.ts), and how many those are,
 * by a number alone. His page, a script with no session and Walnut itself sweep every card.
 */
async function keptOutOf<T extends { task: string; thread: string }>(req: Request, rows: readonly T[]): Promise<{ rows: T[]; keptOut: number; left: T[] }> {
  if (callerSidOrOutside(req) === undefined || !callerSidHeader(req)) return { rows: [...rows], keptOut: 0, left: [] }
  const asker = await askerOf(req, '')
  if (asker === undefined) return { rows: [...rows], keptOut: 0, left: [] }
  const files = new Map<string, Awaited<ReturnType<typeof readThreads>>>()
  const kept: T[] = [], passed: T[] = [], out = new Set<string>()
  for (const r of rows) {
    const file = files.get(r.task) ?? files.set(r.task, await readThreads(r.task)).get(r.task)!
    if (await keptFromTask(asker, r.task, file.threads.find((t) => t.id === r.thread))) { out.add(r.thread); passed.push(r) }
    else kept.push(r)
  }
  return { rows: kept, keptOut: out.size, left: passed }
}

/** The answer's word on the cards a sweep passed over as kept private. */
const keptOutWords = (n: number) => (n ? { kept_out: `${n} card${n === 1 ? '' : 's'} kept private by ${n === 1 ? 'its task was' : 'their tasks were'} left as ${n === 1 ? 'it was' : 'they were'}.` } : {})

/** The longest a read or a write over every node runs before it answers what it has. */
const SWEEP_ANSWER_MS = 8_000
/** Node files read at once. */
const READ_AT_ONCE = 8
const NONE: ReadonlySet<string> = new Set()

/** Threads judged in a row before the read lets the server answer something else. */
const THREADS_PER_YIELD = 200

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** When this call stops reading: its caller's deadline, at most SWEEP_ANSWER_MS from now. */
function answerBy(): number {
  return Math.min(ambientAnswerBy() ?? Infinity, Date.now() + SWEEP_ANSWER_MS)
}

/** A node named in a query or a body, as the threads routes resolve one (a task that keeps Threads). */
async function nodeOf(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || !raw.trim()) throw new RouteError(400, 'bad_request', 'node (the task id of the Threads view) is required')
  return (await nodeTask({ params: { id: raw.trim() } } as unknown as Request)).id
}

function primaryOnly(): void {
  if (isFollower()) throw new RouteError(503, 'primary_only', 'Threads are kept on the primary Walnut, which this server could not reach just now.')
}

/** `whole` as a page sends it: thread ids, each with the ids of its answers. None sent: every answer is taken as seen, as before the lighter card. */
function wholeOf(raw: unknown): ShownWhole | undefined {
  if (raw === undefined || raw === null) return undefined
  const ok = typeof raw === 'object' && !Array.isArray(raw) && Object.values(raw).every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string'))
  if (!ok) throw new RouteError(400, 'bad_request', 'whole must be an object: a thread id to the list of ids of its answers shown whole')
  return raw as ShownWhole
}

const keyOf = (t: Pick<SweepTarget, 'task' | 'thread'>): string => `${t.task}/${t.thread}`

/**
 * The older cards of one node's Threads view, among exactly the cards its list answers as shown
 * (org-threads-v1.ts GET /tasks/:id/threads): built by the same helpers in the same order, since that
 * handler's own steps are not exported. Its own threads as he reads them (nodeThreadsView, withKnownAwaits),
 * each shown to him by the list's rule (shownToHim over the answers they share, never a done one);
 * and the threads of tasks below listed on it (`popped`, with the results it carries: carriedRows,
 * only with threads_pop_up, `popUp`), which the list always shows. Older: every unseen word on it is
 * from before `since` (olderAcks), and its status asks him to read it: one that waits on his decision is a decision open,
 * and one that asks nothing of him is in no count (sweepCount), so the press reads as many cards as the page counted. Lets the server answer something else every THREADS_PER_YIELD threads.
 */
async function viewOlder(node: string, popped: readonly PoppedThread[], popUp: boolean, since: string, now: number, whole?: ShownWhole): Promise<SweepTarget[]> {
  // The one shared view every reader of a node's Threads reads (core/org/node-view.ts).
  const view = await nodeThreadsView(node, { reader: 'sweep' })
  const threads = await withKnownAwaits(view.threads)
  const shared = sharedAnswers(threads)
  const below = popUp && view.carried.length ? [...popped, ...await carriedRows(view.carried, popped)] : popped
  const out: SweepTarget[] = []
  const five = status5Adder(now)
  // No status (threads_conversation_status off): the marks alone say, as on the page.
  const toRead = (t: Parameters<typeof holdsUnopened>[0]) => { const s = five?.(t).status5?.thread; return (s === undefined || s === 'read') && !(whole && holdsUnopened(t, whole, now)) }
  let judged = 0
  for (const t of threads) {
    if (++judged % THREADS_PER_YIELD === 0) await tick()
    if (shownToHim(t, shared, now) && !doneForNothing(t) && olderAcks(t, since, now, shared).length > 0 && toRead(t)) out.push({ task: node, thread: t.id, own: true })
  }
  for (const t of below) {
    if (++judged % THREADS_PER_YIELD === 0) await tick()
    if (olderAcks(t, since, now, NONE).length > 0 && toRead(t)) out.push({ task: t.owner.task_id, thread: t.id, own: false })
  }
  return out
}

/** `targets` once each; a card found as its node's own keeps that reading. */
function once(targets: readonly SweepTarget[]): SweepTarget[] {
  const out = new Map<string, SweepTarget>()
  for (const t of targets) if (t.own || !out.has(keyOf(t))) out.set(keyOf(t), t)
  return [...out.values()]
}

/**
 * The older cards of one node's Threads view; the threads below it are read only with threads_pop_up on.
 * Exported for the guard that holds it to the list route's shown cards (tests/e2e/thread-sweep-list-guard.test.ts).
 */
export async function nodeOlder(node: string, since: string, now: number, whole?: ShownWhole): Promise<SweepTarget[]> {
  const popUp = await threadsPopUpOn()
  const popped = popUp ? (await poppedIndex({ onlyViewer: node, now, reader: 'above-sweep' })).byViewer.get(node) ?? [] : []
  return once(await viewOlder(node, popped, popUp, since, now, whole))
}

/** The older cards of every node's view, READ_AT_ONCE nodes at a time with a yield between; `partial` when `until` passed first. */
async function allOlder(since: string, now: number, until: number, whole?: ShownWhole): Promise<{ targets: SweepTarget[]; partial: boolean }> {
  const popUp = await threadsPopUpOn()
  const index = popUp ? await poppedIndex({ now, reader: 'above-sweep' }) : null
  // Every node that keeps threads, and every node that lists threads of tasks below it.
  const ids = [...new Set([...await threadTaskIds(), ...(index?.byViewer.keys() ?? [])])]
  const found: SweepTarget[] = []
  for (let i = 0; i < ids.length; i += READ_AT_ONCE) {
    if (Date.now() >= until) return { targets: once(found), partial: true }
    if (i > 0) await tick()
    found.push(...(await Promise.all(ids.slice(i, i + READ_AT_ONCE).map((id) => viewOlder(id, index?.byViewer.get(id) ?? [], popUp, since, now, whole)))).flat())
  }
  return { targets: once(found), partial: false }
}

orgThreadsSweepV1Router.post('/org/threads-sweep/start', route(async (req, res) => {
  const { by } = await callerOf(req)
  res.json({ since: await sweepSince(true, by) })
}))

/** How many cards `ack-older` would read now, in `node`'s view and in every one. */
async function olderCounts(node: string, whole?: ShownWhole): Promise<{ since: string | null; node: number; all: number; partial?: true }> {
  primaryOnly()
  const since = await sweepSince(false)
  if (!since) return { since: null, node: 0, all: 0 }
  const now = Date.now()
  const until = answerBy()
  const here = await nodeOlder(node, since, now, whole)
  const all = await allOlder(since, now, until, whole)
  // What was read of every node never counts fewer than this view's own.
  const total = once([...here, ...all.targets]).length
  return { since, node: here.length, all: total, ...(all.partial ? { partial: true } : {}) }
}

orgThreadsSweepV1Router.get('/org/threads-sweep/older', route(async (req, res) => {
  res.json(await olderCounts(await nodeOf(req.query.node)))
}))

// The same count for a page that says which answers it shows whole: a body, for the list may be long.
orgThreadsSweepV1Router.post('/org/threads-sweep/older', route(async (req, res) => {
  const b = body(req)
  res.json(await olderCounts(await nodeOf(b.node), wholeOf(b.whole)))
}))

orgThreadsSweepV1Router.post('/org/threads-sweep/ack-older', route(async (req, res) => {
  const b = body(req)
  if (b.scope !== 'node' && b.scope !== 'all') throw new RouteError(400, 'bad_request', 'scope must be "node" (the cards of one Threads view, with node) or "all" (every node)')
  const node = b.scope === 'node' ? await nodeOf(b.node) : undefined
  const whole = wholeOf(b.whole)
  primaryOnly()
  const { by } = await callerOf(req)
  const since = await sweepSince(false)
  if (!since) throw new RouteError(409, 'sweep_off', 'The Threads sweep is off, or the moment it came on is not recorded yet (POST /api/v1/org/threads-sweep/start records it): there are no older cards to acknowledge.')
  const now = Date.now()
  const until = answerBy()
  const found = node ? { targets: await nodeOlder(node, since, now, whole), partial: false } : await allOlder(since, now, until, whole)
  const { rows: targets, keptOut } = await keptOutOf(req, found.targets)
  const byTask = new Map<string, Map<string, boolean>>()
  for (const t of targets) (byTask.get(t.task) ?? byTask.set(t.task, new Map()).get(t.task)!).set(t.thread, t.own)
  const at = new Date().toISOString()
  const read: SweepRead[] = []
  let answers = 0
  let partial = found.partial
  for (const [task, wanted] of byTask) {
    // Out of time, or a leader switch's stop began: what is left stays unread, and the answer says so.
    if (Date.now() >= until || homeWritesStopped()) { partial = true; break }
    // One locked write per node: what is older is decided again from the file as it is under the lock.
    // A node no write has numbered gets its numbers by a first write
    // that changes nothing of its own, so the batch's record holds every mark the batch sets (numbersDueIn).
    for (const first of [true, false]) {
      const made = await writeThreadsFor(task, (cur) => {
        if (first && numbersDueIn(cur, wanted, since, Date.now())) return { file: cur, out: { read: [] as SweepRead[], answers: 0, again: true } }
        const r = readOlderIn(cur, wanted, since, at, Date.now(), by, whole)
        return { file: r.file, out: { read: r.read, answers: r.answers, again: false }, ...(r.read.length ? { changed: { kind: 'swept' as const } } : {}) }
      })
      read.push(...made.read)
      answers += made.answers
      if (!made.again) break
    }
  }
  const batch = `sb-${randomUUID().replace(/-/g, '').slice(0, 16)}`
  // Kept on disk before the answer goes: the Undo he is offered works across a restart.
  await keepSweepBatch({ id: batch, at: Date.now(), by, read })
  log.task.info('threads sweep: older cards acknowledged', { batch, scope: b.scope, ...(node ? { taskId: node } : {}), since, cards: read.length, answers, by, ...(partial ? { partial: true } : {}) })
  // `threads`: the cards this batch read, so the page that sent it knows which moves are its own.
  res.json({ batch, cards: read.length, answers, by, threads: [...new Set(read.map((r) => r.thread))], ...(partial ? { partial: true } : {}), ...keptOutWords(keptOut) })
}))

/** The shortest quote that can ask for this: an "ok" or a "no" of his names nothing. */
const QUOTE_MIN = 12

/**
 * The newest message he wrote since `since` that `words` quotes whole, or by a whole sentence: on the
 * node's Threads, in its chat, or in the caller's. Only words he wrote himself: never a letter, a message
 * a session filed as his or one that never went (hisOwnMessage), nor a prompt's answer, which holds the
 * agent's own question.
 */
async function hisWordFor(node: string, caller: string | undefined, words: string, since: number): Promise<HisWord | null> {
  if (words.length < QUOTE_MIN) return null
  const [{ quotesHisSentence }, { readUserAsks }, { hisOwnMessage }] = await Promise.all([import('../../core/sessions/user-spoke.js'), import('../../core/sessions/user-asks.js'), import('../../core/org/thread-answer-facts.js')])
  const ids = [...new Set([node, ...(caller ? [caller] : [])])]
  const [file, ...chats] = await Promise.all([readThreads(node), ...ids.map((id) => readUserAsks(id))])
  const pool = [...chats.flatMap((c) => c.asks.filter((a) => a.via === 'chat')), ...file.threads.flatMap((t) => t.messages.filter((m) => m.via !== 'letter' && hisOwnMessage(m)))]
  let hit: HisWord | null = null
  for (const w of pool) if (Date.parse(w.at) >= since && (!hit || w.at > hit.at) && quotesHisSentence(w, words)) hit = { at: w.at, text: w.text }
  return hit
}

/** Who calls, and the message of his the call rests on (none: he presses it himself), or 409 `user_words`. */
async function keepOneWord(req: Request, node: string): Promise<{ by: string; word?: HisWord }> {
  const { by } = await callerOf(req)
  if (by === 'human') return { by }
  const b = body(req)
  const words = typeof b.user_words === 'string' ? b.user_words.trim() : ''
  const word = words ? await hisWordFor(node, by.startsWith('task:') ? by.slice(5) : undefined, words, Date.now() - HIS_WORD_MS) : null
  if (!word) throw new RouteError(409, 'user_words', 'Nothing was read: a reply he has not read is his to read. Only when he asked for it himself, quote that message of his in user_words, whole and exactly as he wrote it (task_history rows with sentBy "person", or his thread messages; from the last 24 hours).')
  return { by, word }
}

// Only whether his words hold, before a reply is written over the older ones (thread_update with covers). A
// path of its own: a server without it answers 404, never a read.
orgThreadsSweepV1Router.post('/org/threads-sweep/keep-one/check', route(async (req, res) => {
  const { by } = await keepOneWord(req, await nodeOf(body(req).node))
  res.json({ ok: true, by })
}))

orgThreadsSweepV1Router.post('/org/threads-sweep/keep-one', route(async (req, res) => {
  const b = body(req)
  const node = await nodeOf(b.node)
  primaryOnly()
  const parsed = parseKeepOne(b.threads)
  const { rows: asks, keptOut } = parsed ? await keptOutOf(req, parsed.map((a) => ({ ...a, task: node }))) : { rows: null, keptOut: 0 }
  if (!asks) throw new RouteError(400, 'bad_request', `threads must be 1 to ${KEEP_ONE_MAX} items, each { "thread": "th-...", "keep"?: "tm-..." | "opener" | "description", "covers"?: "<the kept reply's time>" }`)
  const { by, word } = await keepOneWord(req, node)
  if (homeWritesStopped()) throw new RouteError(503, 'stopping', 'Walnut is restarting: nothing was changed. Call it again in a minute.')
  const at = new Date().toISOString()
  const wanted = new Map(asks.map((a) => [a.thread, true]))
  let out: ReturnType<typeof keepOneIn> | null = null
  // As ack-older: a node with threads not numbered yet gets their numbers by a first write, so the record holds every mark.
  for (const first of [true, false]) {
    out = await writeThreadsFor(node, (cur) => {
      if (first && numbersDueIn(cur, wanted, new Date(Date.now() + 1).toISOString(), Date.now())) return { file: cur, out: null }
      const r = keepOneIn(cur, asks, at, Date.now(), word)
      return { file: r.file, out: r, ...(r.kept.length ? { changed: { kind: 'swept' as const } } : {}) }
    })
    if (out) break
  }
  const batch = `sb-${randomUUID().replace(/-/g, '').slice(0, 16)}`
  await keepSweepBatch({ id: batch, at: Date.now(), by, read: out!.read })
  log.task.info('threads: one reply left to read on his word', { batch, taskId: node, by, ...(word ? { wordAt: word.at } : {}), kept: out!.kept, skipped: out!.skipped })
  const newer = out!.skipped.some((s) => s.why === 'newer')
  res.json({
    batch, kept: out!.kept, skipped: out!.skipped, by, threads: out!.kept.map((k) => k.thread), ...keptOutWords(keptOut),
    ...(newer ? { hint: 'newer: a result written after his message would be read unseen. Only when the reply you keep is later and holds everything that one says, send that thread again with "covers": "<that reply\'s own time, as thread_get gives it>"; else write one reply that does, first.' } : {}),
  })
}))

orgThreadsSweepV1Router.post('/org/threads-sweep/undo', route(async (req, res) => {
  const id = body(req).batch
  if (typeof id !== 'string' || !id.trim()) throw new RouteError(400, 'bad_request', 'batch (the id ack-older answered) is required')
  primaryOnly()
  const { by } = await callerOf(req)
  const out = await oneSweepUndo(id.trim(), () => undoBatch(id.trim(), by, (rows) => keptOutOf(req, rows)))
  log.task.info('threads sweep: older cards taken back', { batch: id.trim(), cards: out.cards, answers: out.answers, gone: out.gone, reopened: out.reopened, by: out.by })
  res.json(out)
}))

/**
 * Batch `id` taken back, one locked write per node. The batch stays kept, whole, until its last node is
 * written (leaveSweepBatch), so a try cut off part way (a restart, a failed write) is finished by the
 * next one; a row tried twice changes nothing the second time.
 */
async function undoBatch(id: string, by: Awaited<ReturnType<typeof callerOf>>['by'], keep: (rows: readonly SweepRead[]) => Promise<{ rows: SweepRead[]; keptOut: number; left: SweepRead[] }>): Promise<{ cards: number; answers: number; gone: number; reopened: number; by: typeof by; threads: string[]; kept_out?: string }> {
  // A passing failure reading the kept batches (their lock held) is no 410: the Undo stays offered.
  const found = await findSweepBatch(id).catch((err: unknown) => {
    log.task.warn('threads sweep: the kept batches could not be read for an Undo', { batch: id, error: err instanceof Error ? err.message : String(err) })
    throw new RouteError(503, 'undo_busy', 'The batch could not be read just now. Nothing was changed: press Undo again.')
  })
  if ('gone' in found) {
    throw new RouteError(410, 'undo_gone', found.gone === 'expired'
      ? 'Too late to undo: that batch\'s 15 minutes ran out. The cards it read stay read.'
      : 'Too late to undo: no batch by that id is kept (it was taken back already, or its 15 minutes ran out). Nothing was changed.')
  }
  const batch = found.batch
  // `left`: the rows of cards kept from the caller, still his to take back with the same batch.
  const { rows: undone, keptOut, left } = await keep(batch.read)
  const byTask = new Map<string, SweepRead[]>()
  for (const r of undone) (byTask.get(r.task) ?? byTask.set(r.task, []).get(r.task)!).push(r)
  let cards = 0
  let answers = 0
  // The cards of the batch he or a node closed, or that moved or merged away since: they stay as they are.
  let gone = 0
  // The cards Walnut closed as settled since, opened again and counted in `cards`.
  let reopened = 0
  const at = new Date().toISOString()
  for (const [task, rows] of byTask) {
    const made = await writeThreadsFor(task, (cur) => {
      // One locked write per node: a card Walnut settled since is opened again and unread in the same write.
      const r = undoOlderIn(cur, rows, at, by)
      return { file: r.file, out: { cards: r.cards, answers: r.answers, gone: r.gone, reopened: r.reopened }, ...(r.cards ? { changed: { kind: 'swept' as const } } : {}) }
    })
    cards += made.cards
    answers += made.answers
    gone += made.gone
    reopened += made.reopened
  }
  // Taken out once, when the last node is written (also a batch that read no card): a try cut off before
  // here leaves it whole. Not taken out: a later Undo writes the rows again, which changes nothing of them.
  await leaveSweepBatch(batch.id, left).catch((e: unknown) => log.task.warn('threads sweep: a batch taken back could not be taken out of the kept ones', { batch: batch.id, error: e instanceof Error ? e.message : String(e) }))
  // `threads`: the cards of the batch, so the page that sent the Undo knows which moves are its own.
  return { cards, answers, gone, reopened, by, threads: [...new Set(undone.map((r) => r.thread))], ...keptOutWords(keptOut) }
}

