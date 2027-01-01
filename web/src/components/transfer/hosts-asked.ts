/**
 * The machines of the Transfer window that are being asked now: dialed and not there yet, or asked which engines they
 * have. Until one answers, its row says so and a transfer to it waits: one picked before that was refused only later.
 * One that is there and says nothing of its engines waits a few seconds at most, as long as the window reads its options
 * again (TransferDialogHost ASK_AGAIN_MAX): after them it can be picked as it is, and the transfer asks. One still being
 * dialed waits for the dial's own end: picked before that, a machine that is down held the move for 20 s with no word.
 */
import { useEffect, useMemo, useState } from 'react';
import { LOCAL_HOST, type TransferOptions } from '@/api/transfer';
import type { HostStatus } from '@/api/hosts';
import { useAllHostStatus } from '@/hooks/useHostStatus';

export const HOSTS_ASKED_MS = 6_000;
/** Longer than a dial takes to fail (35 s on a busy machine); a dial that never ends holds nobody back for good. */
export const HOSTS_DIALED_MS = 60_000;

/** On its way to an answer: not there, and nothing that says it cannot be reached. */
export function beingDialed(s: Pick<HostStatus, 'connected' | 'phase' | 'lastError'>): boolean {
  return !s.connected && !s.lastError && s.phase !== 'idle' && s.phase !== 'failed' && s.phase !== 'off';
}

/** The dial ended without it, which the window's options say about a second later (server: hostAwayNow): until then it waits too. */
export function foundAway(s: Pick<HostStatus, 'connected' | 'phase' | 'lastError' | 'lastWoke' | 'firstConnect'>): boolean {
  return !s.connected && (s.phase === 'failed' || (!!s.lastError && !s.lastWoke && !s.firstConnect));
}

export function useHostsAsked(options: TransferOptions | null): ReadonlySet<string> {
  const statuses = useAllHostStatus();
  const taskId = options?.taskId ?? null;
  // The moment this window first showed its machines is where the wait begins.
  const [overFor, setOverFor] = useState<string | null>(null);
  const [dialsOverFor, setDialsOverFor] = useState<string | null>(null);
  useEffect(() => {
    if (!taskId) return;
    const asked = setTimeout(() => setOverFor(taskId), HOSTS_ASKED_MS);
    const dialed = setTimeout(() => setDialsOverFor(taskId), HOSTS_DIALED_MS);
    return () => { clearTimeout(asked); clearTimeout(dialed); };
  }, [taskId]);
  return useMemo(() => {
    if (!options) return new Set<string>();
    return new Set(options.hosts.filter((h) => h.alias !== LOCAL_HOST && h.connected !== false
      && ((h.asking && overFor !== taskId) || (dialsOverFor !== taskId && statuses.some((s) => s.host === h.alias && (beingDialed(s) || foundAway(s)))))).map((h) => h.alias));
  }, [options, overFor, dialsOverFor, statuses, taskId]);
}
