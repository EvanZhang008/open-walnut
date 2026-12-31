/**
 * Did the session read a message another machine wrote into it while this server was away?
 *
 * This server reads such a line live only when it follows the session's stream from before the line on.
 * After its own restart it follows from now on, and the message would read `written` for ever though it
 * was answered. So the session's machine is asked, once this server hears of the message: its Walnut
 * server keeps the evidence (`line.fate`, line-fate-read-v1), which writes nothing and starts nothing.
 * A session its host judges is not asked: its host's own facts say how far each message got.
 */
import { log } from '../../logging/index.js';
import type { LineFate } from '../../providers/line-fate-core.js';
import { recordDelivery } from './delivery-ledger.js';
import { deliveryTrailOf } from './delivery-ledger-one.js';
import { cliHostOf } from './session-row-owner.js';

/** The machine's link may still be coming up, or the line wait behind a turn: asked again, then left as it is. */
const ASK_AFTER_MS = [0, 15_000, 60_000, 300_000];

export interface AwaySend { id: string; sessionId: string; lineUuid: string }

export async function readAwaySend(m: AwaySend, askAfter: readonly number[] = ASK_AFTER_MS): Promise<void> {
  try {
    for (const wait of askAfter) {
      if (wait) await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref?.(); });
      if (await isRead(m.id)) return;
      const fate = await fateOf(m);
      if (fate === 'host-says') return;
      // Taken by the CLI, answered or not. Anything else is no read (yet).
      if (fate?.fate !== 'ran' && fate?.fate !== 'unanswered') continue;
      // The stream may have said it while the machine was asked.
      if (await isRead(m.id)) return;
      // Only `pending` is a turn that runs now: named by its line, its end finds it. Any other ended unheard, or may have
      // (an answered line of a stopped, dead or rotated stream), and must not wait for a later turn's end.
      const runs = fate.fate === 'ran' && fate.answer === 'pending';
      const said = { sessionId: m.sessionId, ids: [m.id], via: 'its-machine' };
      await recordDelivery({ step: 'read', ...said, ...(runs ? { lineUuid: m.lineUuid } : {}) });
      // Answered, in the machine's own sense (line-answer-v1): its turn ended for this message.
      if (fate.fate === 'ran' && (fate.state === 'completed' || fate.answer === 'yes')) await recordDelivery({ step: 'turn_ok', ...said });
      return;
    }
  } catch (err) {
    log.session.warn('delivery ledger: could not learn whether a message sent while this server was away was read', { sessionId: m.sessionId, messageId: m.id, error: err instanceof Error ? err.message : String(err) });
  }
}

async function isRead(id: string): Promise<boolean> {
  return (await deliveryTrailOf(id))?.steps.some((s) => s.step === 'read') === true;
}

async function fateOf(m: AwaySend): Promise<LineFate | 'host-says' | null> {
  const [{ sessionCommandTarget }, { getSessionByClaudeId }, { getConnectedDaemonConnection, readDaemonLineFate }] = await Promise.all([
    import('./session-command-gate.js'), import('../session-tracker.js'), import('../../providers/daemon-connection.js'),
  ]);
  if (sessionCommandTarget(m.sessionId).to === 'host') return 'host-says';
  const record = await getSessionByClaudeId(m.sessionId);
  if (!record) return null;
  return readDaemonLineFate(getConnectedDaemonConnection(cliHostOf(record)), m.sessionId, m.lineUuid, [m.id]);
}
