/** threads_card_stream: the text of a turn outside its pairs (moved out of reply-card.ts, which keeps under 500 lines). */
import { readTurnBlocks } from '../../lib/card-turn-blocks.js';
import { readNamesThread, turnReplyTexts, turnTextOutsidePairs } from '../../lib/card-turn.js';
import { cardStreamNow } from './card-stream-switch.js';
import { cardReadNow } from './card-read-now.js';

/**
 * The text outside every part of a turn whose lines are its threads' words (ReplyTurn.unpaired): one
 * that opened its threads' words (threads_card_stream), or, with the reply as the card, one whose lines
 * name a thread, by the test the whole-reply rule uses (thread-answer-rows.ts turnNamesThreads: then no
 * reply row is anyone's whole answer). Of plain end lines that is the words after the last line. Only of
 * the turn's last message: what it says between its tool calls ("Let me read the plan first") is no answer
 * to him. None else: the reply is read whole as before.
 */
export function unpairedOf(input: { reply: string | undefined; replies?: readonly string[]; settledOnly?: boolean }): string | undefined {
  if (input.settledOnly) return undefined;
  const { reads, texts, of } = readTurnBlocks(turnReplyTexts(input), cardReadNow());
  const last = of.indexOf(of.at(-1)!);
  const opened = cardStreamNow() && reads.some((r) => r.opens?.length);
  return opened || reads.some(readNamesThread) ? turnTextOutsidePairs(reads.slice(last), texts.slice(last)) : undefined;
}
