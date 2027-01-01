/**
 * The Mac's side of the companion's journal (docs/plan/walnut-companion-unified-replica.md,
 * stage 3): the same handover a host gets (offline-handover.ts runOfflineHandover),
 * over HTTPS to the companion's `POST /bridge/journal` (cloud-ingest.ts
 * postToCloudJournal), host key `companion`, journal v2.
 *
 * The companion asks for it (`server.journal.due`, session-controls.ts) when its
 * bridge to this Mac connects, and again (on its 60 s sweep, on this Mac's frames) while
 * records wait or this Mac has not read since; a call while a drain runs joins it.
 */

import { log } from '../logging/index.js';
import type { HandoverConnection, HandoverResult } from './offline-handover.js';

export const COMPANION_HANDOVER_HOST = 'companion';

export function companionHandoverConnection(): HandoverConnection {
  return {
    hostKey: COMPANION_HANDOVER_HOST,
    journalV2: true,
    send: async (cmd, params, timeoutMs) => {
      const post = async (more: Record<string, unknown> = {}) => (await import('./cloud-ingest.js')).postToCloudJournal(cmd, { ...params, ...more }, { ...(timeoutMs ? { timeoutMs } : {}) });
      if (cmd !== 'offline.drain') return post();
      // With each read: what became of the starts it still owes until it hears that (offline-merge/asked-starts.ts).
      const { forgetSettled, settledStarts } = await import('./offline-merge/asked-starts-store.js');
      const starts = await settledStarts();
      const reply = await post(starts.length ? { starts } : {});
      if (starts.length && reply.startsHeard === true) await forgetSettled(starts);
      return reply;
    },
  };
}

/** Drain the companion's journal now (joined when one runs). Never rejects. */
export async function drainCompanionJournalNow(): Promise<HandoverResult | null> {
  try {
    const { runOfflineHandover } = await import('./offline-handover.js');
    const result = await runOfflineHandover(companionHandoverConnection());
    // The companion answered its journal's door: the asks it keeps can be heard of again (approvals/led-relay.ts ledOwnerReach).
    if (!result.held) (await import('./approvals/led-relay.js')).noteLedOwnerAnswered();
    return result;
  } catch (err) {
    // The records stay on the companion; it asks again until this Mac has read them (companion-journal.ts readOwed).
    log.session.warn('companion journal: the drain did not finish', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
