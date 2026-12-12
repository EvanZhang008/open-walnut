/**
 * The same write sent again is the same ask (2026-12-02, apr-KsFfHTKFbmCX and apr-WxG0HfGNfLuo: a
 * Git push's single-use ask was made, but the server's own call to its API gave up on the answer
 * after 10.9 s while the server was slow, so the asker heard nothing, asked again, and the person
 * approved the same push twice).
 *
 * Every write an op call sends carries an op id made from the call's id (src/lib/op-call-id.ts
 * writeOpId), and a caller whose answer was lost sends the same call again with that id
 * (`_call_id`; the shared CLI loops do it themselves, lib/wait-through-restart.ts askOnce). An ask
 * keeps the hash of the op id that made it; a copy of that write, for the same asker and the same
 * request, is answered with that ask and a wait token of its own, whatever happened to it since
 * (open, answered, used), never with a second ask. The applied-ops ledger cannot do this for an
 * ask: its answer holds a wait token, kept nowhere in the clear (op-id.ts SECRET_ROUTE_RE), and
 * the store keeps only hashes, so a copy gets a new token, which this ask then also takes.
 *
 * Pure: store.ts runs it inside its locked write, so two copies at once make one ask.
 */
import crypto from 'node:crypto'
import type { ApprovalRecord, ApprovalRequester } from './types.js'

/** Wait tokens one ask takes besides its first: each copy adds one, and the oldest goes past this. */
export const MORE_WAIT_TOKENS_MAX = 8

const sha = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

/** The hash an ask keeps of the op id that made it. */
export const askKeyHashOf = (askKey: string): string => sha(`walnut-ask-key-v1\0${askKey}`)

/** What a copy must ask again to be the same ask: the same asker, the same words, the same mode. */
export interface AskAgain {
  keyHash: string
  what: string
  /** The detail as given, before a single-use envelope wraps it. */
  detail?: string
  singleUse: boolean
  requester: ApprovalRequester
  testRun?: string
}

/** A single-use record's own context (its envelope's), else its detail. */
export function askedDetail(rec: Pick<ApprovalRecord, 'singleUse' | 'detail'>): string | undefined {
  if (!rec.singleUse || !rec.detail) return rec.detail
  try {
    const env = JSON.parse(rec.detail) as { context?: unknown }
    return typeof env.context === 'string' ? env.context : undefined
  } catch { return undefined }
}

/**
 * The ask an earlier copy of this write made, when it asks the same thing for the same asker.
 * Another request under the same op id, or another asker, is no copy: it gets an ask of its own.
 * Only an asker Walnut saw inside its session (identity `verified`, approvals-v1.ts requesterOf)
 * is one asker across copies: an op id is no secret (the request log names it), and a process in
 * no session, or one only naming a session, looks the same as any other such process, so its copy
 * asks anew, as every ask did before.
 */
export function askedBefore(approvals: readonly ApprovalRecord[], want: AskAgain): ApprovalRecord | undefined {
  const r = want.requester
  if (r.identity !== 'verified' || !r.sessionId) return undefined
  return approvals.find((a) => a.askKeyHash === want.keyHash
    && a.what === want.what && askedDetail(a) === want.detail && (a.singleUse === true) === want.singleUse
    && (a.testRun ?? null) === (want.testRun ?? null)
    && a.requester.sessionId === r.sessionId && a.requester.taskId === r.taskId
    && a.requester.host === r.host && a.requester.identity === r.identity)
}

/** The copy's own wait token, taken by the ask (the newest MORE_WAIT_TOKENS_MAX are kept). */
export function takeWaitToken(rec: ApprovalRecord, tokenHash: string): void {
  rec.moreWaitTokenHashes = [...(rec.moreWaitTokenHashes ?? []), tokenHash].slice(-MORE_WAIT_TOKENS_MAX)
}

/** Every wait token hash the ask takes: its first, then those its copies got. */
export function waitTokenHashes(rec: ApprovalRecord): string[] {
  return [rec.waitTokenHash, ...(rec.moreWaitTokenHashes ?? [])]
}
