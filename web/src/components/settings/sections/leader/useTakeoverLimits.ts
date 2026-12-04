/**
 * Change the automatic takeover's wait or copy limit from More settings > Main Walnut (POST
 * /api/leader-hosts/setup/takeover-limits, core/leader/switch/takeover-limits.ts), only while it is on. The choice shows
 * what the page's facts say is saved, never the press itself: it moves once the server answered and the page read it
 * again. A save that got no answer is not "not saved": "Couldn't confirm the save", the page reads the setting back
 * first, and only then offers Retry, when what is saved is still not what was asked. A read back that shows it saved
 * clears the error and says so in the row's help until the next read; a value changed elsewhere meanwhile drops the
 * Retry (it would ask again for what nobody chose now).
 */
import { useEffect, useState } from 'react';
import { saveTakeoverLimits, type TakeoverLimits } from '@/api/leader-hosts';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { log } from '@/utils/log';
import { useLeaderHosts } from './LeaderHostsContext';
import { refusalOf } from './useStandbyStop';

export type LimitKey = 'after' | 'behind';

export interface TakeoverLimitsSave {
  /** The row being saved, and the choice asked. */
  busy: { key: LimitKey; value: number } | null;
  /** Reading the setting back after a save with no answer. */
  readingBack: boolean;
  error: { key: LimitKey; text: string } | null;
  /** The save a Retry asks again (after a read back that shows it is not saved), or null. */
  retry: { key: LimitKey; value: number } | null;
  /** A save with no answer that reading it back showed saved: said in that row's help while these facts are shown. */
  confirmed: { key: LimitKey; text: string } | null;
  save(key: LimitKey, value: number): Promise<void>;
}

const field = (key: LimitKey): keyof TakeoverLimits => (key === 'after' ? 'afterS' : 'maxBehindS');

export function useTakeoverLimits(): TakeoverLimitsSave {
  const ctx = useLeaderHosts();
  // A refusal's words name this machine (refusalOf): they follow the platform the server names.
  useServerPlatform();
  const [busy, setBusy] = useState<TakeoverLimitsSave['busy']>(null);
  const [readingBack, setReadingBack] = useState(false);
  const [error, setError] = useState<TakeoverLimitsSave['error']>(null);
  const [retry, setRetry] = useState<TakeoverLimitsSave['retry']>(null);
  const [confirmed, setConfirmed] = useState<{ key: LimitKey; text: string; at: number } | null>(null);
  // What the facts drawn now say is saved for the row a Retry is for, and when the server read them.
  const facts = ctx?.facts;
  const value = retry ? facts?.section?.takeover?.[field(retry.key)] : undefined;
  const [seen, setSeen] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!retry || readingBack) return;
    if (value === retry.value) {
      setRetry(null);
      setError(null);
      setSeen(undefined);
      setConfirmed({ key: retry.key, text: 'Walnut did not answer the save; reading it back shows it saved.', at: facts?.at ?? 0 });
      return;
    }
    // The first facts after the read back are what it found; a later change came from elsewhere.
    if (seen === undefined) setSeen(value);
    else if (value !== seen) { setRetry(null); setError(null); setSeen(undefined); }
  }, [retry, readingBack, value, seen, facts?.at]);
  const save = async (key: LimitKey, value: number) => {
    if (busy || readingBack) return;
    setBusy({ key, value });
    setError(null);
    setRetry(null);
    setSeen(undefined);
    setConfirmed(null);
    let lost = false;
    try {
      await saveTakeoverLimits({ [field(key)]: value });
    } catch (err) {
      const r = refusalOf(err, 'the standby');
      log.debug('leader-takeover', 'wait or limit not saved', { key, value, kind: r.kind, why: r.why });
      if (r.kind === 'unknown') lost = true;
      else setError({ key, text: r.why });
    }
    if (!lost) {
      await ctx?.refresh().catch(() => false);
      setBusy(null);
      return;
    }
    // No answer: read the setting back before anything moves or Retry shows.
    setBusy(null);
    setReadingBack(true);
    setError({ key, text: 'Couldn\'t confirm the save: Walnut did not answer. Reading the setting back...' });
    const read = await ctx?.refresh().catch(() => false);
    setReadingBack(false);
    if (!read) {
      setError({ key, text: 'Couldn\'t confirm the save: Walnut did not answer, and the page could not read the setting back.' });
      setRetry({ key, value });
      return;
    }
    // The facts just read say whether it was saved; the row reads them on this render.
    setError({ key, text: 'Couldn\'t confirm the save: Walnut did not answer. The choice shows what Walnut has saved now.' });
    setRetry({ key, value });
  };
  // The confirmation lasts until the page reads the facts again.
  const shown = confirmed && facts && facts.at === confirmed.at ? { key: confirmed.key, text: confirmed.text } : null;
  return { busy, readingBack, error, retry, confirmed: shown, save };
}
