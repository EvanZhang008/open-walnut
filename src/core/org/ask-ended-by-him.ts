/**
 * Whether his own act ended a question of the task on the card that asks it: read of the stored threads by the server
 * (thread-report-ask.ts overByHisAct) and of the page's rows above a chat (web answered-asks-here.ts overOnCard), so the two never
 * differ while the task's status still lists it. Pure, browser-safe: the page is built with it, so nothing here may reach a store.
 */
import { decisionSettled } from './decision-mark.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { hisOwnAct, validReplies } from './thread-requests.js';

/** The card of `threads` whose message that asks the question, by one of its names (`ids`), holds an act of his since `asked`; none where that is not known, or he took it back. Pure. */
export const endedByHisAct = <T extends { opener?: unknown; movedTo?: unknown; messages: readonly { at: string; via?: string; delivery?: { by?: string; state?: string } }[] }>(threads: readonly T[], ids: readonly (string | undefined)[], asked: string | undefined): T | undefined => (!asked ? undefined : threads.find((t) => !t.movedTo
  && [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).some((r) => r.kind === 'ask' && !!r.askId && ids.includes(r.askId) && decisionSettled(r) && hisOwnAct(r.acted?.how) && r.acted!.at > asked && !t.messages.some((m) => m.at === r.acted!.at && !hisOwnMessage(m)))));
