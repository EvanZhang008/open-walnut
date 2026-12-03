/**
 * The leader switch's part of "Your Walnut runs on" (Phones & Cloud, cloud/WalnutServersStrip.tsx): after a switch,
 * the window at the old leader names the main Walnut by its machine (cloud-box, a link to its row in Remote Hosts),
 * and the old leader's own row says "copying" while the first standby copy goes back to it (the batches after it, every
 * few seconds, say nothing here). Read when the pane opens, again when config.yaml changes, and every 15 s while the
 * standby holds no copy yet (GET /api/leader-hosts), so "copying" starts and ends with that first copy.
 * Nothing with the experiment off, on an older server, or while it has not answered: the line stays as it was.
 */
import { useEffect, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useEvent } from '@/hooks/useWebSocket';
import { fetchLeaderHosts, lastLeaderHostsFacts, type LeaderHostsFacts } from '@/api/leader-hosts';
import type { HostServerEntry } from '../host-servers-status';
import type { StripLeader } from '../cloud/walnut-servers';
import { elsewhereName, firstCopyGoing } from './leader-hosts-model';

/** While the standby holds no copy yet, how often the line reads again (the Remote Hosts page's own pace). */
const NO_COPY_READ_MS = 15_000;

/** The strip's leader part from the leader facts; `labels`: each host row's name. */
export function stripLeader(f: LeaderHostsFacts | null, labels: Record<string, string>): StripLeader | null {
  if (!f?.on || f.away) return null;
  const s = f.standby;
  return {
    name: elsewhereName(f, labels),
    self: f.here?.host ?? null,
    standby: s?.host ? { host: s.host, copying: firstCopyGoing(s) } : null,
  };
}

export function useStripLeader(hosts: readonly HostServerEntry[] | null): StripLeader | null {
  // The window's last answer first (Remote Hosts read it moments ago), then this pane's own read.
  const [facts, setFacts] = useState<LeaderHostsFacts | null>(() => lastLeaderHostsFacts());
  const load = useLeanCallback(async () => {
    try {
      setFacts(await fetchLeaderHosts());
    } catch {
      // An older server (404) or a failed read: the line stays as it was.
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEvent('config:changed', () => { void load(); });
  // No copy there yet: the first one may start (or end) at any moment.
  const noCopyYet = !!facts?.on && !facts.away && !!facts.standby?.host && !facts.standby.held;
  useEffect(() => {
    if (!noCopyYet) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, NO_COPY_READ_MS);
    return () => clearInterval(t);
  }, [noCopyYet, load]);
  const labels = Object.fromEntries((hosts ?? []).map((h) => [h.hostKey, h.label]));
  return stripLeader(facts, labels);
}
