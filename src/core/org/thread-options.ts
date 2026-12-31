/**
 * A thread that waits on the user carries the possible answers as options to click, so a recommended
 * answer can be picked straight from the card. Options listed only in the summary would leave the card
 * with nothing but Acknowledge.
 *
 * `options` on a thread (OrgThread.options) are read by the one reader of a choice's options
 * (ask-options.ts, the report's ask_options too): 1 to ASK_OPTIONS_MAX, kept only while the thread
 * is in needs. A card with none is written all the same: it is answered in words. Pure; threads-model.ts
 * turns the errors into ThreadError.
 */
import type { AskOption } from '../user-status.js';
import { AskOptionsError, checkChoiceCount, readAskOptions, recommendedFirst } from '../ask-options.js';
import { plainLabels } from '../../lib/card-question.js';

/**
 * A thread's options from a write: none for absent or [], else 1 to ASK_OPTIONS_MAX. Throws AskOptionsError. A label that
 * says "(recommended)" is the pick: the mark goes into the option's own field, as a card line's does (lib/card-question.ts
 * choicesRead), because a pressed label is sent as the user's own answer and must not carry the mark.
 */
export function threadOptionsOf(raw: unknown): AskOption[] {
  const list = readAskOptions(raw, 'options');
  if (list.length) checkChoiceCount(list, 'options');
  const picked = list.some((o) => o.recommended);
  const plain = plainLabels(list.map((o) => o.label));
  return recommendedFirst(list.map((o, i) => (plain[i] === o.label ? o : { ...o, label: plain[i]!, ...(picked ? {} : { recommended: true }) })));
}

/** A write's choices as they would be stored, to be compared with the stored ones; as they came where no write takes them. Pure. */
export function optionsAsStored(raw: unknown): unknown {
  try { return threadOptionsOf(raw); } catch { return raw; }
}

export { AskOptionsError };
