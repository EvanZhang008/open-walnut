/** threads_card_stream: the text of a turn outside its pairs (moved out of reply-card.ts, which keeps under 500 lines). */
import { readCardTurn, turnReplyTexts, turnTextOutsidePairs } from '../../lib/card-turn.js';
import { cardStreamNow } from './card-stream-switch.js';
import { cardReadNow } from './card-read-now.js';
import { replyIsCardNow } from './reply-is-card-switch.js';

/** The text outside every pair of a turn that opened its threads' words (ReplyTurn.unpaired); none else. */
export function unpairedOf(input: { reply: string | undefined; replies?: readonly string[]; settledOnly?: boolean }): string | undefined {
  if (input.settledOnly || !cardStreamNow()) return undefined;
  const reads = readCardTurn(turnReplyTexts(input, replyIsCardNow()), cardReadNow(true));
  return reads.some((r) => r.opens?.length) ? turnTextOutsidePairs(reads) : undefined;
}
