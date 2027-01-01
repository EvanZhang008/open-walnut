/**
 * His Acknowledge of a decision (decision-ack.ts) that he has answered: it would tell the task that he chose nothing, beside the
 * choice he made. A card drawn before his answer can still offer the key, and one that waits out its Undo can be overtaken by an
 * answer from another window. So the page asks this before the press goes, and every door of the server before anything is filed
 * (held-send.ts sendRefused). By the names the press gives alone, never by words. Pure, browser-safe.
 */
import type { BoxRef, PressRef } from './box-ref.js';
import { answeredByHim, validReplies, type ThreadReply } from './thread-requests.js';

/** What this reads of a thread, as it is stored or as the page has it. */
interface Card {
  state?: string; askId?: string; heldAsk?: { id?: string }; reportAsk?: { id: string; at: string }; letter?: unknown; choice?: unknown;
  opener?: object; messages: ReadonlyArray<{ id: string; replies?: unknown }>;
}
interface Named { press?: Partial<Pick<PressRef, 'ask'>> | undefined; box?: Pick<BoxRef, 're' | 'replies'> | undefined }

const sameId = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const newest = (all: readonly ThreadReply[]): ThreadReply | undefined => all.reduce<ThreadReply | undefined>((a, b) => (!a || b.at >= a.at ? b : a), undefined);

/** `r` and every asking among `all` that took its place. */
function putSince(all: readonly ThreadReply[], r: ThreadReply): ThreadReply[] {
  const out = [r];
  for (let i = 0; i < out.length; i += 1) for (const x of all) if (!!x.replaces && x.replaces === out[i]!.name && !out.includes(x)) out.push(x);
  return out;
}

/**
 * The question the press names on `t` has his answer (an option, words of his own, or an earlier Acknowledge) and asks him no more.
 * The press names it by its id, or by the box it stands in and its name there. Its newest asking counts, whichever words it was put
 * in: one asked again since his answer is his to acknowledge. A letter's or a Board choice's question is judged at its own door,
 * which knows a resend of the answer it took (follow-up-answer.ts). Pure.
 */
export function acksAnswered(t: Card, { press, box }: Named): boolean {
  if (t.letter || t.choice) return false;
  const held = [{ id: 'opener', replies: (t.opener as { replies?: unknown } | undefined)?.replies }, ...t.messages].map((m) => ({ id: m.id, asks: validReplies(m.replies as never).filter((r) => r.kind === 'ask') }));
  const everywhere = held.flatMap((m) => m.asks);
  const over = (askings: readonly ThreadReply[], id: string | undefined): boolean => {
    const last = newest([...askings, ...everywhere.filter((r) => sameId(r.askId, id))]);
    if (!last || !answeredByHim(last)) return false;
    // The card, or its task's report, asks it again and no message of the card says so yet.
    const again = (t.state === 'needs' && (sameId(t.askId, id) || sameId(t.heldAsk?.id, id))) || (sameId(t.reportAsk?.id, id) && t.reportAsk!.at > (last.acted?.at ?? ''));
    return !again;
  };
  if (!box) return !!press?.ask && over([], press.ask);
  const its = held.find((m) => m.id === box.re)?.asks ?? [], named = its.filter((r) => box.replies?.includes(r.name));
  return named.length > 0 && named.every((r) => over(putSince(its, r), r.askId));
}
