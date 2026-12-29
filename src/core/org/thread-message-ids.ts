/**
 * Step `message_ids`: the first post's copy among its replies takes the post's own id. It had none (the post holds it), so the post
 * named by its id was found in one place and not in the other: "Mark unread" by it was refused. A write gives the copy that id since
 * 2026-12-29 (thread-message-numbers.ts); this gives it to those stored before, once.
 *
 * Any other message stored without an id is counted (`unnamed`) and left to the next ordinary write, which gives it one: the way back
 * knows a message by its id, so one named here for the first time could not be told from a new one.
 *
 * Nothing he sees changes, now and after the next ordinary write (thread-step-check.ts), else the thread stays and is named. Pure.
 */
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { copyNamed, isOpenerCopy } from './thread-message-fields.js';
import { outlastsNextWrite, seenAlike, sees } from './thread-step-check.js';

export const IDS_LEFT = ['would_change', 'next_write'] as const;
/** `copies`: first posts' copies that took the post's id; `unnamed`: messages still without one. */
export interface IdsGiven { made: Raw; copies: number; unnamed: number; left?: (typeof IDS_LEFT)[number] }

const bareIn = (h: Raw): Raw[] => repliesIn(h).filter((r) => r.id === undefined);
/** The messages of the node on a stored thread that have no id: replies, and a first post that is numbered. */
function unnamedOn(kept: Raw): number {
  let n = isRaw(kept.opener) && kept.opener.id === undefined && kept.opener.n !== undefined ? 1 : 0;
  withHeads(kept, (h) => { n += bareIn(h).length; return h; });
  return n;
}

export function idsGiven(kept: Raw, read: ReadBy, now: number): IdsGiven {
  const none: IdsGiven = { made: kept, copies: 0, unnamed: unnamedOn(kept) };
  const made = withHeads(kept, (h) => (h === kept.opener && bareIn(h).some(isOpenerCopy) ? copyNamed(h as { id?: string; replies: Raw[] }) as unknown as Raw : h));
  const unnamed = unnamedOn(made), copies = none.unnamed - unnamed;
  if (!copies) return none;
  const [was, is] = [read(kept), read(made)];
  if (!was || !is || !seenAlike(sees(kept, read, now), sees(made, read, now))) return { ...none, left: 'would_change' };
  if (!outlastsNextWrite(was, is, now)) return { ...none, left: 'next_write' };
  return { made, copies, unnamed };
}
