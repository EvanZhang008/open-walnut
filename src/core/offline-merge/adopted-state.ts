/**
 * How a session a host started while this server was away is now, by that host's own record: read once everything the
 * drain took is applied, before the connection looks at the session (offline-handover.ts).
 *
 * An adopted session's row begins as `stopped`, which is no word of the host's. The look at its process after the
 * batch left a row with no process as it was, so a session that had ended its turn and gone by itself read "It
 * stopped, and nothing will wake it" until a pull half a minute later, and for good where that one's hand-back was
 * refused (2027-01-01). The record the host keeps says how the turn ended, whether its process runs or not.
 *
 * Not as the session is adopted: what it did to its own task follows in the same batch, written at the time it did it.
 * A hand-back dated now wins over that, and a task its session had set to wait read "needs you" for good.
 *
 * What it did may also be in the companion's journal, which is read apart from the host's and may come after it: the
 * hand-back is dated for that, as every one is (hand-back-date.ts).
 */
import { log } from '../../logging/index.js';
import type { SessionSnapshot } from '../../providers/daemon-fold.js';
import { sessionCommandTarget } from '../sessions/session-command-gate.js';

const STATE_TIMEOUT_MS = 5_000;
/** Sessions of one host asked about side by side. */
export const SETTLE_AT_ONCE = 8;

type Conn = { send(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> };

/**
 * The host's record of the session, or null: it has none to give (an older process manager), or that host judges the
 * session itself and says so on its own. Throws when it did not answer in time.
 */
async function hostStateOf(conn: Conn, sid: string): Promise<SessionSnapshot | null> {
  if (sessionCommandTarget(sid, 'getState').to === 'host') return null;
  const r = await conn.send('getState', { sid }, STATE_TIMEOUT_MS);
  return r.ok === true && r.snapshot && typeof r.snapshot === 'object' ? r.snapshot as SessionSnapshot : null;
}

/** The adopted session and its task as the host's record has them: a turn that is over is handed back as it is online. Never throws. */
async function settleAdopted(sid: string, state: SessionSnapshot): Promise<void> {
  try {
    const { applySnapshot } = await import('../session-snapshot-apply.js');
    await applySnapshot(sid, state, 'adopted');
  } catch (err) {
    log.session.warn('offline handover: what a host said of a session it started was not kept; it is asked again after the drain', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The sessions a drain adopted, each with its task as its host's record has them. A host that did not answer about one
 * is not asked about the rest: the look after this asks again. Never throws.
 */
export async function settleAdoptedSessions(conn: Conn, sids: readonly string[]): Promise<void> {
  const left = [...sids];
  let silent = false;
  const oneAfterAnother = async (): Promise<void> => {
    while (!silent) {
      const sid = left.shift();
      if (sid === undefined) return;
      try {
        const state = await hostStateOf(conn, sid);
        if (state) await settleAdopted(sid, state);
      } catch (err) {
        silent = true;
        log.session.info('offline handover: a host did not say how a session it started is now; it is looked at again after the drain', { sessionId: sid, notAsked: left.length, error: err instanceof Error ? err.message : String(err) });
      }
    }
  };
  await Promise.all(Array.from({ length: SETTLE_AT_ONCE }, oneAfterAnother));
}
