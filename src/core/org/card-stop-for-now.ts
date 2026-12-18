/**
 * The Stop check's words for a thread Walnut opened for his message that the reply did not place yet
 * (reply-card-stop.ts CARD_STOP_LINES.forNow). Moved out of reply-card-stop.ts to keep it under 500 lines.
 */
import { cardTagLine } from '../../lib/card-tag.js';
import { APART_ASKS, APART_EG, JOIN_ASKS, JOIN_EG, UNDER_ASKS, UNDER_EG } from './thread-asks.js';
import { followUpJoinsNow } from './thread-layers-switch.js';
import { joinWords } from './thread-agent-files-switch.js';
import { candidateWords } from './thread-under.js';
import type { ForNowHold } from './thread-for-now.js';

/**
 * A thread Walnut opened for his message that the reply neither joined nor kept apart saying why
 * (thread-for-now.ts, threads_one_matter). With threads_layers on (`h.under`) it names three
 * outcomes: an ask that serves an open thread's work joins it (merge), a separate question of it hangs
 * under it (under), another matter stays apart; a thread waiting on his decision takes only the branch.
 */
export function forNowStopLine(h: ForNowHold): string {
  const head = `thread ${h.thread.id} ${JSON.stringify(h.thread.title)} is the thread Walnut opened for his message, and your reply did not place it yet.`;
  const merge = joinWords(cardTagLine(h.thread.id), h.thread.id);
  const apart = cardTagLine(h.thread.id).replace(/\/>$/, ' title="..." apart="<why>"/>');
  if (!h.under) return `${head} If he is still on the work of an open thread (${h.candidates.map((c) => `${c.id} ${JSON.stringify(c.title)}`).join('; ')}), join it: ${merge}. If it is another subject, its own line says which: ${apart}.`;
  // threads_layers: the three ways in the always-loaded rule's own words and examples (thread-asks.ts).
  return `${head} Open: ${h.candidates.map(candidateWords).join('; ')}. Serves its work (${JOIN_ASKS}): ${merge}. `
    // threads_followup_joins: a bare under= on his message's thread joins it; a separate piece of work says why (thread-followup-joins.ts).
    + `A separate question of it (${UNDER_ASKS}): ${cardTagLine(h.thread.id).replace(/\/>$/, followUpJoinsNow() ? ' under="th-..." apart="<why>"/>' : ' under="th-..."/>')}. `
    + `Another matter (${APART_ASKS}): ${apart}. E.g. pruning practice: ${JOIN_EG} joins it, ${UNDER_EG} goes under it, ${APART_EG} is its own.`;
}
