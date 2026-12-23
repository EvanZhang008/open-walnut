/**
 * What a turn told the person at its end, whole. A turn's result is only its last message; a turn that a Stop
 * hook's note sent on past a reply that stays in the chat (lib/hidden-from-chat.ts KEPT_AFTER_READBACK) ends on
 * the line or two it added, and its answer is that reply (`answerBefore`, SessionResultEvent) with them below it.
 *
 * 2026-12-23 review: a reader that took `result` alone put the added line in the place of the whole answer (the
 * phone's chat, the main agent's saved reply, a request's notice). Whoever keeps or shows the turn's answer reads
 * it here; guard: tests/core/shown-reply-stays-guard.test.ts.
 */
export interface TurnAnswerSource { result?: unknown; answerBefore?: unknown }

/** The turn's messages that are its answer, oldest first. */
export function turnAnswerParts(d: TurnAnswerSource): string[] {
  const before = Array.isArray(d.answerBefore) ? d.answerBefore.filter((t): t is string => typeof t === 'string') : [];
  const last = typeof d.result === 'string' ? d.result : '';
  return [...before.filter((t) => t.trim() !== last.trim()), last].filter((t) => t.trim());
}

/** The same as one text; a turn with nothing before its result gives the result as it is. */
export function turnAnswer(d: TurnAnswerSource): string {
  const parts = turnAnswerParts(d);
  return parts.length > 1 ? parts.join('\n\n') : parts[0] ?? '';
}
