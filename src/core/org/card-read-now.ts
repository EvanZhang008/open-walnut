/**
 * How the server reads a reply's card lines now: the one source of the read options every server
 * reader passes (lib/card-tag.ts CardReadOptions), so an attribute a switch allows is read by all of
 * them alike (review of stage 3a, M2: readers that built their options by hand read a line with
 * `continues`, `replaces` or `under` as broken while the turn's end wrote it). `reply` is the
 * caller's: some readers read by pairs whatever threads_reply_is_card says (the turn's words, the live
 * card's text outside its pairs). tests/core/org/card-read-opts-guard.test.ts fails on a reader that
 * builds its own.
 *
 * A page that reads lines only to hide or show them (no write follows) reads every attribute a
 * switch may allow: CARD_SHOW_READ, in lib/card-tag.ts. The live card (lib/card-stream.ts, only the web
 * reads it) reads the same by pairs: CARD_STREAM_READ.
 */
import type { CardReadOptions } from '../../lib/card-tag.js';
import { threadsLayersNow } from './thread-layers.js';
import { followUpJoinsNow } from './thread-layers-switch.js';
import { replySaidNow } from './reply-said-switch.js';
import { requestResponseNow } from './request-response-switch.js';

/**
 * The read options of a server reader now: `under` (threads_layers), `said` (threads_reply_said), `request` (threads_request_response), `underApart`
 * (threads_followup_joins), the caller's `reply`, and `mergeCloses` and `mergeRides` (lib/card-merge-line.ts) always (lib/card-pairs.ts: a merge line in its
 * target's open words closes that pair when no later line of the target does; the live card waits for the phone).
 */
export function cardReadNow(reply: boolean): CardReadOptions {
  return { under: threadsLayersNow(), reply, said: replySaidNow(), ...(requestResponseNow() ? { request: true } : {}), ...(followUpJoinsNow() ? { underApart: true } : {}), mergeCloses: true, mergeRides: true };
}
