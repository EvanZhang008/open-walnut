/**
 * Only the chat agent files the user's messages; Walnut only proposes, because a separate Walnut step
 * could move a message the agent already filed correctly to another thread. This applies to everyone
 * (formerly the experiment threads_agent_files). Which thread a user's chat message belongs to is the
 * agent's word: its reply's card lines, thread_create, thread_update, thread_split.
 * Time decides nothing, and a chat message stays chat until the agent opens or joins a thread for it
 * (thread-chat-first.ts).
 *
 * Every place where Walnut itself would put the user's words somewhere asks here:
 *  - threads-model.ts fileMessage: none of his words goes to a card he did not name, whatever they say.
 *  - status-thread-title.ts: a thread holding the user's words is never merged by an answer's title (`hasHisMessage`).
 *  - The Stop check's exemption of the user's held chat (`owesNoLine`).
 * Guard: tests/core/org/thread-followup-joins-doors-guard.test.ts. No store import here: the model imports this.
 */
import type { OrgThread } from './threads-model.js';

/**
 * A thread holding a message of his, or one his message opened. Any message counts: a thread's
 * messages are only ever his words as filed (thread-capture.ts; an agent's reply on his card is his
 * action too), and the per-message rule (is it his) needs the write's own
 * `posted` ids, which a later read does not have. Pure.
 */
export const hasHisMessage = (t: Pick<OrgThread, 'messages' | 'opened'>): boolean => t.messages.length > 0 || t.opened?.by === 'him';

/**
 * A chat-only thread owes no card line: the Stop check's "your reply holds no card line for thread ..."
 * hold skips it, as a reply that leaves his message as chat is a whole answer. Pure.
 */
export const owesNoLine = (t: Pick<OrgThread, 'forNow' | 'chatOnly'>): boolean => !!t.forNow && !!t.chatOnly;
