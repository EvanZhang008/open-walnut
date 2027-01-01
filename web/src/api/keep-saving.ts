/**
 * A save of a person's text that is sent again until the server answers it, for two minutes.
 *
 * The class (2026-12-23, restarts up to four an hour): the last save of a text goes out as its
 * editor closes, the server is restarting, the failure is swallowed, and the words are gone. Such
 * a save goes through here instead:
 *  - it is sent again after a growing wait while the server cannot be reached or answers a 5xx
 *    (write-retry.ts decides); the first waits outlast a plain restart (about 10 s);
 *  - it ends at KEEP_SAVING_LIMIT_MS by the wall clock, looked at before each resend, so a computer
 *    that slept never writes its old text over a newer one from elsewhere;
 *  - until it settles, and never past the limit, it counts as unsaved work, so no reload of
 *    Walnut's own drops it;
 *  - a newer save under the same key takes its place (WriteSuperseded);
 *  - the text on its way can be read (unsavedText), so a field opened again shows it.
 * It rejects on an answer (a 4xx) and at the limit; the caller shows or holds the text then.
 *
 * `save` must be safe to send twice: it writes the whole text, or names the hash it was made from.
 * Every attempt goes out under its own op id: an id cut by the restart is refused for good
 * (409 op_cut_by_restart, src/web/middleware/op-id.ts).
 *
 * A text the server judges by version (a session note, a task's fields) goes through keepSavingOver.
 */
import { threeWayMerge } from '@open-walnut/three-way-merge';
import { holdUnsavedWork } from '@/utils/unsaved-work';
import { WriteSuperseded, writeRetryable } from './write-retry';

/** The wait before each resend; the last one repeats. */
const WAITS_MS = [600, 2_000, 4_000, 8_000, 15_000];
/** The wait before resend `i` (0-based). */
export const resendWaitMs = (i: number): number => WAITS_MS[Math.min(i, WAITS_MS.length - 1)]!;
export const KEEP_SAVING_LIMIT_MS = 2 * 60_000;

/** `send` until the server answers it, or the wall clock passes `giveUpAt`: then its last failure. */
export async function untilAnswered<T>(send: () => Promise<T>, giveUpAt: number, superseded?: () => boolean): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await send(); }
    catch (err) {
      if (!writeRetryable(err)) throw err;
      const wait = Math.min(resendWaitMs(i), Math.max(0, giveUpAt - Date.now()));
      await new Promise((r) => setTimeout(r, wait));
      if (superseded?.()) throw new WriteSuperseded();
      if (Date.now() >= giveUpAt) throw err;
    }
  }
}

/** The newest save of each key still on its way. */
const onItsWay = new Map<string, { text: string }>();
/** The last save begun for each key, settled or not: an older one refused after it says nothing more. */
const newest = new Map<string, { text: string }>();

/** The text of `key` a save is still carrying to the server, or undefined. */
export function unsavedText(key: string | null): string | undefined {
  return key === null ? undefined : onItsWay.get(key)?.text;
}

/** Send `key` no more: its text is someone else's again (its save rejects with WriteSuperseded at the next resend). */
export function stopSaving(key: string): void { onItsWay.delete(key); newest.delete(key); }

export async function keepSaving<T>(
  key: string, text: string, where: string, save: () => Promise<T>, giveUpAt = Date.now() + KEEP_SAVING_LIMIT_MS,
): Promise<T> {
  const mine = { text };
  onItsWay.set(key, mine);
  newest.set(key, mine);
  const release = holdUnsavedWork(() => (Date.now() < giveUpAt ? { what: 'Text not saved yet', where, lostOn: 'both' } : null));
  try {
    return await untilAnswered(save, giveUpAt, () => onItsWay.get(key) !== mine);
  } finally {
    release();
    if (onItsWay.get(key) === mine) onItsWay.delete(key);
  }
}

/** What a refused save (409) says the text is now, or null when it does not say. */
export function movedText(err: unknown): { text: string; hash: string } | null {
  const e = err as { status?: unknown; body?: { serverContent?: unknown; currentHash?: unknown } } | null;
  const { serverContent, currentHash } = e?.body ?? {};
  return e?.status === 409 && typeof serverContent === 'string' && typeof currentHash === 'string' ? { text: serverContent, hash: currentHash } : null;
}

/** Merges in a row before a save that keeps meeting newer texts is given back to the caller. */
const MAX_MERGES = 3;

/**
 * keepSaving for a text the server refuses when it is not the version the edit was made from (409 with
 * the text there now). An earlier save of the same editor found there (`ours`: its answer was lost, or it
 * was still out) is no one else's change: the save goes on from it. Another writer's text is merged in
 * here only when no editor shows this one any more (`alone`); an open editor merges what is typed by now,
 * so the refusal goes to it. Resolves to the answer, the text that landed and the version it landed on (`over`).
 */
export async function keepSavingOver<T>(
  key: string, edit: { text: string; base: string; hash: string | undefined }, where: string,
  write: (text: string, expectedHash: string | undefined) => Promise<T>,
  who: { ours: (text: string) => boolean; alone: () => boolean },
): Promise<{ answer: T; text: string; over: string | undefined }> {
  const giveUpAt = Date.now() + KEEP_SAVING_LIMIT_MS;
  let { text, base, hash } = edit;
  for (let merges = 0; ; merges++) {
    const saving = keepSaving(key, text, where, () => write(text, hash), giveUpAt);
    const mine = newest.get(key);
    try { return { answer: await saving, text, over: hash }; }
    catch (err) {
      const theirs = movedText(err);
      if (!theirs) throw err;
      if (newest.get(key) !== mine) throw new WriteSuperseded(); // a newer text of this editor meets it itself
      const own = who.ours(theirs.text);
      if (merges >= MAX_MERGES || (!own && !who.alone())) throw err;
      const merge = threeWayMerge(own ? theirs.text : base, text, theirs.text);
      if (!merge.ok) throw err;
      text = merge.merged;
      base = theirs.text;
      hash = theirs.hash;
    }
  }
}
