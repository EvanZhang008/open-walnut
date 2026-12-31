/**
 * Which recordings produced the text of a draft, so a send names them and the server pairs the
 * box's text with each take exactly (src/core/stt/compare/sent-text.ts). Without it the server
 * could only guess by how alike the texts are: two alike dictations swapped, and a send edited a
 * lot or sent late paired nothing.
 *
 * A box (a composer, keyed by its draft key) notes a take only once the engine's final text for it
 * landed in the box (MicButton onTake). The send claims every take the box noted since it was last
 * emptied: how much of a take's words he left is the server's to measure. The send carries the
 * claimed ids and that box text (`dictationIds`, `dictationText`: the words as the person typed
 * them, before Walnut adds attachment headers, thread lines, quotes or reference tags). A send that
 * was accepted settles the claim; one that failed keeps it for the retry (the claim rides the
 * draft origin). A box that is emptied, or a draft discarded, forgets its takes. Held in memory
 * only, for TAKE_TTL_MS.
 */

export interface DictatedTake { id: string; at: number; seq: number }

const TAKE_TTL_MS = 2 * 60 * 60_000;
const MAX_PER_BOX = 20;
const MAX_BOXES = 50;

const boxes = new Map<string, DictatedTake[]>();
let seq = 0;

const live = (box: string, now: number) => (boxes.get(box) ?? []).filter((t) => now - t.at <= TAKE_TTL_MS);

/** The engine's final text for recording `id` landed in `box`. */
export function noteDictatedTake(box: string | null | undefined, id: string, text: string, now = Date.now()): void {
  if (!box || !id || !text.trim()) return;
  const takes = live(box, now).filter((t) => t.id !== id);
  takes.push({ id, at: now, seq: ++seq });
  boxes.delete(box);
  boxes.set(box, takes.slice(-MAX_PER_BOX));
  while (boxes.size > MAX_BOXES) boxes.delete(boxes.keys().next().value!);
}

/** The box was emptied or its draft discarded: none of its takes is in it any more. */
export function forgetDictatedTakes(box: string | null | undefined): void {
  if (box) boxes.delete(box);
}

/** What a send carries of its dictations: the recordings and the box's own text. */
export interface SentDictation { readonly ids: readonly string[]; readonly text: string }

export interface DictationClaim {
  /** The recordings dictated into the box, oldest first, with its text; null when none. */
  dictation: SentDictation | null;
  /** The send was accepted: the takes noted up to the claim are done with (a later dictation stays). */
  settle: () => void;
}

/** The takes of `box`, for its text being sent (`boxText`, as the person typed it). */
export function claimDictation(box: string | null | undefined, boxText: string, now = Date.now()): DictationClaim {
  if (!box) return { dictation: null, settle: () => {} };
  const upTo = seq;
  const takes = live(box, now);
  return {
    dictation: takes.length ? { ids: takes.map((t) => t.id), text: boxText } : null,
    settle: () => {
      const left = (boxes.get(box) ?? []).filter((t) => t.seq > upTo);
      if (left.length) boxes.set(box, left);
      else boxes.delete(box);
    },
  };
}

/** The RPC fields for a send that carries dictations (nothing for none: an older server ignores them anyway). */
export function dictationField(d: SentDictation | null | undefined): { dictationIds?: string[]; dictationText?: string } {
  return d?.ids.length ? { dictationIds: [...d.ids], dictationText: d.text } : {};
}

/** Test hook. */
export function _resetDictatedTakes(): void {
  boxes.clear();
  seq = 0;
}
