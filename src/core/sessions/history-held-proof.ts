/**
 * Whether what this server holds of a chat on another machine is still what its host would answer
 * now, so that a page's open may be answered from it with no ask of the host.
 *
 * host-history-inflight.ts lets a whole answer stand for the next read for two seconds when nothing
 * was heard to change. That is too short for a page fetched before the click, and events alone are
 * not enough for longer: a line written with no event, or by another program, would never be seen.
 * So a held page stands on two proofs, and only while both hold:
 *
 *   no event   nothing of the chat was heard to change since its file was last looked at, no turn of
 *              it runs, and its host's link did not drop (host-history-inflight.ts historyChangeSeq);
 *   the file   the host named its transcript by the same size and time before the read, after it, and
 *              at the last look, at most HELD_STANDS_MS ago (history.readyKeys: a stat, no parse).
 *
 * history-held-before-click.ts fetches the pages and looks at the files; host-history-reads.ts asks
 * here at a read. Only an open's read is answered this way (runAsHeldOpen), never a read of what is
 * new, and the page asks its host for what is new as soon as it has such an answer.
 *
 * A proof names each host read the open makes (the newest part, the size probe and the window of
 * older turns) by its key and the version the host gave it. The rows stay in the kept answers' own
 * store and on their disk (host-history-kept.ts): nothing is copied here.
 */
import type { HostHistoryRead } from '../session-channel/host-calls.js'
import { countForPage, currentHeldScope, runWithHeldScope } from '../hosts/read-progress.js'
import { historyChangeSeq, knownIdle } from './host-history-inflight.js'

/** The longest a look at the file stands: past it the file is looked at again first. */
export const HELD_STANDS_MS = 90_000

export interface HeldRead { member: HostHistoryRead; version: string }

export interface HeldProof {
  host: string
  /** The host's name for the transcript as it was read: its path, size and time, and the parser's version. */
  fileKey: string
  /** Whether the rows were asked with their asides (host-history-ask.ts drawsHiddenParts). */
  asides: boolean
  /** The host reads the open makes, by key. */
  reads: Map<string, HeldRead>
  /** The change count when the last look at the file began, and when that was (0: not in this run). */
  seq: number
  checkedAt: number
}

/** Why an open was not answered from what is held (the history route's line), or that it was. */
export type HeldOutcome = 'used' | 'none' | 'running' | 'changed' | 'unchecked' | 'asides' | 'no-copy' | 'slow-disk'

const proofs = new Map<string, HeldProof>()

export const heldProofOf = (sid: string): HeldProof | undefined => proofs.get(sid)
export function setHeldProof(sid: string, proof: HeldProof): void { proofs.set(sid, proof) }
export function dropHeldProof(sid: string): void { proofs.delete(sid) }

/** The file is as it was at the last look, which began at change count `seq` and time `at`. */
export function confirmHeldProof(sid: string, seq: number, at: number): void {
  const p = proofs.get(sid)
  if (p) { p.seq = seq; p.checkedAt = at }
}

/** The version the read `key` of `sid` may be answered with now, or why it may not. */
export function judgeHeld(sid: string, host: string, key: string, asides: boolean, now = Date.now()): { version: string } | { why: Exclude<HeldOutcome, 'used' | 'no-copy' | 'slow-disk'> } {
  const p = proofs.get(sid)
  const read = p?.host === host ? p.reads.get(key) : undefined
  if (!p || !read) return { why: 'none' }
  const idle = knownIdle(sid)
  if (idle === false) return { why: 'running' }
  if (p.checkedAt === 0 || now < p.checkedAt || now - p.checkedAt > HELD_STANDS_MS || idle === undefined) return { why: 'unchecked' }
  if (p.seq < historyChangeSeq(sid, host)) return { why: 'changed' }
  if (p.asides !== asides) return { why: 'asides' }
  return { version: read.version }
}

/** Runs an open's reads: only they may be answered from what is held. */
export function runAsHeldOpen<T>(sid: string, read: () => Promise<T>): Promise<T> {
  return runWithHeldScope({ sid, startedAt: Date.now() }, read)
}
export const isHeldOpenOf = (sid: string): boolean => {
  const scope = currentHeldScope(sid)
  return scope !== undefined && !scope.reads && !scope.ask
}

/**
 * Runs the page's question of what is new, after it was shown what is held: the host answers it, by a
 * read of its own. No answer of moments ago stands for it, whoever's, and it joins none on its way.
 */
export function runAsHostAsk<T>(sid: string, read: () => Promise<T>): Promise<T> {
  return runWithHeldScope({ sid, startedAt: Date.now(), ask: true }, read)
}
export const asksItsHost = (sid: string): boolean => currentHeldScope(sid)?.ask === true

/** Says on the open's line whether it was answered from what is held: by the first read that was judged. */
export function noteHeldOutcome(outcome: HeldOutcome): void {
  countForPage((t) => { t.held ??= outcome })
}

/**
 * Runs a read made to be held, and says each host read it made with the version it brought. It joins
 * no read already on its way: that one may have begun before the file was looked at.
 */
export async function gatherHeld<T>(sid: string, read: () => Promise<T>): Promise<{ value: T; reads: Map<string, HeldRead> }> {
  const reads = new Map<string, HeldRead>()
  const value = await runWithHeldScope({ sid, startedAt: Date.now(), reads }, read)
  return { value, reads }
}
/** The gathering the read running now is part of, if any. */
export function heldGatheringOf(sid: string): { startedAt: number; reads: Map<string, HeldRead> } | undefined {
  const scope = currentHeldScope(sid)
  return scope?.reads ? scope as { startedAt: number; reads: Map<string, HeldRead> } : undefined
}

/** The kept answers that room is not made with (host-history-kept.ts evict): the pages of the few chats opened last. */
let resident: ReadonlySet<string> = new Set()
export function setHeldResident(keys: ReadonlySet<string>): void { resident = keys }
export const isHeldResident = (key: string): boolean => resident.has(key)

/** Tests: nothing is held. */
export function _resetHeldProofsForTesting(): void {
  proofs.clear()
  resident = new Set()
}
