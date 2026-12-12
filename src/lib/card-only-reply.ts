/**
 * A reply made of nothing but thread card lines (lib/card-tag.ts): what a session writes when Walnut
 * sent a missing card line back, or a turn that ends on its card alone. The history parser draws no
 * row for it (its lines fold into the reply before it), so its message id is never a history row.
 *
 * One rule for both sides that must agree on it: the parser (core/history-parse.ts) and the
 * stream-convergence sentinel (core/observability/stream-convergence.ts), which would otherwise
 * call every such reply "streamed but never saved" (2026-12-12: 65 warnings and 2 user alarms in
 * two days, every one of them a card-only reply that was in the transcript).
 */
import { hasCardLine } from './card-tag.js';
import { splitInternalLines } from './internal-lines.js';

/** `split`: the caller's splitInternalLines(text), when it has one already. */
export function isCardOnlyReply(text: string, split: { text: string } = splitInternalLines(text)): boolean {
  return !split.text && hasCardLine(text);
}
