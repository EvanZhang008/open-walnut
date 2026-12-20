/**
 * What a box that keeps led asks (led-asks.ts) does when one of them changes: it writes the ask's
 * state into its journal for the Mac, and, while it still leads the asking host, tells the asking
 * session an answer that nothing read.
 *
 * The journal (core/companion-journal.ts), kind `approval-state` (LED_ASK_JOURNAL_KIND):
 *
 *   { kind: 'approval-state', askId, stateRev, view, ended, led: { host, epoch }, askKeyHash?, supersedesProof? }
 *
 * `view` is what every client sees (store.ts viewOf): never a wait token's hash or the run that
 * used the answer. `askKeyHash` is the hash of the op id of the write that asked (ask-again.ts),
 * so the Mac can tell a copy of that write that reached it (led-mirror-effects.ts).
 * `supersedesProof` goes with a `view.supersedes`: the asker's proof for the ask of the Mac's own
 * that this one was asked again for, which only the Mac can check (supersedes.ts). One record per
 * change: the journal's core folds only notes and task fields, so a led ask's records are folded
 * where they are read, by `stateRev`: the Mac keeps the newest and skips the rest
 * (led-mirrors.ts importLedAskState).
 *
 * `stateRev` is the count of the ask's changes, kept with the ask: the store sets it on the record
 * in the same locked write that changes it (stampLedRev), so it is on disk with the state it
 * counts, and a record written here carries exactly that write's state and that write's count.
 * It only grows for one ask, across a restart and a clock set back too (the clock at the change,
 * or one past the last count, whichever is higher), and is compared with nothing but another count
 * of the same ask. Nothing here makes a count: an ask written again carries the count its record
 * holds, so an older snapshot never passes for a newer state.
 *
 * Written only for a Mac that said it drains the kind (companion-journal.ts macDrains), which is
 * also what lets this box take an ask at all (led-asks-gateway.ts). Every led ask is written again
 * with its own count (journalEveryLedAsk; the Mac skips a count it has) at the two moments a state
 * may be missing from the journal: when the Mac names the kind after a time it did not (the
 * experiment turned off and on in its settings, a Mac that restarted), since nothing was written
 * meanwhile; and when this box starts (rejournalLedAsksOnStart), since a process that ended
 * between the store's write and the journal's append left that state out.
 *
 * Telling the session: on the Mac the store tells the asking session a decision nothing read
 * (tell-asker.ts). Here that send goes through the lead: while this box leads the asking host it
 * hands the same note to the host's Walnut server (leader/led-asks-tell.ts); once it does not, it
 * sends nothing, and the Mac tells the session when it has the ask's state. One telling per answer,
 * kept by this box's store: whoever tells first marks the ask (store.ts markAskerTold), here or
 * through the Mac's relay (web/routes/bridge-approvals.ts `tell`), and the other does not. This
 * box gives its telling back only when its note was not written for certain; a send whose fate it
 * does not know keeps it, so the session never reads the answer twice (leader/led-asks-tell.ts).
 */
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import { readJsonFile } from '../../utils/fs.js'
import { appendForMac, macDrains, onDrainSaysHeld, onMacNamesKind, tellMacJournalDue } from '../companion-journal.js'
import { LED_ASK_JOURNAL_KIND, LED_ASKS_CLOSING, holdsUnfinishedLedAsk, ledAsksBox, ledAsksFile } from './led-asks.js'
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

/**
 * The Mac this box stands in for takes a new led ask back: its last drain named the kind, and did
 * not say it names it only for the asks still open (LED_ASKS_CLOSING: its switch is off). With
 * that name this box still writes every state (appendForMac reads the kind alone), so the Mac
 * hears how the open asks end, and takes no new ask (leader/led-asks-gateway.ts macTakesBack).
 */
export function macTakesLedAsksBack(): boolean {
  return macDrains(LED_ASK_JOURNAL_KIND) && !macDrains(LED_ASKS_CLOSING)
}

/**
 * Count one change of a led ask, on the record, inside the store's locked write that makes the
 * change (see the header). Nothing for an ask that is not a led one: the Mac's own records carry
 * no count.
 */
export function stampLedRev(rec: ApprovalRecord, now = Date.now()): void {
  if (rec.owner) rec.stateRev = Math.max(now, (rec.stateRev ?? 0) + 1)
}

/**
 * One led ask changed (store.ts calls it for every change of a record it owns here, with the
 * record as that write left it).
 */
export function ledAskChanged(rec: ApprovalRecord, view: ApprovalView): void {
  if (!rec.owner || !rec.led) return
  void journalLedAskState(rec, view).catch((err) => log.web.warn('led ask: its state was not written for the Mac', { approvalId: rec.id, error: String(err) }))
  tellLedAskerLater(rec)
}

/** The record's state under the record's own count. The same count again is the same journal record (its op id), never a second one while it waits. */
async function journalLedAskState(rec: ApprovalRecord, view: ApprovalView): Promise<void> {
  // A record from before the count was kept with it (none was ever handed to a Mac): its first
  // state, below every count a change sets.
  const rev = rec.stateRev ?? 1
  const r = appendForMac({
    kind: 'approval-state', askId: rec.id, stateRev: rev, view, ended: rec.status !== 'pending',
    led: { host: rec.led!.host, epoch: rec.led!.epoch },
    ...(rec.askKeyHash ? { askKeyHash: rec.askKeyHash } : {}),
    // The asker's proof for the earlier ask of the Mac's that this one names (`view.supersedes`): the Mac checks it (supersedes.ts).
    ...(rec.supersedes && rec.supersedesProof ? { supersedesProof: rec.supersedesProof } : {}),
  }, { opId: `as-${rec.id}-${rev}`, coalesce: false })
  // Null: the Mac does not drain the kind (see the header).
  if (!r) return
  if (!r.ok) { log.web.error('led ask: the journal refused its state', { approvalId: rec.id, code: r.code, error: r.message }); return }
  log.web.info('led ask: its state is saved for the Mac', { approvalId: rec.id, status: rec.status, rev, seq: r.seq })
  // A Mac that answers drains it at once: its mirror, its lists and its fence follow in a moment.
  void tellMacJournalDue(LED_ASK_JOURNAL_KIND)
}

/** How many asks are written again before the event loop gets a turn (each append is a synced write). */
const REJOURNAL_BATCH = 20

/**
 * Every led ask this box keeps, written again for the Mac, each as its record is now and under the
 * record's own count (see the header): a state the Mac has is skipped there, one it lacks lands.
 * At most the store's own keep (its open asks and its history), in small batches.
 */
export async function journalEveryLedAsk(): Promise<number> {
  if (!ledAsksBox()) return 0
  // The store binds itself here as it loads; this file may be loaded before it (a start, below).
  if (!own) await import('./store.js')
  if (!own) return 0
  const file = await readJsonFile<ApprovalsFile>(ledAsksFile(), { version: 1, approvals: [] })
  let n = 0
  for (const rec of file.approvals) {
    if (!rec.owner || !rec.led) continue
    await journalLedAskState(rec, own.viewOf(rec))
    if (++n % REJOURNAL_BATCH === 0) await new Promise<void>((r) => setImmediate(r))
  }
  return n
}
onMacNamesKind(LED_ASK_JOURNAL_KIND, journalEveryLedAsk)
// Said in every drain answer: a Mac whose switch is off names the kind while an ask here is not over for its asker (apply-v2.ts drainedV2Kinds).
onDrainSaysHeld(LED_ASK_JOURNAL_KIND, () => holdsUnfinishedLedAsk())

/** After this box's start, once its boot is done: see rejournalLedAsksOnStart. */
const REJOURNAL_AFTER_START_MS = 20_000

/**
 * On the start of a box that keeps led asks (web/server.ts, where its journal starts): every led
 * ask is written again, a while after the boot and off its path. Loading this file there also
 * sets the writer above before the Mac's first drain names the kind.
 */
export function rejournalLedAsksOnStart(delayMs = REJOURNAL_AFTER_START_MS): void {
  if (!ledAsksBox()) return
  const t = setTimeout(() => {
    void journalEveryLedAsk()
      .then((n) => { if (n) log.web.info('led asks: every state is written again for the Mac after this start', { asks: n }) })
      .catch((err) => log.web.warn('led asks: their states were not written again after this start', { error: err instanceof Error ? err.message : String(err) }))
  }, delayMs)
  t.unref?.()
}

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
 * The note's id, the same for one ask whoever hands it over, in the shape a host takes as given
 * (`qm-`, letters, digits and dashes: offline-host-core.ts messageId): its host's record of what
 * it delivered names the note by it.
 */
export function toldMessageId(id: string): string {
  return `qm-apr-told-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)}`
}

/**
 * Tell the session that asked, through the host this box still leads. `not_leading`: nothing is
 * sent here, and the Mac tells it. A note that was not written for certain gives the telling back
 * (store.ts releaseAskerTold), so the Mac's turn is not lost; one whose fate is not known keeps
 * it (`unknown`): the note may be in the session, and a second one would tell the answer twice.
 */
export async function tellLedAsker(id: string): Promise<'told' | 'read' | 'not_leading' | 'none' | 'unknown'> {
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
    if (sent === 'not_delivered') {
      await releaseAskerTold(id)
      log.web.info('led ask answered: the asking session was not reached from here; the Mac tells it', { approvalId: id, host: rec.led.host })
      return 'none'
    }
    if (sent === 'unknown') {
      log.web.warn('led ask answered: the note for the asking session got no answer from its host; it may have been written, so nobody tells it again', { approvalId: id, sessionId: sid, host: rec.led.host })
      return 'unknown'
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
  graceMs = grace
}
