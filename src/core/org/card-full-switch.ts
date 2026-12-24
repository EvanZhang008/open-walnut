/**
 * The switch of the experiment `threads_card_full` (experimental.ts; card-full.ts reads cards by it),
 * and what the ops read by it. No model call path here: the ops catalog, which the CLI's fast bundle
 * takes in (tests/scripts/cli-fast-bytecode.test.ts), imports this, never card-full.ts.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_card_full');
/** The experiment, read from the config now. */
export const cardFullOn = flag.on;
/** The value last read (a store lock may not await; the prompt builder: sessions/prompt-inputs.ts sets it). */
export const cardFullNow = flag.now;
export const setCardFull = flag.set;

const askFlag = experimentCache('threads_ask_is_needs');
/**
 * The experiment `threads_ask_is_needs`: an answered card the card read reads (card-full.ts readAnswered) gets one more
 * read of its own (card-ask.ts), whether its own words ask him to decide or give something the work waits on. Only with
 * threads_card_full on: with it off no card is read at all.
 */
export async function askIsNeedsOn(): Promise<boolean> {
  return (await cardFullOn()) && (await askFlag.on());
}
