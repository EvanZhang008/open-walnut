/**
 * The voice conversation while a dictation has the microphone (`dictating`), for conversation-machine.ts.
 *
 * The page has one microphone: a dictation on it records the same sound the conversation hears, so
 * what is said then is said to a box (2026-12-28: it went to the session as well, a pause after it
 * was said). While it records the machine
 *   - hears nothing: no take, no talk-over, no stop word (`saidToBox`);
 *   - reads nothing new over it: an answer that comes waits (`pending`), and a wait for the session
 *     is a take nothing is read into (`aside`);
 *   - holds an answer that was being read, as a sound over it does, and never cuts it: its voice
 *     would be in what they dictate. It goes on from the sentence it was in when the dictation
 *     ends (`dictation`, `holdOutlives`), then what came meanwhile;
 *   - stays paused if the person had paused it: their own pause is theirs.
 * When it ends the machine listens in a take of its own. Replay is the person's own press and is
 * read; nothing new is read behind it until the dictation ends.
 */
import type { Step, VoiceEffect, VoiceEvent, VoiceState } from './conversation-types';

/** What the machine can do, handed in by it. */
export interface Moves {
  /** A take opens. */
  listen(state: VoiceState, extra?: VoiceEffect[]): Step;
  /** The voice stops and the answer is held where it was. */
  hold(state: VoiceState): Step;
  /** Nobody spoke into the open take: a held answer goes on, one that waited is read, a running turn is waited for, else it listens (`anew`: in a take of its own). */
  nobodySpoke(state: VoiceState, anew: boolean): Step;
}

/** What the microphone tells the machine: none of it counts while a dictation has the microphone. */
const HEARD: ReadonlySet<VoiceEvent['type']> = new Set(['speech-start', 'end-of-speech', 'barge-in', 'stop-word', 'take-quiet']);

/** The microphone heard something while a dictation records: it was said to the box. */
export const saidToBox = (state: VoiceState, event: VoiceEvent): boolean => !!state.dictating && HEARD.has(event.type);

/** While a dictation records the person has the floor: a wait for the session is a take, which nothing is read into. */
export const aside = (step: Step, moves: Moves): Step =>
  (step.state.dictating && step.state.phase === 'waiting' ? moves.listen(step.state, step.effects) : step);

/**
 * A held answer stays held when the take changes under a dictation: the take that changed is the
 * box's, and nobody said anything to the voice. Not when the step sends what they said before it.
 */
export const holdOutlives = (step: Step): boolean => !!step.state.dictating && !step.effects.some((e) => e.type === 'send');

/** A dictation's microphone opened (`on`) or closed. */
export function dictation(state: VoiceState, on: boolean, moves: Moves): Step {
  if (on === !!state.dictating) return { state, effects: [] };
  if (on) {
    const box: VoiceState = { ...state, dictating: true };
    // What they were saying to the voice ends here, unsent (it is kept aside), and the take that opens is the box's.
    if (state.phase === 'listening') return moves.listen(box, [{ type: 'leave-take' }]);
    // An answer being read is held, not cut: it goes on when the dictation ends.
    if (state.phase === 'speaking') return moves.hold(box);
    // (A wait becomes a take: `aside`. A take being heard was said before: it goes out. Paused stays paused.)
    return { state: box, effects: [] };
  }
  const back: VoiceState = { ...state, dictating: false };
  // Nobody spoke to the voice meanwhile: a held answer goes on, one that waited is read, a turn still working is waited for, else it listens.
  return back.phase === 'listening' ? moves.nobodySpoke(back, true) : { state: back, effects: [] };
}
