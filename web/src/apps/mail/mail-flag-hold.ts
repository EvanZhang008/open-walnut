/**
 * The read flag this console set, held over every server answer that is older than the write.
 *
 * A click turns a row read at once (`mail-read-flag.ts`), and the write behind it may take seconds:
 * it can fail and go out again 2 s later. Meanwhile the lists keep being read (a sync event, a group
 * changing, the reader's own body read), and every one of those answers was read off the server
 * BEFORE the write landed, so it still says unread. Installed verbatim, it put the row back to
 * unread under the person, and the retry, which stops once the row no longer reads as read, then
 * never ran: the mail they opened stayed unread at the provider (2026-12-18, grouped inbox).
 *
 * So each flip is recorded here with the moment the server confirmed it. An answer whose request
 * STARTED before that moment (or while the write is still out) cannot know the flip and carries it;
 * an answer that started after it is the server's own word and retires the hold, whatever it says
 * (another device may have changed the flag since). The same version check the grouped counts use
 * (`overlayDelta` in `mail-groups-store.ts`), applied to the rows.
 *
 * Every place that writes server rows into the console goes through `withHeldFlags`; the ratchet
 * in `tests/web/mail-flag-hold.test.ts` fails a new reader that does not.
 */
import type { MailMessageDto } from '@/api/mail';
import { withFlags } from './mail-groups-pages';
import { SEEN, onMailStoreReset, pairKey } from './mail-store';

interface Hold {
  seen: boolean;
  /** When the server answered the write that set it; null while it is out (or being retried). */
  confirmedAt: number | null;
}

const holds = new Map<string, Hold>();

/**
 * The order of request starts and write confirmations: a counter, never `Date.now()`, which ties
 * inside one millisecond (`mail-seen-clock.ts` gave it up for the same reason). A list read sent in
 * the same millisecond as the confirmation, but before it, must still count as older.
 */
let clock = 0;

/** A stamp for "now": take one BEFORE a request goes out, and compare it with `withHeldFlags`. */
export function flagClock(): number {
  clock += 1;
  return clock;
}

function keyOf(one: { accountId: string; messageId: string }): string {
  return pairKey(one.accountId, one.messageId);
}

/**
 * The console just flipped this row: hold the flag until an answer newer than the write says
 * otherwise. Returns the undo for a refusal, which puts back the hold this one replaced (an open's
 * read still being retried when Mark unread was refused), never just nothing.
 */
export function holdFlag(one: { accountId: string; messageId: string }, seen: boolean): () => void {
  const key = keyOf(one);
  const previous = holds.get(key);
  const hold: Hold = { seen, confirmedAt: null };
  holds.set(key, hold);
  return () => {
    // A newer flip of the row has replaced this one: it is no longer this refusal's to undo.
    if (holds.get(key) !== hold) return;
    if (previous) holds.set(key, previous);
    else holds.delete(key);
  };
}

/** The server wrote the flag: answers that start from now know it. A newer intent is left alone. */
export function confirmFlag(one: { accountId: string; messageId: string }, seen: boolean): void {
  const hold = holds.get(keyOf(one));
  if (hold && hold.seen === seen && hold.confirmedAt === null) hold.confirmedAt = flagClock();
}

/** The flag this console holds for that message, or undefined when it holds none. */
export function heldFlag(one: { accountId: string; messageId: string }): boolean | undefined {
  return holds.get(keyOf(one))?.seen;
}

/**
 * Server rows as this console shows them. `startedAt` is when the request that read them STARTED
 * (`flagClock()` before the call): a row read before the console's write was confirmed carries the
 * console's flag; a row read after it retires the hold. The same array when nothing changed.
 */
export function withHeldFlags(rows: MailMessageDto[], startedAt: number): MailMessageDto[] {
  if (holds.size === 0) return rows;
  let out = rows;
  for (const row of rows) {
    const key = keyOf(row);
    const hold = holds.get(key);
    if (!hold) continue;
    if (hold.confirmedAt !== null && startedAt > hold.confirmedAt) {
      holds.delete(key);
      continue;
    }
    if (row.flags.includes(SEEN) === hold.seen) continue;
    // The grouped pages' one row-copy helper, so this file is not another writer of the flag
    // (mail-context-read-flag.test.ts C21): no count moves here, `applySeen` already moved them.
    out = withFlags(out, row, (flags) => {
      const rest = flags.filter((flag) => flag !== SEEN);
      return hold.seen ? [...rest, SEEN] : rest;
    });
  }
  return out;
}

/** One server row, as `withHeldFlags`. */
export function withHeldFlag(row: MailMessageDto, startedAt: number): MailMessageDto {
  return withHeldFlags([row], startedAt)[0]!;
}

onMailStoreReset(() => { holds.clear(); });
