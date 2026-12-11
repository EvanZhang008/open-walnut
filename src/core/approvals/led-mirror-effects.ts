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
 */
import { log } from '../../logging/index.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { kick as kickHeld } from './held-asks.js'
import { ledMirror, ledMirrorRows, noteLedAskLost, type LedMirror } from './led-mirrors.js'
import { ASK_LOST_CODE, relayLedAsk } from './led-relay.js'
import { ASKER_GRACE_MS, askerNoticeFor, sendAskerNotice, targetSession } from './tell-asker.js'
import type { ApprovalRecord, ApprovalView } from './types.js'

/** When the companion was not reached for a telling or a withdrawal: asked again after these waits. */
const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000]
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
    if (v.status === 'pending') await withdrawIfAskedHere(mirror)
  } catch (err) {
    log.web.warn('led ask: what follows its state failed', { approvalId: mirror.id, error: err instanceof Error ? err.message : String(err) })
  }
}

/** On boot: a decided mirror that nobody read and nobody was told is told now (the grace already passed). */
export async function rearmMirrorNotices(): Promise<void> {
  const { listLedMirrors } = await import('./led-mirrors.js')
  for (const v of await listLedMirrors({ status: 'all' })) {
    const m = await ledMirror(v.id)
    if (m) tellMirrorAskerLater(m)
  }
}

/** After the grace a waiting command has to read the decision itself (through the relay), tell the asking session. */
export function tellMirrorAskerLater(m: LedMirror, delayMs = graceMs, tries = 0): void {
  const v = m.view
  if (m.lost || (v.status !== 'approved' && v.status !== 'denied' && v.status !== 'expired')) return
  if (telling.has(m.id) || !askerNoticeFor(v)) return
  telling.add(m.id)
  const t = setTimeout(() => {
    // A leader switch's stop: no telling and no later try from here (the next leader's start arms it again).
    if (homeWritesStopped()) { telling.delete(m.id); return }
    void tellMirrorAsker(m.id).catch(() => 'none' as const).then((out) => {
      telling.delete(m.id)
      // The companion did not answer: its store still decides who tells, so ask it again later.
      if (out === 'later' && tries < retryMs.length) void ledMirror(m.id).then((now) => { if (now) tellMirrorAskerLater(now, retryMs[tries], tries + 1) })
    })
  }, delayMs)
  t.unref?.()
}

/**
 * Tell the session that asked, when the companion's store gives this leader the telling.
 * `later`: the companion was not reached, nothing was sent.
 */
export async function tellMirrorAsker(id: string): Promise<'told' | 'read' | 'none' | 'later'> {
  const m = await ledMirror(id)
  if (!m || m.lost) return 'none'
  const v = m.view
  const notice = askerNoticeFor(v)
  // Nothing to tell: its command read it or its session was told (the companion's store said so), or it is no decision.
  if (!notice) return v.consumedAt || v.readAt || v.askerToldAt ? 'read' : 'none'
  const target = await targetSession(m.view)
  if (!target) {
    log.web.info('led ask answered: no open task session of the asker to tell', { approvalId: id, taskId: m.view.requester.taskId })
    return 'none'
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

/** The leader's store just made `rec` (store.ts createApproval): a pending mirror of the same asking write is withdrawn (step 3). */
export async function askedHereToo(rec: ApprovalRecord): Promise<void> {
  if (!rec.askKeyHash) return
  for (const row of await ledMirrorRows()) {
    if (row.askKeyHash !== rec.askKeyHash || row.status !== 'pending') continue
    if (!sameAsk(rec, row)) {
      log.web.warn('led ask: a new ask here carries the same asking write but another asker or request; nothing is withdrawn', { approvalId: row.id, here: rec.id })
      continue
    }
    withdrawDuplicate(row.id, rec.id, rec.askKeyHash)
  }
}

/** Relay the withdrawal; the companion not reached: again later, a few times. Its store refuses a hash that is not the ask's. */
function withdrawDuplicate(id: string, hereId: string, askKeyHash: string, tries = 0): void {
  if (withdrawing.has(id)) return
  withdrawing.add(id)
  void relayLedAsk({ op: 'cancel', id, duplicateOf: { id: hereId, askKeyHash }, reason: `Asked again on the Mac (${hereId})` }).then((out) => {
    withdrawing.delete(id)
    if (out.status === 200) { log.web.info('led ask: withdrawn on the companion, the same step was asked again here', { approvalId: id, here: hereId }); return }
    if (out.status === 410) { void noteLedAskLost(id); return }
    if (out.status === 503 && tries < retryMs.length) {
      // A leader switch's stop ends the tries: a lost answer would write the mirror's mark in a home being handed over.
      const t = setTimeout(() => { if (!homeWritesStopped()) withdrawDuplicate(id, hereId, askKeyHash, tries + 1) }, retryMs[tries])
      t.unref?.()
      return
    }
    log.web.warn('led ask: the companion did not withdraw the copy asked again here', { approvalId: id, here: hereId, status: out.status, code: out.body.code })
  }).catch(() => { withdrawing.delete(id) })
}

/** For tests: forget what waits, and the waits. */
export function _resetMirrorEffectsForTesting(opts: { grace?: number; retry?: number[] } = {}): void {
  telling.clear()
  withdrawing.clear()
  graceMs = opts.grace ?? ASKER_GRACE_MS
  retryMs = opts.retry ?? RETRY_MS
}
