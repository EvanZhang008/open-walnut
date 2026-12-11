/**
 * What a box that keeps led asks (led-asks.ts) does when one of them changes: it writes the ask's
 * state into its journal for the Mac, and, while it still leads the asking host, tells the asking
 * session an answer that nothing read.
 *
 * The journal (core/companion-journal.ts), kind `approval-state` (LED_ASK_JOURNAL_KIND):
 *
 *   { kind: 'approval-state', askId, stateRev, view, ended, led: { host, epoch }, askKeyHash? }
 *
 * `view` is what every client sees (store.ts viewOf): never a wait token's hash or the run that
 * used the answer. `askKeyHash` is the hash of the op id of the write that asked (ask-again.ts),
 * so the Mac can tell a copy of that write that reached it (led-mirror-effects.ts). One record per
 * change: the journal's core folds only notes and task fields, so a led ask's records are folded
 * where they are read, by `stateRev`: the Mac keeps the newest and skips the rest
 * (led-mirrors.ts importLedAskState). `stateRev` is this box's clock at the change, pushed past the
 * last one it gave the same ask, so it only ever grows for one ask; it is compared with nothing
 * but another rev of that ask.
 *
 * Written only for a Mac that said it drains the kind (companion-journal.ts macDrains), which is
 * also what lets this box take an ask at all (led-asks-gateway.ts). A Mac that stops naming the
 * kind (the experiment turned off in its settings) gets no record; what changes meanwhile is
 * written again when it names the kind anew (journalEveryLedAsk), so no state is lost for good.
 *
 * Telling the session: on the Mac the store tells the asking session a decision nothing read
 * (tell-asker.ts). Here that send goes through the lead: while this box leads the asking host it
 * hands the same note to the host's Walnut server (leader/led-asks-tell.ts); once it does not, it
 * sends nothing, and the Mac tells the session when it has the ask's state. One telling per answer,
 * kept by this box's store: whoever tells first marks the ask (store.ts markAskerTold), here or
 * through the Mac's relay (web/routes/bridge-approvals.ts `tell`), and the other does not.
 */
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import { readJsonFile } from '../../utils/fs.js'
import { appendForMac, onMacNamesKind, tellMacJournalDue } from '../companion-journal.js'
import { LED_ASK_JOURNAL_KIND, ledAsksBox, ledAsksFile } from './led-asks.js'
import { ASKER_GRACE_MS, askerNoticeFor, askerNoticeText } from './tell-asker.js'
import type { ApprovalRecord, ApprovalView, ApprovalsFile } from './types.js'

/**
 * The store whose asks these are, handed in by the store itself as it loads (store.ts): the store
 * imports this file, so this file never imports the store.
 */
export interface LedStore {
  getApproval(id: string): Promise<ApprovalRecord | undefined>
  markAskerTold(id: string): Promise<boolean>
  releaseAskerTold(id: string): Promise<void>
  viewOf(rec: ApprovalRecord): ApprovalView
}
let own: LedStore | null = null
export function bindLedStore(store: LedStore): void { own = store }

const lastRev = new Map<string, number>()
const REVS_KEPT = 2_000

/** The next count of this ask's changes: this box's clock, never at or below the last one given. */
function nextRev(id: string, now = Date.now()): number {
  const rev = Math.max(now, (lastRev.get(id) ?? 0) + 1)
  lastRev.delete(id)
  lastRev.set(id, rev)
  if (lastRev.size > REVS_KEPT) lastRev.delete(lastRev.keys().next().value as string)
  return rev
}

/** One led ask changed (store.ts calls it for every change of a record it owns here). */
export function ledAskChanged(rec: ApprovalRecord, view: ApprovalView): void {
  if (!rec.owner || !rec.led) return
  const rev = nextRev(rec.id)
  void journalLedAskState(rec, view, rev).catch((err) => log.web.warn('led ask: its state was not written for the Mac', { approvalId: rec.id, error: String(err) }))
  tellLedAskerLater(rec)
}

async function journalLedAskState(rec: ApprovalRecord, view: ApprovalView, rev: number): Promise<void> {
  const r = appendForMac({
    kind: 'approval-state', askId: rec.id, stateRev: rev, view, ended: rec.status !== 'pending',
    led: { host: rec.led!.host, epoch: rec.led!.epoch },
    ...(rec.askKeyHash ? { askKeyHash: rec.askKeyHash } : {}),
  }, { opId: `as-${rec.id}-${rev}`, coalesce: false })
  // Null: the Mac does not drain the kind (see the header).
  if (!r) return
  if (!r.ok) { log.web.error('led ask: the journal refused its state', { approvalId: rec.id, code: r.code, error: r.message }); return }
  log.web.info('led ask: its state is saved for the Mac', { approvalId: rec.id, status: rec.status, rev, seq: r.seq })
  // A Mac that answers drains it at once: its mirror, its lists and its fence follow in a moment.
  void tellMacJournalDue(LED_ASK_JOURNAL_KIND)
}

/**
 * Every led ask this box keeps, written again for the Mac: when the Mac names the kind after a
 * time it did not (companion-journal.ts drainCompanionJournal), what changed meanwhile is not lost.
 */
export async function journalEveryLedAsk(): Promise<number> {
  if (!ledAsksBox() || !own) return 0
  const file = await readJsonFile<ApprovalsFile>(ledAsksFile(), { version: 1, approvals: [] })
  let n = 0
  for (const rec of file.approvals) {
    if (!rec.owner || !rec.led) continue
    await journalLedAskState(rec, own.viewOf(rec), nextRev(rec.id))
    n++
  }
  return n
}
onMacNamesKind(LED_ASK_JOURNAL_KIND, journalEveryLedAsk)

const telling = new Set<string>()
let graceMs = ASKER_GRACE_MS

/** After the grace a waiting command has to read the decision itself, tell the asking session (see the header). */
export function tellLedAskerLater(rec: ApprovalRecord, delayMs = graceMs): void {
  if (rec.status !== 'approved' && rec.status !== 'denied' && rec.status !== 'expired') return
  if (telling.has(rec.id) || !askerNoticeFor(rec)) return
  telling.add(rec.id)
  const t = setTimeout(() => { void tellLedAsker(rec.id).finally(() => telling.delete(rec.id)) }, delayMs)
  t.unref?.()
}

/**
 * The note's id, the same for every try of one ask, in the shape a host takes as given (`qm-`,
 * letters, digits and dashes: offline-host-core.ts messageId), so a resend is written once.
 */
export function toldMessageId(id: string): string {
  return `qm-apr-told-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)}`
}

/**
 * Tell the session that asked, through the host this box still leads. `not_leading`: nothing is
 * sent here, and the Mac tells it. A send that did not go through gives the telling back
 * (store.ts releaseAskerTold), so the Mac's turn is not lost.
 */
export async function tellLedAsker(id: string): Promise<'told' | 'read' | 'not_leading' | 'none'> {
  try {
    if (!own) return 'none'
    const { getApproval, markAskerTold, releaseAskerTold } = own
    const rec = await getApproval(id)
    const notice = rec ? askerNoticeFor(rec) : null
    if (!rec || !notice) return rec && (rec.consumedAt || rec.readAt || rec.askerToldAt) ? 'read' : 'none'
    const sid = rec.requester.sessionId
    if (!rec.led || !sid) return 'none'
    const { deliverToLedSession, leadsHost } = await import('../leader/led-asks-tell.js')
    if (!(await leadsHost(rec.led.host))) return 'not_leading'
    // One note per decision: this mark is the claim, also against the Mac's own telling.
    if (!(await markAskerTold(id))) return 'read'
    const sent = await deliverToLedSession(rec.led.host, sid, await askerNoticeText(rec, notice), toldMessageId(id))
    if (!sent) {
      await releaseAskerTold(id)
      log.web.info('led ask answered: the asking session was not reached from here; the Mac tells it', { approvalId: id, host: rec.led.host })
      return 'none'
    }
    log.web.info('led ask answered: asking session told through its host', { approvalId: id, sessionId: sid, host: rec.led.host, outcome: notice.outcome })
    return 'told'
  } catch (err) {
    log.web.warn('led ask answered: telling the asking session failed', { approvalId: id, error: err instanceof Error ? err.message : String(err) })
    return 'none'
  }
}

/** For tests: forget what waits and the grace. */
export function _resetLedStateForTesting(grace = ASKER_GRACE_MS): void {
  telling.clear()
  lastRev.clear()
  graceMs = grace
}
