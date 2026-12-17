/**
 * A refusal of a thread write says the call that goes through: the caller's own arguments with what
 * was missing, or the keys the op takes (ops/org-threads.ts: thread_update, thread_create,
 * thread_split).
 *
 * The call it offers is never the call that was just refused (2026-12-17: a node closed a thread with
 * close and close_why, was refused not_reacted, and "the call that goes through" was its own call with
 * close_why again; sending it was refused the same way). Until then each refusal had one branch of an
 * if chain that added its field whether or not the caller had already sent it. Now every refusal is one
 * row of CORRECTIONS, and one rule reads every row (`changes`): an offer is said only when it adds a
 * field the call does not carry, leaves one of its fields out, or is another op. When nothing is left
 * to offer, the refusal says the call already carries what would be added and that the same call is
 * refused again, in place of "the call that goes through" (a row may say what blocks it: `said`).
 * tests/ops/corrected-call-guard.test.ts walks every row with a call that already carries what the
 * row adds; a new row is refused there until it is walked too.
 */
import { READ_REFUSAL } from '../core/org/threads-model-facts.js'
import { CLOSE_WHY_FIELD, FINISHED_DOOR, HIS_DECISION_WORDS, OTHER_NODE_WORDS } from '../core/org/thread-node-close.js'
import { USER_KINDS } from '../core/org/user-kind.js'
import { reworded } from './own-refusal.js'

/** A refused call as a row reads it: the op, the refusal's code and words, and the arguments the caller gave. */
export interface RefusedCall { op: string; code: unknown; msg: string; given: Record<string, unknown> }

/** One call a refusal offers: the caller's own arguments, changed. */
export interface Offer {
  /** Another op than the refused one. */
  op?: string
  /** Fields it adds, each with the words that say what goes there. */
  add?: Record<string, unknown>
  /** Fields of the caller's it leaves out. */
  drop?: readonly string[]
  /** Only these fields of the caller's stay (with `op`: another call altogether). */
  keep?: readonly string[]
  /** Words after the call. */
  then?: string
}

/** One refusal and the calls that go through after it, read in order: the first row that matches speaks. */
export interface Correction {
  name: string
  when: (r: RefusedCall) => boolean
  /** The calls offered; none at all means no retry goes through (another node closes it). */
  offers: readonly Offer[]
  /** The refusal's words for this call, where its own words would send the caller to a field it already gave: what really blocks it. Default: the words as they are. */
  said?: (r: RefusedCall) => string
  /** Words after "the same call again is refused the same way", when nothing is offered: what the caller does instead. */
  instead?: string
}

/** A long value of the caller's own is named, not repeated, in a corrected call. */
export function callArgs(args: Record<string, unknown>, add: Record<string, unknown> = {}): string {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries({ ...args, ...add })) {
    if (v === undefined) continue
    out[k] = typeof v === 'string' && v.length > 120 ? `<your ${k} as before>` : v
  }
  return JSON.stringify(out)
}

const KIND_FIX = { user_kind: `<one of ${USER_KINDS.join(', ')}>`, user_kind_why: '<one line: what in this question makes it that kind>' }
const OPTIONS_FIX = { options: [{ label: '<your pick>', recommended: true }, { label: '<the other choice>' }] }
const HIS_CLOSE_WORDS = '<his words asking to close it, quoted from his latest message>'

/**
 * The reaction refusal ends with the finished close's door (thread-node-close.ts FINISHED_DOOR): a call
 * that already gave close_why is not sent there again. Such a close was held to his reaction all the
 * same: the finished close was not on for this write (the model reads a close with close_why as that
 * close whenever it is, threads-model.ts updateThread), so the words say that in the door's place.
 */
function finishedDoorSaid(r: RefusedCall): string {
  if (!carries(r.given, CLOSE_WHY_FIELD)) return r.msg
  return `${r.msg.split(FINISHED_DOOR).join('').trim()} Your ${CLOSE_WHY_FIELD} was not read as a finished close on this write (thread_get {"id":"${String(r.given.id ?? '<id>')}"} shows where the thread stands).`
}

/** His watch refuses a place in Closed as it refuses a close (threads-store.ts patchThread): said, as the call names no close. */
function watchedSaid(r: RefusedCall): string {
  return r.given.place === 'closed' && !r.given.close ? `${r.msg} A place in Closed is a close: it stays where it is until he stops watching it.` : r.msg
}

/**
 * Every refusal that names a call, first match first. A row's offers are the only place a corrected
 * call is written: `changes` below keeps each from repeating the refused call.
 */
export const CORRECTIONS: readonly Correction[] = [
  { name: 'user_kind', when: (r) => r.code === 'user_kind' && /with user_kind \(one of/.test(r.msg), offers: [{ add: KIND_FIX }] },
  { name: 'options', when: (r) => r.code === 'needs_options' || (r.code === 'user_kind' && /Pass options|as options/.test(r.msg)), offers: [{ add: OPTIONS_FIX }] },
  { name: 'summary', when: (r) => r.code === 'user_kind' && /has no summary/.test(r.msg), offers: [{ add: { reply: '<first what he decides and what you recommend, then the key points>' } }] },
  // An answered card with nothing for him to read (core/org/thread-answered-readable.ts): its words go with it.
  {
    name: 'readable',
    when: (r) => (r.code === 'bad_input' && /^reply is required with state answered/.test(r.msg)) || r.code === 'nothing_to_read',
    offers: [{ add: { reply: '<what he reads on the card: the result, readable on its own>' } }],
  },
  // A claim his words were read against offers no retry with user_words: the refusal says what closes it.
  // threads_node_closes_finished: a finished thread's close needs no reaction of his, only its reason
  // (core/org/thread-node-close.ts).
  {
    name: 'finished_door',
    when: (r) => r.code === 'not_reacted' && !!r.given.close && r.msg.includes(FINISHED_DOOR),
    offers: [
      { add: { [CLOSE_WHY_FIELD]: '<one line: what finished it, or what changed>' }, then: ' if it is over' },
      { add: { user_words: '<his words asking to close it>' } },
    ],
    said: finishedDoorSaid,
  },
  // A finished close refused for another node's thread offers no retry (that node closes it); one refused while it waits
  // on his decision offers his words without close_why, which would take the same refused path again.
  { name: 'other_node', when: (r) => r.code === 'not_reacted' && r.given[CLOSE_WHY_FIELD] !== undefined && r.msg.includes(OTHER_NODE_WORDS), offers: [] },
  {
    name: 'his_decision',
    when: (r) => r.code === 'not_reacted' && !!r.given.close && r.given[CLOSE_WHY_FIELD] !== undefined && r.msg.includes(HIS_DECISION_WORDS),
    offers: [{ drop: [CLOSE_WHY_FIELD], add: { user_words: HIS_CLOSE_WORDS } }],
  },
  { name: 'his_words', when: (r) => r.code === 'not_reacted' && !!r.given.close && !r.msg.includes(READ_REFUSAL), offers: [{ add: { user_words: HIS_CLOSE_WORDS } }] },
  {
    name: 'same_ask',
    when: (r) => r.code === 'same_ask',
    offers: [{ add: { same_ask_reason: '<one line: why this is a different decision>' }, then: ', or leave the ask to that task and keep this thread working' }],
    instead: 'Leave the ask to that task and keep this thread working.',
  },
  // A split of a thread's only message into another thread: the merge moves the whole thread.
  {
    name: 'last_message',
    when: (r) => r.code === 'last_message' && typeof r.given.merge_into === 'string',
    offers: [{ op: 'thread_update', keep: ['id', 'merge_into'], then: ' (its only message moves with the whole thread)' }],
  },
  { name: 'watched', when: (r) => r.code === 'watched_by_user', offers: [{ drop: ['watch', 'watch_at', 'close'] }], said: watchedSaid },
]

/** The call carries field `k`: given, and not empty (an empty text or list is what a refusal asks to fill). Pure. */
export function carries(given: Record<string, unknown>, k: string): boolean {
  const v = given[k]
  if (v === undefined || v === null) return false
  if (typeof v === 'string') return !!v.trim()
  return !Array.isArray(v) || v.length > 0
}

/** The fields of the caller's an offer leaves out. */
const dropped = (given: Record<string, unknown>, o: Offer): string[] =>
  Object.keys(given).filter((k) => given[k] !== undefined && (o.drop?.includes(k) || (o.keep !== undefined && !o.keep.includes(k))))

/**
 * The offer is another call than the refused one: another op, a field the call does not carry, or a
 * field of the caller's left out. Words in place of a value the caller already gave change nothing:
 * the caller reads its own call again. The ONE rule every offered call passes. Pure.
 */
export function changes(r: Pick<RefusedCall, 'op' | 'given'>, o: Offer): boolean {
  if (o.op !== undefined && o.op !== r.op) return true
  return Object.keys(o.add ?? {}).some((k) => !carries(r.given, k)) || dropped(r.given, o).length > 0
}

/** The offer as the refusal writes it: its op, the caller's arguments changed, and the words after. */
function offered(r: RefusedCall, o: Offer): string {
  const out = new Set(dropped(r.given, o))
  const kept = Object.fromEntries(Object.entries(r.given).filter(([k]) => !out.has(k)))
  return `${o.op ?? r.op} ${callArgs(kept, o.add)}${o.then ?? ''}`
}

/** The fields a row's offers add that the call already carries, as the refusal names them. */
const carriedOf = (r: RefusedCall, c: Correction): string[] =>
  [...new Set(c.offers.flatMap((o) => Object.keys(o.add ?? {})))].filter((k) => carries(r.given, k))

/**
 * A refusal of a thread write says the call that goes through: the caller's own arguments with
 * what was missing, or the keys the op takes. Thrown as a new error of the same kind with the same
 * fields (status, code, whether its answer was lost), so the executor reads it as before; the
 * caller's error object is left as it was.
 */
export function withCorrectedCall(op: string, args: Record<string, unknown>, keys: readonly string[], err: unknown): never {
  if (!(err instanceof Error)) throw err
  const code = (err as { code?: unknown }).code
  const status = (err as { status?: unknown }).status
  const msg = err.message
  const r: RefusedCall = { op, code, msg, given: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) }
  const row = CORRECTIONS.find((c) => c.when(r))
  const calls = (row?.offers ?? []).filter((o) => changes(r, o)).map((o) => offered(r, o))
  const said = row?.said?.(r) ?? msg
  // Every call the row would offer is the refused one again: said so, never offered.
  const same = !!row && row.offers.length > 0 && !calls.length
  const carried = same ? carriedOf(r, row) : []
  const words = calls.length ? `${said} The call that goes through: ${calls.join(', or ')}`
    : same ? `${said} ${carried.length ? `Your call already carries ${carried.join(', ')}: the` : 'The'} same call again is refused the same way.${row.instead ? ` ${row.instead}` : ''}`
      : status === 400 && !msg.includes(' takes: ') ? `${msg} ${op} takes: ${keys.join(', ')}.` : ''
  if (!words) throw err
  throw reworded(err, words)
}
