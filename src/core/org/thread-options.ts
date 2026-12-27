/**
 * A thread that waits on him carries his answers as options he clicks (2026-11-20, the user, on a
 * VP's thread whose summary listed A (recommended) and B while its card offered only Acknowledge:
 * "if you recommend this, why can I not just click it?").
 *
 * `options` on a thread (OrgThread.options) are read by the one reader of a choice's options
 * (ask-options.ts, the report's ask_options too): 1 to ASK_OPTIONS_MAX, kept only while the thread
 * is in needs. A card with none is written all the same: he answers it in words. Pure; threads-model.ts
 * turns the errors into ThreadError.
 */
import type { AskOption } from '../user-status.js';
import { AskOptionsError, checkChoiceCount, readAskOptions, recommendedFirst } from '../ask-options.js';
import { unmarked } from '../../lib/card-question.js';

/**
 * A thread's options from a write: none for absent or [], else 1 to ASK_OPTIONS_MAX. Throws AskOptionsError. A label that
 * says "(recommended)" is the pick (2026-12-27: he pressed "Oak (recommended)" and his own sentence in the chat said the
 * mark): it goes into the option's own field, as a card line's does (lib/card-question.ts choicesRead).
 */
export function threadOptionsOf(raw: unknown): AskOption[] {
  const list = readAskOptions(raw, 'options');
  if (list.length) checkChoiceCount(list, 'options');
  const picked = list.some((o) => o.recommended);
  return recommendedFirst(list.map((o) => {
    const label = unmarked(o.label);
    // Two choices of one name are told apart by the mark alone: it stays.
    if (!label || label === o.label || list.some((x) => x !== o && x.label === label)) return o;
    return { ...o, label, ...(picked ? {} : { recommended: true }) };
  }));
}

export { AskOptionsError };
