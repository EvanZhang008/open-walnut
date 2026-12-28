/**
 * What his words typed in a box of a card reply to: the whole Request that box is in, as the card draws it
 * (request-groups.ts), never only the message they name (2026-12-28, the user: "everything should auto acknowledge, because
 * I replied already"). Each message of the node that stood there when he sent is read by them, each decision that waits there
 * is answered by them as by words typed in its own field (the one whose option they name holds that pick), and what came after his
 * words is his to read. Another Request of the thread is not touched. Words that are only the name of an option are the press
 * of it: they answer that question alone and leave the rest, as a press does. An option two of them offer picks none (OnQuestion.several).
 *
 * Asked by the write of his words (threads-model.ts fileMessage, for the old read marks and the state), by the requests
 * layer (thread-requests-write.ts boxReplies, boxAsk), and by the page before the server answers (web thread-drawn-now.ts).
 *
 * None, so these act as they did: his "ok, thanks", an option alone in the field of its own decision, a Branch out, words
 * an agent or an automation wrote, and words in no box of a Request (the chat, the thread as a whole, the summary alone). Pure.
 */
import { BRANCH_OUT } from './box-ref.js';
import { readsAsPlainReaction } from './plain-reaction.js';
import { requestGroups } from './request-groups.js';
import { actMarked, personsReply } from './thread-answer-facts.js';
import type { ThreadMessage } from './thread-message-types.js';
import { choicesOf } from './thread-ask-choices.js';
import { pickedIn } from './thread-picked.js';
import { pickedAlone } from './thread-repick.js';
import { askStands, requestsOf, standingAsk, type RequestThread, type ThreadReply, type ThreadRequestView } from './thread-requests.js';

type Said = Pick<ThreadMessage, 'at' | 'text' | 'via' | 'images' | 'delivery' | 're' | 'reReplies' | 'replyTo' | 'chose' | 'act' | 'onQuestion' | 'beside'>;
type On = RequestThread & { state?: string; askId?: string };

/** `m` is one option of `r`, and nothing more. */
const alone = (r: ThreadReply, m: Said): boolean => pickedAlone(m, choicesOf(r).map((c) => c.label), r.ask);

/** The requests of `t`, as it was before his message `m`, that are the Request `m` replies to; `field`: the decision whose own field he typed it in. */
function repliedTo(t: On, m: Said): { its: ThreadRequestView[]; field?: ThreadReply } {
  if (!(m.re || (m.chose && m.via === 'follow-up')) || !personsReply(m) || actMarked(m) || m.reReplies?.includes(BRANCH_OUT) || (!m.images?.length && readsAsPlainReaction(m.text))) return { its: [] };
  const all = requestsOf(t).filter((q) => q.no !== undefined);
  // The question of the card's own field, which names no box; else the one message or the box he wrote under.
  const asks = m.re ? undefined : decisionsIn(all, t).find((w) => w.own), named = asks?.r.id ?? m.replyTo?.id;
  const home = asks?.q ?? (named ? all.find((q) => q.replies.some((r) => r.id === named)) : undefined) ?? all.find((q) => (m.re === 'opener' ? !q.messageIds.length && q.from !== 'person' : !!m.re && q.messageIds.includes(m.re)));
  const own = asks?.r ?? home?.replies.find((r) => r.kind === 'ask' && m.reReplies?.includes(r.name));
  if (!home || (own && alone(own, m))) return { its: [] };
  const ids = new Set(requestGroups(t).find((g) => g.ids.some((id) => home.messageIds.includes(id)))?.ids);
  return { its: all.filter((q) => q === home || q.messageIds.some((id) => ids.has(id))), ...(own ? { field: own } : {}) };
}

/** A decision that waits on him; `own`: the one the thread itself waits on, not another left open on it. */
export interface WaitingAsk { q: ThreadRequestView; r: ThreadReply; own: boolean }

/** `r` stood on the card when he sent at `at`: said by then, and there by then (a turn's end is filed later than it was said). */
export const stoodAt = (r: Pick<ThreadReply, 'at' | 'filedAt'>, at: string): boolean => r.at <= at && r.filedAt <= at;

/** The decisions that wait in `its` and stood there at `at`: the thread's own first, then the newest. */
function decisionsIn(its: readonly ThreadRequestView[], t: On, at?: string): WaitingAsk[] {
  const waits = its.flatMap((q) => q.replies.flatMap((r) => (askStands(r, t) && (!at || stoodAt(r, at)) && (r === standingAsk(q.replies, t) || (r.undecided && r.keptOpen)) ? [{ q, r, own: t.state === 'needs' && (r.askId ?? null) === (t.askId ?? null) }] : [])));
  return waits.sort((a, b) => Number(b.own) - Number(a.own) || b.r.at.localeCompare(a.r.at));
}

/** What his message `m` does in the Request it was typed in, the card as it was before it. `reads`: its requests, all read. `ends`: the decisions it answers. `several`: two of them offer the option it names, and his box says neither, so it is the pick of none (OnQuestion.several). */
export interface Handled { reads: ThreadRequestView[]; ends: WaitingAsk[]; several?: true }
export function handledBy(t: On, m: Said): Handled {
  const { its, field } = repliedTo(t, m), waits = decisionsIn(its, t, m.at);
  const pressed = waits.filter(({ r }) => alone(r, m)), named = waits.filter(({ r }) => pickedIn(r, m));
  // Typed in the field of another, it answers that one too, in words.
  if (pressed.length === 1) return { reads: [], ends: waits.filter((w) => w === pressed[0] || w.r.id === field?.id) };
  // One option never answers two questions: in the field of one it is that one's, and the other waits.
  if (named.length > 1) return field && pickedIn(field, m) ? { reads: its, ends: waits.filter((w) => w.r.id === field.id || !named.includes(w)) } : { reads: its, ends: waits, several: true };
  return { reads: its, ends: waits };
}
