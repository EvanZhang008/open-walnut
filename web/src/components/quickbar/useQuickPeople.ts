/**
 * The people the quick bar can send to (QuickBar.tsx): read each time the bar opens, and read
 * again, ever more slowly, while a read fails and the bar is on screen.
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { fetchQuickPeople } from '@/api/quick';
import { focusNoteOf } from '@/focus-spaces/focus-model';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { log } from '@/utils/log';
import { personOfRecent, readChosen, readRecents, startingPerson, type QuickPerson } from './quickbar-people';

/** How long the bar waits before it reads the people list again after a failure, growing. */
const PEOPLE_RETRY_MS = [3_000, 6_000, 12_000, 30_000];

export function useQuickPeople(onScreen: { readonly current: boolean }, setPerson: Dispatch<SetStateAction<QuickPerson | null>>) {
  const [people, setPeople] = useState<QuickPerson[]>([]);
  // The people list did not load (Walnut restarting, say): the bar says so, and reads it again.
  const [failed, setFailed] = useState(false);
  const [focusNote, setFocusNote] = useState<string | undefined>(undefined);
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempt: number }>({ timer: null, attempt: 0 }).current;

  /** The bar left the screen: nothing is read again until it opens. */
  const stopRetry = useLeanCallback(() => {
    if (retry.timer) { clearTimeout(retry.timer); retry.timer = null; }
  }, []);

  const load = useLeanCallback(() => {
    stopRetry();
    fetchQuickPeople(14).then(({ people: rows, focus }) => {
      retry.attempt = 0;
      setFailed(false);
      setPeople(rows);
      setFocusNote(focusNoteOf(focus));
      // The person the chip shows stays (words may be on their way to them), refreshed from the list.
      setPerson((cur) => (cur?.id ? rows.find((r) => r.id === cur.id) ?? cur : startingPerson(rows, readRecents(), readChosen())));
    }).catch((err: unknown) => {
      log.warn('quickbar', 'people list failed', { error: err instanceof Error ? err.message : String(err), attempt: retry.attempt });
      setFailed(true);
      // The chip and the send stay one person: the one shown now, else the last one sent to
      // (as the bar would open on), else the CEO, which the chip then says.
      setPerson((cur) => cur ?? personOfRecent(readRecents(), readChosen()));
      if (!onScreen.current) return;
      retry.timer = setTimeout(() => { retry.timer = null; load(); }, PEOPLE_RETRY_MS[Math.min(retry.attempt, PEOPLE_RETRY_MS.length - 1)]);
      retry.attempt += 1;
    });
  }, []);
  useEffect(() => stopRetry, [stopRetry]);

  return { people, failed, focusNote, load, stopRetry };
}
