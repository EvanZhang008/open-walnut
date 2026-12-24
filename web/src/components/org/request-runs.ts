/**
 * A thread's Requests and which boxes of its card make each one (experiment threads_request_response;
 * 2026-12-23, the user, of the design page: "build it like this page"). A Request is one question of his: its
 * plain line (`asks`), each time he asked it in his own words, and under each the Response of that time.
 *
 * Everything here is read, for the drawing alone: the stored requests (thread-requests.ts requestsOf), the
 * agent's word that two of them are one question (core/org/same-question.ts headsOf) or that one builds on
 * another (`followsTo`). A status, a count of what he has read and his Acknowledge go by the boxes, as before.
 * A message that is no question (his "ok, thanks", a choice he made) heads no Request and keeps its own box.
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { headsOf } from '../../../../src/core/org/same-question';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { entriesOf } from './request-view-model';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { reactsTo?: unknown; replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;

/** One Request of a thread. */
export interface RequestHead {
  /** The first message that asked it. */
  id: string;
  /** Its place among his Requests on this thread, by when each was first asked: what "Request 2" says. */
  n: number;
  /** What he asks, in the agent's one plain line; none when no agent wrote it (an older thread). */
  title?: string;
  /** How many times he asked it. */
  times: number;
  /** The Request it builds on. */
  follows?: { id: string; n: number };
}

/** The Request of each message of his that asks, by message id. Pure. */
export function requestHeads(t: OrgThread): ReadonlyMap<string, RequestHead> {
  const msgs = t.messages as readonly Msg[];
  const heads = headsOf(msgs as unknown as Parameters<typeof headsOf>[0]);
  // A message is in one request: one with no number yet is read beside its neighbours, which may have theirs.
  const stored = new Set<string>();
  const asked = entriesOf(t).map((e) => e.r.messageIds.filter((id) => !stored.has(id) && !!stored.add(id))).filter((ids) => ids.length > 0);
  // Words of his on their way are in no stored request yet: each is one of its own.
  const all = [...asked, ...msgs.filter((m) => !stored.has(m.id) && !m.reactsTo).map((m) => [m.id])];
  const byId = new Map(msgs.map((m) => [m.id, m]));
  const place = new Map(msgs.map((m, i) => [m.id, i]));
  const groups = new Map<string, { ids: string[]; times: number }>();
  for (const ids of all) {
    const head = heads.get(ids[0]!) ?? ids[0]!;
    const g = groups.get(head) ?? groups.set(head, { ids: [], times: 0 }).get(head)!;
    g.ids.push(...ids);
    g.times++;
  }
  const out = new Map<string, RequestHead>();
  const inOrder = [...groups.values()].map((g) => ({ ...g, ids: g.ids.sort((a, b) => place.get(a)! - place.get(b)!) })).sort((a, b) => place.get(a.ids[0]!)! - place.get(b.ids[0]!)!);
  inOrder.forEach(({ ids, times }, i) => {
    const title = ids.map((id) => byId.get(id)?.asks?.trim()).find(Boolean);
    const h: RequestHead = { id: ids[0]!, n: i + 1, times, ...(title ? { title } : {}) };
    for (const id of ids) out.set(id, h);
  });
  for (const h of new Set(out.values())) {
    const to = byId.get(h.id)?.followsTo;
    const on = to ? out.get(to) : undefined;
    if (on && on !== h) h.follows = { id: on.id, n: on.n };
  }
  return out;
}

/** What its head line says under its plain line: how often he asked, or that this one asks an earlier one again. Pure. */
export function askedWord(h: RequestHead, firstHere: boolean): string | null {
  if (h.times < 2) return null;
  if (!firstHere) return 'Asked again';
  return h.times === 2 ? 'Asked twice' : `Asked ${h.times} times`;
}

/** The Request a box belongs to: its first message's; none for a box of the node's words, a decision's, or words that ask nothing. */
export const headOfBox = (heads: ReadonlyMap<string, RequestHead> | null, b: { messages: ReadonlyArray<{ id: string }> }): RequestHead | undefined => heads?.get(b.messages[0]?.id ?? '');

/** The run a box stands in before the card says otherwise (drawn-open.ts): its Request's, a decision's box always its own. */
export const runOfBox = (heads: ReadonlyMap<string, RequestHead> | null, b: { key: string; kind: string; messages: ReadonlyArray<{ id: string }> }): string => (b.kind === 'decision' ? b.key : headOfBox(heads, b)?.id ?? b.key);

/** A card's line of boxes as runs: the boxes of one Request together, where the first of them stands. Pure. */
export function runsOf<X extends { b: { key: string } }>(line: readonly X[], run: (b: X['b']) => string): X[][] {
  const at = new Map<string, X[]>();
  for (const x of line) { const k = run(x.b); const r = at.get(k); if (r) r.push(x); else at.set(k, [x]); }
  return [...at.values()];
}

/** The node's words stored under a message of his, the last said; none for holding words. */
function storedUnder(m: Msg): ThreadReply | undefined {
  return (m.replies ?? []).filter((r) => r.kind !== 'working' && (r.text.trim() || r.ask?.trim())).sort((a, b) => a.at.localeCompare(b.at)).pop();
}

/**
 * A question with no answer of its own and the node's update stored under it, as one box: the question's, with
 * the update's words, its time and its Acknowledge, where the update stood. For a view whose every box stands
 * alone (the Time view: 2026-12-24, a question read "WIP" under the update that answered it). An update under a
 * question that has its answer is more news, and stays a box of its own. Pure.
 */
export function withUpdatesUnder(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const all = [...boxes.open, ...boxes.earlier];
  const under = new Map<Box, Box>();
  for (const u of all) {
    if (u.kind !== 'update' || !u.text?.trim()) continue;
    const words = flat(u.text);
    const q = all.find((b) => b.messages.length > 0 && !b.text?.trim() && !b.live && b.messages.some((m) => (byId.get(m.id)?.replies ?? []).some((r) => flat(r.text) === words)));
    if (q && !under.has(q)) under.set(q, u);
  }
  if (!under.size) return boxes;
  const asked = new Map([...under].map(([q, u]) => [u, q]));
  const put = (list: readonly Box[]): Box[] => list.filter((b) => !under.has(b)).map((u) => { const q = asked.get(u); return q ? { ...u, key: q.key, kind: 'answer', messages: q.messages, ...(q.asked ? { asked: q.asked } : {}) } : u; });
  return { ...boxes, open: put(boxes.open), earlier: put(boxes.earlier) };
}

/**
 * The read boxes with the Response each of his messages got (2026-12-23, the user's card: three of his messages opened
 * from Load earlier, none with what was answered). An answer the thread stores only as a reply under his message is that
 * message's Response, and the read update that says the same words is not drawn a second time. Pure.
 */
export function withStoredReplies(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const said = new Set<string>();
  const filled = boxes.earlier.map((b): Box => {
    if (b.text?.trim() || !b.messages.length || b.live) return b;
    const r = [...b.messages].reverse().map((m) => byId.get(m.id)).map((m) => m && storedUnder(m)).find(Boolean);
    if (!r) return b;
    const text = r.text.trim() || r.ask!.trim();
    said.add(flat(text));
    return { ...b, kind: 'answer', text, at: r.at };
  });
  if (!said.size) return boxes;
  return { ...boxes, earlier: filled.filter((b) => !(b.kind === 'update' && !b.ack && !b.unread && !!b.text && said.has(flat(b.text)))) };
}
