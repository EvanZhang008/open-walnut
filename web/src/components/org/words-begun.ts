/**
 * What of a box he had before him when he began to type a reply, kept beside the draft (`<draft>:seen`), so
 * his send reads that much and no more. Words that came while he typed stay unread, white with their
 * Acknowledge (2026-12-24, the user: what he read is read, what he did not read is not). The box is named by
 * its key and the time its Acknowledge drew then (null: it had nothing to read); a send that goes to another
 * box than the one before him then reads nothing there. A draft with no record (kept by an older version)
 * reads the box as it is drawn. `card`: every entry the card drew then, for words that answer its decision,
 * which read the whole card (stay-seen.ts).
 */
import { clearDraft, readDraftJson, writeDraftJson } from '@/utils/drafts';

interface Ack { id: string; at: string }
interface Seen { key: string; ack: Ack | null }
type SeenBox = Pick<Seen, 'key' | 'ack'>;

const seenKey = (draft: string): string => `${draft}:seen`;

const isAck = (x: unknown): x is Ack => !!x && typeof (x as Ack).id === 'string' && typeof (x as Ack).at === 'string';

function begunWith(draft: string): { key: string; at: string | null; card?: Ack[] } | null {
  const v = readDraftJson<unknown>(seenKey(draft));
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.key !== 'string' || !(o.at === null || typeof o.at === 'string')) return null;
  return { key: o.key, at: o.at, ...(Array.isArray(o.card) ? { card: o.card.filter(isAck) } : {}) };
}

/** The field shows `value` now: its first words fix what he had before him; emptied, it is free again. */
export function noteBegun(draft: string, value: string, box: SeenBox | null, card?: readonly Ack[]): void {
  if (!value.trim()) forgetBegun(draft);
  else if (!begunWith(draft)) writeDraftJson(seenKey(draft), { key: box?.key ?? '', at: box?.ack?.at ?? null, ...(card ? { card } : {}) });
}

export function forgetBegun(draft: string): void {
  if (readDraftJson<unknown>(seenKey(draft)) !== undefined) clearDraft(seenKey(draft));
}

/** His words go from one field to the other (a decision that left, a Reply that takes the card's words): what he had before him goes with them. */
export function moveBegun(from: string, to: string): void {
  const was = begunWith(from);
  forgetBegun(to);
  if (was) writeDraftJson(seenKey(to), was);
  forgetBegun(from);
}

/** Box `b` as he had it before him when he began: what his send from `draft` names and reads. */
export function asBegun<B extends SeenBox>(draft: string, b: B): B {
  const was = begunWith(draft);
  if (!was || !b.ack) return b;
  if (was.key !== b.key || was.at === null) return { ...b, ack: null };
  return was.at < b.ack.at ? { ...b, ack: { ...b.ack, at: was.at } } : b;
}

/** The entries the card draws now that stood there, as they are, when he began the words of `draft`: what his answer to its decision reads. */
export function cardAsBegun<A extends Ack>(draft: string | undefined, drawn: readonly A[]): readonly A[] {
  const was = draft ? begunWith(draft)?.card : undefined;
  return was ? drawn.filter((d) => was.some((x) => x.id === d.id && x.at === d.at)) : drawn;
}
