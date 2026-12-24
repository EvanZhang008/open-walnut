/**
 * The steps of the one change of older threads, one after the other on one stored thread, each with the numbers it must
 * leave (thread-one-shape-run.ts writes them). A step added later is made on the nodes the earlier ones are done on. Pure.
 */
import { countThread, COUNTED, faultsOf, same, shaped, takenBack, type Joined, type Raw, type ShapeCounts, type ShapeFault } from './thread-one-shape.js';
import { namedOn, textsStand, wordsJoined, type ReadBy, type WordsJoined } from './thread-one-shape-join.js';

export const SHAPE_STEPS = ['told', 'words_and_decision'] as const;
export type ShapeStep = (typeof SHAPE_STEPS)[number];

/** One stored thread in today's shape (`made`), what it was in numbers and is, and what of it does not add up. */
export interface InShape {
  made: Raw; changes: boolean; before: ShapeCounts; after: ShapeCounts; faults: ShapeFault[]; read: boolean;
  joined: Joined[]; two: WordsJoined['two']; twice: number;
}

const unlike = (was: ShapeCounts, is: ShapeCounts, free: readonly string[] = []): ShapeFault[] =>
  COUNTED.filter((k) => is[k] !== was[k] && !free.includes(k)).map((k) => ({ what: k, before: was[k], after: is[k] }));

/** `named`: thread-one-shape-join.ts namedOn of the thread's node. The same thread, time and steps make the same. */
export function inShape(kept: Raw, read: ReadBy, now: number, steps: readonly string[], named: ReadonlySet<string>): InShape {
  const t = read(kept), before = countThread(kept, t, now);
  const out: InShape = { made: kept, changes: false, before, after: before, faults: [], read: !!t, joined: [], two: [], twice: 0 };
  // A step's work: what it made, and what of its numbers is not as it should be. The way back is walked too, on what was made.
  const took = (made: Raw, faults: (after: ShapeCounts) => ShapeFault[], joined: readonly Joined[] = []): void => {
    const after = countThread(made, read(made), now);
    out.faults.push(...faults(after));
    if (!same(takenBack(made, out.made, made, joined).thread, out.made)) out.faults.push({ what: 'the way back' });
    out.made = made; out.after = after; out.changes = true;
  };
  if (steps.includes('told')) {
    const { made, changes } = shaped(kept);
    if (changes) took(made, (after) => faultsOf(kept, made, before, after));
  }
  if (steps.includes('words_and_decision')) {
    const from = out.made, was = out.after, w = wordsJoined(from, read, now, named);
    out.two = w.two;
    if (w.joined.length) {
      out.joined = w.joined; out.twice = w.twice;
      const want = { ...was, messages: was.messages - w.joined.length, characters: was.characters - w.twice, unread: was.unread - w.joined.filter((j) => j.unread && !t?.closed).length };
      // The Request view that is no longer drawn counts a decision he made as work in hand, words before it or not.
      took(w.made, (after) => [...unlike(want, after, ['requests_wip']), ...(textsStand(from, w.made, w.joined) ? [] : [{ what: 'a text of a message' }])], w.joined);
    }
  }
  return out;
}

export { namedOn };
