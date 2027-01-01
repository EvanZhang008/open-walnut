/**
 * How a session a host started while this server was away is now, by that host's own record: read as the session is
 * adopted (apply-session.ts), before its task says anything of it.
 *
 * An adopted session's row begins as `stopped`, which is no word of the host's. The look at its process after the
 * batch left a row with no process as it was, so a session that had ended its turn and gone by itself read "It
 * stopped, and nothing will wake it" until a pull half a minute later, and for good where that one's hand-back was
 * refused (2027-01-01). The record the host keeps says how the turn ended, whether its process runs or not.
 */
import { log } from '../../logging/index.js';
import type { SessionSnapshot } from '../../providers/daemon-fold.js';
import { sessionCommandTarget } from '../sessions/session-command-gate.js';

const STATE_TIMEOUT_MS = 5_000;

type Conn = { send(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> };

/** The host's record of the session, or null: it gave none (an older process manager, no answer in time), or that host judges the session itself and says so on its own. The look after the batch asks again. */
export async function hostStateOf(conn: Conn | undefined, sid: string): Promise<SessionSnapshot | null> {
  if (!conn || sessionCommandTarget(sid, 'getState').to === 'host') return null;
  try {
    const r = await conn.send('getState', { sid }, STATE_TIMEOUT_MS);
    return r.ok === true && r.snapshot && typeof r.snapshot === 'object' ? r.snapshot as SessionSnapshot : null;
  } catch (err) {
    log.session.info('offline handover: a host did not say how a session it started is now; it is asked again after the drain', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** The adopted session and its task as the host's record has them: a turn that is over is handed back as it is online. Never throws. */
export async function settleAdopted(sid: string, state: SessionSnapshot | null): Promise<void> {
  if (!state) return;
  try {
    const { applySnapshot } = await import('../session-snapshot-apply.js');
    await applySnapshot(sid, state, 'adopted');
  } catch (err) {
    log.session.warn('offline handover: what a host said of a session it started was not kept; it is asked again after the drain', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
  }
}
