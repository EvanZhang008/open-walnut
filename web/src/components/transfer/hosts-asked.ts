/**
 * The machines of the Transfer window that are being asked now: dialed and not there yet, or asked which engines they
 * have. Until one answers, its row says so and a transfer to it waits: one picked before that was refused only later.
 * For a few seconds at most, as long as the window reads its options again (TransferDialogHost ASK_AGAIN_MAX): after
 * them it can be picked as it is, and the transfer itself waits for the link and asks.
 */
import { useEffect, useMemo, useState } from 'react';
import { LOCAL_HOST, type TransferOptions } from '@/api/transfer';
import type { HostStatus } from '@/api/hosts';
import { useAllHostStatus } from '@/hooks/useHostStatus';

export const HOSTS_ASKED_MS = 6_000;

/** On its way to an answer: not there, and nothing that says it cannot be reached. */
export function beingDialed(s: Pick<HostStatus, 'connected' | 'phase' | 'lastError'>): boolean {
  return !s.connected && !s.lastError && s.phase !== 'idle' && s.phase !== 'failed' && s.phase !== 'off';
}

export function useHostsAsked(options: TransferOptions | null): ReadonlySet<string> {
  const statuses = useAllHostStatus();
  const taskId = options?.taskId ?? null;
  // The moment this window first showed its machines is where the wait begins.
  const [overFor, setOverFor] = useState<string | null>(null);
  useEffect(() => {
    if (!taskId) return;
    const t = setTimeout(() => setOverFor(taskId), HOSTS_ASKED_MS);
    return () => clearTimeout(t);
  }, [taskId]);
  return useMemo(() => {
    if (!options || overFor === taskId) return new Set<string>();
    return new Set(options.hosts.filter((h) => h.alias !== LOCAL_HOST && h.connected !== false
      && (h.asking || statuses.some((s) => s.host === h.alias && beingDialed(s)))).map((h) => h.alias));
  }, [options, overFor, statuses, taskId]);
}
