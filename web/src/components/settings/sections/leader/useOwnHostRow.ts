import { useSyncExternalStore } from 'react';
import { lastLeaderHostsFacts, subscribeLeaderHostsFacts } from '@/api/leader-hosts';
import { ownRowKeyOf } from './own-host-fold';

const snapshot = () => ownRowKeyOf(lastLeaderHostsFacts());

/**
 * The key of this machine's own host row, to fold into This Mac (own-host-fold.ts), from the window's last answer of
 * GET /api/leader-hosts; null until one says so. Used above LeaderHostsProvider, so it reads the shared answer, not the context.
 */
export function useOwnHostRow(): string | null {
  return useSyncExternalStore(subscribeLeaderHostsFacts, snapshot, snapshot);
}
