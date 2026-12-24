/**
 * The state behind guidance-own-loss.ts: the lines the reflection's own merges and compactions replaced, and the rules
 * they dropped. Apart from it, so guidance-merge.ts and guidance-compact.ts import nothing that imports them.
 */
import { OWN_DROPPED_KEPT_MS, type ReflectionState } from './state.js';

/**
 * The texts one own rewrite stands for now (its old lines, or the lesson it took in) and the line that says them
 * (`into`, normalized), kept until what was lost is weighed (weighOwnLosses). Old lines before the file is written: one
 * still in the file is weighed as nothing lost.
 */
export function noteOwnRewrite(s: ReflectionState, was: readonly string[], into: string, nowMs: number): void {
  const at = new Date(nowMs).toISOString();
  s.ownRewrote = [...(s.ownRewrote ?? []), ...was.map((text) => ({ at, text, into }))].slice(-200);
}

/** Rules an own rewrite dropped of late: an old line that says one now was put back, or learned again. Pure. */
export function keptAgain(s: Pick<ReflectionState, 'ownDropped'>, nowMs: number): string[] {
  return (s.ownDropped ?? []).filter((x) => Date.parse(x.at) > nowMs - OWN_DROPPED_KEPT_MS).map((x) => x.text);
}
