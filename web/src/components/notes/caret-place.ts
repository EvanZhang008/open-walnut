/**
 * The caret kept beside the same words when a document is replaced by another version of it (a merge,
 * a change from elsewhere). Kept by its number, a paragraph that came in above put it inside that
 * paragraph, and the next word typed landed mid-sentence.
 */
import type { Node as Doc } from '@tiptap/pm/model';
import { Selection } from '@tiptap/pm/state';
import { diffArrays } from 'diff';

/** Changed words past which the diff gives up (the caret then stays at its number): a 200 KB note written anew held the page for a second at 4,000. */
const MAX_EDIT = 1_000;

/** The document as words and block starts: what each is, where, and how long. */
function pieces(doc: Doc): { what: string; at: number; len: number }[] {
  const out: { what: string; at: number; len: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.isText) for (const w of node.text!.matchAll(/\s+|\S+/g)) out.push({ what: w[0], at: pos + w.index, len: w[0].length });
    else out.push({ what: `\n${node.type.name}`, at: node.isLeaf ? pos : pos + 1, len: node.isLeaf ? node.nodeSize : 0 });
  });
  return out;
}

/**
 * Where a position of `before` is in `after`; one in words that went is at the end of what is left before
 * them, or at the start of what follows when nothing is.
 */
export function placeIn(before: Doc, after: Doc): (pos: number) => number {
  if (!before.content.size) return (pos) => Math.min(pos, after.content.size);
  const place = placeByBlocks(before, after);
  return (pos) => {
    const at = after.resolve(place(pos));
    return at.parent.inlineContent ? at.pos : Selection.near(at).from; // between two blocks: in the next
  };
}

function placeByBlocks(before: Doc, after: Doc): (pos: number) => number {
  const clamp = (pos: number) => Math.max(0, Math.min(pos, after.content.size));
  // Only the blocks that differ are gone through word by word, and those only for a caret in them: over a whole
  // long document that took as long as reading its Markdown (2026-12-27).
  let head = 0;
  let same = 0;
  while (head < before.childCount && head < after.childCount && before.child(head).eq(after.child(head))) same += before.child(head++).nodeSize;
  let tail = 0;
  let rest = 0;
  while (tail < before.childCount - head && tail < after.childCount - head && before.child(before.childCount - 1 - tail).eq(after.child(after.childCount - 1 - tail))) rest += before.child(before.childCount - 1 - tail++).nodeSize;
  const [end, moved] = [before.content.size - rest, after.content.size - before.content.size];
  const [old, now] = [before.childCount - tail - head, after.childCount - tail - head];
  const one = old === 1 && now === 1 ? before.child(head) : null;
  let inside: ((pos: number) => number) | null = null;
  return (pos) => {
    if (pos < same || (pos === same && !old)) return pos;
    if (pos >= end) return clamp(pos + moved);
    if (one && !one.isTextblock && !one.isLeaf && one.type === after.child(head).type) {
      // One block of blocks, a list say: the same again among its own.
      inside ??= placeByBlocks(one, after.child(head));
      return same + 1 + inside(pos - same - 1);
    }
    // With the block before them, for a caret in words that went from the first of them.
    const first = Math.max(0, head - 1);
    const from = head ? same - before.child(first).nodeSize : 0;
    inside ??= placeByWords(before.copy(before.content.cut(from, end)), after.copy(after.content.cut(from, end + moved)));
    return from + inside(pos - from);
  };
}

/** The same by the words of both, one after another. */
function placeByWords(before: Doc, after: Doc): (pos: number) => number {
  const clamp = (pos: number) => Math.min(pos, after.content.size);
  const [old, now] = [pieces(before), pieces(after)];
  const parts = diffArrays(old.map((p) => p.what), now.map((p) => p.what), { maxEditLength: MAX_EDIT });
  if (!parts) return clamp;
  /** For each old piece, where the new one it became starts, or null. */
  const became: (number | null)[] = [];
  let n = 0;
  for (const part of parts) {
    for (let i = 0; i < part.value.length; i++) {
      if (part.removed) became.push(null);
      else if (part.added) n++;
      else became.push(now[n++]!.at);
    }
  }
  return (pos) => {
    let i = old.length - 1;
    while (i >= 0 && (old[i]!.at > pos || became[i] === null)) i--;
    return i < 0 ? 0 : clamp(became[i]! + Math.min(pos - old[i]!.at, old[i]!.len));
  };
}
