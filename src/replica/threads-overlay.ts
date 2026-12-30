/**
 * What this host's sessions wrote to their Threads while the leader is away, shown over the host's copy
 * (web/routes/threads-copy-read.ts). The writes stay where they are: held whole in the journal, run once
 * by the leader when it is back (offline-host-core.ts holdWrite, core/offline-handover.ts). Here they are
 * only read: the store's own pure functions (threads-model.ts openThread, updateThread) make each one on
 * the copied node, so a read shows the words where the leader will put them.
 *
 *   shown     a new thread (under the id the host gave it, the record's `newThread`) and a thread_update's
 *             title, words, one line, description, state, question, options and tasks. Its thread is marked
 *             `pending: true` in the answer. A card has one summary, so the words of an earlier held write
 *             under a later one are listed, `fields: ['reply']` (the leader keeps both, each under its own id).
 *   listed    everything this cannot show exactly (a close, a snooze, a merge, a split, a move, a filing,
 *             a field that is not one of those, a write the store would refuse): a `pending_writes` item
 *             with its op, time and words. Nothing held is ever left out unsaid.
 *
 * A write waits here until the copy's first whole round after the leader took it (overlay.ts threadWrites),
 * so a read in between never goes back to the state before it. Until then the copy may hold it already:
 * of the writes the leader took, those the copied thread says are left as it says them (heldInCopy). One
 * still in the journal is always shown over it: made again over a copy that has it, it changes nothing.
 */
import { randomUUID } from 'node:crypto'
import type { SyncMark } from './overlay.js'
import type { OrgThread, ThreadsFile } from '../core/org/thread-types.js'
import type { ThreadPatch } from '../core/org/thread-patch-types.js'
import { openThread, updateThread, type OpenThreadInput } from '../core/org/threads-model.js'
import { startsRequest } from '../lib/card-said-places.js'
import { freshForChat, openForChat } from '../core/org/thread-explicit-open.js'
import { openOfCreate, patchOfUpdate, threadArgsRead } from '../ops/thread-write-args.js'

/** A held thread op as the journal keeps it. */
export interface HeldThreadWrite {
  opId: string
  seq: number
  /** When it was made, this host's clock (ms). */
  at: number
  op: string
  args: Record<string, unknown>
  /** The task it is for, its whole id: the one it names, else its caller's own. */
  forTask?: string
  /** The id a new thread has, given by the host that held its thread_create. */
  newThread?: string
  callerSid?: string
  state: SyncMark
}

/** A held write a read cannot show in place. */
export interface PendingThreadWrite {
  op: string
  at: string
  thread?: string
  words?: string
  /** Where it takes the thread: a move's place, a merge's thread. */
  to?: string
  /** What it changes, where only a part of it is not shown. */
  fields?: string[]
}

export interface ThreadsOverlayResult {
  file: ThreadsFile
  /** The threads a held write shows on. */
  pending: ReadonlySet<string>
  /** What the threads here cannot say of the writes, in their order. */
  unshown: PendingThreadWrite[]
  /** The same by write (writeKey): an answer over several nodes puts them together. */
  listed: ReadonlyMap<string, PendingThreadWrite>
  /** The writes whose thread is on this node, each with that thread; null: the copy has it already. */
  placed: ReadonlyMap<string, string | null>
}

/** One held write: an op id journaled again after its ack is another write. */
const writeKey = (w: HeldThreadWrite): string => `${w.opId}@${w.seq}`

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
/** What a thread_update shows here; anything else it carries is listed. */
const SHOWN_UPDATE: ReadonlySet<string> = new Set([
  'title', 'reply', 'latest', 'description', 'state', 'ask', 'options', 'news', 'since_you_wrote', 'tasks', 'add_tasks', 'drop_tasks',
  'user_kind', 'user_kind_why', 'user_kind_words', 'user_kind_about',
])
/** What a thread_create shows here. Its reason to stand apart is a word to the leader, not on the card. */
const SHOWN_CREATE: ReadonlySet<string> = new Set([
  'title', 'text', 'reply', 'from', 'tldr', 'description', 'ref', 'state', 'options', 'ask', 'tasks', 'separate_reason', 'request',
  'user_kind', 'user_kind_why', 'user_kind_words', 'user_kind_about',
])

/** The words of a listed write, at most: the journal holds them whole. */
const WORDS_MAX = 2_000

/** The thread a held op names. */
export const threadOf = (w: HeldThreadWrite): string | undefined => (w.op === 'thread_create' ? w.newThread : text(threadArgsRead(w.args).id)) || undefined
/** The words of a held op, for a reader of the list. */
function wordsOf(w: HeldThreadWrite): string | undefined {
  const { args } = w
  return [args.reply, args.text, args.tldr, args.title, args.close_why, args.description, args.words].map(text).find(Boolean)
}

function listed(w: HeldThreadWrite, fields?: string[]): PendingThreadWrite {
  const thread = threadOf(w), words = wordsOf(w), to = text(w.args.to) || text(w.args.merge_into) || text(w.args.into)
  return { op: w.op, at: new Date(w.at).toISOString(), ...(thread ? { thread } : {}), ...(words ? { words: words.length > WORDS_MAX ? `${words.slice(0, WORDS_MAX)}…` : words } : {}), ...(to ? { to } : {}), ...(fields?.length ? { fields } : {}) }
}

const pick = (o: Record<string, unknown>, keys: ReadonlySet<string>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && keys.has(k)))
const beyond = (o: Record<string, unknown>, keys: ReadonlySet<string>): string[] => Object.keys(o).filter((k) => o[k] !== undefined && !keys.has(k))

/** The input a held thread_create opens its thread with, as the route reads it (org-threads-v1.ts POST open). */
function openInput(w: HeldThreadWrite, open: Record<string, unknown>): OpenThreadInput {
  const shown = pick(open, SHOWN_CREATE)
  const id = w.newThread
  return { ...shown, title: text(open.title), text: text(open.text) || text(open.reply), from: text(open.from) || 'node', id, request: startsRequest(open.request) } as OpenThreadInput
}

const SAID: ReadonlySet<string> = new Set(['title', 'reply', 'latest', 'description', 'ask', 'state'])

/** Whether the copied thread says every field these updates left it with. One that wrote anything else (a close, a choice) cannot be told by its words. */
function says(t: OrgThread, updates: readonly HeldThreadWrite[]): boolean {
  try {
    const left: Record<string, unknown> = Object.assign({}, ...updates.map((w) => patchOfUpdate(w.args)))
    const keys = Object.keys(left).filter((k) => left[k] !== undefined && k !== 'news')
    return keys.length > 0 && keys.every((k) => SAID.has(k) && text(t[k as keyof OrgThread]) === text(left[k]))
  } catch { return false }
}

/**
 * The updates of a copied thread that are in the copy already: only ones the leader took, and as it takes
 * them in order, the longest run from the first whose fields, taken together, the thread says. The last
 * one alone proves nothing: a state it had before is said by the copy that lacks the result between them.
 */
function heldInCopy(t: OrgThread, updates: readonly HeldThreadWrite[]): readonly HeldThreadWrite[] {
  const waits = updates.findIndex((w) => w.state !== 'awaiting')
  const took = waits < 0 ? updates : updates.slice(0, waits)
  for (let n = took.length; n > 0; n--) if (says(t, took.slice(0, n))) return took.slice(0, n)
  return []
}

/** The writes of one node, in the order they were made, over its copied threads. Pure. */
export function foldHeldThreadWrites(file: ThreadsFile, held: readonly HeldThreadWrite[]): ThreadsOverlayResult {
  let cur = file
  const pending = new Set<string>()
  const listedBy = new Map<string, PendingThreadWrite>()
  const placed = new Map<string, string | null>()
  /** The write whose words each thread's summary is now. */
  const said = new Map<string, HeldThreadWrite>()
  const saysNow = (id: string, w: HeldThreadWrite): void => {
    const under = said.get(id)
    if (under && text(under.args.reply) !== text(w.args.reply)) list(under, [...new Set([...(listedBy.get(writeKey(under))?.fields ?? []), 'reply'])])
    said.set(id, w)
  }
  const writes = held.map((w) => ({ ...w, args: threadArgsRead(w.args) }))
  const list = (w: HeldThreadWrite, fields?: string[]): void => { listedBy.set(writeKey(w), listed(w, fields)) }
  const inCopy = new Set(file.threads.flatMap((t) => heldInCopy(t, writes.filter((w) => w.op === 'thread_update' && threadOf(w) === t.id))))
  for (const w of writes) {
    const by = `task:${w.forTask ?? file.taskId}` as const
    const at = new Date(w.at).toISOString()
    const source = w.callerSid ? { sid: w.callerSid } : undefined
    const id = threadOf(w)
    if (id && cur.threads.some((t) => t.id === id)) placed.set(writeKey(w), inCopy.has(w) ? null : id)
    try {
      if (w.op === 'thread_create' && w.newThread) {
        // The leader opened it already: this copy came before the word that it did.
        if (cur.threads.some((t) => t.id === w.newThread)) { placed.set(writeKey(w), null); continue }
        const open = openOfCreate(w.args)
        // With `into` it opens nothing: his messages go to a thread that is there.
        if (text(open.into)) { list(w); continue }
        const id = w.newThread
        // From his chat it opens on its title alone; which of his messages it takes is the leader's to say.
        const chat = { title: text(open.title), tldr: text(open.tldr), ...(text(open.description) ? { description: text(open.description) } : {}) }
        cur = open.from === 'chat' ? openForChat(cur, chat, undefined, by, at, () => freshForChat(chat, by, at, source, id)).file
          : openThread(cur, openInput(w, open), by, at, source).file
        pending.add(w.newThread)
        placed.set(writeKey(w), w.newThread)
        if (text(w.args.reply)) saysNow(w.newThread, w)
        // For his chat the Request's title goes on his messages, which are the leader's to put there.
        const rest = [...beyond(open, SHOWN_CREATE), ...(open.from === 'chat' && open.request ? ['request'] : [])]
        if (rest.length) list(w, rest)
        continue
      }
      if (w.op === 'thread_update' && id && cur.threads.some((t) => t.id === id)) {
        if (inCopy.has(w)) continue
        const patch = patchOfUpdate(w.args)
        const shown = pick(patch, SHOWN_UPDATE), rest = beyond(patch, SHOWN_UPDATE)
        if (Object.keys(shown).length) {
          // `done` is the older word for answered with nothing for him (the route maps it the same way).
          const done = shown.state === 'done' ? { state: 'answered', done: true } : {}
          cur = updateThread(cur, id, { ...shown, ...done } as ThreadPatch, by, at, source).file
          pending.add(id)
          if (text(shown.reply)) saysNow(id, w)
        }
        if (rest.length) list(w, rest)
        continue
      }
    } catch { /* the store refuses it as it stands: the leader says so when it runs it; listed until then */ }
    list(w)
  }
  const unshown = writes.flatMap((w) => listedBy.get(writeKey(w)) ?? [])
  return { file: cur, pending, unshown, listed: listedBy, placed }
}

/**
 * The held writes of a node: made for it, or on one of its threads (a session writes a thread of a task
 * under its own by id). One whose task no record says is every node's to list, never left out.
 */
export function writesOfNode(file: ThreadsFile, writes: readonly HeldThreadWrite[]): HeldThreadWrite[] {
  const here = new Set(file.threads.map((t) => t.id))
  for (const w of writes) if (w.newThread && w.forTask === file.taskId) here.add(w.newThread)
  return writes.filter((w) => !w.forTask || w.forTask === file.taskId || here.has(threadOf(w) ?? ''))
}

// --- What the routes ask ---

/** The held writes now, in seq order (away-wiring.ts installs the overlay's). */
type Source = () => Promise<HeldThreadWrite[]>
let source: Source | null = null
export function installHeldThreadWrites(s: Source | null): void { source = s }
export async function heldThreadWrites(): Promise<HeldThreadWrite[]> { return source ? source() : [] }

/**
 * On the companion, which keeps the copy of its own machine's Threads but not that machine's journal:
 * what the process manager there sent with one thread read (offline-host-core.ts threadWritesFor), under
 * a token only this process holds, which that read's own request carries. Never one state for all reads:
 * a later call would show an old frame's writes over a newer copy.
 */
export interface RelayedThreadWrites { writes: HeldThreadWrite[]; cut: number }
const relayed = new Map<string, RelayedThreadWrites>()

/** `asOf`: the leader's clock at this copy's last whole round: a write the leader took before it is in the copy. */
export function holdRelayedThreadWrites(rows: readonly unknown[], cut: unknown, asOf: number | null): string {
  const writes: HeldThreadWrite[] = []
  for (const r of rows as ReadonlyArray<(Partial<HeldThreadWrite> & { ackLeaderAt?: unknown }) | null>) {
    if (!r || typeof r.opId !== 'string' || typeof r.seq !== 'number' || typeof r.at !== 'number' || typeof r.op !== 'string' || !r.args || typeof r.args !== 'object') continue
    const { ackLeaderAt, ...w } = r
    const taken = typeof ackLeaderAt === 'number'
    if (taken && asOf !== null && asOf > ackLeaderAt) continue
    writes.push({ ...w, state: taken ? 'awaiting' : 'pending' } as HeldThreadWrite)
  }
  const token = randomUUID()
  relayed.set(token, { writes, cut: typeof cut === 'number' && cut > 0 ? cut : 0 })
  return token
}
export function releaseRelayedThreadWrites(token: string): void { relayed.delete(token) }
export function relayedThreadWrites(token: unknown): RelayedThreadWrites | undefined { return typeof token === 'string' ? relayed.get(token) : undefined }

const made = new WeakMap<ThreadsFile, { sig: string; result: ThreadsOverlayResult }>()
/** One text for the writes on a node: another one, another answer. */
export const writesSig = (writes: readonly HeldThreadWrite[]): string => writes.map((w) => `${writeKey(w)}${w.state === 'awaiting' ? 'a' : ''}`).join(',')

/** `foldHeldThreadWrites` for a node, the same object while neither its copy nor its writes changed. */
export function withHeldThreadWrites(file: ThreadsFile, all: readonly HeldThreadWrite[]): ThreadsOverlayResult {
  const writes = writesOfNode(file, all)
  const sig = writesSig(writes)
  const had = made.get(file)
  if (had?.sig === sig) return had.result
  const result = writes.length ? foldHeldThreadWrites(file, writes) : { file, pending: new Set<string>(), unshown: [], listed: new Map(), placed: new Map() }
  made.set(file, { sig, result })
  return result
}
