/**
 * What follows an approval's change: a new pending approval pushes to every paired phone like a
 * permission prompt: a script is blocked on it, so it passes quiet mode while quiet allows
 * permissions (allowPermissions), with the category that gives the banner its Approve / Deny
 * actions (every approval is a tap on any device the person is signed in on: types.ts).
 * The web console hears the same change on the `approval:changed` event (store.ts).
 *
 * Two boxes ring, each for its own asks only:
 *   - the leader (the Mac), for the asks it keeps, to its own rows (boot policy `approvals`);
 *   - a box that keeps led asks (led-asks.ts ledAsksBox: the cloud companion while it leads a host
 *     in the Mac's place), for those asks, to its copy of the Mac's rows (push/send-rows.ts;
 *     boot policy `led-ask-ring`). It needs an APNs key of its own; without one nothing is sent
 *     and apns.ts says why once. Presence is not asked of it (single-use-fence.ts `ring: false`).
 * The Mac's mirror of a led ask never rings: it is announced to the screens only (led-mirrors.ts).
 * A hand-back: the companion rang for a led ask L1, its answer to the host was lost, and the host
 * asked the Mac again, which makes its own ask M1 from the same asking write and withdraws L1. Which
 * banners the phone keeps depends on what the Mac knew when M1 rang:
 *   - L1's mirror arrived first: M1's push takes L1's id as its collapse id, so its banner replaces
 *     L1's, one banner (led-mirror-effects.ts pendingMirrorOfSameAsk; askedHereToo withdraws L1);
 *   - M1 rang first (the host's ask reached the Mac before the companion's journal did): M1 has its
 *     own collapse id, and when L1's mirror arrives L1 is withdrawn (afterLedAskState) with no
 *     push, so the phone keeps both banners and L1's opens a withdrawn ask. Nothing is sent to
 *     replace L1's banner: it would be one more push for one question.
 */

import { bus } from '../event-bus.js'
import { log } from '../../logging/index.js'
import { APPROVAL_CHANGED } from './store.js'
import { firstSentence, needsSummary, summaryWithin } from './summary.js'
import type { ApprovalRecord, ApprovalView } from './types.js'

export const APPROVAL_PUSH_TYPE = 'approval_request'
export const APPROVAL_CATEGORY_TAP = 'WALNUT_APPROVAL'

/** Who asks, on which host: `hostName` is the host's display name (never a raw alias such as `__cloudbox__`). */
export function requesterLine(a: Pick<ApprovalView, 'requester'>, hostName: string = a.requester.host): string {
  const r = a.requester
  const who = r.taskTitle ? `task "${r.taskTitle}"` : r.command ? r.command : 'a script'
  return `${who} on ${hostName}`
}

/** How long a new request's push waits for the summary Walnut writes (summary.ts takes 2 to 4 s). */
export const PUSH_SUMMARY_WAIT_MS = 6_000

/**
 * The push: its title the request's own line; its body the summary's first sentence when there is
 * one (the asker's own why, else Walnut's), then who asks (2026-11-14, Walnut VP: the phone shows
 * the summary the dialog leads with). The app reads only `data`, so an older app is unaffected.
 */
export function approvalPushContent(a: ApprovalView, hostName?: string, summary?: string, collapseId: string = a.id) {
  const own = a.context?.whyFrom === 'asker' ? a.context.why : undefined
  const lead = own || summary || (a.context?.whyFrom !== 'asker' ? a.context?.summary : undefined)
  const who = requesterLine(a, hostName)
  return {
    title: `Approve? ${a.what}`.slice(0, 120),
    body: (lead ? `${firstSentence(lead)}\n${who}` : who).slice(0, 240),
    // `mode: 'tap'`: an iPhone app built before approvals took a tap everywhere reads it.
    data: { type: APPROVAL_PUSH_TYPE, approvalId: a.id, mode: 'tap' },
    priority: 10,
    collapseId,
    category: APPROVAL_CATEGORY_TAP,
    interruptionLevel: 'time-sensitive' as const,
  }
}

async function pushNew(a: ApprovalView): Promise<void> {
  // A test run's approval never reaches the user's phone (store.ts visibleTo).
  if (a.testRun) return
  const { sendableRows } = await import('../push/send-rows.js')
  const { deliverPush } = await import('../push/deliver.js')
  const { holdPushForQuiet } = await import('../push/quiet-hold.js')
  const { hostDisplayNameFor } = await import('../hosts/host-display-name.js')
  const { isFollower } = await import('../server-role.js')
  const tokens = await sendableRows()
  if (tokens.length === 0) {
    log.notif.info('approval push: no phone registered', { approvalId: a.id })
    return
  }
  // Quiet holds it with every push; the one push after quiet says it waited (quiet-hold.ts). A
  // follower sends no such reminder, so there the push is just not sent and the ask stays listed.
  const follower = isFollower()
  const held = await holdPushForQuiet('approval-push', { key: `approval:${a.id}`, title: 'An approval waits for you' }, { taskId: a.requester?.taskId })
  if (held) {
    if (follower) log.notif.info('approval push: not sent, quiet held it (this server sends no reminder after quiet)', { approvalId: a.id, reason: held })
    return
  }
  const { getApproval } = await import('./store.js')
  // Read before any wait, while the companion's copy of the same ask is still open (see the header).
  const collapseId = follower ? a.id : await sameAskBanner(a.id, getApproval)
  // One push, with the summary when it comes in time: a second push for it would ring the phone again.
  // A follower writes no summary for the asks it leads (web/routes/approvals-v1.ts), so it waits for none.
  const waited = !follower && !a.context?.summary && needsSummary(a)
  const summary = a.context?.summary || (waited ? await summaryWithin(a.id, PUSH_SUMMARY_WAIT_MS) : '')
  // Answered or withdrawn while it waited, or on a follower since it was made: nothing to ring the phone for.
  if (waited || follower) {
    const now = await getApproval(a.id).catch(() => undefined)
    if (now && now.status !== 'pending') return
  }
  const out = await deliverPush(tokens, approvalPushContent(a, await hostDisplayNameFor(a.requester.host), summary || undefined, collapseId))
  log.notif.info('approval push', { approvalId: a.id, attempted: out.attempted, sent: out.sent, failed: out.failed, ...(collapseId !== a.id ? { replaces: collapseId } : {}), ...(out.reason ? { reason: out.reason } : {}) })
}

/** The collapse id of the leader's push for ask `id`: the companion's open copy of the same ask, else its own. */
async function sameAskBanner(id: string, getApproval: (id: string) => Promise<ApprovalRecord | undefined>): Promise<string> {
  try {
    const rec = await getApproval(id)
    if (!rec?.askKeyHash) return id
    const { pendingMirrorOfSameAsk } = await import('./led-mirror-effects.js')
    return (await pendingMirrorOfSameAsk(rec))?.id ?? id
  } catch {
    return id
  }
}

let started = false
export function initApprovalNotify(): void {
  if (started) return
  started = true
  bus.subscribe('approvals', (event) => {
    if (event.name !== APPROVAL_CHANGED) return
    const a = (event.data as { approval?: ApprovalView }).approval
    if (!a || a.status !== 'pending') return
    void pushNew(a).catch((err) => log.notif.warn('approval push failed', { approvalId: a.id, error: String(err) }))
  })
}
