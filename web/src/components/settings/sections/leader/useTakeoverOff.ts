/**
 * Turn the automatic takeover off from More settings > Main Walnut (POST /api/leader-hosts/setup/takeover-off, server
 * core/leader/switch/standby-stop.ts turnTakeoverOff): off in config.yaml, then the standby is asked whether it took
 * it. Check again only asks (`check`), never writes: a takeover turned on again meanwhile is not turned off for you.
 * Whether the standby took it is the page's facts (`takeoverOff`, read again after each press), so an answer that does
 * not confirm it is no red line here: the row says so. Only a refusal, or no answer at all, is. What a press answered
 * stands in for the facts while the page could not read them again (`result`).
 */
import { useState } from 'react';
import { turnTakeoverOff, type TakeoverOffResult } from '@/api/leader-hosts';
import { ApiError } from '@/api/api-error';
import { log } from '@/utils/log';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { useLeaderHosts } from './LeaderHostsContext';
import { refusalOf } from './useStandbyStop';

export interface TakeoverOff {
  /** What runs: the switch's turn-off, or Check again. */
  busy: 'off' | 'check' | null;
  /** Why the last press did not go through (a refusal, or no answer), or null. */
  error: string | null;
  /** What the last press answered, kept only while the page could not read its facts again. */
  result: TakeoverOffResult | null;
  turnOff(): Promise<void>;
  checkAgain(): Promise<void>;
}

/** A 409 that answered (not confirmed): its `code` is the route's, the read back's own is `readBack` (an `active` one says a takeover started). */
function answered(err: unknown): TakeoverOffResult | null {
  const b = err instanceof ApiError && err.body && typeof err.body === 'object' ? err.body as Partial<TakeoverOffResult> & { readBack?: unknown } : null;
  if (!b || b.confirmed !== false || typeof b.at !== 'number') return null;
  return { ...b, code: typeof b.readBack === 'string' ? b.readBack : String(b.code ?? '') } as TakeoverOffResult;
}

/** `host`: the standby's row the page shows (null: a folder on this machine); `name`: its name. */
export function useTakeoverOff(host: string | null, name: string): TakeoverOff {
  const ctx = useLeaderHosts();
  // A refusal is worded when a press fails (the server machine's name included): subscribed like every reader of the words.
  useServerPlatform();
  const [busy, setBusy] = useState<TakeoverOff['busy']>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TakeoverOffResult | null>(null);
  const press = async (kind: 'off' | 'check') => {
    if (busy) return;
    setBusy(kind);
    setError(null);
    let got: TakeoverOffResult | null = null;
    let lost = false;
    try {
      got = await turnTakeoverOff(host, { check: kind === 'check' });
    } catch (err) {
      got = answered(err);
      if (!got) {
        const r = refusalOf(err, name);
        log.debug('leader-takeover', 'turn-off not answered', { kind: r.kind, why: r.why });
        if (r.kind === 'unknown') lost = true;
        else setError(r.why);
      }
    } finally {
      const read = await ctx?.refresh().catch(() => false);
      // A press with no answer keeps what an earlier one answered: the page still could not read it again.
      setResult((prev) => (read ? null : got ?? prev));
      if (lost) {
        // The design's words for a save with no answer: never "not saved"; the switch shows what reading it back found.
        const what = kind === 'check' ? `Couldn't confirm with ${name}: Walnut did not answer` : 'Couldn\'t confirm the save: Walnut did not answer';
        setError(read
          ? `${what}. The ${kind === 'check' ? 'row' : 'switch'} shows what Walnut says now.`
          : `${what}, and the page could not read it again.`);
      }
      setBusy(null);
    }
  };
  return { busy, error, result, turnOff: () => press('off'), checkAgain: () => press('check') };
}
