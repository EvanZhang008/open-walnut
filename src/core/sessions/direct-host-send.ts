/**
 * Cloud REPLICA: deliver one phone message straight to the session's host
 * daemon over THAT host's own bridge, without the primary.
 *
 * The normal path is the `session.message` relay: host daemon → the primary's
 * durable queue. This one exists for the window where the host is on the
 * companion's bridge but no primary is behind it (the Mac is offline, or the
 * Mac cannot reach the host: the host daemon then answers "no primary server
 * connected" at once, having forwarded nothing). Two callers, one behavior:
 * the send route (core of the old cloudSendDirect) and the send-queue sweep,
 * which delivers a banked send this way when the host comes back before the
 * primary does.
 *
 * Marker and delivery are one step when the host's daemon can do it
 * (send-markers-v1, which its `status` reply says): the marker goes with the
 * send and is written after the body enters the pipe and before the line's
 * newline, so a marker in the stream proves the CLI got the line and no marker
 * proves it never did. That closes the residual window (gate r3, N1) for the
 * live path: a companion that dies mid-delivery can learn the truth from the
 * host and send again what never arrived. An older daemon, and the resume path
 * (the message is the respawned CLI's first stdin line), keep the loss-safe
 * order: deliver FIRST, append the marker only after the daemon confirmed
 * delivery (the old marker-first order produced ghost user bubbles), so no
 * marker there proves nothing and such a message is never sent twice.
 *
 * Never call this for a message the primary may already hold: the primary's
 * queue would deliver it again (send-direct-gate.ts decides).
 *
 * Crash safety (gate r2, B3): the intent is written durably BEFORE the first
 * request that can start a turn, and cleared only when the host answered that
 * no turn started. A companion that dies in between leaves the intent on disk;
 * the next pass asks the host instead of sending it again (send-direct-gate.ts
 * resolveDirectIntent). While a delivery runs here, the sweep leaves its row
 * alone (directSendRunning).
 */

import { log } from '../../logging/index.js';
import { lineUuidFor } from '../../providers/batch-uuid.js';
import { withCardNote, type CardSent } from '../org/card-note.js';
import { sentWordsOut } from './upstream-blocks.js';
import { cutRiding, cutToldHere, withVoiceCut } from './voice-cut.js';

export type DirectSendOutcome =
  | { ok: true; path: 'live' | 'resumed'; pid?: number }
  /** The host answered: this message will not run (a stop fence, or a session it cannot resume). */
  | { ok: false; kind: 'refused'; status: 409; code: 'session_stopped' | 'session_dead'; message: string }
  /**
   * The host could not be asked. `offline`: no bridge socket, nothing was sent.
   * `ambiguous`: a delivery request went out and its answer was lost, so the
   * message MAY have reached the CLI (never send it again without proof).
   * `notSent`: the host answered, and its answer proves the line never went in
   * (an error to `status`, a session another Walnut runs, a write it refused before
   * any byte): the message may be held and tried again later. `sessionOnly`: what kept it
   * out is this session's (another Walnut's, a prompt waiting, a write refused), so the
   * host's other sessions are not held behind it (send-queue-sweep.ts). `notOwner`: the host
   * takes this session only through another Walnut's relay, never by this path. `macStarts`: only the
   * session's server can start it or put it right (providers/engine-direct.ts REFUSAL_WAITS): the message is the
   * Mac's to deliver once it answers (send-queue-sweep.ts). `inTurn`: it goes in when the running turn ends.
   */
  | { ok: false; kind: 'transport'; offline: boolean; ambiguous: boolean; message: string; hostJudged?: true; notSent?: true; sessionOnly?: true; notOwner?: true; macStarts?: true; inTurn?: true };

/** The host's answer that it wrote nothing: the message is kept, and what it waits for is the host's word. */
function notWrittenThere(r: Record<string, unknown>, message: string): DirectSendOutcome {
  return {
    ok: false, kind: 'transport', offline: false, ambiguous: false, notSent: true, sessionOnly: true, message,
    ...(r.waits === 'primary' ? { macStarts: true as const } : {}), ...(r.reason === 'turn_active' ? { inTurn: true as const } : {}),
  };
}

export interface DirectSendInput {
  host: string;
  sessionId: string;
  text: string;
  /** The card the send names, told to the session with the words (org/card-note.ts); undefined: the text says itself what it answers. */
  card: CardSent | undefined;
  messageId: string;
  stopFence: string | null;
  /** Resume hints for a host whose daemon lost the session's record. */
  cwd?: string;
  model?: string;
  /** Poll for a just-launched spawn (the route's case; the sweep has none). */
  waitForLaunch?: boolean;
  /** When the phone's send reached the companion (ms): a stop asked for after it does not hold it back. */
  acceptedAt?: number;
  /**
   * Send nothing while the session waits on a permission prompt (the daemon's `pendingCtrl`): a
   * letter's answer is not the person typing into the session, and the Mac holds it behind the
   * prompt the same way (human-inbox/letter-ops.ts deliverLetterToOrigin).
   */
  holdOnPrompt?: boolean;
  /**
   * Asked right before the first request that can start a turn: false sends nothing (the caller
   * gave up on this delivery and kept the message another way: human-inbox-takeover.ts).
   */
  mayStart?: () => boolean;
}

const SPAWN_POLL_MS = 1_000;
const SPAWN_WAIT_MAX_MS = 20_000;
const MARKER_TRIES = 3;
const MARKER_RETRY_MS = 1_000;

/** Direct deliveries running in this process, by messageId. */
const running = new Set<string>();

export function directSendRunning(messageId: string): boolean {
  return running.has(messageId);
}

/** Tests only: a restarted process remembers no running delivery (what is on disk stays). */
export function forgetRunningDirectSends(): void {
  running.clear();
}

/**
 * A stop the companion knows of overtook this message (cloud-stop-fence.ts).
 * Checked right before each request that can start the turn: this path never
 * passes the primary, whose queue would otherwise refuse it, and the host may
 * not know of the stop either (the primary could not deliver it).
 */
async function overtakenByStop(input: DirectSendInput): Promise<DirectSendOutcome | null> {
  const { stopSupersedes } = await import('./cloud-stop-fence.js');
  const why = await stopSupersedes(input.sessionId, input.stopFence, input.acceptedAt ?? Date.now());
  if (!why) return null;
  log.web.info('direct send refused: a later stop overtook the message', { sessionId: input.sessionId, messageId: input.messageId });
  return { ok: false, kind: 'refused', status: 409, code: 'session_stopped', message: why };
}

/**
 * The settled stop a host names when it refuses a message under another fence, where the message reached this
 * companion after that stop took effect there: a stop the host's own server made (replica/away-stops.ts) is
 * told to the primary alone, so a message written after it goes out under it. Else null: the message is older,
 * or the host names none (one still being applied, or an older process manager).
 */
function stoppedBefore(reply: Record<string, unknown>, acceptedAt: number): string | null {
  if (reply.reason !== 'session_stopped' || typeof reply.stoppedAt !== 'string' || !reply.stoppedAt) return null;
  if (typeof reply.stoppedAtMs !== 'number' || typeof reply.hostNowMs !== 'number') return null;
  // On this machine's clock; the answer's trip only makes the stop look later, so the rule only gets stricter.
  return reply.stoppedAtMs + (Date.now() - reply.hostNowMs) < acceptedAt ? reply.stoppedAt : null;
}

export async function deliverDirectToHost(input: DirectSendInput): Promise<DirectSendOutcome> {
  // A session its host judges is never written into its CLI behind that host
  // (session-channel/host-judged-direct.ts): nothing is sent, the caller keeps the message.
  const { directToDaemonAllowed } = await import('../session-channel/host-judged-direct.js');
  if (!(await directToDaemonAllowed(input.sessionId, 'direct-host-send'))) {
    return { ok: false, kind: 'transport', offline: true, ambiguous: false, hostJudged: true, message: 'the session\'s host judges it: it is sent through that host, never direct' };
  }
  if (running.has(input.messageId)) {
    return { ok: false, kind: 'transport', offline: false, ambiguous: false, message: 'a delivery of it is already running' };
  }
  // Never into a session a switch or a move is taking the place of: kept for the Mac, which carries it on (switch-stop.ts).
  const { sessionReplaced } = await import('./cloud-stop-fence.js');
  if (await sessionReplaced(input.sessionId)) {
    return { ok: false, kind: 'transport', offline: true, ambiguous: false, sessionOnly: true, message: 'its task is moving to another session: the Mac delivers it there' };
  }
  // A session of another engine only the Mac reaches: kept for it. Its host would say "session not found", and the words would be gone.
  if (await (await import('../leader/companion-own-server.js')).onlyPrimaryReaches(input.sessionId, input.host)) {
    return { ok: false, kind: 'transport', offline: false, ambiguous: false, notSent: true, sessionOnly: true, message: 'only the Mac reaches a session of its engine' };
  }
  running.add(input.messageId);
  try {
    // No leader words this message: where the reading of the last answer was cut goes with it from here.
    const said = withCardNote(sentWordsOut(input.text), input.card);
    const cut = cutRiding(input.sessionId, input.messageId);
    const outcome = await deliverOnce(input, withVoiceCut(said, cut));
    if (outcome.ok) cutToldHere(input.sessionId, cut, said);
    return outcome;
  } finally {
    running.delete(input.messageId);
  }
}

async function deliverOnce(input: DirectSendInput, text: string): Promise<DirectSendOutcome> {
  // His own words end the wait his interrupt left (providers/session-act-core.ts spoke); an agent's do not.
  const person = input.card?.person === true ? { person: true } : {};
  const { host, sessionId, messageId, stopFence } = input;
  const { bridgeRequest, BridgeOfflineError } = await import('../../web/ws/bridge-registry.js');
  const { markDirectIntent, clearDirectIntent } = await import('../send-outcomes.js');
  // Said with each request: the host answers for a session of another engine only a companion whose switch is on.
  const { engineDirectOn, engineModesOn } = await import('../leader/companion-own-server.js');
  const engine = await engineDirectOn(host) ? { engineDirect: true } : {};
  const stopped = await overtakenByStop(input);
  if (stopped) return stopped;
  const acceptedAt = input.acceptedAt ?? Date.now();
  /** Asked under the stop it was sent after; once more under the host's own, where that came first. */
  const underStop = async (ask: (fence: string | null) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> => {
    const reply = await ask(stopFence);
    const own = stoppedBefore(reply, acceptedAt);
    if (!own || own === stopFence) return reply;
    log.web.info('direct send: written after a stop its host made, sent under that stop', { sessionId, host, messageId, stopRequestId: own });
    return ask(own);
  };
  // `delivering` = a request that can start the turn is out (send / bridgeResume).
  let delivering = false;
  /** The intent goes to disk first; a delivery that provably never started takes it back. */
  const startDelivering = async (ordered = false): Promise<void> => {
    if (input.mayStart && !input.mayStart()) throw new Error('the caller kept this message another way; not sent');
    await markDirectIntent(sessionId, messageId, { ordered });
    delivering = true;
  };
  const notStarted = async <T extends DirectSendOutcome>(outcome: T): Promise<T> => {
    await clearDirectIntent(sessionId, messageId);
    return outcome;
  };
  try {
    // Liveness precheck: a gone CLI (dead record, or a record the daemon lost)
    // gets a bridgeResume instead of a 409.
    let status = await bridgeRequest(host, 'status', { sid: sessionId, ...engine });
    // Just-launched race (caught by the live suite, 2026-08-07): the spawn on the
    // primary is ASYNC, so a send fired right after the 201 finds no session yet
    // and the daemon rightly refuses a resume (no jsonl). While the launch seed is
    // fresh, poll for the spawn instead of declaring death.
    if (status.exists !== true && input.waitForLaunch) {
      const { getLaunchSeed } = await import('./launch-seed.js');
      if (getLaunchSeed(sessionId)) {
        const deadline = Date.now() + SPAWN_WAIT_MAX_MS;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, SPAWN_POLL_MS));
          status = await bridgeRequest(host, 'status', { sid: sessionId, ...engine });
          if (status.exists === true) break;
        }
        log.web.info('mobile send waited for just-launched spawn', { sessionId, host, spawned: status.exists === true });
      }
    }
    // An error answer (a daemon shutting down) says nothing about the CLI: nothing is sent, and
    // the phone keeps the message and tries again, never told the session died (daemon-status-reply.ts).
    if (status.ok === false) {
      log.web.info('mobile send: the host answered status with an error; not sent', { sessionId, host, error: typeof status.error === 'string' ? status.error : undefined });
      return {
        ok: false, kind: 'transport', offline: false, ambiguous: false, notSent: true,
        ...(status.errorKind === 'not_owner' ? { sessionOnly: true as const, notOwner: true as const } : {}),
        message: `The host is busy (${String(status.error ?? 'no answer')}); try again`,
      };
    }
    // The launch wait above can take seconds: look again.
    const stoppedSince = input.waitForLaunch ? await overtakenByStop(input) : null;
    if (stoppedSince) return stoppedSince;
    if (input.holdOnPrompt && status.exists === true && status.alive === true && status.pendingCtrl) {
      log.web.info('direct send held: the session waits on a permission prompt', { sessionId, host, messageId });
      return { ok: false, kind: 'transport', offline: false, ambiguous: false, notSent: true, sessionOnly: true, message: 'The session waits on a permission prompt' };
    }
    // The line's uuid is the one the Mac gives a line of this message (providers/batch-uuid.ts), so the host and the CLI
    // both know a second copy, and the delivery ledger knows whose line the CLI read (delivery-ledger-one.ts).
    const lineUuid = lineUuidFor([{ id: messageId }]);
    if (status.exists === true && status.alive === true) {
      // send-markers-v1: the marker is written inside the delivery (see the header).
      const ordered = status.sendMarkers === true;
      await startDelivering(ordered);
      const sent = await underStop((fence) => bridgeRequest(host, 'send', {
        sid: sessionId, message: text, stopFence: fence,
        // `dedupe`: the running CLI may have it from the Mac already; nothing is written then.
        uuid: lineUuid,
        ...person, ...engine,
        ...(ordered ? { markers: [{ message: text, messageId }], dedupe: true } : {}),
      }));
      if (sent.ok !== true) {
        const reason = String(sent.reason ?? sent.error ?? 'unknown');
        if (reason === 'session_stopped') {
          return notStarted({ ok: false, kind: 'refused', status: 409, code: 'session_stopped', message: 'Message predates the latest stop; send a new message to continue' });
        }
        // The write failed after part or all of the line went into the CLI's pipe
        // (`written`, daemon-core.ts SendResult): the CLI may hold it, so this is no
        // proof that nothing was sent. The intent stays and a client retry is told
        // the fate is unknown, never that it may send again. An older daemon sends
        // no `written` and keeps the answers below.
        const written = sent.written;
        if (written === 'prefix' || written === 'body' || written === 'line') {
          log.web.warn('direct send failed after part of the line went in: its fate is unknown', {
            sessionId, host, messageId, reason, written,
          });
          return { ok: false, kind: 'transport', offline: false, ambiguous: true, message: `Send failed part way (${written} written): ${reason}` };
        }
        // Its host says nothing of it went in, whatever the reason: kept, and tried again (a session of another engine, engine-direct.ts).
        if (sent.notWritten !== true && (reason === 'ENXIO' || reason === 'session_dead' || reason === 'not_found')) {
          return notStarted({ ok: false, kind: 'refused', status: 409, code: 'session_dead', message: 'Session process died mid-send' });
        }
        // The daemon answered, and did not write the line.
        return notStarted(notWrittenThere(sent, `Send failed: ${reason}`));
      }
      if (!ordered) await bridgeRequest(host, 'appendUserMarker', { sid: sessionId, message: text, messageId, ...engine }).catch(() => {});
      log.web.info('mobile session send via bridge (direct)', { sessionId, host, messageId, path: 'live' });
      return { ok: true, path: 'live' };
    }
    // Dead or lost: resume. The daemon rebuilds argv from its stored record when it
    // survived, else from the cwd/model hints; the message is the initial stdin
    // line, same as the Mac's --resume spawn path in session-runner.
    // A session of another engine starts there in the mode the Mac's list says, or waits for the Mac.
    const mode = engine.engineDirect ? (await engineModesOn(host))[sessionId] : undefined;
    await startDelivering();
    const resumed = await underStop((fence) => bridgeRequest(host, 'bridgeResume', {
      sid: sessionId, message: text, uuid: lineUuid, messageId, cwd: input.cwd, model: input.model, stopFence: fence, ...person, ...engine,
      ...(mode !== undefined ? { engineModes: { [sessionId]: mode } } : {}),
    }, 30_000));
    if (resumed.reason === 'session_stopped') {
      return notStarted({ ok: false, kind: 'refused', status: 409, code: 'session_stopped', message: 'Message predates the latest stop; send a new message to continue' });
    }
    if (!resumed.pid && resumed.errorKind === 'not_owner') {
      // Another Walnut's session: this host takes it only through that Walnut, so it is no death.
      return notStarted({ ok: false, kind: 'transport', offline: false, ambiguous: false, notSent: true, sessionOnly: true, notOwner: true, message: String(resumed.error ?? 'a session of another Walnut') });
    }
    // The session has it from before; it was stopped since, and nothing was started for it.
    if (!resumed.pid && resumed.ok === true && resumed.duplicate === true) return { ok: true, path: 'resumed' };
    // A session of another engine: how much of it went in (engine-direct.ts). It may be there, or nothing is
    // and it is kept: its budget is paused, its worker is being taken over, a turn runs, only the Mac can start it.
    if (!resumed.pid && typeof resumed.written === 'string') {
      log.web.warn('direct send failed after the resumed session may have taken it: its fate is unknown', { sessionId, host, messageId, reason: resumed.reason });
      return { ok: false, kind: 'transport', offline: false, ambiguous: true, message: String(resumed.error ?? resumed.reason) };
    }
    if (!resumed.pid && resumed.notWritten === true) {
      log.web.info('direct send held: the stopped session does not take it now', { sessionId, host, messageId, reason: resumed.reason, waits: resumed.waits });
      return notStarted(notWrittenThere(resumed, String(resumed.error ?? resumed.reason)));
    }
    if (!resumed.pid) {
      return notStarted({ ok: false, kind: 'refused', status: 409, code: 'session_dead', message: String(resumed.error ?? 'resume failed') });
    }
    // The Mac reads this marker when it is back and still holds a copy (providers/taken-on-host.ts): a lost one is tried again.
    for (let tries = 1; tries <= MARKER_TRIES; tries++) {
      if (await bridgeRequest(host, 'appendUserMarker', { sid: sessionId, message: text, messageId, ...engine }).then((r) => r.ok !== false, () => false)) break;
      if (tries < MARKER_TRIES) await new Promise((r) => setTimeout(r, MARKER_RETRY_MS));
      else log.web.warn('a resumed session has the message, its marker could not be written', { sessionId, host, messageId });
    }
    log.web.info('mobile session send via bridge (direct)', { sessionId, host, messageId, path: 'resumed', pid: resumed.pid });
    return { ok: true, path: 'resumed', pid: typeof resumed.pid === 'number' ? resumed.pid : undefined };
  } catch (err) {
    const offline = err instanceof BridgeOfflineError;
    // BridgeOfflineError is raised only when there is no socket to write to, so
    // even mid-sequence it sent nothing: the request that failed never left.
    // A failure before any request that can start a turn (the `status` ask timed out) sent
    // nothing either: it may be held and tried again (`notSent`).
    const outcome: DirectSendOutcome = {
      ok: false, kind: 'transport', offline,
      ambiguous: delivering && !offline,
      ...(!delivering && !offline ? { notSent: true as const } : {}),
      message: err instanceof Error ? err.message : String(err),
    };
    // An intent that could not be written: nothing went out.
    return outcome.ambiguous || !delivering ? outcome : notStarted(outcome);
  }
}
