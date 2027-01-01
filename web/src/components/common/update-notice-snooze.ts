/**
 * The update notice's ×: it stays away for SNOOZE_MS whatever lands meanwhile (until
 * 2026-10-27 every deploy brought it straight back).
 * After that it comes back only for an update newer than the one
 * dismissed. Kept in localStorage, so a reload, another tab and a new window all honour it;
 * the `storage` event tells the windows already open.
 */
export const SNOOZE_KEY = 'open-walnut-update-notice-snooze';
export const SNOOZE_MS = 30 * 60_000;

export interface UpdateSnooze { identity: string; until: number }

export function parseSnooze(raw: string | null): UpdateSnooze | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<UpdateSnooze>;
    return typeof v?.identity === 'string' && typeof v.until === 'number' && Number.isFinite(v.until)
      ? { identity: v.identity, until: v.until } : null;
  } catch { return null; }
}

export function readSnooze(): UpdateSnooze | null {
  try { return parseSnooze(window.localStorage.getItem(SNOOZE_KEY)); } catch { return null; }
}

export function writeSnooze(identity: string, now = Date.now()): UpdateSnooze {
  const snooze = { identity, until: now + SNOOZE_MS };
  try { window.localStorage.setItem(SNOOZE_KEY, JSON.stringify(snooze)); } catch { /* quota, private mode */ }
  return snooze;
}

/** Hidden while the 30 minutes run, and after them for the very update that was dismissed. */
export function isSnoozed(snooze: UpdateSnooze | null, identity: string, now: number): boolean {
  if (!snooze) return false;
  // A clock set back far past the snooze must not hide the notice for days. Far: `now` is the page's minute
  // clock, which stands up to a minute or more behind the time the × was written with.
  if (snooze.until - now > 2 * SNOOZE_MS) return snooze.identity === identity;
  return now < snooze.until || snooze.identity === identity;
}

/** One line the notice could show; the lines come in the order they are weighed. */
export interface NoticeLine<K extends string = string> { kind: K; identity: string; pending?: boolean }

/**
 * Which line the notice shows: the first that is under way or not put off. A line put off must not
 * hide a later one that is news: with an app update put off, a newer build of the page is still
 * told. All of them put off: the first, which stays hidden.
 */
export function pickNoticeLine<L extends NoticeLine>(lines: readonly L[], snooze: UpdateSnooze | null, now: number): L | null {
  return lines.find((l) => l.pending || !isSnoozed(snooze, l.identity, now)) ?? lines[0] ?? null;
}
