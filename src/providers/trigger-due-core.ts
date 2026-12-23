/**
 * What a check says it must have told by a time: `"due": [{"id", "at", "what", "sign_in"?}]` in its
 * answer (2026-12-22: a watch's early reminder about an expiring sign-in was due at 17:44Z; the script
 * took an open letter about something else for its own and stayed quiet, and a quiet run reads as
 * "nothing to tell", so nobody knew the reminder was missing).
 *
 * The script works `due` out from the facts it reads (an expiry, a date), never from whether it
 * believes it already told. Walnut judges that by itself (core/watch-guard/due.ts): the trigger fired
 * an item with that id, or, for a sign-in, a letter asks for that machine's sign-in up to that expiry.
 * A quiet run's list replaces the one before, so a deadline that no longer holds (renewed, merged)
 * goes when the script stops saying it. Advisory: a bad entry is dropped with a warning, never the run.
 */

export const DUE_MAX = 20;
export const DUE_ID_MAX = 200;
export const DUE_WHAT_MAX = 300;

export interface CheckDue {
  /** The id of the item it would fire. */
  id: string;
  /** By when it must have been told. */
  atMs: number;
  /** What must be told, in a few words. */
  what: string;
  /** A sign-in the user must renew: told by a letter that asks for this machine's sign-in up to this expiry. */
  signIn?: { host: string; expiresMs: number };
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** Milliseconds, 2020 to 2100: epoch seconds or nanoseconds are a mistake, not a time. */
const timeOf = (v: unknown): number => {
  const ms = typeof v === 'number' ? v : Date.parse(text(v));
  return ms > 1_577_836_800_000 && ms < 4_102_444_800_000 ? ms : NaN;
};

/** The `due` of a check's answer, each entry that reads right; `warn` hears why another was dropped. */
export function dueField(raw: unknown, warn: (why: string) => void): CheckDue[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warn('"due" must be a list; it was ignored'); return undefined; }
  if (raw.length > DUE_MAX) warn(`"due" has ${raw.length} entries; only the first ${DUE_MAX} count`);
  const out: CheckDue[] = [];
  raw.slice(0, DUE_MAX).forEach((d, i) => {
    const r = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
    const id = text(r.id);
    const atMs = timeOf(r.at);
    const what = text(r.what).slice(0, DUE_WHAT_MAX);
    if (!id || id.length > DUE_ID_MAX || !Number.isFinite(atMs) || !what) {
      warn(`due[${i}] was dropped: it needs "id" (at most ${DUE_ID_MAX} characters), "at" (an ISO time) and "what"`);
      return;
    }
    if (out.some((o) => o.id === id)) return;
    const s = r.sign_in as { host?: unknown; expires?: unknown } | undefined;
    const signIn = s === undefined || s === null ? undefined : { host: text(s.host), expiresMs: timeOf(s.expires) };
    if (signIn && (!signIn.host || !Number.isFinite(signIn.expiresMs))) {
      warn(`due[${i}].sign_in was dropped with its entry: it needs "host" and "expires" (an ISO time)`);
      return;
    }
    out.push({ id, atMs, what, ...(signIn ? { signIn } : {}) });
  });
  return out.length ? out : undefined;
}
