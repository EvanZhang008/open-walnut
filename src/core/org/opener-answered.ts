/**
 * The first post of a thread is a question he answered: his answer read it, whatever the time between the two.
 *
 * A post he acts on within the time it takes to read it stays unread (thread-view.ts readAfter), which is right for
 * words he may not have seen. A question he picked an option of, or wrote an answer to, he has seen: it came back as
 * "Need you to read", without its options, once the page was read again (2026-12-24). The question and the post are
 * one message when one write stored both (the same moment). It ended by his answer: his choice, or a message of his
 * between the question and its end. One the node took back itself is no answer of his, nor is a reply another task
 * sent in his place, nor words of his a merge brought in from another thread: he answered neither here. Pure.
 */
import { personsReply } from './thread-answer-facts.js';

interface AskReply { kind?: string; at?: string; acted?: { at?: string; how?: string; ended?: true } }

export function openerAnswered(t: { opener?: { at: string }; messages: ReadonlyArray<Parameters<typeof personsReply>[0] & { at: string; mergedFrom?: string }> }): boolean {
  const o = t.opener as { at: string; replies?: unknown } | undefined;
  if (!o || !Array.isArray(o.replies)) return false;
  const ask = (o.replies as AskReply[]).find((r) => r?.kind === 'ask' && r.at === o.at);
  const end = ask?.acted;
  if (!end) return false;
  return end.how === 'choice' || !!end.ended || t.messages.some((m) => personsReply(m) && !m.mergedFrom && m.at >= o.at && !!end.at && m.at <= end.at);
}
