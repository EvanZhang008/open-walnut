/**
 * org-answer-shapes.ts: the compact answers an agent reads from the Org ops (threads, the inbox,
 * boards, topics, the org): a receipt for each write and a page of short rows for each list.
 * answer.ts holds every answer to its cap; these give the cap something small to hold, so it
 * never has to cut blindly.
 *
 * 2026-11-21: in seven days thread_update answered the whole thread it had just changed (159
 * answers over 10,000 characters, max 27,446, shown by the harness as a FAILED call), and
 * thread_list answered every open thread with every message (p95 14.6K, max 50K), so a VP saved
 * it to a file and read it with jq. Pure, no I/O: the ops' shapes and the tests call these.
 */
import type { OrgThread, ThreadMessage } from '../core/org/threads-model.js'
import { unansweredCount, type OwedThread } from '../core/org/thread-owed.js'
import { deliveryOpen, heldOpen } from '../core/org/thread-answer-facts.js'
import { briefSectionsBlock } from '../core/sessions/brief-structure.js'
import { requestsOn } from '../core/org/request-list.js'
import { requestOn, type ThreadReply } from '../core/org/thread-requests.js'
import { answeredAll } from '../core/org/thread-picked.js'
import { isOpenerCopy } from '../core/org/thread-message-fields.js'
import { askBesideReply, waitingDecision } from '../core/org/kept-served.js'
import { STATUS5_WORDS, type Status5 } from '../core/org/thread-status5.js'
import { answerTo, cardSays } from '../core/org/thread-said.js'
import type { UnreadWords } from '../core/org/unread-here.js'
import { ANSWER_CEILING_CHARS, CONTENT_MAX_CHARS, cutMark, type OpAnswer } from './answer.js'
// Note for the coordinator: src/ops/answer-text.ts (the shared short/cut helpers) did not exist when
// this was written, so `cut` below builds on cutMark directly; move it onto answer-text.ts once it lands.

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
export const objOf = (v: unknown): Obj => (isObj(v) ? v : {})

/**
 * `text` cut to `max` characters by code point (a cut surrogate pair is JSON a client cannot read),
 * ending with cutMark: a write refuses text that carries it (answer.ts cutTextRefusal), so a cut
 * read is never stored back as if it were whole.
 */
export function cut(text: unknown, max: number): string {
  const s = typeof text === 'string' ? text : ''
  if (s.length <= max) return s
  const points = Array.from(s)
  if (points.length <= max) return s
  return `${points.slice(0, max).join('').trimEnd()}… ${cutMark(points.length - max)}`
}

/** `text` on one line, cut to `max`: a row's short preview. */
export const line = (text: unknown, max: number): string => cut(typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '', max)

/** Top-level keys whose text says what happened or what to do next: a receipt always keeps them (`to_fix`: core/org/thread-label-check.ts; `other_asks`: core/org/thread-supersede.ts). */
const NOTE_KEYS = ['outcome', 'next', 'walnut_note', 'instruction', 'ref', 'hint', 'error', 'code', 'to_fix', 'other_asks']

/**
 * The note keys of a result (outcome, next, walnut_note...) and its short top-level values
 * (an id, a count, a flag, a title), never a nested object: what every receipt starts from.
 */
export function receiptBase(result: unknown, keep: readonly string[] = []): Obj {
  const r = objOf(result)
  const out: Obj = {}
  for (const [k, v] of Object.entries(r)) {
    if (NOTE_KEYS.includes(k) || keep.includes(k)) { out[k] = v; continue }
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v
    else if (typeof v === 'string' && v.length <= 200) out[k] = v
  }
  return out
}

/**
 * What a read of Threads made from a host's copy says of it (web/routes/threads-copy-read.ts `copy`),
 * as words after its outcome; '' for the leader's own answer.
 */
export function copyWords(result: unknown): string {
  const c = objOf(result).copy as { as_of?: string; absent?: string[]; on_top?: number; pending_writes?: unknown[]; pending_writes_cut?: number } | undefined
  if (!c) return ''
  return ` The leader is away: this is this host's copy${c.as_of ? ` as of ${c.as_of}` : ''}.`
    + (c.on_top ? ` ${c.on_top} write(s) made on this host wait on top of it for the leader.` : '')
    + (c.pending_writes?.length ? ` ${c.pending_writes.length} of them not shown whole on the threads: pending_writes lists them.` : '')
    + (c.pending_writes_cut ? ` ${c.pending_writes_cut} older one(s) are kept for the leader but not shown here.` : '')
    + (c.absent?.length ? ` Too large to be in it, read them once the leader is back: ${c.absent.join(', ')}.` : '')
}

/** Only `keys` of `value` that are set: a small copy of an object a write answered whole. */
export function pick(value: unknown, keys: readonly string[]): Obj {
  const v = objOf(value)
  const out: Obj = {}
  for (const k of keys) if (v[k] !== undefined && v[k] !== null && v[k] !== '') out[k] = v[k]
  return out
}

export interface Page { offset: number; shown: number; total: number; next_offset?: number }

/** A page of `rows`: `offset` and `limit` from the call, `limit` defaulting to `def`. */
export function pageOf<T>(rows: readonly T[], args: { offset?: unknown; limit?: unknown }, def: number): { rows: T[]; page: Page } {
  const offset = typeof args.offset === 'number' && args.offset > 0 ? Math.floor(args.offset) : 0
  const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.floor(args.limit) : def
  const shown = rows.slice(offset, offset + limit)
  const next = offset + shown.length
  return { rows: shown, page: { offset, shown: shown.length, total: rows.length, ...(next < rows.length ? { next_offset: next } : {}) } }
}

/** Room a page leaves under its answer's cap for the note answer.ts would add. */
const PAGE_ROOM = 800
/** The most of one page an answer held to `max` holds (answer.ts gives a shape its cap): room left for its note. */
export const pageBudget = (max: number): number => Math.max(1_000, max - PAGE_ROOM)
/** The most of one page under answer.ts's default content cap. */
export const PAGE_BUDGET = pageBudget(CONTENT_MAX_CHARS)

/**
 * `render` over the first of `rows`, fewer until the answer fits `budget`. A page says where the
 * next one starts, so it is never cut blindly: answer.ts would drop rows from its end and the next
 * page would skip them.
 */
export function fitPage<T>(rows: readonly T[], offset: number, total: number, render: (rows: T[], page: Page) => Obj, budget = PAGE_BUDGET): Obj {
  let n = rows.length
  for (;;) {
    const shown = rows.slice(0, n)
    const end = offset + shown.length
    const out = render(shown, { offset, shown: shown.length, total, ...(end < total ? { next_offset: end } : {}) })
    if (n <= 1 || JSON.stringify(out).length <= budget) return out
    n = n > 10 ? Math.floor(n * 0.9) : n - 1
  }
}

/** The call that reads the next page, as the tool takes it, or '' on the last page. */
export function nextPageCall(op: string, args: Obj, page: Page): string {
  if (page.next_offset === undefined) return ''
  const given = Object.fromEntries(Object.entries(args).filter(([k, v]) => v !== undefined && k !== 'offset'))
  return `${op} ${JSON.stringify({ ...given, offset: page.next_offset })}`
}

/** "rows 1-20 of 57" for an outcome line. */
export const pageWords = (page: Page, noun: string): string =>
  page.total === 0 ? `no ${noun}` : page.shown === page.total ? `${page.total} ${noun}` : `${noun} ${page.offset + 1}-${page.offset + page.shown} of ${page.total}`

// ── Threads ─────────────────────────────────────────────────────────────────

/** A thread as a read returns it: the stored one plus what the route projects (shown, owner...). */
export type ThreadLike = Partial<OrgThread> & {
  id: string; owner?: unknown; shown?: boolean; askedIn?: { task?: string; title?: string }
  /** The group his view draws it in, and why, while the read carries them (core/org/thread-group-fields.ts). */
  group?: string; stands?: string; why?: string; unread?: string[]; unreadTotal?: number
  /** Asked with `unread`: what he has not read, whole (core/org/unread-here.ts), and the `covers` that settles it. */
  unread_here?: { read: UnreadWords[]; told: UnreadWords[]; covers: string }
  /** threads_conversation_status: its five-status and each message's, as the route judged them (core/org/thread-status5.ts). */
  status5?: Status5
}

/** Thread_list's page when the call names no limit (fewer when its rows run long: fitPage). */
export const THREAD_LIST_PAGE = 20
/** Thread_get's newest messages when the call names no limit. */
export const THREAD_GET_MESSAGES = 10
/** Each message's words and answer in thread_get when the call names no body_max. */
export const THREAD_BODY_MAX = 600

const future = (iso: unknown): boolean => typeof iso === 'string' && Date.parse(iso) > Date.now()

/** The few fields that say where a thread stands: every thread write's receipt, and a list row's head. */
export function threadReceipt(t: ThreadLike | undefined): Obj | undefined {
  if (!t?.id) return undefined
  const messages = Array.isArray(t.messages) ? t.messages : []
  return {
    id: t.id,
    ...(t.title ? { title: line(t.title, 120) } : {}),
    state: t.closed ? 'closed' : t.state,
    ...(t.closed ? { closed: t.closed.how } : {}),
    messages: messages.length,
    // Written on this host while the leader is away, not taken by it yet (web/routes/threads-copy-read.ts).
    ...((t as { pending?: boolean }).pending ? { pending: true } : {}),
    ...(t.watched && !t.closed ? { watched: t.watched.by === 'human' ? 'by the user' : 'by you' } : {}),
    ...(t.snoozed && !t.closed && future(t.snoozed.until) ? { snoozed_until: t.snoozed.until } : {}),
    ...(t.askedIn?.task ? { asked_in: t.askedIn.task } : {}),
    ...(t.ackPlaced && !t.closed ? { placed: t.ackPlaced.to } : {}),
    ...(t.movedTo ? { moved_to: t.movedTo.task } : {}),
    // threads_layers: the parent it hangs under, as thread_update's branch_of names it, and who put it there (core/org/thread-layers.ts).
    ...(t.branchOf && !t.closed ? { branch_of: t.branchOf.id, ...(t.branchOf.name ? { branch_name: line(t.branchOf.name, 80) } : {}), ...(t.branchOf.via ? { branch_via: t.branchOf.via } : {}) } : {}),
    // Closed as merged (core/org/thread-merged-record.ts): the thread it went into.
    ...(t.closed && t.mergedInto?.id ? { merged_into: t.mergedInto.id } : {}),
    // Where his view draws it and why, and the messages whose answers he has not acknowledged (core/org/thread-group-why.ts).
    ...(t.group ? { group: t.group } : {}),
    // Where its work stands, only when its state does not say it already (a working thread's stands is working).
    ...(t.stands && t.stands !== t.state ? { stands: t.stands } : {}),
    ...(t.why ? { why: line(t.why, 120) } : {}),
    ...(t.unread?.length ? { unread: t.unread } : {}),
    // The read names at most five (capUnread): how many there are when it names fewer.
    ...(t.unread?.length && (t.unreadTotal ?? 0) > t.unread.length ? { unread_total: t.unreadTotal } : {}),
    // threads_conversation_status: the thread's five-status in his card's own words, so an agent repeats those and not `state`.
    ...(t.status5?.thread ? { status5: STATUS5_WORDS[t.status5.thread] } : {}),
  }
}

/** The question an agent's read gives beside the card's reply: the decision that waits on the user there (core/org/kept-served.ts), or one asked in another task. Never one that is over. */
const askShown = (t: ThreadLike): string | undefined =>
  askBesideReply(t as OrgThread) ?? (t.askedIn && !t.closed ? t.ask : undefined)

/** One row of thread_list: where it stands and one line of the newest message, never the bodies. */
export function threadRow(t: ThreadLike, opts: { bodies?: boolean; bodyMax?: number } = {}): Obj {
  const messages = Array.isArray(t.messages) ? t.messages : []
  const last = messages[messages.length - 1]
  const tasks = Array.isArray(t.tasks) ? t.tasks : []
  const bodyMax = opts.bodyMax ?? THREAD_BODY_MAX
  const head = threadReceipt(t)
  const asks = askShown(t), says = cardSays(t)
  return {
    ...head,
    ...(head?.title ? { title: line(t.title, 80) } : {}),
    // Its one line (thread_update tldr, stored as latest), null when it has none: the node keeps it
    // current, so its list says which have none (2026-12-18: a node asked to fill them in could not tell).
    tldr: t.latest || null,
    ...(asks ? { ask: line(asks, 100) } : {}),
    // His questions with no answer on record: the rule every refusal of a close names (core/org/thread-owed.ts).
    unanswered: unansweredCount({ ...t, messages } as OwedThread),
    ...(t.updatedAt ? { updated_at: t.updatedAt } : {}),
    ...(last ? { last: line(last.text, 100) } : {}),
    ...(says ? { reply: line(says.text, 140) } : {}),
    ...(tasks.length ? { tasks: tasks.length } : {}),
    ...(t.opener ? { opened_by_you: t.opener.from } : {}),
    ...(t.owner ? { owner: t.owner } : {}),
    ...(t.shown !== undefined ? { shown: t.shown } : {}),
    ...(opts.bodies ? { messages_shown: messages.map((m, i) => messageView(m, messages, i, bodyMax, true, t)) } : {}),
  }
}

/** Beside words the thread itself holds cut: no read of it gives the rest. */
const STORED_CUT = 'cut when stored: the chat holds it whole (task_history)'
/** The same of a reply not delivered yet: no chat holds it. */
const COMING_WHOLE = 'cut when stored: the whole one is on its way to you as his message'

/**
 * His messages that `answer`, the read of `t` as its caller gets it, shows whole, of those the caller may not have yet (a reply still on its way, a line with no answer): every word of the
 * message, not cut to body_max, by the answer's cap or when it was stored. What marks them read by the caller. Pure.
 */
export function repliesShownWhole(t: ThreadLike, answer: unknown): string[] {
  const shown = objOf(objOf(answer).thread)
  const rows = [shown.messages_shown, shown.messages].flatMap((x) => (Array.isArray(x) ? x as Obj[] : []))
  return (t.messages ?? []).filter((m) => (deliveryOpen(m) ? !m.delivery?.seen : !m.answer) && !m.clipped && rows.some((r) => r?.id === m.id && r.text === m.text)).map((m) => m.id)
}

/**
 * One message for a read: his words and the node's answer, each cut to `max`. An answer that is
 * the same text as an earlier message's (one reply under several of his messages) names that
 * message instead of being copied again. One that only held the work (a holding part)
 * says so (`interim`) while the thread still owes it (heldOpen, on the whole
 * thread `t`): the node's read is the record, as its reminder is (thread-recheck.ts), so a held
 * question the node answered past still reads to it as holding words only, the very question the
 * reminder names (review r1 of still-waits, M1); `handed_to`: the tasks a reply that handed it on gave it to.
 */
function messageView(m: ThreadMessage, all: readonly ThreadMessage[], i: number, max: number, dedupe: boolean, t: ThreadLike): Obj {
  const said = answerTo(m), earlier = said && dedupe ? all.slice(0, i).find((x) => answerTo(x)?.text === said.text) : undefined
  const text = typeof m.text === 'string' ? m.text : ''
  const asked = [...new Set(answeredAll({ messages: [], ...t } as OrgThread, m).map((r) => (r.ask ?? r.text).trim()).filter(Boolean))]
  const answer = said
    ? earlier ? { same_as: earlier.id, at: said.at }
      : { text: cut(said.text, max), at: said.at, ...(said.text.length > max ? { chars: said.text.length } : {}), ...(said.clipped ? { clipped: STORED_CUT } : {}), ...(heldOpen(t, m) ? { interim: true, ...(said.handedTo ? { handed_to: said.handedTo } : {}) } : {}) }
    : undefined
  // The number every line's word and call on his message takes (continues, replaces, request, same, follows).
  const of = requestOn(m as Parameters<typeof requestOn>[0])
  return {
    ...(of ? { request: `#${of.req}`, ...(of.reqNode ? { node: of.reqNode } : {}) } : {}), ...itemPlace(m), id: m.id, at: m.at, ...(m.via && m.via !== 'chat' ? { via: m.via } : {}),
    text: cut(text, max), ...(text.length > max ? { chars: text.length } : {}), ...(m.clipped ? { clipped: deliveryOpen(m) ? COMING_WHOLE : STORED_CUT } : {}),
    // A pick alone ("Yes") says nothing to whoever reads it later: the question it answered, which its card shows no more.
    ...(asked.length ? { to_question: cut(asked.join(' / '), TO_QUESTION_MAX) } : {}),
    ...(m.images?.length ? { images: m.images.length } : {}),
    ...(answer ? { answer } : {}),
    ...(m.readAt ? { read: true } : {}),
    ...(m.replies?.some((r) => r.n) ? { replies: m.replies.map((r) => replyRow(r, m, t.status5)) } : {}),
  }
}

/**
 * Where a message was before a move, and what it replies to: his message and the node's reply alike. Its place on the card
 * (`n`, core/org/thread-message-numbers.ts) is never shown to an agent: written "#12" it was read as the number of a
 * Request, which is the one number a line and a call take (2026-12-26).
 */
function itemPlace(x: { was?: { thread: string; n: number }; replyTo?: { thread: string; id: string } }): Obj {
  return {
    ...(x.was ? { was: x.was.thread } : {}),
    ...(x.replyTo ? { reply_to: x.replyTo } : {}),
  }
}

/**
 * One reply of the node under a message or its first post, without its words (the answer or the
 * summary carries them): its id, kind and line, and its request's number and name as
 * thread_update `ack_replies` names it ({ req, node?, name }).
 */
const replyRow = (r: ThreadReply, head: { req?: number; reqNode?: string }, s5?: Status5): Obj => ({
  ...itemPlace(r), ...(r.id ? { id: r.id } : {}), name: r.name, ...(head.req !== undefined ? { req: head.req } : {}), ...(head.reqNode ? { node: head.reqNode } : {}),
  kind: r.kind, at: r.at, ...(r.tldr ? { tldr: r.tldr } : {}), ...(r.snoozed ? { snoozed_until: r.snoozed.until } : {}),
  // His messages are acknowledged from the start: only the node's say their status.
  ...(r.id && s5?.messages[r.id] ? { status5: STATUS5_WORDS[s5.messages[r.id]!] } : {}),
})

/** Thread_get's answer: the thread's head and its newest messages, or one message whole. */
/** Thread_get's most: one whole message (his words, or its answer: each up to THREAD_ANSWER_MAX, 16,000), both where they fit. */
export const THREAD_GET_MAX = ANSWER_CEILING_CHARS

/** The question his message answered, as it stands beside that message (messageView). */
const TO_QUESTION_MAX = 200

/** His words an unread message stands under, as thread_get {"unread": true} gives them: enough to head an answer with. */
const ASKED_MAX = 400

/** `n` of the messages he has not read, from the `from`th on: each whole, with its Request's number and his words; `told`: words that only tell how the work goes, which the same covers settles. */
export function unreadRead(t: ThreadLike, from: number, n: number): Obj {
  const here = t.unread_here!, his = new Map((t.messages ?? []).map((m) => [m.id, m] as const))
  const said = new Set<string>()
  const row = (x: UnreadWords): Obj => {
    const m = x.under ? his.get(x.under) : undefined, of = m && requestOn(m as Parameters<typeof requestOn>[0])
    // His words once: the next replies under them name the same request.
    const asked = m && !said.has(m.id) ? { he_wrote: cut(m.text, ASKED_MAX) } : {}
    if (m) said.add(m.id)
    return { id: x.id, at: x.at, ...(of ? { request: `#${of.req}`, ...(of.reqNode ? { node: of.reqNode } : {}) } : {}), ...(m ? { under: m.id, ...asked } : { on: 'the first post' }), text: x.text }
  }
  return {
    ...(here.read.length && from + n >= here.read.length ? { covers: here.covers } : {}), unread_total: here.read.length, unread: here.read.slice(from, from + n).map(row),
    ...(here.told.length ? { told: here.told.map((x) => ({ id: x.id, at: x.at, text: cut(x.text, ASKED_MAX) })) } : {}),
  }
}

/** Which of one message thread_get shows whole: both, his words only, or the answer only. */
export type MessagePart = 'both' | 'text' | 'answer'

const requestList = (t: ThreadLike): Obj => {
  const all = Array.isArray(t.messages) ? requestsOn(t as never).filter((r) => r.no !== undefined).map((r) => `#${r.no} ${r.title ?? t.title ?? ''}`.trim()) : []
  return all.length ? { requests: all } : {}
}

export function threadRead(t: ThreadLike, opts: { limit?: number; bodyMax?: number; message?: string; part?: MessagePart } = {}): Obj {
  const messages = Array.isArray(t.messages) ? t.messages : []
  const one = opts.message ? messages.findIndex((m) => m.id === opts.message) : -1
  if (one >= 0) {
    // One message asked for: whole, never `same_as`, beside only where the thread stands.
    const m = messages[one]
    const view = messageView(m, messages, one, Number.MAX_SAFE_INTEGER, false, t)
    const part = opts.part ?? 'both'
    if (part === 'text') delete view.answer
    if (part === 'answer') { delete view.text; delete view.images }
    const said = part === 'text' ? answerTo(m) : undefined
    if (said) view.answer_chars = said.text.length
    return { ...threadReceipt(t), position: one + 1, messages_shown: [view] }
  }
  const max = opts.bodyMax ?? THREAD_BODY_MAX
  const limit = opts.limit ?? THREAD_GET_MESSAGES
  const from = Math.max(0, messages.length - limit)
  const shown = messages.slice(from)
  const waits = waitingDecision(t), asks = askShown(t), says = cardSays(t), options = waits?.kept ? waits.options : t.options
  const tasks = Array.isArray(t.tasks) ? t.tasks : []
  return {
    ...threadReceipt(t),
    // Its one line and its description (thread_update tldr, description), the node's to keep current.
    tldr: t.latest || null,
    ...(t.description ? { description: cut(t.description, max) } : {}),
    ...(asks ? { ask: cut(asks, max) } : {}),
    // Nothing waits on him, and his words have no answer yet: the question they came on, so whoever reads them knows what they answer.
    ...(!asks && t.ask && !t.closed && unansweredCount({ ...t, messages } as OwedThread) > 0 ? { ask_replied: cut(t.ask, max) } : {}),
    // The decision still waits under a newer reply: which one, since when, its choices.
    ...(waits?.kept ? { ...(waits.id ? { ask_id: waits.id } : {}), ...(waits.at ? { asked_at: waits.at } : {}) } : {}),
    ...(says ? { reply: says.text } : {}),
    ...(t.replyAt ? { reply_at: t.replyAt } : {}),
    ...(options?.length ? { options: options.map((o) => pick(o, ['id', 'label', 'recommended'])) } : {}),
    ...(tasks.length ? { tasks } : {}),
    ...(t.known ? { known_through: t.known.through } : {}),
    ...(t.follows ? { follows: t.follows } : {}),
    ...(t.movedFrom ? { moved_from: t.movedFrom.task } : {}),
    // The first post is a message like his (its Request's number, its id); its later replies under it, never its own copy (thread-message-fields.ts isOpenerCopy).
    ...(t.opener ? { opener: { ...itemPlace(t.opener), ...(t.opener.req !== undefined ? { request: `#${t.opener.req}` } : {}), ...(t.opener.id ? { id: t.opener.id } : {}), from: t.opener.from, ...(t.opener.ref ? { ref: t.opener.ref } : {}), at: t.opener.at, text: cut(t.opener.text, max), ...(t.opener.id && t.status5?.messages[t.opener.id] ? { status5: t.status5.messages[t.opener.id] } : {}), ...(t.opener.replies?.some((r) => r.n && !isOpenerCopy(r)) ? { replies: t.opener.replies.filter((r) => !isOpenerCopy(r)).map((r) => replyRow(r, t.opener!, t.status5)) } : {}) } } : {}),
    ...(t.artifacts?.length ? { artifacts: t.artifacts } : {}),
    ...(t.owner ? { owner: t.owner } : {}),
    ...(t.createdAt ? { created_at: t.createdAt } : {}),
    ...(t.updatedAt ? { updated_at: t.updatedAt } : {}),
    // Its Requests, by the number a card line names each by.
    ...requestList(t),
    // The newest, each cut, with how many came before.
    messages_shown: shown.map((m, k) => messageView(m, messages, from + k, max, true, t)),
    ...(from > 0 ? { earlier_messages: from } : {}),
  }
}

// ── The Brief, and what is open (brief_read, brief_write: ops/tasks.ts; open_items: ops/work.ts) ──

/** Lines of each Brief section an agent's brief_read shows when the call names no section. */
export const BRIEF_SECTION_LINES = 10
/** Moves of `fresh` a brief_read shows. */
const BRIEF_MOVES_SHOWN = 15

/** The most one brief_read answers an agent: a whole letter (up to 16,000 characters) with room around it. */
export const BRIEF_READ_MAX = ANSWER_CEILING_CHARS

/**
 * Brief_read's answer to an agent. The full read carried Walnut's live lists twice (`sections`,
 * and again inside `rules`) and every list whole (p95 25,745 characters, max 30.6K). Here the
 * letter stays whole (an edit quotes it), and what gives way to fit is everything else, in this
 * order: the rules lose their copy of the lists; each list keeps its first lines unless `section`
 * names it; the rules are cut; the lists shrink to their counts. Only a letter that cannot fit
 * even alone is cut, marked, with the call that reads it whole. A compact read (`compact: true`)
 * and an off Brief are already short and pass as they are.
 */
export function briefReadAnswer(result: unknown, args: Record<string, unknown>, max = BRIEF_READ_MAX): unknown {
  const r = objOf(result)
  if (r.off || r.compact) return result
  const want = typeof args.section === 'string' ? args.section : undefined
  const sections = isObj(r.sections) ? r.sections as Record<string, string[]> : null
  const brief = objOf(r.brief)
  const fresh = objOf(r.fresh)
  let rules = typeof r.rules === 'string' ? r.rules : undefined
  if (rules && sections) {
    const block = briefSectionsBlock(sections as Parameters<typeof briefSectionsBlock>[0])
    if (block && rules.includes(block)) rules = rules.replace(block, '(Walnut\'s live lists: under `sections`.)')
  }
  const build = (lines: number, rulesMax: number, moves: number, letterMax?: number): Obj => {
    const more: Record<string, number> = {}
    const shown = sections ? Object.fromEntries(Object.entries(sections).map(([k, rows]) => {
      const list = Array.isArray(rows) ? rows : []
      if (want === k || list.length <= lines) return [k, list]
      more[k] = list.length - lines
      return [k, list.slice(0, lines)]
    })) : sections
    const few = (v: unknown) => (Array.isArray(v) ? v.slice(0, moves) : v)
    const cutLists = Object.keys(more)
    const text = typeof brief.text === 'string' ? brief.text : ''
    const letterCut = letterMax !== undefined && text.length > letterMax
    const nexts = [
      String(r.next ?? ''),
      cutLists.length ? `A whole list: brief_read {"section":"${cutLists[0]}"} (one of ${cutLists.join(', ')}).` : '',
      letterCut ? 'The letter is longer than one answer holds: brief_read {"_full":true} reads it whole; edit it with brief_write edits, never by writing this cut text back.' : '',
    ].filter(Boolean)
    return {
      ...receiptBase(r),
      brief: r.brief ? { text: letterCut ? cut(text, letterMax!) : text, at: brief.at, ...(Array.isArray(brief.text_sources) ? { text_sources: brief.text_sources.length } : {}) } : null,
      ...(r.fresh ? { fresh: { ...fresh, ...(fresh.moved ? { moved: few(fresh.moved) } : {}), ...(fresh.finished ? { finished: few(fresh.finished) } : {}), ...(fresh.newAsks ? { newAsks: few(fresh.newAsks) } : {}) } } : {}),
      sections: shown,
      ...(cutLists.length ? { sections_more: more } : {}),
      ...(r.health ? { health: pick(r.health, ['line']) } : {}),
      ...(rules !== undefined ? { rules: cut(rules, rulesMax) } : {}),
      ...(nexts.length ? { next: nexts.join(' ') } : {}),
    }
  }
  // Room for the note answer.ts adds if anything were still over.
  const budget = max - 600
  const fits = (v: Obj) => JSON.stringify(v).length <= budget
  for (const [lines, rulesMax, moves] of [[BRIEF_SECTION_LINES, 1e9, BRIEF_MOVES_SHOWN], [BRIEF_SECTION_LINES, 3_000, BRIEF_MOVES_SHOWN], [5, 1_500, 10], [2, 600, 5], [0, 300, 3]] as const) {
    const out = build(lines, rulesMax, moves)
    if (fits(out)) return out
  }
  // The letter alone is over: cut it to what is left, marked, with the call that reads it whole.
  const bare = build(0, 300, 3, 0)
  return build(0, 300, 3, Math.max(1_000, budget - JSON.stringify(bare).length - 200))
}

/** Brief_write's receipt: the size, the limit and the lines to fix, never the letter it stored. */
export function briefWriteAnswer(result: unknown): unknown {
  const r = objOf(result)
  const issues = Array.isArray(r.issues) ? r.issues : []
  return {
    ...receiptBase(r),
    ...(r.brief ? { brief: pick(r.brief, ['at']) } : {}),
    ...(issues.length ? { issues: issues.slice(0, 20), ...(issues.length > 20 ? { issues_more: issues.length - 20 } : {}) } : {}),
  }
}

/** Rows of each open_items list an agent reads. */
const OPEN_LIST_ROWS = 15

/**
 * Open_items' answer to an agent (p95 24.7K): each list keeps its first rows, counted under
 * `<list>_more`. A hook's answer (compact, stop) is the hook's own output and passes as it is;
 * so does `full: true`, the restatement read whole on purpose.
 */
export function openItemsAnswer(result: unknown, args: Record<string, unknown>): unknown {
  if (args.hook !== undefined || args.full === true) return result
  const r = objOf(result)
  const out: Obj = {}
  for (const [k, v] of Object.entries(r)) {
    if (Array.isArray(v) && v.length > OPEN_LIST_ROWS) { out[k] = v.slice(0, OPEN_LIST_ROWS); out[`${k}_more`] = v.length - OPEN_LIST_ROWS }
    else out[k] = v
  }
  return out
}

/**
 * The answer policies for ops kept in other files, ready to set as their `answer`:
 * brief_read and brief_write (ops/tasks.ts), open_items (ops/work.ts).
 */
export const BRIEF_READ_ANSWER: OpAnswer = { kind: 'content', max: BRIEF_READ_MAX, whole: 'brief_read {"_full":true}', shape: ({ result, args, max }) => briefReadAnswer(result, args, max) }
export const BRIEF_WRITE_ANSWER: OpAnswer = {
  kind: 'receipt', whole: 'brief_read {"_full":true}', shape: ({ result }) => briefWriteAnswer(result),
  partial: { content: 'brief_write {"edits":[{"old":"<exact text>","new":"<its replacement>"}]}' },
}
export const OPEN_ITEMS_ANSWER: OpAnswer = { kind: 'content', shape: ({ result, args }) => openItemsAnswer(result, args) }
