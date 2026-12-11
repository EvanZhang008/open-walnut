/**
 * The switch of the experiment `threads_card_full` (experimental.ts; card-full.ts reads cards by it),
 * and what the ops read by it. No model call path here: the ops catalog, which the CLI's fast bundle
 * takes in (tests/scripts/cli-fast-bytecode.test.ts), imports this, never card-full.ts.
 */
import { experimentCache } from '../experimental-cache.js';
import { longTextHint } from './ask-clarity.js';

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

const reasonsFlag = experimentCache('threads_card_reasons');
/**
 * The experiment `threads_card_reasons`: a card that asks him gets the reasons read (card-reasons.ts) beside the gap
 * read at its door (card-whole.ts cardNotWholeRefusal). Only with threads_card_full on: the stricter ask read is the
 * one it stands beside.
 */
export async function cardReasonsOn(): Promise<boolean> {
  return (await cardFullOn()) && (await reasonsFlag.on());
}

/**
 * The op's "long, cut it" hint on a card's summary (ask-clarity.ts longTextHint): none while the switch
 * is on. The telling asks for the whole picture up to the store's cap (card-full.ts fullNote), and the
 * op's input takes no summary past that cap, so the hint only contradicted it (2026-12-02: a card
 * rewritten as told, 805 characters, was then told to cut it). Off: today's hint.
 */
export async function summaryLengthHint(text: string | undefined): Promise<string | null> {
  return (await cardFullOn()) ? null : longTextHint(text);
}
