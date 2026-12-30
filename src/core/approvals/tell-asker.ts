/**
 * The session that asked hears the answer (until 2026-11-07 an approved request did not notify
 * the session it came from). A `walnut approve` still
 * waiting, an approval_wait call and a browser step holding for its answer read the decision
 * themselves (the store marks `readAt` / `consumedAt`); a session that asked with the
 * approval_request op and ended its turn, or whose command was stopped meanwhile, has nothing
 * reading it, so Walnut tells it: one Walnut note into the asking session, which wakes it when
 * idle (it waits on exactly this). Every way of answering ends here, because every decision goes
 * through the store's announce(): Approve or Deny in the web notice, the Mac app, the phone, the
 * clock running out. A withdrawal is the asker's own (or its script's) and tells no one. The note
 * goes once (`askerToldAt`), survives a restart inside the grace (rearmAskerNotices), and skips a
 * task that is closed.
 */
import { log } from '../../logging/index.js'
import type { HeldTell } from './held-asks.js'
import { answerHeardAt, type ApprovalRecord } from './types.js'

/** How long a waiting command has to read the decision itself before Walnut tells the session. */
export const ASKER_GRACE_MS = 15_000
/**
 * A decision older than this is history: its asker has moved on. Read at boot for this store's own
 * asks (rearmAskerNotices), and whenever the leader would tell the answer of an ask the cloud
 * companion keeps (led-mirror-effects.ts), which it may hear of long after it was given.
 */
export const REARM_WITHIN_MS = 30 * 60_000

/** When the decision could first be read, on the clock of the store that keeps it: the answer (answerHeardAt), or the end of one that ran out. NaN for no decision. */
export function decidedAtMs(rec: Pick<ApprovalRecord, 'status' | 'answer' | 'expiresAt'>): number {
  return rec.answer ? answerHeardAt(rec) : Date.parse(rec.status === 'expired' ? rec.expiresAt : '')
}

const pending = new Set<string>()
let graceMs = ASKER_GRACE_MS

type NoticeInput = Pick<ApprovalRecord, 'id' | 'what' | 'status' | 'answer' | 'requester' | 'consumedAt' | 'readAt' | 'askerToldAt' | 'singleUse' | 'requestOnly'>
  & Partial<Pick<ApprovalRecord, 'untilBack' | 'expiresAt' | 'detailRole'>>

/** Whether this decision is one the asking session must hear about, and in which words. */
export function askerNoticeFor(rec: NoticeInput): { outcome: 'approved' | 'denied' | 'expired'; body: string } | null {
  if (!rec.requester.sessionId && !rec.requester.taskId) return null
  if (rec.consumedAt || rec.readAt || rec.askerToldAt) return null
  const what = rec.what.length > 300 ? `${rec.what.slice(0, 297)}...` : rec.what
  const step = rec.requester.command ? ` (${rec.requester.command})` : ''
  // A command of its own may still be waiting (back from a lost link): it goes on by itself, and
  // the session must not take the step a second time.
  const once = ' If a command of yours is still waiting on this approval (walnut approve), it goes on by itself: never take the step twice.'
  if (rec.status === 'approved' || rec.status === 'denied') {
    // Every answer is a person's tap on a device they are signed in on (types.ts).
    const by = 'a tap'
    const where = rec.answer?.device.name ? ` on ${rec.answer.device.name}` : ''
    const at = rec.answer?.at ? ` at ${rec.answer.at}` : ''
    if (rec.status === 'approved') {
      // Asked with --request-only: the command ended, so the session runs it again to go on.
      const rerun = rec.requestOnly
        ? `Run the same command again with \`--approval ${rec.id}\` added${step}: it re-reads what it is about to do and goes on only if nothing changed${rec.singleUse ? ' and its approval is used once' : ''}. Never take the step any other way; a changed or expired operation needs a new approval.`
        : undefined
      if (rerun) return { outcome: 'approved', body: `Approved: "${what}". Your approval request ${rec.id} was approved by the person, with ${by}${where}${at}. The command that asked has ended, so the step has not run.${rec.singleUse ? " Do not run yet by hand." : ""} ${rerun}` }
      // A `walnut approve` that gave up waiting left its ask open and saved it: run again as it was, it picks this one up (cli-core.ts).
      const again = ' If the `walnut approve` command that asked has ended, run that same command again as it was: it picks this approval up'
      if (rec.singleUse) return { outcome: 'approved', body: `Approved: "${what}". Request ${rec.id} was approved by the person, with ${by}${where}${at}. Do not run yet by hand.${again}, checks it and uses it once. Asked with approval_request: check the record, rebuild the current operation context and call approval_consume, and run only after used:true. A changed operation needs a new approval.${once}` }
      // One of Walnut's own asks (a browser step, a sign-in, an upload, a password, a locked note:
      // its detail is a summary, types.ts) goes on through the same call, soon after the tap.
      const held = rec.detailRole !== 'summary' ? `${again} and goes on.`
        : ` The step Walnut held on it goes on when you make that same call again now: a browser action with request "${rec.id}" (a new sign-in's yes holds 10 minutes from the tap), a password with password_wait, a new password with password_save and approval {id: "${rec.id}", token}, a move to the trash with password_trash and approval {id: "${rec.id}", token}, Bitwarden sign-in while locked with password_bitwarden_ask and the same approval, a locked note with locked_note_wait.`
      return { outcome: 'approved', body: `Approved: "${what}". Your approval request ${rec.id} was approved by the person, with ${by}${where}${at}. Go ahead with that step now${step}, then report the result where you planned to.${held}${once}` }
    }
    return { outcome: 'denied', body: `Denied: "${what}". Your approval request ${rec.id} was denied by the person, with ${by}${where}${at}. Do not take that step${step}; carry on without it, or ask again only if something changed.` }
  }
  if (rec.status === 'expired') {
    // One open until the person answered ran out: they did not come back to it, so asking again on a clock asks nobody.
    if (rec.untilBack) {
      return { outcome: 'expired', body: `Expired, not approved: "${what}". Your approval request ${rec.id} stayed open until ${rec.expiresAt ?? 'its end'} and the person did not answer it. It is not approved: do not take that step${step}, and do not ask again by yourself; say in your report that the step waits for their approval.` }
    }
    return { outcome: 'expired', body: `Expired, not approved: "${what}". Your approval request ${rec.id} got no answer in time. It is not approved: do not take that step${step}. Ask again (approval_request) if it is still needed.` }
  }
  return null
}

/** Called for each record the store announces; tells the asker once, after the grace. */
export function tellAskerLater(rec: ApprovalRecord, delayMs = graceMs): void {
  if (rec.status !== 'approved' && rec.status !== 'denied' && rec.status !== 'expired') return
  if (pending.has(rec.id) || !askerNoticeFor(rec)) return
  pending.add(rec.id)
  const t = setTimeout(() => { void tellAsker(rec.id).finally(() => pending.delete(rec.id)) }, delayMs)
  t.unref?.()
}

/** On boot: a decision of the last half hour that nobody read and nobody was told is told now. */
export function rearmAskerNotices(recs: ApprovalRecord[], now = Date.now()): void {
  for (const rec of recs) {
    const at = decidedAtMs(rec)
    if (Number.isNaN(at) || now - at > REARM_WITHIN_MS) continue
    tellAskerLater(rec, Math.max(0, at + graceMs - now))
  }
}

export async function tellAsker(id: string): Promise<'told' | 'read' | 'none'> {
  try {
    const { getApproval, markAskerTold } = await import('./store.js')
    const rec = await getApproval(id)
    const notice = rec ? askerNoticeFor(rec) : null
    if (!rec || !notice) return rec && (rec.consumedAt || rec.readAt || rec.askerToldAt) ? 'read' : 'none'
    const target = await targetSession(rec)
    if (!target) {
      log.web.info('approval answered: no open task session of the asker to tell', { approvalId: id, taskId: rec.requester.taskId })
      return 'none'
    }
    // One note per decision, also when a restart's re-arm and a late timer race to it.
    if (!(await markAskerTold(id))) return 'read'
    await sendAskerNotice(target, rec, notice)
    log.web.info('approval answered: asking session told', { approvalId: id, sessionId: target.sessionId, outcome: notice.outcome })
    return 'told'
  } catch (err) {
    log.web.warn('approval answered: telling the asking session failed', { approvalId: id, error: err instanceof Error ? err.message : String(err) })
    return 'none'
  }
}

type Notice = NonNullable<ReturnType<typeof askerNoticeFor>>

/** The note a session reads: the same words whoever hands them over (this server, or a box that leads its host: led-state.ts). */
export async function askerNoticeText(rec: Pick<ApprovalRecord, 'id'>, notice: Notice): Promise<string> {
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: approvals', outcome: notice.outcome, note: `the answer to your approval request ${rec.id}` },
    body: notice.body,
  })
}

/**
 * Send the note into the session, from the server that runs sessions. Its caller holds the one
 * telling of this answer (markAskerTold here; for a led ask's mirror, the companion's store:
 * led-mirror-effects.ts). A failed send throws.
 */
export async function sendAskerNotice(target: { sessionId: string; taskId?: string }, rec: Pick<ApprovalRecord, 'id'>, notice: Notice): Promise<void> {
  const { sendMessageToSession } = await import('../session-message-queue.js')
  // A Walnut notice about the session's own request: it reaches Main and a VP with the org off
  // too (org-enabled.ts), and an answer ends a wait the task parked on it, an expiry does not.
  await sendMessageToSession(target.sessionId, await askerNoticeText(rec, notice), {
    source: 'walnut-notify',
    ...(target.taskId ? { taskId: target.taskId } : {}),
    ...(notice.outcome === 'expired' ? {} : { endsWait: true }),
  })
}

/** The words a held ask's task hears (held-asks.ts): ask again now, or it lapsed. Pure. */
export function heldNoticeFor(t: HeldTell): { outcome: 'ask_again' | 'lapsed'; body: string } {
  const h = t.held
  const what = h.what.length > 300 ? `${h.what.slice(0, 297)}...` : h.what
  const step = h.requester.command ? ` (${h.requester.command})` : ''
  // Its host kept it while this leader was away (away-asks.ts): nothing of it reached the person.
  const away = h.reason === 'leader_away'
  if (t.kind === 'release') {
    // Lines of the same step held before it (a fixed --from label over several targets): named, so none is lost.
    const earlier = h.earlier?.length ? ` It replaced earlier held lines of the same step: ${h.earlier.map((w) => `"${w.length > 120 ? `${w.slice(0, 117)}...` : w}"`).join(', ')}; take any of them that is still needed too.` : ''
    if (away) {
      return {
        outcome: 'ask_again',
        body: `Your Mac is back. It was away when your approval request "${what}" was made${h.madeAt ? ` (at ${h.madeAt})` : ''}, so your host kept a note of it (${h.note ? `${h.note}, held here as ${h.id}` : h.id}) and nothing reached the person. `
          + `Take the same step again now, once${step}: its approval goes to the person's devices. Never take the step without its approval.${earlier} `
          + 'If the step is no longer needed, do nothing: the held ask lapses by itself.',
      }
    }
    return {
      outcome: 'ask_again',
      body: `The user is back in Walnut. Your approval request "${what}" was held (${h.id}, since ${h.heldAt}) and never reached him. `
        + `Ask again now, once: take the same step again${step}, and its approval goes to his devices. Never take the step without its approval.${earlier} `
        + 'If the step is no longer needed, do nothing: the held ask lapses by itself.',
    }
  }
  const head = `Lapsed, not approved: "${what}". Your held approval request ${h.id} ended, and the step did not run${step}.`
  if (h.lapsedWhy === 'denied') {
    return { outcome: 'lapsed', body: `${head} The user denied this same step meanwhile: Walnut asks it no more. Ask again only if something changed.` }
  }
  const report = 'Do not ask again by yourself and do not ask the user about it: say in your report that the step waits for his approval.'
  if (h.lapsedWhy === 'unanswered') {
    return { outcome: 'lapsed', body: `${head} This step reached the user more than once and got no answer: Walnut asks it no more on its own. ${report}` }
  }
  if (h.lapsedWhy === 'not_reached') {
    return { outcome: 'lapsed', body: `${head} Walnut released it ${h.releases} times (told this task to ask again, or could not reach it) and its ask never went through, so Walnut holds it no more. ${report}` }
  }
  return {
    outcome: 'lapsed',
    body: away && h.singleUse === false
      // A plain step waits on no person's return: it ends at its deadline when it was told and not asked again, or never had room.
      ? `${head} It was made while your Mac was away, and it was not asked again by ${h.until}, so it is void, and Walnut does not hold this step again for a while. ${report}`
      : `${head} ${away ? 'It was made while your Mac was away, and after your Mac was back the user' : 'The user'} did not come back to Walnut by ${h.until}, so it is void, and Walnut does not hold this step again for a while. ${report}`,
  }
}

/** Tell a held ask's task (held-asks.ts sweep); false when it has no open session to tell; a failed send throws. */
export async function tellHeldAsker(t: HeldTell): Promise<boolean> {
  const target = await targetSession({ requester: t.held.requester as ApprovalRecord['requester'] })
  if (!target) return false
  const notice = heldNoticeFor(t)
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
  const { sendMessageToSession } = await import('../session-message-queue.js')
  const text = buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: approvals', outcome: notice.outcome, note: `your held approval request ${t.held.id}` },
    body: notice.body,
  })
  // Both end a wait the task parked on its ask: it has a step to take, or to give up.
  await sendMessageToSession(target.sessionId, text, { source: 'walnut-notify', ...(target.taskId ? { taskId: target.taskId } : {}), endsWait: true })
  return true
}

/**
 * The session that asked, else the task's own live session; none for a closed task.
 *
 * An ask taken on its host's word (types.ts `hostWord`): the named session only, and only when this
 * server's own record places it on that host under that task; else nobody. The session and the task
 * are the host's word, so the task's other sessions never asked and must not read "Approved: go
 * ahead" (same-asker.ts); the asker's own wait reads the answer.
 */
export async function targetSession(rec: Pick<ApprovalRecord, 'requester'>): Promise<{ sessionId: string; taskId?: string } | null> {
  const { getSessionByClaudeId, getSessionsForTask } = await import('../session-tracker.js')
  const sid = rec.requester.sessionId
  const own = sid ? await getSessionByClaudeId(sid).catch(() => null) : null
  if (rec.requester.hostWord) {
    const { fromHost } = await import('../hosts/session-host-origin.js')
    const { hostOrigin } = await import('../../lib/caller-origin.js')
    // This server's record of the named session, never the ask's own names: the same task, on the same host (or another alias of it).
    const named = !!own && !own.archived && !!own.taskId && own.taskId === rec.requester.taskId && await fromHost(own.host, hostOrigin(rec.requester.host))
    if (!named) return null
  }
  const taskId = own?.taskId ?? rec.requester.taskId
  if (taskId) {
    const { getTask } = await import('../task-manager.js')
    const task = await getTask(taskId).catch(() => null)
    if (task?.phase === 'COMPLETE') return null
  }
  if (own && !own.archived) return { sessionId: own.claudeSessionId, ...(taskId ? { taskId } : {}) }
  if (!taskId) return null
  const { pickDeliverySession } = await import('../routines/session-target.js')
  const picked = pickDeliverySession(await getSessionsForTask(taskId).catch(() => []))
  return picked ? { sessionId: picked.claudeSessionId, taskId } : null
}

/**
 * An ask taken on its host's word whose named session this server holds no record of at all: its
 * host started it while this server was away, and this server may take it from that host later.
 * targetSession answers nobody for it now; a caller with tries left asks again
 * (led-mirror-effects.ts tellMirrorAsker). False once any record of the session is here, whatever
 * it says: a session held under another task or on another host is never the one the host named.
 */
export async function namedSessionNotHeldYet(rec: Pick<ApprovalRecord, 'requester'>): Promise<boolean> {
  const sid = rec.requester.sessionId
  if (!rec.requester.hostWord || !sid) return false
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  return !(await getSessionByClaudeId(sid).catch(() => null))
}

export function _resetToldForTesting(grace = ASKER_GRACE_MS): void {
  pending.clear()
  graceMs = grace
}
