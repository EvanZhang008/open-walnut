/**
 * The steps of the one change of older threads, one after the other on one stored thread, each with the numbers it must
 * leave (thread-one-shape-run.ts writes them). A step added later is made on the nodes the earlier ones are done on. Pure.
 */
import { countThread, COUNTED, faultsOf, same, shaped, takenBack, type Joined, type Raw, type ShapeCounts, type ShapeFault } from './thread-one-shape.js';
import { copiesStand, namedOn, saidOnce, type ReadBy, type WordsJoined } from './thread-one-shape-once.js';

/** Every step ever made, the first made first: what each did can be taken back (thread-one-shape-back.ts). */
export const SHAPE_STEPS = ['told', 'words_and_decision', 'said_once'] as const;
export type ShapeStep = (typeof SHAPE_STEPS)[number];
/** Whether a step is still made. `words_and_decision` (a turn's words and the decision it put, one message) was made once on every node, 2026-12-24, and is stored so by every write since. */
export const stillMade = (step: string): boolean => step !== 'words_and_decision';

/** One stored thread in today's shape (`made`), what it was in numbers and is, and what of it does not add up. */
export interface InShape {
  made: Raw; changes: boolean; before: ShapeCounts; after: ShapeCounts; faults: ShapeFault[]; read: boolean;
  /** Each step that changed it, with what it left: the way back is written down from here (thread-one-shape-back.ts). */
  stages: Array<{ step: ShapeStep; made: Raw; joined: readonly Joined[] }>;
  joined: Joined[]; two: WordsJoined['two']; twice: number; /** What each step that joins found. */ by: Array<[ShapeStep, WordsJoined]>;
}

const unlike = (was: ShapeCounts, is: ShapeCounts, free: readonly string[] = []): ShapeFault[] =>
  COUNTED.filter((k) => is[k] !== was[k] && !free.includes(k)).map((k) => ({ what: k, before: was[k], after: is[k] }));

/** `named`: thread-one-shape-once.ts namedOn of the thread's node. The same thread, time and steps make the same. */
export function inShape(kept: Raw, read: ReadBy, now: number, steps: readonly string[], named: ReadonlySet<string>): InShape {
  const t = read(kept), before = countThread(kept, t, now);
  const out: InShape = { made: kept, changes: false, before, after: before, faults: [], read: !!t, stages: [], joined: [], two: [], twice: 0, by: [] };
  // A step's work: what it made, and what of its numbers is not as it should be. The way back is walked too, on what was made.
  const took = (step: ShapeStep, made: Raw, faults: (after: ShapeCounts) => ShapeFault[], joined: readonly Joined[] = []): void => {
    const after = countThread(made, read(made), now);
    out.faults.push(...faults(after));
    if (!same(takenBack(made, out.made, made, joined).thread, out.made)) out.faults.push({ what: 'the way back' });
    out.stages.push({ step, made, joined }); out.made = made; out.after = after; out.changes = true;
  };
  if (steps.includes('told')) {
    const { made, changes } = shaped(kept);
    if (changes) took('told', made, (after) => faultsOf(kept, made, before, after));
  }
  const joins = (step: ShapeStep, w: WordsJoined, stand: (from: Raw) => boolean): void => {
    out.two.push(...w.two); out.by.push([step, w]);
    if (!w.joined.length) return;
    const from = out.made, was = out.after;
    out.joined.push(...w.joined); out.twice += w.twice;
    const want = { ...was, messages: was.messages - w.joined.length, characters: was.characters - w.twice, unread: was.unread - w.joined.filter((x) => x.unread && !t?.closed).length };
    // The Request view that is no longer drawn counts a decision he made as work in hand, words before it or not.
    took(step, w.made, (after) => [...unlike(want, after, ['requests_wip']), ...(stand(from) ? [] : [{ what: 'a text of a message' }])], w.joined);
  };
  if (steps.includes('said_once')) { const w = saidOnce(out.made, read, now, named); joins('said_once', w, (from) => copiesStand(from, w.made, w.joined)); }
  return out;
}

export { namedOn };
