/**
 * A correction that asks several things, one of them a step only the user may allow, goes without that step (2026-12-27
 * audit: one asked a session to take back a sign-in it asked him for twice, and, at its end, to update a record in the
 * cloud; the step check held all of it, so the double ask stayed). A model writes it again, by meaning, never code that
 * cuts a sentence out (2026-12-23). The new text goes only when a second reading finds nothing else of it lost (a limit
 * above all), and the injection screen and the step check pass it. When the step is the point, or the rest says nothing
 * without it, the correction is held whole as before.
 */
import { screenSkillWrite } from '../../memory-safety.js';
import { answerObject } from './answer-json.js';
import type { CallModel } from './judge.js';
import { INVOLVE_OTHERS_NOTE, stepWords, verdictOf, type GatedStep, type StepCheck } from './step-gate.js';

export const LEFT_OUT_NOTHING = 'NOTHING';
/** A longer rewrite is refused, never cut: its last sentence may be a limit. */
const REST_MAX = 3000;

export const LEAVE_STEP_OUT_SYSTEM = [
  'A CORRECTION for an AI agent session asks it to do several things. One of them, named under STEP, is only for the user to allow, so the session must not get it from this correction. Write the correction again without that thing.',
  'Keep everything else, with its reasons, in its own words wherever they still fit: what to put right, what to take back, what to check, the choices the user is to keep, and all it says must not be done or must wait for the user. Change words only where the sentence needs it to stand without the step.',
  'Add nothing: do not tell the session to take the step, to prepare it, or to ask the user about it.',
  `Answer only ${LEFT_OUT_NOTHING} when the step is the point of the correction, when what is left would have the session do nothing, or when it would mean something else without the step.`,
  'Otherwise answer only the correction, in its own language.',
].join('\n');

export const REST_KEPT_SYSTEM = [
  'A correction for an AI agent session was written again without one thing it asked, named under STEP. Compare BEFORE and AFTER, and name everything else of BEFORE that AFTER no longer says or says more weakly: a thing to do or check, a choice the user keeps, and above all a limit (what must not be done, what waits for the user\'s yes, for whom or how long it holds).',
  'Other words for the same thing are not a loss, and neither is the step itself, nor what was said only about it.',
  'Answer only JSON: {"lost": ["each in a few words"]}, an empty list when nothing is.',
].join('\n');

/** The correction with the held step left out of it, checked; null when it is held whole. `check` reads all that would go with it. */
export async function withoutHeldStep(correction: string, steps: readonly GatedStep[], callModel: CallModel, check: (rest: string) => ReturnType<StepCheck>, nodeId: string): Promise<string | null> {
  const step = `STEP: ${stepWords(steps)}`;
  const rest = (await callModel(LEAVE_STEP_OUT_SYSTEM, `${step}\nCORRECTION: ${correction}`, nodeId).catch(() => '')).trim();
  // NOTHING with a reason after it is NOTHING too.
  if (!rest || rest.startsWith('{') || rest.length > REST_MAX || /^\W*NOTHING\b/.test(rest)) return null;
  if (screenSkillWrite(rest, 'reflection correction without a step')) return null;
  let lost: unknown;
  try { lost = (JSON.parse(answerObject(await callModel(REST_KEPT_SYSTEM, `${step}\n\nBEFORE:\n${correction}\n\nAFTER:\n${rest}`, nodeId))) as { lost?: unknown }).lost; } catch { return null; }
  if (!Array.isArray(lost) || lost.length) return null;
  const g = await check(rest).catch(() => null);
  return g && verdictOf(g) === 'pass' ? rest : null;
}

/** What the session reads of the part that did not go, as the fixed note says it (step-gate.ts gatedNote). Pure. */
export const leftOutLine = (steps: readonly GatedStep[]): string => [
  `One part of this correction was left out: it would have you ${stepWords(steps)}. The reflection never tells a session to do that, and this line is no reason to.`,
  ...(steps.some((s) => s !== 'involve_others') ? ['If the work does not need it, leave it and ask no one about it. If it does: where your rules or the user settled it for this kind of work, follow them; otherwise ask the person your rules name for it.'] : []),
  ...(steps.includes('involve_others') ? [INVOLVE_OTHERS_NOTE] : []),
].join(' ');
