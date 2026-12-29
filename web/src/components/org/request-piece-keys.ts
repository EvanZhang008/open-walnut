/**
 * Each message of a Request keeps the key it was first drawn with. A key says what part a message plays in its box (its own words, or
 * one that stands beside them), and an answer of his changes those parts: the question he answered became the box's own words, the update
 * over it was no more, and all of them were drawn anew, the option he had picked no longer marked (2026-12-29). A message is known by its
 * words, as a question he answered is (KeptAnswer.tsx useAnsweredHere); words still being written are known by their part.
 */
import { useRef } from 'react';
import { ownPart } from './request-runs';
import { flat } from './thread-card-boxes-model';

interface Keyed { key: string; b: { key: string }; p: { text?: string } }

/** The messages of one box, each with its key. Pure but for `kept`. */
export function keptKeys<P extends Keyed>(kept: Map<string, string>, pieces: readonly P[]): P[] {
  // Two of the same words are the first and the second of them.
  const times = new Map<string, number>(), names = pieces.map((x): string | null => {
    const words = flat(ownPart(x.p.text ?? '')), n = (times.get(words) ?? 0) + 1;
    times.set(words, n);
    return words ? `${x.b.key}\n${n}\n${words}` : null;
  });
  const taken = new Set<string>(), take = (key: string): string | null => (taken.has(key) ? null : (taken.add(key), key));
  // The ones drawn before first: none that came since takes a key of theirs.
  const was = names.map((name) => { const key = name && kept.get(name); return key ? take(key) : null; });
  const out = pieces.map((x, i) => {
    let key = was[i] ?? take(x.key);
    for (let n = 2; !key; n++) key = take(`${x.key}/${n}`);
    if (names[i]) kept.set(names[i]!, key);
    return key === x.key ? x : { ...x, key };
  });
  // A key has its newest words alone: one still being written says new ones at every draw.
  for (const [name, key] of kept) if (taken.has(key) && !names.includes(name)) kept.delete(name);
  return out;
}

/** For one Request, as long as it is on the page. */
export function useKeptKeys(): <P extends Keyed>(pieces: readonly P[]) => P[] {
  const kept = useRef(new Map<string, string>());
  return (pieces) => keptKeys(kept.current, pieces);
}
