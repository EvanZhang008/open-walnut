/**
 * Cloud REPLICA: the send route's direct path, for a phone send the host's
 * daemon answered with "no primary server connected" (it forwarded nothing;
 * the Mac is offline, or its link to the host is down).
 *
 * Three rules:
 *  - a relay of an earlier try may sit in the Mac's queue: only the Mac may
 *    free it, so the send is held and the sweep asks (send-queue-sweep.ts);
 *  - ORDER: nothing starts a delivery while an earlier message of the
 *    session may still wait anywhere; the Mac answers 'behind', or, when it
 *    cannot be asked, the session's own unconfirmed relays hold it
 *    (send-direct-gate.ts);
 *  - the 8 s answer DEADLINE holds on this path too: a direct delivery
 *    still out by then is held, the delivery keeps running, and its end settles
 *    the held row. The sweep leaves a row alone while its delivery runs here.
 */

import type { Response } from 'express'
import { inHostTerms } from '../../core/hosts/host-display-name.js'
import type { BankOptions } from '../../core/send-queue.js'
import { heldByDirect, type HeldBy } from '../../core/send-wait.js'
import type { MacSigns } from '../../core/leader/mac-heard.js'
import type { DirectSendOutcome } from '../../core/sessions/direct-host-send.js'
import { log } from '../../logging/index.js'
import { followUpWire, holdWire } from '../../core/org/box-ref.js'
import {
  sendError, untilDeadline, notConnectedSentence, relayFailureSentence, unbankSend, drainBankedSends, NOT_SAVED_SENTENCE,
} from './cloud-send-words.js'

export interface DirectContext {
  res: Response
  sessionId: string
  host: string
  hostName: string
  hostLabel?: unknown
  text: string
  messageId: string
  stopFence: string | null
  acceptedAt: number
  /** When the phone must have its answer (epoch ms). */
  answerBy: number
  cwd?: string
  model?: string
  /** What this send showed of the Mac (mac-heard.ts macCannotTake). */
  mac: MacSigns
  /** It came here past a Mac that could not take it: a host that refuses it leaves it held, never failed. */
  passedMac: boolean
  /** A relay of it may have reached the Mac: whatever holds it here says so (set by sendDirectOrHold). */
  mayBeOnMac?: boolean
  /** The thread a Follow up names: journaled with a delivery here, for the leader's Threads. */
  threadId?: string
  /** With it, the box of its card it was typed in (core/org/box-ref.ts): journaled too. */
  threadRe?: string
  threadReAt?: string
  threadReplies?: string
  threadReply?: string
  threadAsk?: string
  threadPick?: string
  threadDrewTo?: string
  /** The words are the person's own (send-sent-by.ts routeIsPerson): only then journaled. */
  person?: boolean
  /** Hold this send (cloud-session-send.ts); false = it could not be stored. */
  holdIt: (why: string, opts: BankOptions) => Promise<boolean>
  /** The body of a held answer (names what the message waits on, if anything). */
  held: () => Promise<Record<string, unknown>>
}

/** Room left for the questions before the deadline, so the answer still makes it. */
const ANSWER_MARGIN_MS = 500

/** A held send went nowhere, unless a relay of it may have reached the Mac. */
const unsentOf = (ctx: DirectContext): Pick<BankOptions, 'provablyUnsent'> => (ctx.mayBeOnMac ? {} : { provablyUnsent: true })

async function answerHeld(ctx: DirectContext, why: string, opts: BankOptions): Promise<void> {
  if (await ctx.holdIt(why, opts)) {
    ctx.res.status(202).json(await ctx.held())
    void drainBankedSends()
    return
  }
  sendError(ctx.res, 503, 'send_state_unavailable', NOT_SAVED_SENTENCE)
}

export async function sendDirectOrHold(ctx: DirectContext): Promise<void> {
  const { sessionId, host, messageId } = ctx
  const queue = await import('../../core/send-queue.js')
  // A relay of an earlier try may sit in the Mac's queue: only the Mac may
  // free it, so it is held and the sweep asks the Mac (text and images alike;
  // an image send's pictures are already on the host and its text names them).
  // With no way for the Mac to answer, the session's own host does (directDeliveryGate).
  const mayBeOnMac = (await queue.readSendOutcome(sessionId, messageId))?.state === 'maybe-relayed'
  const { macCannotTake } = await import('../../core/leader/mac-heard.js')
  if (mayBeOnMac && !(await macCannotTake(ctx.mac))) {
    await answerHeld(ctx, 'a relay of it may still sit with the Mac', { heldBy: 'mac-copy' })
    return
  }
  ctx.mayBeOnMac = mayBeOnMac
  const unsent = unsentOf(ctx)
  const { directDeliveryGate } = await import('../../core/send-direct-gate.js')
  const gate = await directDeliveryGate(
    { opId: 'route', host, sessionId, messageId },
    { mayBeOnMac, ...ctx.mac, budgetMs: Math.max(0, ctx.answerBy - Date.now() - ANSWER_MARGIN_MS) },
  )
  if (gate === 'removed') {
    const { REMOVED_ON_MAC } = await import('../../core/send-queue-sweep.js')
    await queue.markSendOutcome(sessionId, messageId, 'not-sent', { code: 'removed_on_mac', message: REMOVED_ON_MAC })
    sendError(ctx.res, 409, 'removed_on_mac', REMOVED_ON_MAC)
    return
  }
  if (gate === 'stopped') {
    // A stop on the Mac parked an earlier relay of it there: it never runs.
    const { STOPPED_AFTER_SEND } = await import('../../core/sessions/cloud-stop-fence.js')
    await queue.markSendOutcome(sessionId, messageId, 'not-sent', { code: 'session_stopped', message: STOPPED_AFTER_SEND })
    sendError(ctx.res, 409, 'session_stopped', STOPPED_AFTER_SEND)
    return
  }
  if (gate === 'delivered') {
    await queue.markSendOutcome(sessionId, messageId, 'relayed')
    ctx.res.status(202).json({ messageId })
    return
  }
  if (gate === 'hold') {
    await answerHeld(ctx, 'it could not be told yet whether it may go', { ...unsent, heldBy: null })
    return
  }
  if (gate === 'mac-copy') {
    await answerHeld(ctx, 'the Mac may hold it, or an earlier message of the session', { ...unsent, heldBy: 'mac-copy' })
    return
  }
  if (gate === 'mac') {
    await answerHeld(ctx, 'the Mac has a word on it', { ...unsent, heldBy: ctx.mac.hostHasNoMac ? 'mac-link' : 'mac' })
    return
  }
  if (gate === 'closed') {
    // The host takes this session only through the Mac: held, and the Mac's relay delivers it once its link is back.
    await answerHeld(ctx, 'the host takes it only through the Mac', { ...unsent, heldBy: 'mac-link' })
    return
  }
  if (gate === 'host-judges') {
    await answerHeld(ctx, 'its host queues it itself, and is not linked for that now', { ...unsent, heldBy: 'host' })
    return
  }
  if (gate === 'host-silent' || gate === 'host-unread') {
    // Nothing went out here, and the wait is for the host, not the Mac.
    await answerHeld(ctx, 'the host did not answer the direct path', { ...unsent, heldBy: 'host' })
    return
  }
  // Every other gate answer was handled above: only 'go' delivers (a new one fails to compile here).
  const go: 'go' = gate
  void go
  log.web.info('mobile send falling back to direct bridge sequence', { sessionId, host, messageId })
  // Carries no scheduled message hint: one has to be paired with advancing `hintState`
  // on the session record, which lives on the primary, and this path exists precisely
  // for when the primary is not reachable. The host's next send through the primary
  // carries what is owed (hints/hint-send.ts). Only what this one message answers goes
  // with it (`card`): no later send could say it.
  const { deliverDirectToHost } = await import('../../core/sessions/direct-host-send.js')
  const direct = deliverDirectToHost({
    host, sessionId, text: ctx.text, card: ctx, messageId, stopFence: ctx.stopFence,
    cwd: ctx.cwd, model: ctx.model, acceptedAt: ctx.acceptedAt, waitForLaunch: true,
  })
  const raced = await Promise.race([direct, untilDeadline(ctx.answerBy)])
  if (raced === 'deadline') {
    // Still out (a slow host, a spawn still starting): hold it and answer now.
    // The delivery keeps running; the sweep leaves the row alone meanwhile, and
    // its end settles the row (directSendRunning, settleDirect below).
    if (await ctx.holdIt('its direct delivery is still out at the answer deadline', { ...unsent, heldBy: null })) {
      ctx.res.status(202).json(await ctx.held())
      void direct.then((late) => settleDirect(ctx, late, false)).catch(() => {}).finally(() => { void drainBankedSends() })
      return
    }
    await settleDirect(ctx, await direct, true)
    return
  }
  await settleDirect(ctx, raced, true)
}

/**
 * Record how a direct delivery ended, and answer the phone when it still waits
 * (`answer`). A late end (the phone was told "held") settles the held row:
 * what will never run, or already ran, leaves the bank; what may still go stays.
 */
async function settleDirect(ctx: DirectContext, outcome: DirectSendOutcome, answer: boolean): Promise<void> {
  const { sessionId, host, messageId, res } = ctx
  const queue = await import('../../core/send-queue.js')
  if (outcome.ok) {
    await queue.markSendOutcome(sessionId, messageId, 'delivered-direct')
    // The leader never saw it: a person's words are saved for its Threads (sessions/sent-without-leader.ts).
    const { noteSentWithoutLeader } = await import('../../core/sessions/sent-without-leader.js')
    await noteSentWithoutLeader({ sessionId, messageId, text: ctx.text, madeAt: ctx.acceptedAt, how: 'direct', person: ctx.person === true, ...(ctx.threadId ? { threadId: ctx.threadId, ...followUpWire(ctx) } : holdWire(ctx)) })
    if (answer) res.status(202).json({ messageId })
    else await unbankSend(messageId)
    return
  }
  const heldByOutcome = async (): Promise<HeldBy | null> =>
    heldByDirect(outcome, await (await import('../../core/send-direct-gate.js')).mayPassMac(sessionId, host))
  if (outcome.kind === 'refused') {
    if (outcome.code === 'session_stopped') {
      // A stop overtook it: it never runs, so a retry of this id is told the same.
      await queue.markSendOutcome(sessionId, messageId, 'not-sent', { code: outcome.code, message: outcome.message })
      if (!answer) await unbankSend(messageId)
    } else if (answer && (ctx.passedMac || ctx.mayBeOnMac)) {
      // The host could not run it now. The Mac may hold a copy, or can start the session when it is
      // back: a failure told here would have the person send the words a second time.
      await answerHeld(ctx, `the host could not take it (${outcome.message})`, { ...unsentOf(ctx), heldBy: await heldByOutcome() })
      return
    }
    if (answer) sendError(res, outcome.status, outcome.code, inHostTerms(outcome.message, host, ctx.hostLabel))
    return
  }
  if (outcome.ambiguous) {
    const lost = queue.unknownFateMessage(ctx.hostName)
    await queue.markSendOutcome(sessionId, messageId, 'maybe-direct', { code: 'delivery_unknown', message: lost })
    if (answer) sendError(res, 409, 'delivery_unknown', lost)
    else await unbankSend(messageId)
    return
  }
  if (!answer) return
  if (outcome.offline || outcome.notSent) {
    // Nothing was sent: the host's bridge went away between the relay and the direct path,
    // or the host answered that the line never went in (with the Mac unreachable, a host can
    // refuse a send as "a session of another Walnut"; a bare 503 would lose the phone's
    // words). Held like any send with no way through now; the Mac's relay, or the
    // host once it takes it, delivers it (send-queue-sweep.ts).
    const why = outcome.offline ? 'no bridge to the host' : `the host did not take it (${outcome.message})`
    if (await ctx.holdIt(why, { ...unsentOf(ctx), heldBy: await heldByOutcome() })) {
      res.status(202).json(await ctx.held())
      return
    }
    sendError(res, 503, outcome.offline ? 'bridge_offline' : 'send_state_unavailable', outcome.offline ? notConnectedSentence(host, ctx.hostName) : NOT_SAVED_SENTENCE)
    return
  }
  sendError(res, 503, 'bridge_offline', relayFailureSentence(outcome.message, host, ctx.hostName, ctx.hostLabel))
}
