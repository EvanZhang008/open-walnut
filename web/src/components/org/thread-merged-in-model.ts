/** The merges a card says on a line of its own (thread-merged-in.tsx). Browser-safe and pure. */
import type { OrgThread } from '@/api/org-threads';
import { namesMerged } from '../../../../src/core/org/merged-from-line';
import { descriptionOf, earlierNoteOf } from '../../../../src/core/org/thread-reply-view';

/** A thread that was merged into the card: its id and title then, who merged it and when. */
export interface MergedIn { id: string; title: string; at: string; by: string }

type Reply = { text: string };
type Card = Pick<OrgThread, 'messages' | 'opener' | 'reply' | 'wasBy'>;
type Described = Parameters<typeof descriptionOf>[0];

/** The threads the messages of these boxes came from by a merge, as an attribute's words (thread-merged-show.ts). Pure. */
export const fromThreads = (boxes: ReadonlyArray<{ messages: ReadonlyArray<{ mergedFrom?: string }> }>): string | undefined =>
  [...new Set(boxes.flatMap((b) => b.messages.flatMap((m) => m.mergedFrom ?? [])))].join(' ') || undefined;

/** Every text the card holds of the node's. */
const textsOf = (t: Card): string[] =>
  [descriptionOf(t as Described), earlierNoteOf(t as Described), ...[t.opener, ...t.messages].flatMap((m) => ((m as { replies?: Reply[] } | undefined)?.replies ?? []).map((r) => r.text))].filter((s): s is string => !!s);

/** The merges with a line of their own, oldest first: each titled one no words on the card name. Pure. */
export function mergesWithLine(t: Card): MergedIn[] {
  const by = Object.entries(t.wasBy ?? {});
  if (!by.length) return [];
  const texts = textsOf(t);
  return by
    .flatMap(([id, w]) => (w.title?.trim() && !texts.some((s) => namesMerged(s, id)) ? [{ id, title: w.title.trim(), at: w.at, by: w.by }] : []))
    .sort((a, b) => a.at.localeCompare(b.at));
}
