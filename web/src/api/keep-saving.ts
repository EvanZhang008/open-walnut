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
 */
import { holdUnsavedWork } from '@/utils/unsaved-work';
import { WriteSuperseded, writeRetryable } from './write-retry';

/** The wait before each resend; the last one repeats. */
const WAITS_MS = [600, 2_000, 4_000, 8_000, 15_000];
export const KEEP_SAVING_LIMIT_MS = 2 * 60_000;

/** `send` until the server answers it, or the wall clock passes `giveUpAt`: then its last failure. */
export async function untilAnswered<T>(send: () => Promise<T>, giveUpAt: number, superseded?: () => boolean): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await send(); }
    catch (err) {
      if (!writeRetryable(err)) throw err;
      const wait = Math.min(WAITS_MS[Math.min(i, WAITS_MS.length - 1)]!, Math.max(0, giveUpAt - Date.now()));
      await new Promise((r) => setTimeout(r, wait));
      if (superseded?.()) throw new WriteSuperseded();
      if (Date.now() >= giveUpAt) throw err;
    }
  }
}

/** The newest save of each key still on its way. */
const onItsWay = new Map<string, { text: string }>();

/** The text of `key` a save is still carrying to the server, or undefined. */
export function unsavedText(key: string | null): string | undefined {
  return key === null ? undefined : onItsWay.get(key)?.text;
}

/** Send `key` no more: its text is someone else's again (its save rejects with WriteSuperseded at the next resend). */
export function stopSaving(key: string): void { onItsWay.delete(key); }

export async function keepSaving<T>(
  key: string, text: string, where: string, save: () => Promise<T>, giveUpAt = Date.now() + KEEP_SAVING_LIMIT_MS,
): Promise<T> {
  const mine = { text };
  onItsWay.set(key, mine);
  const release = holdUnsavedWork(() => (Date.now() < giveUpAt ? { what: 'Text not saved yet', where, lostOn: 'both' } : null));
  try {
    return await untilAnswered(save, giveUpAt, () => onItsWay.get(key) !== mine);
  } finally {
    release();
    if (onItsWay.get(key) === mine) onItsWay.delete(key);
  }
}
