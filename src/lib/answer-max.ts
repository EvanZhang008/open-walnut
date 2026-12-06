/**
 * A bound op's request whose answer an agent reads cut to a cap (ops/answer.ts): the cap, in that
 * surface's characters. A route may then read less than it would for a caller that takes all of
 * it (core/hosts/host-exec-jobs.ts: a read from an offset asks its host only for what the answer
 * can show). Only ever a hint to read less: a route never answers differently because of it.
 */
export const ANSWER_MAX_HEADER = 'x-walnut-answer-max'
