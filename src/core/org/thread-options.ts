/**
 * A thread that waits on him carries his answers as options he clicks (2026-11-20, the user, on a
 * VP's thread whose summary listed A (recommended) and B while its card offered only Acknowledge:
 * "if you recommend this, why can I not just click it?").
 *
 * `options` on a thread (OrgThread.options) are read by the one reader of a choice's options
 * (ask-options.ts, the report's ask_options too): 1 to ASK_OPTIONS_MAX, kept only while the thread
 * is in needs. An agent's ask with none is refused, whatever its words: it is a field, not a reading of
 * the question. Only a fact he has to type (user_kind user_info) goes without. Pure; threads-model.ts
 * turns the errors into ThreadError.
 */
import type { AskOption } from '../user-status.js';
import { AskOptionsError, checkChoiceCount, readAskOptions } from '../ask-options.js';

/** A thread's options from a write: none for absent or [], else 1 to ASK_OPTIONS_MAX. Throws AskOptionsError. */
export function threadOptionsOf(raw: unknown): AskOption[] {
  const list = readAskOptions(raw, 'options');
  if (list.length) checkChoiceCount(list, 'options');
  return list;
}

/** The refusal's words: what to pass. */
export const NEEDS_OPTIONS_MESSAGE = 'Not handed to the user: a card that waits on him needs options, 1 to 5 buttons [{ "label": "...", "detail": "...", '
  + '"recommended": true }, ...]. One button is enough when all he does is say it is done ("I signed in"). Only a fact he has to type (user_kind user_info) goes without.';

/** Whether an ask of `kind` handed to him with `options` lacks its buttons. */
export const lacksOptions = (options: unknown, kind: unknown): boolean => kind !== 'user_info' && !(Array.isArray(options) && options.length);

export { AskOptionsError };
