/**
 * A resend of a line that may already be in a CLI: a Retry whose first send's
 * acknowledgement was lost (the server took the message and the CLI answered it,
 * the client only never heard), or a phone repeating its qm- id after a lost 202.
 *
 * The queue row of the first send is gone by then, so the resend used to be
 * enqueued again under the same line uuid and left to the daemon to skip. On a
 * dead session that meant a --resume spawn for a line the daemon then did not
 * write: a CLI process came up with no turn to run (2026-11-10 acceptance: the
 * session read "working" with nothing running). The daemon already knows what
 * became of the line (`line.fate`, line-fate-read-v1: existing evidence only, it
 * never dials, starts a CLI or writes a line), so the route asks it first and
 * enqueues nothing when the line ran.
 *
 * `ran` is the only fate that answers yes: the CLI finished the line, answered
 * it, or the process running now took it and is answering it. A line a gone
 * process took and never answered is `unanswered` (sent again, as before), and
 * any other answer, or none (an older daemon, no link, a cloud replica), keeps
 * the old path, so this can only ever save a duplicate, never lose a message.
 * A session its host runs and judges is asked of that host (a `lifecycle` call:
 * host-lifecycle.ts lineAlreadyRan), which asks its own daemon the same way.
 */
import { log } from '../../logging/index.js';
import { needCapability } from '../../providers/daemon-capability-need.js';

interface LineAsk {
  sessionId: string;
  host?: string | null;
  /** The uuid the line went out under (the send's userUuid, or the row's settled line uuid). */
  lineUuid?: string;
  /** Queue ids the line carried, when known (a phone's qm- id). */
  messageIds?: string[];
}

export async function resendAlreadyRan(input: LineAsk): Promise<boolean> {
  return (await askHost(input, false)) === 'taken';
}

/**
 * Whether the session's host has this line, run or still waiting there (its CLI holds it, or its queue does).
 * `unasked`: the host could not be asked, as in the first moments after this server started, before its link is up.
 */
export async function lineTakenByHost(input: LineAsk): Promise<'taken' | 'no' | 'unasked'> {
  return askHost(input, true);
}

async function askHost(input: LineAsk, orWaiting: boolean): Promise<'taken' | 'no' | 'unasked'> {
  if (!input.lineUuid) return 'no';
  const ids = input.messageIds ?? [];
  try {
    // A session its host runs and judges: its host asks its own daemon (host-lifecycle.ts), never this server.
    const { sessionCommandTarget } = await import('./session-command-gate.js');
    if (sessionCommandTarget(input.sessionId).to === 'host') {
      const { onJudgingHost } = await import('./host-judged-controls.js');
      // A host from before `orWaiting` does not read it: a line that waits there is "no", as it was.
      const taken = await onJudgingHost(input.sessionId, 'lineAlreadyRan', orWaiting ? [input.lineUuid, ids, true] : [input.lineUuid, ids]) === true;
      if (taken) log.session.info('resend of a line its host has already: nothing enqueued', { sessionId: input.sessionId, uuid: input.lineUuid });
      return taken ? 'taken' : 'no';
    }
    const { getConnectedDaemonConnection, readDaemonLineFate } = await import('../../providers/daemon-connection.js');
    const conn = getConnectedDaemonConnection(input.host ?? '__local__');
    const fate = await readDaemonLineFate(conn, input.sessionId, input.lineUuid, ids);
    if (!fate) return conn?.connected && !needCapability(conn, 'line-fate-read-v1') ? 'no' : 'unasked';
    if (fate.fate !== 'ran' && !(orWaiting && fate.fate === 'waiting')) return 'no';
    log.session.info('resend of a line its host has already: nothing enqueued, no process started', {
      sessionId: input.sessionId, uuid: input.lineUuid, fate: fate.fate, state: fate.state, answer: fate.answer,
    });
    return 'taken';
  } catch (err) {
    // A host on a Walnut from before the check is not asked (host-judged-controls.ts): send as before.
    if ((err as { code?: unknown } | null)?.code === 'host_needs_update') return 'no';
    log.session.warn('resend fate check failed', {
      sessionId: input.sessionId, uuid: input.lineUuid, error: err instanceof Error ? err.message : String(err),
    });
    return 'unasked';
  }
}
