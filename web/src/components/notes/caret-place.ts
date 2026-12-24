/**
 * The caret kept beside the same words when a document is replaced by another version of it (a merge,
 * a change from elsewhere). Kept by its number, a paragraph that came in above put it inside that
 * paragraph, and the next word typed landed mid-sentence.
 */
import type { Node as Doc } from '@tiptap/pm/model';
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

/** Where a position of `before` is in `after`; one in words that went is at the end of what is left before them. */
export function placeIn(before: Doc, after: Doc): (pos: number) => number {
  const clamp = (pos: number) => Math.min(pos, after.content.size);
  if (!before.content.size) return clamp;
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
    return i < 0 ? clamp(pos) : clamp(became[i]! + Math.min(pos - old[i]!.at, old[i]!.len));
  };
}
