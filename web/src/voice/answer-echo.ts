/**
 * The answer's own words in a take. A take that a talk-over opened begins before the voice was told
 * from the speaker's (take-recorder.ts, late-mic.ts), so through a mic that hears the speaker it holds
 * half a second and more of what was being read. When a noise cut the answer and nobody talked, that is
 * all it holds, and sent it would be the session's own words given back as the person's.
 *
 * Asked only of a take in which no speech start followed the cut: there nothing else says a person spoke.
 */

import { answerNearText, answerSaid, barePhrase } from './stop-word';

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
/** Shorter runs in common are chance: two Chinese characters, four letters of a word. */
const RUN_CJK = 2;
const RUN_OTHER = 4;
/** With this much of the words read by the answer, they are the answer's (its first word is cut, so never all of them match). */
const MOSTLY = 0.6;
/** The take was cut where the voice was, so of what comes next it holds nothing but what the place was estimated wrong by. */
const AHEAD_CJK = 2;
const AHEAD_OTHER = 8;

/** How many characters of `words` stand in `near` too, in runs of at least `least`, longest first. */
function shared(words: string, near: string, least: number): number {
  let best = 0, at = 0, there = 0;
  for (let i = 0; i < words.length; i++) {
    for (let j = 0; j < near.length; j++) {
      let n = 0;
      while (i + n < words.length && words[i + n] === near[j + n]) n++;
      if (n > best) { best = n; at = i; there = j; }
    }
  }
  if (best < least) return 0;
  return best + shared(words.slice(0, at), near.slice(0, there), least) + shared(words.slice(at + best), near.slice(there + best), least);
}

/** Whether the words heard are mostly what the answer said just then. `said`, `coming`: as `answerNearText` takes them, at the cut. */
export function answersOwnWords(words: string, said: string, coming: string): boolean {
  const heard = barePhrase(words);
  if (!heard) return false;
  const near = answerNearText(said, coming.slice(0, CJK.test(coming) ? AHEAD_CJK : AHEAD_OTHER));
  // (One short word of it is too short for a run.)
  return answerSaid(near, words) || shared(heard, barePhrase(near), CJK.test(heard) ? RUN_CJK : RUN_OTHER) >= heard.length * MOSTLY;
}
