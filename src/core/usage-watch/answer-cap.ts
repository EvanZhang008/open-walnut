/**
 * The cap an op's answers are held to (ops/answer.ts answerPolicy): the only limit a watch that names
 * none judges by, so there is no second number to drift from it. A fixed 20,000 stood in the watch,
 * under the 23,000 and 24,000 of 13 ops: watch uw-413bcfa2-e96 failed op:browser on a right answer of
 * 20,921 characters (2026-12-28).
 *
 * Each call is compared as it is recorded (record.ts), against the cap the op had then, and counted
 * (Agg.overOwn): a ship that lowers a cap is not failed by the answers from before it, and an hour an
 * older version wrote, whose sizes hold a refusal's words and the notes added after the cap, has no count.
 */
import { getOp } from '../../ops/registry.js'
import { ANSWER_CEILING_CHARS, answerPolicy } from '../../ops/answer.js'

/** `op`'s own cap; the most any op may answer for one not registered now (its plugin is off). */
export function answerCapOf(op: string): number {
  const known = getOp(op)
  return known ? answerPolicy(known).max : ANSWER_CEILING_CHARS
}
