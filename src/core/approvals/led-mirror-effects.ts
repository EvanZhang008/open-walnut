/**
 * What follows on the leader once a mirror took a led ask's state (led-mirrors.ts), and the one
 * thing the leader does when its own store makes an ask a mirror already stands for. Nothing here
 * writes a mirror's view or decides an ask: every step that changes the ask is a relay to the
 * companion that keeps it (led-relay.ts).
 *
 *  1. A single-use mirror that ended frees the person's devices for the next held ask
 *     (held-asks.ts), as an ended ask of this store does.
 *
 *  2. The asking session hears an answer nothing read. A led ask's waiting command may have ended
 *     meanwhile (it gives up after five minutes and says Walnut tells the session the answer). The
 *     companion tells the session itself while it still leads the asking host (led-state.ts);
 *     otherwise this leader does, when it takes a decided state that says nobody read it and
 *     nobody was told. One telling per answer, never two: before it sends, the leader asks the
 *     companion's store for the telling (the relay's `tell`, store.ts markAskerTold there), and
 *     only the one that gets it sends. The companion not reached: asked again later, a few times.
 *     Only an answer that is recent (tell-asker.ts REARM_WITHIN_MS, the limit of the leader's own
 *     asks at boot): a state that arrives long after its answer (the experiment off for weeks and
 *     on again, a companion that writes every ask again) tells nobody.
 *
 *  3. The same asking write on both boxes. The companion took an `approval_request`, its answer
 *     was lost on the way, and the asker's copy of that same call (the same call id,
 *     lib/wait-through-restart.ts) reached this leader, which made an ask of its own: the leader
 *     holds no ask key of the companion's. The companion's ask then has nobody holding its wait
 *     token. The mirror names the hash of the asking write (ask-again.ts askKeyHashOf); when this
 *     store holds an ask of the same hash, for the same session and task and the same request, the
 *     leader relays a withdrawal of the companion's ("asked again on the Mac"). Either order: the
 *     mirror arrives after the leader's ask (afterLedAskState), or before it (askedHereToo, from
 *     store.ts createApproval). A hash that matches no such ask withdraws nothing.
 *
 *  4. What the fence, the caps and the held sweep count of the mirrors (mirrorsOnHisDevices). An
 *     open mirror is on his devices too, so it is counted beside this store's own asks, but only
 *     while this leader can still hear how it ends. Two cases it cannot, and then the mirror holds
 *     none of the leader's own asks back (the view is not changed, the card stays in the lists, and
 *     the ask is as open as its owner says):
 *       - it is past its own end (`expiresAt`): counted as expired, as the store counts its own;
 *       - the companion does not answer now (led-relay.ts ledOwnerReach: the last relay to it got
 *         `owner_unreachable`, and no relay or drain of its journal went through since). When that
 *         knowledge is older than a minute and an open mirror is about to be counted, the leader
 *         asks the companion for that ask first, briefly. It counts again from the next contact
 *         that goes through.
 *
 *  5. An ask of the leader's own that the companion's ask was asked again for (the leader went away
 *     while its command waited; the companion said to ask again). Only when the claim the mirror
 *     carries holds (supersedes.ts: the same asker, the same step, a proof made from the leader's
 *     ask's own wait token), exactly one of the two stays open, the one its command waits on
 *     (supersedes.ts settleOf). The leader's ask is withdrawn in its own store once the companion's
 *     says its command waits on it; the companion's ask nobody waits on, or the one whose step he
 *     denied on the leader, is withdrawn by a relay to the companion's store, which decides
 *     (withdrawAskedAgainOnCompanion). Settled when the mirror's state arrives (afterLedAskState) and when the
 *     leader's own ask is waited on, withdrawn or decided, or answered "kept here" to the asking
 *     write (askedAgainSeenHere, askerWaitsHere).
 */
import { log } from '../../logging/index.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { kick as kickHeld } from './held-asks.js'
import { ledMirror, ledMirrorRows, ledMirrorsClaiming, noteLedAskLost, type LedMirror } from './led-mirrors.js'
import { ASK_LOST_CODE, ledOwnerReach, relayLedAsk } from './led-relay.js'
import { deniedElsewhereReason, keptHereReason, settleAskedAgain } from './supersedes.js'
import { ASKER_GRACE_MS, REARM_WITHIN_MS, askerNoticeFor, decidedAtMs, namedSessionNotHeldYet, sendAskerNotice, targetSession } from './tell-asker.js'
import type { ApprovalRecord, ApprovalView } from './types.js'

/**
 * When the companion was not reached for a telling or a withdrawal: asked again after these waits.
 * No longer one: an answer is told only while it is recent (REARM_WITHIN_MS), and a withdrawal
 * that late meets an ask its person has long seen.
 */
const RETRY_MS = [60_000, 5 * 60_000]
let retryMs = RETRY_MS
let graceMs = ASKER_GRACE_MS

const telling = new Set<string>()
const withdrawing = new Set<string>()

/** Run after a state was applied to its mirror (offline-merge/apply-approval-state.ts). Never throws. */
export async function afterLedAskState(mirror: LedMirror, before?: LedMirror): Promise<void> {
  try {
    const v = mirror.view
    if (v.singleUse && v.status !== 'pending' && (!before || before.view.status === 'pending')) kickHeld()
    tellMirrorAskerLater(mirror)
    // Step 5: before anything else that may wait on the companion, so he never has both asks open here.
    await settleMirror(mirror)
    if (v.status === 'pending') await withdrawIfAskedHere(mirror)
  } catch (err) {
    log.web.warn('led ask: what follows its state failed', { approvalId: mirror.id, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * On boot: a decided mirror that nobody read and nobody was told is told now (the grace already
 * passed). Every mirror held, whatever the switch says: an ask that ended after it was turned off
 * is still told. Never a test run's.
 */
export async function rearmMirrorNotices(): Promise<void> {
  const { heldLedMirrors } = await import('./led-mirrors.js')
  for (const m of await heldLedMirrors()) if (!m.view.testRun) tellMirrorAskerLater(m)
}

/** The decision is recent enough to tell (see the header, step 2). The answer's time is the companion's clock, this leader's the other side. */
function recentDecision(v: ApprovalView, now = Date.now()): boolean {
  const at = decidedAtMs(v)
  return !Number.isNaN(at) && now - at <= REARM_WITHIN_MS
}

/** After the grace a waiting command has to read the decision itself (through the relay), tell the asking session. */
export function tellMirrorAskerLater(m: LedMirror, delayMs = graceMs, tries = 0): void {
  const v = m.view
  if (m.lost || (v.status !== 'approved' && v.status !== 'denied' && v.status !== 'expired')) return
  if (telling.has(m.id) || !askerNoticeFor(v) || !recentDecision(v)) return
  telling.add(m.id)
  const t = setTimeout(() => {
    // A leader switch's stop: no telling and no later try from here (the next leader's start arms it again).
    if (homeWritesStopped()) { telling.delete(m.id); return }
    void tellMirrorAsker(m.id).catch(() => 'none' as const).then((out) => {
      telling.delete(m.id)
      // The companion did not answer (its store still decides who tells), or the session a host
      // named is not held here yet: again later, retryMs.length times at most, then nobody is told.
      if (out === 'later' && tries < retryMs.length) void ledMirror(m.id).then((now) => { if (now) tellMirrorAskerLater(now, retryMs[tries], tries + 1) })
    })
  }, delayMs)
  t.unref?.()
}

/**
 * Tell the session that asked, when the companion's store gives this leader the telling.
 * `later`: nothing was sent, and a later try may tell: the companion was not reached, or the ask
 * was taken on its host's word and this server does not hold the named session yet.
 */
export async function tellMirrorAsker(id: string): Promise<'told' | 'read' | 'none' | 'later'> {
  const m = await ledMirror(id)
  if (!m || m.lost) return 'none'
  const v = m.view
  const notice = askerNoticeFor(v)
  // Nothing to tell: its command read it or its session was told (the companion's store said so), or it is no decision.
  if (!notice) return v.consumedAt || v.readAt || v.askerToldAt ? 'read' : 'none'
  // History by now: its asker has moved on, and the telling is not even taken from the companion's store.
  if (!recentDecision(v)) return 'none'
  const target = await targetSession(m.view)
  if (!target) {
    // A session its host alone named, which this server holds no record of yet (its host started it
    // while this server was away, and the ask's state came before the session did): tried again,
    // on the same few waits as a companion not reached (tellMirrorAskerLater ends the tries).
    const notYet = await namedSessionNotHeldYet(m.view)
    log.web.info('led ask answered: no open task session of the asker to tell', { approvalId: id, taskId: m.view.requester.taskId, ...(notYet ? { later: 'the session its host named is not held here yet' } : {}) })
    return notYet ? 'later' : 'none'
  }
  const claim = await relayLedAsk({ op: 'tell', id })
  if (claim.status === 410 && claim.body.code === ASK_LOST_CODE) { await noteLedAskLost(id); return 'none' }
  if (claim.status !== 200) return claim.status === 503 ? 'later' : 'none'
  // Read meanwhile by its own command, or told by the companion through the host it leads.
  if (claim.body.first !== true) return 'read'
  try {
    await sendAskerNotice(target, m.view, notice)
    log.web.info('led ask answered: asking session told', { approvalId: id, sessionId: target.sessionId, outcome: notice.outcome })
    return 'told'
  } catch (err) {
    log.web.warn('led ask answered: telling the asking session failed', { approvalId: id, error: err instanceof Error ? err.message : String(err) })
    return 'none'
  }
}

/** The same asker and the same request: only then is the leader's ask a copy of the mirror's asking write. */
function sameAsk(own: Pick<ApprovalRecord, 'what' | 'singleUse' | 'requester' | 'testRun'>, led: ApprovalView): boolean {
  return !!own.requester.sessionId && own.requester.sessionId === led.requester.sessionId
    && !!own.requester.taskId && own.requester.taskId === led.requester.taskId
    && own.what === led.what && (own.singleUse === true) === (led.singleUse === true)
    && (own.testRun ?? null) === (led.testRun ?? null)
}

/** A pending mirror whose asking write this store also took: the companion's ask is withdrawn there (step 3). */
async function withdrawIfAskedHere(m: LedMirror): Promise<void> {
  if (!m.askKeyHash || m.lost) return
  const { askOfKeyHash } = await import('./store.js')
  const own = await askOfKeyHash(m.askKeyHash)
  if (!own) return
  if (!sameAsk(own, m.view)) {
    log.web.warn('led ask: an ask here carries the same asking write but another asker or request; nothing is withdrawn', { approvalId: m.id, here: own.id })
    return
  }
  withdrawDuplicate(m.id, own.id, m.askKeyHash)
}

/** The pending mirrors of `rec`'s asking write, for the same asker and request (step 3). `say`: warn of a hash that matches another asker's. */
async function pendingMirrorsOfSameAsk(rec: ApprovalRecord, say: boolean): Promise<ApprovalRecord[]> {
  if (!rec.askKeyHash) return []
  const out: ApprovalRecord[] = []
  for (const row of await ledMirrorRows()) {
    if (row.askKeyHash !== rec.askKeyHash || row.status !== 'pending') continue
    if (!sameAsk(rec, row)) {
      if (say) log.web.warn('led ask: a new ask here carries the same asking write but another asker or request; nothing is withdrawn', { approvalId: row.id, here: rec.id })
      continue
    }
    out.push(row)
  }
  return out
}

/** The leader's store just made `rec` (store.ts createApproval): a pending mirror of the same asking write is withdrawn (step 3). */
export async function askedHereToo(rec: ApprovalRecord): Promise<void> {
  for (const row of await pendingMirrorsOfSameAsk(rec, true)) withdrawDuplicate(row.id, rec.id, rec.askKeyHash!)
}

/**
 * The companion's pending copy of the ask `rec` (the same asking write, step 3), if any. The phone
 * may already show its banner (the companion rang for it): `rec`'s push takes that mirror's id as
 * its collapse id, so its banner replaces the first instead of joining it (notify.ts). Only when the
 * mirror is here before `rec` rings: a mirror that arrives after is withdrawn with no push, and its
 * banner stays (notify.ts header). Only the id leaves here, never the asking write's hash.
 */
export async function pendingMirrorOfSameAsk(rec: ApprovalRecord): Promise<ApprovalRecord | undefined> {
  return (await pendingMirrorsOfSameAsk(rec, false))[0]
}

/** Relay the withdrawal; the companion not reached: again later, a few times. Its store refuses a hash that is not the ask's. */
function withdrawDuplicate(id: string, hereId: string, askKeyHash: string, tries = 0): void {
  if (withdrawing.has(id)) return
  withdrawing.add(id)
  void relayLedAsk({ op: 'cancel', id, duplicateOf: { id: hereId, askKeyHash }, reason: `Asked again on the Mac (${hereId})` }).then((out) => {
    if (!tryWithdrawalLater(out, id, hereId, tries)) return
    // A leader switch's stop ends the tries: a lost answer would write the mirror's mark in a home being handed over.
    const t = setTimeout(() => { if (!homeWritesStopped()) withdrawDuplicate(id, hereId, askKeyHash, tries + 1) }, retryMs[tries])
    t.unref?.()
  }).catch(() => { withdrawing.delete(id) })
}

/**
 * What a relayed withdrawal met. True: the companion was not reached and a try is left, for its
 * caller to arm. Else it is over: done, the ask lost, or the companion's store refused.
 */
function tryWithdrawalLater(out: { status: number; body: Record<string, unknown> }, id: string, hereId: string, tries: number): boolean {
  withdrawing.delete(id)
  if (out.status === 200) { log.web.info('led ask: withdrawn on the companion in favour of the ask here', { approvalId: id, here: hereId }); return false }
  if (out.status === 410) { void noteLedAskLost(id); return false }
  if (out.status === 503 && tries < retryMs.length) return true
  // `asker_waits`: its command took it meanwhile; its next state withdraws the ask here instead (settleMirror).
  log.web.warn('led ask: the companion did not withdraw the ask in favour of the one here', { approvalId: id, here: hereId, status: out.status, code: out.body.code })
  return false
}

/**
 * Step 5: the companion's ask `id` was asked again for this leader's own ask `earlierId`, and the
 * leader's stays (supersedes.ts settleOf): the companion's store withdraws its own, only one that
 * names that ask, and `kept` only while its command never waited on it.
 */
function withdrawAskedAgainOnCompanion(id: string, earlierId: string, how: 'kept' | 'denied', tries = 0): void {
  if (withdrawing.has(id)) return
  withdrawing.add(id)
  const reason = how === 'denied' ? deniedElsewhereReason('on your Mac', earlierId) : keptHereReason(earlierId)
  void relayLedAsk({ op: 'cancel', id, earlier: { id: earlierId, how }, reason }).then((out) => {
    if (!tryWithdrawalLater(out, id, earlierId, tries)) return
    // A leader switch's stop ends the tries, as for the other withdrawal.
    const t = setTimeout(() => { if (!homeWritesStopped()) withdrawAskedAgainOnCompanion(id, earlierId, how, tries + 1) }, retryMs[tries])
    t.unref?.()
  }).catch(() => { withdrawing.delete(id) })
}

/** Step 5 for one mirror: the leader's own writes are done in supersedes.ts, the companion's is relayed. */
async function settleMirror(m: LedMirror, seen: { waited?: boolean } = {}): Promise<void> {
  if (!m.supersedes) return
  const s = await settleAskedAgain(m, seen)
  if (s.do === 'withdraw_again') withdrawAskedAgainOnCompanion(m.id, m.supersedes.id, s.how)
}

/**
 * Something changed on an ask of this leader's own that may have been asked again on the companion
 * (he decided it, its asker withdrew it, its asking write was told it is kept here): every ask that
 * claims it is settled again. Nothing unless this server keeps mirrors. Never throws.
 */
export async function askedAgainSeenHere(earlierId: string, seen: { waited?: boolean } = {}): Promise<void> {
  try {
    for (const m of await ledMirrorsClaiming(earlierId)) await settleMirror(m, seen)
  } catch (err) {
    log.web.warn('led ask: settling the asks asked again for an ask here failed', { approvalId: earlierId, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * A wait on an ask of this leader's own reached it. With the ask's own token it is its command's:
 * the command waits here, so an ask on the companion that claims this one, open or approved and not
 * used, and that nobody waits on is withdrawn there. The token is read only when such an ask exists. Never throws.
 */
export async function askerWaitsHere(id: string, token: string | undefined): Promise<void> {
  try {
    const open = (await ledMirrorsClaiming(id)).filter((m) => !m.lost && !m.view.askerWaitedAt && (m.view.status === 'pending' || (m.view.status === 'approved' && !m.view.consumedAt)))
    if (!open.length) return
    const { askOfWaitToken } = await import('./store.js')
    if (!(await askOfWaitToken(id, token))) return
    for (const m of open) await settleMirror(m, { waited: true })
  } catch (err) {
    log.web.warn('led ask: settling the asks asked again for an ask waited on here failed', { approvalId: id, error: err instanceof Error ? err.message : String(err) })
  }
}

/** How old this leader's knowledge of the companion may be when an open mirror is counted, before it asks again. */
export const REACH_KNOWN_MS = 60_000
/** The deadline of that question: an ask of the leader's own waits no longer on it. */
export const REACH_ASK_MS = 3_000
let reachAsk: Promise<void> | null = null

/** Ask the companion for one open ask it keeps, so the leader knows whether it answers now; one question at a time. */
function askOwnerNow(row: Pick<ApprovalRecord, 'id' | 'testRun'>): Promise<void> {
  reachAsk ??= relayLedAsk({ op: 'get', id: row.id, ...(row.testRun ? { viewer: row.testRun } : {}) }, undefined, REACH_ASK_MS)
    .then((out) => { if (out.status === 410 && out.body.code === ASK_LOST_CODE) return noteLedAskLost(row.id).then(() => undefined) })
    .catch(() => undefined)
    .finally(() => { reachAsk = null })
  return reachAsk
}

/**
 * The companion's asks as the fence, the caps and the held sweep count them beside the store's own
 * (store.ts createApproval, heldSweepDeps): see the header, step 4. Rows, never a write: no
 * mirror's view changes here. None unless this server keeps mirrors.
 */
export async function mirrorsOnHisDevices(now = Date.now()): Promise<ApprovalRecord[]> {
  const open = (r: ApprovalRecord) => r.status === 'pending' && Date.parse(r.expiresAt) > now
  let rows = await ledMirrorRows()
  const first = rows.find(open)
  if (first) {
    const known = ledOwnerReach(now).knownMsAgo
    if (known === null || known > REACH_KNOWN_MS) {
      await askOwnerNow(first)
      // Its answer may have marked that ask lost with the companion's data: read without it.
      rows = await ledMirrorRows()
    }
  }
  const unreachable = ledOwnerReach().unreachable
  return rows
    .filter((r) => !(unreachable && open(r)))
    // Past its own end: counted as expired, as the store counts its own (a view, never written).
    .map((r) => (r.status === 'pending' && !open(r) ? { ...r, status: 'expired' as const } : r))
}

/** For tests: forget what waits, and the waits. */
export function _resetMirrorEffectsForTesting(opts: { grace?: number; retry?: number[] } = {}): void {
  telling.clear()
  withdrawing.clear()
  reachAsk = null
  graceMs = opts.grace ?? ASKER_GRACE_MS
  retryMs = opts.retry ?? RETRY_MS
}
