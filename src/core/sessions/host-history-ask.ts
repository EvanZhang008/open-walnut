/**
 * One history read asked of the host that judges the session, and what its answer leaves kept here
 * (sessions/host-history-reads.ts decides where a read goes; this asks): the version this server
 * holds (in memory, on disk, or beside a copy still loading) is sent, a `same` or delta of it is
 * taken from that copy, a whole answer is kept and written to disk, and the page asking counts the
 * ask and how the host answered (hosts/read-progress.ts PageTally).
 */
import type { HostHistoryRead } from '../session-channel/host-calls.js'
import { hostHoldsNoneErr } from '../session-channel/host-api.js'
import type { SessionHistoryMessage } from '../session-history.js'
import type { HistoryAnswer, HistoryReadTag, HostAnswerTiming } from './host-history-answer.js'
import { HOST_READ_SLOW_MS, HOST_READ_STEPS_MS, askHostRead, logSlowRead, newReadSteps } from './host-history-delta.js'
import { forgetKeptAnswer, keptOnDisk, saveKeptAnswer, touchKeptAnswer } from './host-history-kept-disk.js'
import { fromWire, heldForAsk, keep, kept, staleLoad, type KeptAnswer, type PendingKept } from './host-history-kept.js'
import { linkFailureKind, markLinkFailure, type LinkFailureKind } from '../../providers/link-failure.js'
import { isHostAwayError } from '../hosts/remote-read-error.js'
import { requestNotSent } from '../session-channel/leader-links.js'
import { countForPage, type PageTally } from '../hosts/read-progress.js'
import { beganBeforeRewind, changesNow, keepsNewest, noteHostAnswer } from './host-history-inflight.js'
import { noteHostConfirmed } from './host-history-final-range.js'
import { getConfig } from '../config-manager.js'
import { isByteCeilingError } from '../byte-ceiling.js'
import { experimentalEnabled } from '../experimental.js'

export type CallBody = { sid: string; target: 'history'; member: string; args: unknown[]; read?: HistoryReadTag }
export type Caller = (host: string, body: CallBody, timeoutMs: number) => Promise<unknown>

/** What a read asks with, from the reads module: its caller now, its deadline, and its answers when the host cannot answer. */
export interface AskIo {
  caller(): Caller | null
  deadlineMs: number
  /** Whether the answer stands for the next read of it for a moment (host-history-inflight.ts freshHostAnswer). */
  standsForNext: boolean
  /** The host answered (`same` or whole): its degraded episode ends. */
  recovered(host: string): void
  /** The host cannot answer now: the last answer kept here, else the reader's failed read. */
  unavailable(sid: string, host: string, key: string, member: HostHistoryRead, why: string, unreachable?: boolean, o?: { gateShut?: boolean; link?: LinkFailureKind | null; tooLarge?: boolean }): Promise<unknown>
}

/** How long a host's `same` or delta about a copy still loading from disk waits for that copy. */
const PENDING_COPY_WAIT_MS = 10_000

/**
 * A host's refusal that means "read it where you are" (not a failure of the read): it does not hold
 * the session, or its session routes are not up (host-api.ts hostHoldsNone), or the read is not one it takes.
 */
const readHere = (err: unknown): boolean => hostHoldsNoneErr(err) || /: (not_allowed|no_such_member|no_row)$/.test(err instanceof Error ? err.message : String(err))

export const READ_HERE_MARK = Symbol('read here')

/** One more host read for the page, a size probe (a range of no bytes) counted apart too. */
function countAsk(tally: PageTally, member: HostHistoryRead, extra: unknown[], ms: number): void {
  tally.asks++
  tally.askMs += ms
  if (member === 'readSessionHistoryRange' && extra[0] === 0 && extra[1] === 0) tally.probeAsks++
}

/** One more host answer of `kind` for the page (PageTally.answers). */
function countAnswer(tally: PageTally, kind: string): void {
  tally.answers[kind] = (tally.answers[kind] ?? 0) + 1
}

/** Whether this server's chats draw hidden parts (experiment chat_hidden_parts); a config that cannot be read says no. */
export async function drawsHiddenParts(): Promise<boolean> {
  try {
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'chat_hidden_parts')
  } catch {
    return false
  }
}

export async function readOnHost(sid: string, host: string, member: HostHistoryRead, extra: unknown[], key: string, io: AskIo, spent: HostAnswerTiming[]): Promise<unknown> {
  const { deadlineMs, unavailable } = io
  const enteredAt = Date.now()
  // The change count this read begins at: a read begun later that kept its answer first is not undone,
  // and its answer stands for the next reads only until the session changes.
  const seq = changesNow()
  const crypto = await import('node:crypto')
  const id = crypto.randomBytes(9).toString('hex')
  // Forgotten here (a restart, the budget, the idle drop) but kept on disk: its version is asked
  // about, so an unchanged answer is `same` again instead of the whole answer (host-history-kept-disk.ts).
  const held = kept.peek(key) ?? await heldForAsk(host, sid, member, key)
  // Asked with the version beside a copy still loading: the host's `same` or delta is about that copy,
  // taken once its load ends (none: it was not that version, and the read asks again whole).
  const pending = held && 'loading' in held ? held as PendingKept : undefined
  // At most PENDING_COPY_WAIT_MS: a copy not loaded by then is not taken, and the read asks again whole.
  const settle = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, PENDING_COPY_WAIT_MS) })
    await Promise.race([pending!.loading.catch(() => {}), late]).finally(() => clearTimeout(timer))
    const e = kept.peek(key)
    if (e && e.version === pending!.version) Object.assign(pending!, { value: e.value, chars: e.chars, diskUsedAt: e.diskUsedAt })
  }
  // The kept answer a `same` is about, taken when askHostRead checks for it (keptAsAsked): the read
  // answers with it even when the store lets go of it before the read resumes. 2026-12-18: the read
  // looked it up in the store again, sure it was there, a turn of the queue after the check; another read's
  // answer kept under a full budget had dropped it in between, and the history route threw.
  let sameCopy: KeptAnswer | undefined
  // What is kept is the version the host was asked about: a copy that loaded as another version, or
  // another read's answer kept meanwhile, is not the answer to its `same` (the read asks again whole).
  const keptAsAsked = (): boolean => {
    const e = kept.peek(key)
    sameCopy = e && held && e.version === held.version ? e : undefined
    return sameCopy !== undefined
  }
  const call = (m: string, args: unknown[], read?: HistoryReadTag) =>
    (withDeadline(io.caller()!(host, { sid, target: 'history', member: m, args, ...(read ? { read } : {}) }, deadlineMs), deadlineMs) as Promise<HistoryAnswer>)
      .then(async (a) => { if ('t' in a && a.t) spent.push(a.t); if (pending && (a.k === 'same' || a.k === 'delta')) await settle(); return a })
  // Each row's asides cross only while this server draws hidden parts (host-history-answer.ts).
  const asides = (await drawsHiddenParts()) ? { asides: true as const } : {}
  const startedAt = Date.now()
  // The steps of this read, for the slow-read line: each call's time, what the host spent, what moved.
  const steps = newReadSteps()
  steps.beforeAskMs = startedAt - enteredAt
  let answer: HistoryAnswer
  try {
    answer = await askHostRead({
      host, sid, member, extra, id, held, asides, call,
      stillKept: keptAsAsked, dropKept: () => { kept.delete(key); staleLoad(key); forgetKeptAnswer(host, key) },
      keepHeld: () => {
        // Asked before the session was rewound in place: the copy this `same` is about holds the turn
        // that was taken back, and the rewind dropped it. Not kept again: the read asks whole.
        if (beganBeforeRewind(sid, seq)) return false
        if (!held || held.chars === undefined || kept.has(key)) return keptAsAsked()
        // A pending copy is kept as a plain answer (its load is over).
        keep(key, pending ? { sid: pending.sid, member: pending.member, version: pending.version, value: pending.value, ...(pending.diskUsedAt !== undefined ? { diskUsedAt: pending.diskUsedAt } : {}) } : held, held.chars)
        // Kept only if the store holds it now, and taken as the `same` copy from there.
        return keptAsAsked()
      },
    }, steps)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const failedMs = Date.now() - startedAt
    const here = readHere(err)
    countForPage((t) => { countAsk(t, member, extra, failedMs); countAnswer(t, here ? 'here' : 'failed') })
    if (failedMs >= HOST_READ_SLOW_MS) logSlowRead(host, sid, member, failedMs, steps, null, msg)
    if (here) return READ_HERE_MARK
    // Gave up: the host drops what it still makes or holds of this read, and nothing late is parsed here.
    void io.caller()?.(host, { sid, target: 'history', member: 'cancelRead', args: [id] }, 10_000).catch(() => {})
    // The host away (a link failure; a request that never left is one) is not this read failing for
    // itself (2026-12-09: every history read of clouddev's sessions answered 502 while its stream
    // opens timed out). A read never sent says so, so the log points at the link, not the host.
    const why = requestNotSent(err) ? `the read of ${sid} could not be sent to the host ${host}: ${msg}` : `the host ${host} did not answer the read of ${sid}: ${msg}`
    // The link failure's kind goes on with it, so the answer tells a link lost from a host slow to answer.
    return unavailable(sid, host, key, member, why, isHostAwayError(err), { link: linkFailureKind(err), tooLarge: isByteCeilingError(err) })
  }
  if (answer.k === 'same' || answer.k === 'full') io.recovered(host)
  const ms = Date.now() - startedAt
  countForPage((t) => { countAsk(t, member, extra, ms); countAnswer(t, answer.k) })
  if (ms >= HOST_READ_SLOW_MS || ms + steps.beforeAskMs >= HOST_READ_STEPS_MS) logSlowRead(host, sid, member, ms, steps, answer)
  if (answer.k === 'same') {
    const e = sameCopy
    // A `same` with no copy taken (one to a read asked whole): not an answer this read can use.
    if (!e) return unavailable(sid, host, key, member, `the host ${host} answered same with no copy of the version asked`)
    noteHostConfirmed(key)
    // A read of it while it is still the one kept (`get`): the budget lets go of it last.
    if (kept.peek(key) === e) kept.get(key)
    // The host's word that the copy is still its answer: a copy from disk is as good as one held here now.
    if (e.diskUsedAt !== undefined) delete e.diskUsedAt
    touchKeptAnswer(host, key)
    if (io.standsForNext) noteHostAnswer(key, e.version, seq, 'asides' in asides)
    return e.value
  }
  if (answer.k !== 'full') return unavailable(sid, host, key, member, `the host ${host} answered ${answer.k}`, false, { tooLarge: answer.k === 'too_large' })
  const value = await fromWire(answer.wire)
  // Asked before the session was rewound in place: it holds the turn that was taken back, so it answers this read and is kept nowhere.
  if (beganBeforeRewind(sid, seq)) return value
  // A read begun after the session changed kept its answer first: that one stays (it has the newer rows).
  if (!keepsNewest(key, seq)) return value
  keep(key, { sid, member, version: answer.version, value }, answer.chars)
  noteHostConfirmed(key)
  if (io.standsForNext) noteHostAnswer(key, answer.version, seq, 'asides' in asides)
  if (keptOnDisk(member)) saveKeptAnswer(host, key, { version: answer.version, chars: answer.chars, wire: answer.wire })
  // The last whole conversation the host answered: what a later failed read shows after a restart (history-disk-cache.ts).
  if (member === 'readSessionHistory' && answer.wire.k === 'rows' && !answer.wire.meta?.windowed && Array.isArray(value) && value.length > 0) {
    void import('../history-disk-cache.js').then(({ writeHistoryCache }) => writeHistoryCache(sid, value as SessionHistoryMessage[], undefined, answer.wire.k === 'rows' ? answer.wire.meta?.orphans : undefined)).catch(() => {})
  }
  return value
}

/** The host's answer, or a rejection once the deadline passed (the call's own timer may be longer). */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  // No answer in time is the host's link failing this read (link-failure.ts 'no-answer'), never the read's own error.
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(markLinkFailure(new Error(`no answer in ${ms} ms`), 'no-answer')), ms) })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}
