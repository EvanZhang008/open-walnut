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
import { AskOptionsError, checkChoiceCount, readAskOptions } from '../ask-options.js';

/** A thread's options from a write: none for absent or [], else 1 to ASK_OPTIONS_MAX. Throws AskOptionsError. */
export function threadOptionsOf(raw: unknown): AskOption[] {
  const list = readAskOptions(raw, 'options');
  if (list.length) checkChoiceCount(list, 'options');
  return list;
}

export { AskOptionsError };
