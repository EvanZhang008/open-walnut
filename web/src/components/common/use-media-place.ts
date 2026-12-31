/**
 * A video or an audio file goes on where it was left (utils/file-view-state.ts `mediaAt`): closed and
 * opened again, opened from another place, or after a reload of the page. It comes back paused.
 *
 * The player's element is kept while its `src` moves to another file, and a file that changed on
 * disk loads again in it: both start the element at 0 and say so with a timeupdate. So nothing is
 * written for a file until its own place was put back (`readyFor`).
 */
import { useEffect, useRef, type SyntheticEvent } from 'react';
import { loadMediaPlace, saveMediaPlace } from '@/utils/file-view-state';

/** At most one write in this long while it plays; a pause, a jump and a close write at once. */
const WRITE_EVERY_MS = 2_000;

type MediaEvent = SyntheticEvent<HTMLMediaElement>;

export function useMediaPlace(host: string | undefined, filePath: string) {
  const key = `${host ?? 'local'} ${filePath}`;
  const readyFor = useRef<string | null>(null);
  const seen = useRef<{ at: number; duration: number } | null>(null);
  const wroteAt = useRef(0);

  useEffect(() => {
    const write = () => {
      if (readyFor.current === key && seen.current) saveMediaPlace(host, filePath, seen.current.at, seen.current.duration);
    };
    window.addEventListener('pagehide', write);
    return () => {
      window.removeEventListener('pagehide', write);
      write();
      // The next file's metadata may be in already: its own place is not this one's to drop.
      if (readyFor.current === key) { readyFor.current = null; seen.current = null; }
    };
  }, [key, host, filePath]);

  const note = (e: MediaEvent, now: boolean) => {
    const el = e.currentTarget;
    // Not this file's yet, or the element emptied for the next load (its time reads 0).
    if (readyFor.current !== key || el.readyState < 1) return;
    // Played through: the next open starts over (a recording with no length has no end to compare with).
    seen.current = { at: el.ended ? 0 : el.currentTime, duration: el.duration };
    if (!now && Date.now() - wroteAt.current < WRITE_EVERY_MS) return;
    wroteAt.current = Date.now();
    saveMediaPlace(host, filePath, seen.current.at, seen.current.duration);
  };

  return {
    /** The element's metadata is in: put it where it was left. */
    restore: (el: HTMLMediaElement) => {
      const at = loadMediaPlace(host, filePath, el.duration);
      if (at !== null) el.currentTime = at;
      readyFor.current = key;
    },
    handlers: {
      onLoadStart: () => { readyFor.current = null; },
      onTimeUpdate: (e: MediaEvent) => note(e, false),
      onPause: (e: MediaEvent) => note(e, true),
      onSeeked: (e: MediaEvent) => note(e, true),
      onEnded: (e: MediaEvent) => note(e, true),
    },
  };
}
