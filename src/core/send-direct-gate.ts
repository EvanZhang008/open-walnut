/**
 * Cloud REPLICA: may a phone message go to its host by the direct path now?
 * (sessions/direct-host-send.ts; the sweep and the send route both ask here.)
 *
 * The rule (gate r2, B2), on every path that can start a delivery: per
 * session, nothing starts a delivery while an earlier accepted message of the
 * session may still be waiting anywhere: held here, in the Mac's queue, or on
 * a relay whose answer was lost. The Mac answers for its queue when it can be
 * asked (mobile-relay-ledger.ts): 'behind' and 'delivering' mean wait. When it
 * cannot be asked, a message a relay carried waits for it, and so does one
 * whose session has relayed messages nobody has seen delivered
 * (send-relay-index.ts), until their delivery markers show up on the host.
 *
 * A stop the phone asked for through this companion that nobody answered
 * holds every direct delivery of the session (cloud-stop-fence.ts): it may
 * have landed on the Mac, which alone applies it to a message.
 *
 * And for a crash (B3): a direct delivery writes its intent before its first
 * request that can start a turn (send-outcomes.ts 'direct-intent'). A pass
 * that finds an intent with no delivery running in this process asks the host
 * whether the message reached the CLI (its delivery marker in the host's
 * stream), and never sends it blind.
 */

import { log } from '../logging/index.js';
import { markSendOutcome, readSendOutcome } from './send-outcomes.js';
import type { HeldBy } from './send-wait.js';
import type { MacSigns } from './leader/mac-heard.js';
import { confirmSessionRelays, unconfirmedSessionRelays } from './send-relay-index.js';

/** Asking the Mac whether its queue holds a message (one control relay over the Mac's own bridge). */
const WITHDRAW_TIMEOUT_MS = 10_000;
/** How far back the host's stream is read for delivery markers when its daemon cannot search it (no marker-find-v1). */
const MARKER_TAIL_BYTES = 2 * 1024 * 1024;
const MARKER_READ_TIMEOUT_MS = 10_000;
/**
 * A direct delivery whose markers ride inside it (send-markers-v1) and whose
 * marker is missing proves the CLI never got the line only once nothing can
 * still be writing it: the daemon's own FIFO write deadline is 20 s, and a
 * frame of the send could still be on its way. A minute covers both.
 */
const ORDERED_INTENT_SETTLE_MS = 60_000;
/** Hosts whose daemon answered that it has no markers.find, until this time (it upgrades on reconnect). */
const noMarkerFind = new Map<string, number>();
const NO_MARKER_FIND_RETRY_MS = 10 * 60_000;

export type MacVerdict = 'free' | 'delivered' | 'removed' | 'stopped' | 'hold' | 'unreachable';

/**
 * The Mac's answer for one message. 'free' = its queue does not hold it and
 * never will (it removed a pending row, or never saw it, and fenced the id);
 * 'delivered' = it ran there; 'removed' = a person removed it there;
 * 'stopped' = a stop there parked it (it never runs); 'hold' = it is
 * mid-delivery, parked there for a person to retry, or an earlier message of
 * the session waits there;
 * 'unreachable' = the Mac could not be asked (offline, slow, or a Mac without
 * the action).
 */
export async function askMacToWithdraw(
  op: { opId?: string; sessionId: string; messageId: string }, timeoutMs = WITHDRAW_TIMEOUT_MS,
): Promise<MacVerdict> {
  const askedAt = Date.now();
  try {
    const { callPrimaryControl } = await import('../web/routes/v1-control-relay.js');
    const reply = await callPrimaryControl('message.withdraw', op.sessionId, { messageId: op.messageId }, Math.max(500, timeoutMs));
    if (!reply.ok) {
      log.session.info('send-queue: could not ask the Mac about a send', {
        opId: op.opId, sessionId: op.sessionId, messageId: op.messageId, failure: reply.failure.kind,
      });
      return 'unreachable';
    }
    const state = reply.result.state;
    log.session.info('send-queue: the Mac answered for a send', { opId: op.opId, sessionId: op.sessionId, messageId: op.messageId, state });
    if (state === 'withdrawn' || state === 'not-received') {
      // Nothing of the session waits ahead of it there: every relay before the question has left the Mac's queue.
      await confirmSessionRelays(op.sessionId, { before: askedAt });
      return 'free';
    }
    if (state === 'delivered') return 'delivered';
    if (state === 'removed') return 'removed';
    if (state === 'stopped') {
      // A stop on the Mac parked it. The Mac names that stop: every other held
      // message of the session sent under an older one is fenced by it now,
      // not once the session list shows it (it may never, with the Mac away).
      const { noteMacStop } = await import('./sessions/cloud-stop-fence.js');
      await noteMacStop(op.sessionId, (reply.result as { stop?: unknown }).stop);
      return 'stopped';
    }
    return 'hold';
  } catch (err) {
    log.session.warn('send-queue: asking the Mac about a send failed', { opId: op.opId, err: String(err) });
    return 'unreachable';
  }
}

/**
 * The Mac's word on a send about to go to its host's own queue instead. A Mac that answers is asked:
 * it says that he removed the message there, or that an earlier one waits. One that does not answer
 * costs nothing when it slept since the relay went out (nobody acted on it there); when it was up
 * since, he may have given the message up there, so the send waits for its word ('hold').
 */
export async function macSaysOfSend(op: { opId?: string; sessionId: string; messageId: string }, timeoutMs = 3_000): Promise<MacVerdict> {
  const prior = await readSendOutcome(op.sessionId, op.messageId);
  // It gave the message back once and never takes it again.
  if (prior?.state === 'withdrawn') return 'free';
  const { macAnswersNow, macUpSince } = await import('./leader/mac-heard.js');
  const said = await macAnswersNow() ? await askMacToWithdraw(op, timeoutMs) : 'unreachable';
  if (said === 'free') await markSendOutcome(op.sessionId, op.messageId, 'withdrawn');
  if (said !== 'unreachable' || prior?.state !== 'maybe-relayed') return said;
  return await macUpSince(Date.parse(prior.relayedAt ?? prior.at)) ? 'hold' : said;
}

/**
 * A message the Mac gave back, and the session's machine then wrote nothing of because only the Mac can start
 * the session (providers/engine-direct.ts REFUSAL_WAITS): it is the Mac's again, whose refusal of its id is
 * lifted (sessions/mobile-relay-ledger.ts retakeMobileMessage). Relay-only on disk BEFORE the Mac is asked: once
 * it may take the id, no direct delivery starts unless the Mac gives it back again, so it never runs by both.
 * 'given': relay it now. 'kept': a Mac that does not know the question; the id is the direct path's as before.
 * 'unreachable': no word; it waits, relay-only.
 */
export async function giveBackToMac(op: { opId?: string; sessionId: string; messageId: string }): Promise<'given' | 'kept' | 'unreachable'> {
  await markSendOutcome(op.sessionId, op.messageId, 'maybe-relayed');
  if ((await readSendOutcome(op.sessionId, op.messageId))?.state !== 'maybe-relayed') return 'unreachable';
  const { callPrimaryControl } = await import('../web/routes/v1-control-relay.js');
  const reply = await callPrimaryControl('message.retake', op.sessionId, { messageId: op.messageId }, WITHDRAW_TIMEOUT_MS);
  const said = reply.ok ? 'given' : reply.failure.kind === 'bridge_offline' ? 'unreachable' : 'kept';
  if (said === 'kept') await markSendOutcome(op.sessionId, op.messageId, 'withdrawn');
  log.session.info('send-queue: only the Mac can start the session; its message goes back to the Mac', { opId: op.opId, sessionId: op.sessionId, messageId: op.messageId, said });
  return said;
}

/**
 * What the host's stream shows for some message ids. `complete`: the whole
 * stream was searched; `ordered`: the host's daemon writes a send's markers
 * inside the delivery (send-markers-v1). Both false for a tail read.
 */
export interface MarkerLookup { found: Set<string>; complete: boolean; ordered: boolean }

/**
 * Which of `ids` have a delivery marker in the session's stream on its host
 * (the Mac's runner and the direct path both write one per message, carrying
 * its id). The host's daemon searches its own file (markers.find, marker-find-
 * v1: gate r3, N6); a daemon without it gets the old read of the stream's
 * newest 2 MB. null = the host could not be read. A search that did not reach
 * back far enough simply finds fewer: never a false "delivered".
 */
export async function deliveryMarkersOnHost(
  host: string, sessionId: string, ids: string[], timeoutMs = MARKER_READ_TIMEOUT_MS,
): Promise<MarkerLookup | null> {
  if (ids.length === 0) return { found: new Set(), complete: true, ordered: false };
  const end = Date.now() + Math.max(500, timeoutMs);
  let bridge: typeof import('../web/ws/bridge-registry.js');
  try { bridge = await import('../web/ws/bridge-registry.js'); } catch { return null; }
  if ((noMarkerFind.get(host) ?? 0) <= Date.now()) {
    try {
      const res = await bridge.bridgeRequest(host, 'markers.find', { sid: sessionId, ids }, Math.max(500, end - Date.now()));
      if (res.ok !== false && Array.isArray(res.found)) {
        return {
          found: new Set((res.found as unknown[]).filter((id): id is string => typeof id === 'string' && ids.includes(id))),
          complete: res.complete === true, ordered: res.ordered === true,
        };
      }
      // A daemon that has the command and could not search: the host cannot be read now.
      if (res.ok === false && !/unknown command|not permitted over bridge/i.test(String(res.error ?? ''))) return null;
      // One that predates it (an unknown or refused command, a reply without the shape): the old read, for a while.
      noMarkerFind.set(host, Date.now() + NO_MARKER_FIND_RETRY_MS);
    } catch (err) {
      if (err instanceof bridge.BridgeOfflineError) return null;
      // No answer to the command: the old read, in what is left of the budget.
    }
  }
  try {
    const res = await bridge.bridgeRequest(host, 'read-history', { sid: sessionId, tailBytes: MARKER_TAIL_BYTES }, Math.max(500, end - Date.now()));
    if (res.ok !== true || typeof res.main !== 'string') return res.ok === true ? { found: new Set(), complete: false, ordered: false } : null;
    const found = new Set<string>();
    for (const id of ids) {
      if ((res.main as string).includes(`"walnutMessageId":${JSON.stringify(id)}`)) found.add(id);
    }
    return { found, complete: false, ordered: false };
  } catch {
    return null;
  }
}

/** Tests only: forget which hosts lacked markers.find. */
export function resetMarkerFindMemo(): void {
  noMarkerFind.clear();
}

/** How long the host is asked whether it takes the session directly at all (at most a third of the gate's budget). */
const SHUT_ASK_TIMEOUT_MS = 3_000;
/** Less budget than this left: nothing is asked, the message is held (the route still answers by its deadline). */
const GATE_MIN_BUDGET_MS = 1_000;

export type DirectPath = { open: true } | { open: false; shut: true; by: 'its-host' | 'the-mac'; why: string } | { open: false; shut: false; why: string };

/**
 * Does the host take this session by the direct path at all, whatever the Mac
 * answers? Shut: its host judges it (session-channel/host-judged-direct.ts),
 * or the host's daemon refuses the companion's link for it (`not_owner`: a
 * session another Walnut started, which it takes only through that Walnut's
 * relay). Not known (`shut: false`): the host did not answer (no bridge, a
 * timeout); the direct path's own first request is this same question, so
 * nothing is lost by holding.
 *
 * Asked before the Mac is asked to give a message back (2026-12-02, the live
 * twin-Mac e2e): the Mac fences what it gives back, so a message given back
 * for a path that then refuses it could go nowhere, and sat held until it
 * expired a day later, the Mac back and its relay working.
 */
export async function directPathShut(host: string, sessionId: string, timeoutMs = SHUT_ASK_TIMEOUT_MS): Promise<DirectPath> {
  const { directToDaemonAllowed } = await import('./session-channel/host-judged-direct.js');
  if (!(await directToDaemonAllowed(sessionId, 'send-direct-gate'))) return { open: false, shut: true, by: 'its-host', why: 'its host judges it' };
  try {
    const { bridgeRequest } = await import('../web/ws/bridge-registry.js');
    const status = await bridgeRequest(host, 'status', { sid: sessionId }, Math.max(300, timeoutMs));
    if (status.ok === false && status.errorKind === 'not_owner') {
      return { open: false, shut: true, by: 'the-mac', why: String(status.error ?? 'a session of another Walnut') };
    }
    // Any other answer, an error one included, is the delivery's precheck to read (daemon-status-reply.ts).
    return { open: true };
  } catch (err) {
    return { open: false, shut: false, why: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 'hold': not known yet, asked again within seconds. 'mac-copy': the Mac may hold it, or an earlier
 * one of the session, and could not be asked. 'mac': only the Mac's own word frees it (a stop
 * asked there, a task it is moving, a message it says it holds). 'closed': the host takes this session only
 * through the Mac's relay, 'host-judges': only its host's own server queues it (directPathShut).
 * 'host-silent': the host did not answer whether it takes it; held, the Mac never asked.
 * 'host-unread': the host could not be read for this session's earlier messages; this session waits.
 */
export type DirectGate = 'go' | 'hold' | 'mac-copy' | 'mac' | 'closed' | 'host-judges' | 'host-silent' | 'host-unread' | 'delivered' | 'removed' | 'stopped';

/**
 * May a send of this session pass the Mac by (leader/mac-heard.ts macCannotTake)? Where the session
 * runs decides: on another machine than the Mac. One kind keeps its own road: a session under its
 * host's own Walnut server (its words go into that server's queue). One of an engine other than Claude
 * Code goes there when the switch is on and that machine's process manager says it gives such a session its words itself (engineDirectOn).
 */
export async function mayPassMac(sessionId: string, host: string): Promise<boolean> {
  if (host === '__local__') return false;
  const { hostJudgedAlias } = await import('./session-channel/host-judged-direct.js');
  if (await hostJudgedAlias(sessionId)) return false;
  const { readSessionProjection } = await import('./session-projection.js');
  if (!(await readSessionProjection())?.sessions.find((s) => s.id === sessionId)?.engine) return true;
  return (await import('./leader/companion-own-server.js')).engineDirectOn(host);
}

/**
 * What holds a message whose relay is out, or its answer lost. A session another machine can take
 * without the Mac (mayPassMac, or its host runs it itself) goes there once the Mac proves gone.
 */
export async function heldByRelay(sessionId: string, host: string): Promise<HeldBy> {
  if (host === '__local__') return 'host';
  const { hostJudgedAlias } = await import('./session-channel/host-judged-direct.js');
  return await mayPassMac(sessionId, host) || await hostJudgedAlias(sessionId) ? 'mac-copy' : 'mac-link';
}

/** What one sweep pass learned about the Mac, shared by its rows. */
export interface GatePass { macUnreachable: boolean; macGone?: boolean }

/**
 * May this message start a direct delivery now? `mayBeOnMac`: a relay carried
 * it, so the Mac's queue may hold it and only the Mac's answer frees it.
 * `budgetMs` bounds the questions (the route answers the phone by a deadline).
 * A 'go' records the message 'withdrawn' first: from here only the direct path
 * may deliver it, and it is never relayed again (the Mac fenced it). So a
 * session whose host refuses the direct path is 'closed' before the Mac is
 * asked: it stays the relay's (directPathShut).
 * A Mac with no way to take the message (leader/mac-heard.ts macCannotTake) is never asked and never
 * waited for: only the session's own host decides. `MacSigns`: what this very send showed of the Mac.
 * One its host left to the Mac (`heldBy` 'mac-starts') is the Mac's while it answers: never asked back for that host again.
 */
export async function directDeliveryGate(
  op: { opId?: string; host: string; sessionId: string; messageId: string; heldBy?: HeldBy },
  opts: { mayBeOnMac: boolean; budgetMs?: number; pass?: GatePass } & MacSigns,
): Promise<DirectGate> {
  const end = Date.now() + (opts.budgetMs ?? WITHDRAW_TIMEOUT_MS + MARKER_READ_TIMEOUT_MS);
  // Before the Mac is asked to give the message back: a message it fenced can
  // only go directly, and a direct one would run past a stop that landed there.
  const { sessionReplaced, stopAskUnconfirmed } = await import('./sessions/cloud-stop-fence.js');
  if (await sessionReplaced(op.sessionId)) {
    log.session.info('send-queue: the session\'s task moved to another; holding for the Mac', { opId: op.opId, sessionId: op.sessionId, messageId: op.messageId });
    return 'mac';
  }
  if (await stopAskUnconfirmed(op.sessionId)) {
    log.session.info('send-queue: a stop asked here is not answered yet; holding for the Mac', {
      opId: op.opId, sessionId: op.sessionId, messageId: op.messageId,
    });
    return 'mac';
  }
  // Too little time for both questions: held, and asked again by the sweep.
  if (end - Date.now() < GATE_MIN_BUDGET_MS) return 'hold';
  // A path that refuses the message anyway is never opened by fencing it on
  // the Mac; the probe takes at most a third of the budget, the Mac the rest.
  const path = await directPathShut(op.host, op.sessionId, Math.min(SHUT_ASK_TIMEOUT_MS, (end - Date.now()) / 3));
  if (!path.open) {
    log.session.info(path.shut
      ? 'send-queue: the host does not take this session from here; holding for the one it takes it from'
      : 'send-queue: the host did not say whether it takes this session directly; holding', {
      opId: op.opId, sessionId: op.sessionId, host: op.host, messageId: op.messageId, why: path.why,
    });
    if (!path.shut) return 'host-silent';
    return path.by === 'the-mac' ? 'closed' : 'host-judges';
  }
  // No way for the Mac to take it: the session's own host says whether it has this message already
  // (the Mac may have delivered it before it went), and nothing waits for the Mac. The Mac asks the
  // same host before it hands on a copy it still holds (sessions/taken-on-host.ts), so it runs once.
  const { macCannotTake } = await import('./leader/mac-heard.js');
  if (await macCannotTake(opts)) {
    if (!opts.mayBeOnMac) return 'go';
    const lookup = await deliveryMarkersOnHost(op.host, op.sessionId, [op.messageId], Math.max(500, end - Date.now()));
    if (!lookup) return 'host-silent';
    if (!lookup.found.has(op.messageId)) return 'go';
    log.session.info('send-queue: the host has this message already; not sent again', { opId: op.opId, sessionId: op.sessionId, host: op.host, messageId: op.messageId });
    return 'delivered';
  }
  if (op.heldBy === 'mac-starts') return 'mac';
  // A Mac that did not answer once this pass is not asked again for every row.
  // Nor is one with no link to this companion while the host says it has none to it either: no answer can come.
  const { macNow } = await import('./leader/mac-heard.js');
  const noRoad = opts.hostHasNoMac === true && await macNow() === 'unlinked';
  const verdict = opts.pass?.macUnreachable || noRoad ? 'unreachable' : await askMacToWithdraw(op, Math.min(WITHDRAW_TIMEOUT_MS, end - Date.now()));
  if (verdict === 'unreachable' && opts.pass) opts.pass.macUnreachable = true;
  if (verdict === 'delivered' || verdict === 'removed' || verdict === 'stopped') return verdict;
  if (verdict === 'hold') return 'mac';
  if (verdict === 'free') {
    await markSendOutcome(op.sessionId, op.messageId, 'withdrawn');
    return 'go';
  }
  // The Mac could not be asked.
  if (opts.mayBeOnMac) return 'mac-copy';
  const earlier = await unconfirmedSessionRelays(op.sessionId, op.messageId);
  if (earlier.length === 0) return 'go';
  if (end - Date.now() < 500) return 'hold';
  const lookup = await deliveryMarkersOnHost(op.host, op.sessionId, earlier, end - Date.now());
  if (!lookup) return 'host-unread';
  const seen = lookup.found;
  await confirmSessionRelays(op.sessionId, [...seen]);
  if (seen.size < earlier.length) {
    log.session.info('send-queue: an earlier relayed message of the session may still wait on the Mac; holding', {
      opId: op.opId, sessionId: op.sessionId, messageId: op.messageId, waiting: earlier.filter((id) => !seen.has(id)),
      searchedAll: lookup.complete,
    });
    return 'mac-copy';
  }
  return 'go';
}

/**
 * A direct delivery whose intent is on disk and that no delivery in this
 * process is running: did it reach the CLI? 'delivered' = its marker is on the
 * host; 'not-delivered' = it provably never did: its marker rode inside the
 * send (send-markers-v1, `intent.ordered`), the host searched its whole stream,
 * found none, and nothing can still be writing it; 'unknown' = the host shows
 * none but it may still have run (a marker written after the delivery, or a
 * search that did not reach back far enough), so it is never sent again;
 * 'unreachable' = the host could not be read, 'settling' = an ordered delivery may still be in flight:
 * both are asked again later.
 */
export async function resolveDirectIntent(
  op: { host: string; sessionId: string; messageId: string },
  intent: { ordered?: boolean; at?: string } = {},
): Promise<'delivered' | 'not-delivered' | 'unknown' | 'unreachable' | 'settling'> {
  const lookup = await deliveryMarkersOnHost(op.host, op.sessionId, [op.messageId]);
  if (!lookup) return 'unreachable';
  if (lookup.found.has(op.messageId)) return 'delivered';
  if (intent.ordered !== true || !lookup.complete || !lookup.ordered) return 'unknown';
  const age = Date.now() - Date.parse(intent.at ?? '');
  return Number.isFinite(age) && age >= ORDERED_INTENT_SETTLE_MS ? 'not-delivered' : 'settling';
}
