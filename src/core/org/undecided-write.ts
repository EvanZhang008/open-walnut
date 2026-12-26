/**
 * What a write does with a decision he has not made (the rule: undecided.ts), asked by the layer every write goes through
 * (thread-requests-write.ts withRequests). Pure but for the switch.
 */
import { eachMessageRead } from './reads-nothing.js';
import { decisionSettled, requestsOf, standingAsk, type RequestThread, type ThreadReply } from './thread-requests.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { wasAsked } from './thread-requests-replies.js';
import type { OrgThread } from './threads-model.js';
import { heldOnClose, keptDecisions, leftOpen, saysVoid, undecidedOn } from './undecided.js';

/** The same message of the agent, before a write and after it. */
const same = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);

/**
 * A decision he has not made stays through a write of the agent that says nothing of it (undecided.ts): the ones that waited
 * before it, and that it neither answered, replaced (askedHere) nor called void, are left open, whatever state it gives the
 * thread. His own words on the thread (`answer`: which they are, and what they make of it) end the one left open there; with
 * several they say not which, so each waits for its own. On a card this write opens again, a close had ended them: the agent's
 * write leaves them so (`shut`), and his words answer one as they do on an open card.
 */
export function keepUndecided(e: Edit, before: OrgThread, at: string, his: boolean, answer: { words: (since: string) => Msg | undefined; settle: (r: ThreadReply, m: Msg) => ThreadReply }): void {
  if (!eachMessageRead()) return;
  const was = new Edit(before), shut = !!before.closed, kept = shut ? heldOnClose(before) : keptDecisions(before), isVoid = shut ? !his : saysVoid(before, e.t);
  // Words of his filed here by the agent (they came by chat) are his answer as those he typed on the card are.
  const own = before.state !== 'needs' || !kept[0]?.askId || !before.askId || kept[0].askId === before.askId;
  const said = own && kept.length === 1 ? answer.words(kept[0]!.at) : undefined;
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const stood = undecidedOn(before, was.head(key)?.replies() ?? []);
    const next = replies.map((r) => {
      if (r.kind !== 'ask' || decisionSettled(r)) return r;
      if (said && same(r, kept[0]!)) return answer.settle(r, said);
      // Asked again by this very write, it has lost its mark (askedHere): the question of the card once more.
      if (isVoid && ((stood && same(r, stood)) || (kept.some((k) => same(r, k)) && (!shut || r.undecided)))) return wasAsked(r, at);
      return !his && stood && same(r, stood) && standingAsk(replies, e.t) !== r ? leftOpen(r, at) : r;
    });
    if (next.some((r, i) => r !== replies[i])) head!.set({ replies: next });
  }
}

/** `t`, closed, opened again for a message alone (news-opens-card.ts): what its close had ended stays over. Pure. */
export function withoutHeld(t: OrgThread, at: string): OrgThread {
  const held = heldOnClose(t);
  if (!held.length) return t;
  const e = new Edit(t);
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    if (replies.some((r) => held.some((k) => same(r, k)))) head!.set({ replies: replies.map((r) => (held.some((k) => same(r, k)) ? wasAsked(r, at) : r)) });
  }
  return e.t;
}

/**
 * A merge or a split takes no decision from him (undecided.ts): one that waited on the thread its message was on is left open
 * where it stands now, beside the one that thread asks.
 */
export function keepMoved(e: Edit, before: ReadonlyMap<string, OrgThread>, threadOf: ReadonlyMap<string, string>, at: string): void {
  if (!eachMessageRead() || e.t.closed) return;
  const from = [...new Set(e.msgs.map((m) => threadOf.get(m.id)))].map((id) => (id === undefined ? undefined : before.get(id))).filter((t): t is OrgThread => !!t && t.id !== e.t.id && !t.closed);
  const stood = from.flatMap((t) => requestsOf(t as unknown as RequestThread).flatMap((v) => undecidedOn(t, v.replies) ?? []));
  if (!stood.length) return;
  for (const key of e.keys()) {
    const head = e.head(key), replies = head?.replies() ?? [];
    const its = (r: ThreadReply) => r.kind === 'ask' && !decisionSettled(r) && stood.some((s) => same(s, r));
    if (replies.some(its)) head!.set({ replies: replies.map((r) => (its(r) ? leftOpen(r, at) : r)) });
  }
}
