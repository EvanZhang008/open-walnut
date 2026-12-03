/**
 * Turn the automatic takeover off from More settings > Main Walnut (POST /api/leader-hosts/setup/takeover-off, server
 * core/leader/switch/standby-stop.ts turnTakeoverOff): off in config.yaml, then a read back of the standby's watch.
 * Whether the standby took it is the page's facts (`takeoverOff`, read again either way), so a read back that did not
 * confirm it leaves no red line here: the row says "Still active" with why. Only a refusal, or no answer at all, does.
 */
import { useState } from 'react';
import { turnTakeoverOff } from '@/api/leader-hosts';
import { log } from '@/utils/log';
import { useLeaderHosts } from './LeaderHostsContext';
import { refusalOf } from './useStandbyStop';

export interface TakeoverOff {
  busy: boolean;
  /** Why the last press did not go through (a refusal, or no answer), or null. */
  error: string | null;
  turnOff(): Promise<void>;
}

/** `host`: the standby's row the page shows (null: a folder on this machine); `name`: its name. */
export function useTakeoverOff(host: string | null, name: string): TakeoverOff {
  const ctx = useLeaderHosts();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turnOff = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await turnTakeoverOff(host);
    } catch (err) {
      const r = refusalOf(err, name);
      log.debug('leader-takeover', 'turn-off not confirmed', { kind: r.kind, why: r.why });
      if (r.kind === 'unknown') setError(`Couldn't confirm the change: ${r.why}. The switch shows what Walnut reads now.`);
      else if (r.kind === 'refused') setError(r.why);
    } finally {
      await ctx?.refresh().catch(() => false);
      setBusy(false);
    }
  };
  return { busy, error, turnOff };
}
