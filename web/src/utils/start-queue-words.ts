/**
 * The words of a start waiting for room on a host, as the server writes them: the server's own
 * (src/core/user-status.ts queuedWaitingOn), with the console's words for its server's machine.
 * The web reads the server's status first and these only for a status not derived yet.
 */
import { queuedWaitingOn } from '@open-walnut/user-status';
import { localHostWords } from '@/utils/host-display-label';

export function startQueueWords(q: { host?: string; reason?: string; mac_why?: string; wait_for_pod?: true; paced?: true; wait_for_companion?: true }): string {
  return queuedWaitingOn(q, localHostWords());
}
