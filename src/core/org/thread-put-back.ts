/**
 * What a repair brings back to the user is over: nothing on it is unread, asks him or waits for his word, and it never says he acknowledged it, for he
 * pressed nothing. One record for every such repair (thread-swept-back.ts, a whole card; thread-merged-back.ts, single messages): the time it was
 * brought back, on the card (OrgThread.putBack), and that same time as the time of each mark. So every reader that asks whether he is through with a
 * message goes by the marks it knows, an older version's too, and only the word is told apart: a mark made at a time the card was put back at is the
 * repair's (thread-status5.ts Status5.putBack). A first post, a summary and an older answer that are no reply yet have marks of another kind (OrgThread.entriesRead,
 * ThreadMessage.readAt): the record names them (`boxes`). Each message keeps its own time. Pure.
 */
import { withReads } from './thread-old-reads.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { isRaw, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ThreadReply } from './thread-requests.js';
import type { NumberMarks } from './thread-requests-write.js';
import { messageStatus, OPENER_KEY, statusItemsOf, SUMMARY_KEY, type Served5, type Status5Thread } from './thread-status5.js';
import { asStored } from './thread-step-check.js';
import { hasThreadNews, hasUnseenAnswer, seenFrom, summaryAt, summaryUnread } from './thread-view.js';
import { questionsOn } from './undecided.js';
import { deliveryOpen, knownAsReceipts, personsReply, stampLegacyReplyAt, updateThread, type OrgThread, type ThreadsFile } from './threads-model.js';

export interface PutBackMarks { replies: number; questions: number; posts: number }
type Post = 'opener' | 'description';
type Back = NonNullable<OrgThread['putBack']>;

/** `t` put back at `at` once more. */
export function withPutBack<T extends Pick<OrgThread, 'putBack'>>(t: T, at: string, more: Partial<Omit<Back, 'at'>> = {}): T {
  const { putBack: was } = t, both = (a: readonly string[] = [], b: readonly string[] = []): string[] => [...new Set([...a, ...b])];
  const boxes = both(was?.boxes, more.boxes), summary = both(was?.summary, more.summary), read = { ...more.read, ...was?.read };
  return { ...t, putBack: { at: both(was?.at, [at]), ...(boxes.length ? { boxes } : {}), ...(summary.length ? { summary } : {}), ...(more.closed ?? was?.closed ? { closed: more.closed ?? was?.closed } : {}), ...(Object.keys(read).length ? { read } : {}) } };
}
/** `r` over by the put-back at `at`. A question is over by the mark older ones have, so it says it is asked no longer. */
export function overAt(r: Raw, at: string): Raw {
  const { unread: _unread, snoozed: _snoozed, ...rest } = r;
  return { ...rest, acted: { at, how: r.kind === 'ask' ? 'legacy' : 'done' } };
}

/** He marked it unread again, or put it aside, himself: it stays just as he left it. */
export const hisOwnWait = (r: unknown): boolean => isRaw(r) && [r.unread, r.snoozed].some((x) => isRaw(x) && x.by === 'human');
/** `t` with what an agent's close took for read (thread-close-handled.ts) unread as it was: that mark keeps a card in sight, and would be undone at a reopen. */
function asBeforeItsClose(t: OrgThread): OrgThread {
  if (!t.closed?.unread) return t;
  const { unread, ...closed } = t.closed, names = new Set<unknown>(unread);
  const its = (r: Raw): boolean => isRaw(r.acted) && r.acted.how === 'done' && r.acted.at === closed.at && names.has(isOpenerCopy(r as never) ? t.opener?.id : r.id);
  return { ...withHeads(t as unknown as Raw, (h) => (repliesIn(h).some(its) ? { ...h, replies: (h.replies as Raw[]).map((r) => { const { acted: _acted, ...rest } = r; return its(r) ? rest : r; }) } : h)) as unknown as OrgThread, closed };
}

/** Of the messages on a card that were on their way when it was deleted: the user's that had never left, the user's that were in a session's queue once, and those of agents. */
export interface OnItsWay { unsent: number; queued: number; agents: number }
/**
 * `t` with nothing of it on its way any more: a message that had not reached the task then would go to it at the next sweep (thread-reply.ts), one of the
 * user's while the card is closed too, one of an agent's once it is reopened; and one that had would be told to the tasks above, late. It was read where
 * the task answered it, or opened the card whole. Else one never in a queue says it was not delivered, and one that was says it was sent: whether it was
 * read is not known. Its words whole, where the card held them cut until they were read.
 */
function nothingOnItsWay(t: OrgThread, at: string): { made: OrgThread; way: OnItsWay } {
  const way: OnItsWay = { unsent: 0, queued: 0, agents: 0 };
  const messages = t.messages.map((m) => {
    if (!m.delivery || (!deliveryOpen(m) && (m.delivery.state !== 'delivered' || m.delivery.told))) return m;
    const { whole, ...delivery } = m.delivery, { clipped, ...rest } = m, said = whole ? { ...rest, text: whole } : { ...rest, ...(clipped ? { clipped } : {}) };
    if (!deliveryOpen(m)) return { ...said, delivery: { ...delivery, told: true } };
    if (m.answer || delivery.seen || m.replies?.length) return { ...said, delivery: { ...delivery, state: 'delivered' as const, at, told: true } };
    const queued = !!delivery.queued || !!delivery.earlierRows?.length;
    way[!personsReply(m) ? 'agents' : queued ? 'queued' : 'unsent']++;
    return { ...said, delivery: { ...delivery, ...(queued ? { state: 'sent' as const } : { state: 'dropped' as const }), at } };
  });
  return { made: messages.some((m, i) => m !== t.messages[i]) ? { ...t, messages } : t, way };
}

/** `t`, a closed card, after the user's own reopen of it, as the store writes that (threads-store.ts patchThread). `marks`: the next numbers of its node, where they matter. */
function afterHisReopen(t: OrgThread, now: number, node = String(t.by ?? '').replace(/^task:/, ''), marks?: NumberMarks): OrgThread {
  const at = new Date(now).toISOString(), before: ThreadsFile = { version: 1, taskId: node, threads: [t] };
  return asStored(before, updateThread(before, t.id, { reopen: true }, 'human', at).file, at, marks).threads.find((x) => x.id === t.id)!;
}
const sameReply = (a: { id?: unknown; name?: unknown; at?: unknown }, b: typeof a): boolean => (a.id !== undefined && b.id !== undefined ? a.id === b.id : a.name === b.name && a.at === b.at);
/** A card after the user's own reopen of it (`then`), and what it would have him read or answer there: what he left so himself (`his`), and the rest. */
interface Shows { then: OrgThread; his: Served5[]; rest: Served5[]; /** A question that waits and no status shows. */ asked: ThreadReply[] }
export function showsReopened(t: OrgThread, now: number, node?: string, marks?: NumberMarks): Shows {
  const then = afterHisReopen(t, now, node, marks), out: Shows = { then, his: [], rest: [], asked: [] };
  for (const x of statusItemsOf(then as unknown as Status5Thread)) {
    if (x.item.author !== 'node' || messageStatus(x.item, now) === 'acknowledged') continue;
    (hisOwnWait(x.reply?.r) || ((x.post !== undefined || x.reply?.r.from === 'opener') && hisOwnWait(then.opener)) ? out.his : out.rest).push(x);
  }
  const shown = [...out.his, ...out.rest].flatMap((x) => x.reply?.r ?? []);
  out.asked = questionsOn(then).filter((q) => !shown.some((r) => sameReply(r, q)) && !hisOwnWait(q));
  return out;
}
/** What no mark of the put-back ends: a message of that kind would be unread or asked after a reopen, `card_question` by the card's state; an `older_` one is unread by the marks from before the replies alone, and the page, which reads each message by itself, does not show it. */
export type Unended = 'question' | 'card_question' | 'reply' | 'answer' | 'first_post' | 'summary' | 'older_answer_mark' | 'older_summary_mark';
/** Closed while it asked: a reopen asks it anew, also one his close had ended (the store gives it a new id then). Not one he put aside himself. */
const stillAsks = (made: OrgThread, s: Shows): boolean => made.state === 'needs' && !s.his.some((x) => x.item.decision);
/** What of `s` is the put-back's to end, and whether `made` is unread by its older marks still. */
const left = (made: OrgThread, s: Shows): Unended[] => [...new Set<Unended>([
  ...s.rest.map(({ item, reply, boxes = [], post }): Unended => (item.decision || reply?.r.kind === 'ask' ? 'question' : boxes.includes(SUMMARY_KEY) || reply?.r.from === 'summary' ? 'summary' : boxes.includes(OPENER_KEY) || reply?.r.from === 'opener' || post !== undefined ? 'first_post' : reply ? 'reply' : 'answer')),
  ...(s.asked.length ? ['question' as const] : []), ...(stillAsks(made, s) ? ['card_question' as const] : []),
  ...(s.his.length ? [] : [...(hasUnseenAnswer(made) ? ['older_answer_mark' as const] : []), ...(hasThreadNews(made) && !hasUnseenAnswer(made) ? ['older_summary_mark' as const] : [])]),
])];

/** `made` with what `s` found over; `made` itself when nothing more can be ended. `seen`: what was ended so far, each once. */
function ended(made: OrgThread, s: Shows, at: string, seen: Map<string, keyof PutBackMarks>, numbered: boolean): OrgThread {
  const { then } = s, filed = (): OrgThread => ({ ...made, ...(then.opener ? { opener: then.opener } : {}), messages: then.messages, ...(then.nextN !== undefined ? { nextN: then.nextN } : {}) });
  const files = (numbered || made.messages.every((m) => m.req !== undefined)) && storedReplies(then as unknown as Raw).length > storedReplies(made as unknown as Raw).length;
  const stored = storedReplies(made as unknown as Raw), over = new Set<unknown>(), posts = new Set<Post>(), readAt = new Map<string, string>();
  const own = (r: ThreadReply | undefined): Raw | undefined => r && stored.find((x) => !x.acted && sameReply(x, r));
  const asks = stillAsks(made, s);
  // A question only the card holds: the reopen files it as the message it was, and so it is kept here, to say that it is over.
  // One a message of the card asks already, which his close had ended, would stand there twice.
  const asksIt = (q: ThreadReply): boolean => stored.some((r) => sameReply(r, q) || (r.kind === 'ask' && (r.askId && q.askId ? r.askId === q.askId : (r.ask ?? r.text) === (q.ask ?? q.text))));
  if (files && s.rest.some((x) => x.reply?.r.kind === 'ask' && !asksIt(x.reply.r))) return filed();
  for (const { key, item, reply, boxes = [], post } of s.rest) {
    const question = !!item.decision || reply?.r.kind === 'ask', its = own(reply?.r);
    seen.set(key ?? post ?? boxes.join(), question ? 'questions' : its || reply?.r.from === 'answer' || boxes.some((b) => b.startsWith('tm-')) ? 'replies' : 'posts');
    if (its) { over.add(its); continue; }
    if (boxes.includes(SUMMARY_KEY) || reply?.r.from === 'summary') posts.add('description');
    if (boxes.includes(OPENER_KEY) || reply?.r.from === 'opener' || post !== undefined) posts.add('opener');
    for (const m of made.messages) if (boxes.includes(m.id) && m.answer && m.readAt !== at) readAt.set(m.id, at);
  }
  for (const q of s.asked) { seen.set(q.id ?? q.name, 'questions'); const its = own(q); if (its) over.add(its); }
  // The marks of before the replies: an answer and a summary can be unread by them alone.
  if (!s.rest.length && !s.asked.length && !asks) {
    // One he had read before the answer came is as unread there as one never read.
    for (const m of made.messages) if (m.answer && !(m.readAt && m.readAt >= seenFrom(m.answer)) && !m.replies?.some(hisOwnWait)) readAt.set(m.id, at);
    for (const k of ['opener', 'description'] as const) posts.add(k);
  }
  const fresh = [...posts].filter((k) => (k === 'opener' ? !!made.opener && made.entriesRead?.opener !== made.opener.at : made.entriesRead?.description !== (summaryAt(made) ?? made.updatedAt)));
  if (over.size || readAt.size || fresh.length || asks) {
    const was = readAt.size ? knownAsReceipts(made) : made;
    const next = read(withHeads(was as unknown as Raw, (h) => (repliesIn(h).some((r) => over.has(r)) ? { ...h, replies: (h.replies as Raw[]).map((r) => (over.has(r) ? overAt(r, at) : r)) } : h)) as unknown as OrgThread, at, readAt, new Set(fresh));
    // The question of a card is asked by its state; its words stay on it.
    return asks ? { ...next, state: 'answered' } : next;
  }
  // Nothing stored says it yet: the reopen files it, an answer no message says. It is filed here, and is over with the rest.
  return files ? filed() : made;
}

/** `t` with these answers and posts read at `at`, by the put-back. */
function read(t: OrgThread, at: string, readAt: ReadonlyMap<string, string>, posts: ReadonlySet<Post>): OrgThread {
  const summary = summaryAt(t) ?? t.updatedAt, entries = { ...(posts.has('opener') && t.opener ? { opener: t.opener.at } : {}), ...(posts.has('description') ? { description: summary } : {}) };
  // When he had read an older answer, or an older summary, is kept beside the new mark.
  const had = Object.fromEntries([...t.messages.flatMap((m) => (readAt.has(m.id) && m.readAt && m.readAt !== at ? [[m.id, m.readAt] as const] : [])), ...(['opener', 'description'] as const).flatMap((k) => { const was = t.entriesRead?.[k]; return entries[k] && was && was !== entries[k] ? [[k, was] as const] : []; })]);
  return withPutBack(withReads(t, { readAt, entries }), at, { boxes: [...(entries.opener ? [OPENER_KEY] : []), ...readAt.keys()], summary: entries.description ? [entries.description] : [], read: had });
}

/**
 * `t`, a closed card of `node` that comes back at `at`, with all over that would be unread or asked once he reopened it, but for what he left so himself. What that is, is
 * told one way: his own reopen is run on the card in memory (afterHisReopen), what it then shows him is ended on the closed card, and it is run again until it shows
 * nothing more. `numbers`: the next numbers of the node, for a card that has none yet; without them such a card keeps what only the reopen would file. `stuck`: what no mark ends; `his`: what he marked unread again or put aside;
 * `way`: what was on its way, and does not go now.
 */
export function putBackOver(t: OrgThread, at: string, now: number, node?: string, numbers?: NumberMarks): { made: OrgThread; marks: PutBackMarks; stuck: Unended[]; his: number; way: OnItsWay } {
  const seen = new Map<string, keyof PutBackMarks>(), marks: PutBackMarks = { replies: 0, questions: 0, posts: 0 };
  const { holds: _holds, ...card } = t, { made: still, way } = nothingOnItsWay(asBeforeItsClose(card), at);
  // A summary from before summaries had a time gets the one his reopen would give it: the mark that it is read is by that time.
  const [timed] = stampLegacyReplyAt({ version: 1, taskId: node ?? '', threads: [still] }).threads as [OrgThread];
  // One he had read himself stays read by him: his mark goes with the time.
  const his = still.entriesRead?.description && timed.replyAt && !summaryUnread(still) && summaryUnread(timed), dated = his ? { ...timed, entriesRead: { ...timed.entriesRead, description: timed.replyAt } } : timed;
  let made = withPutBack(dated, at, t.closed ? { closed: t.closed.at } : {}), shows = showsReopened(made, now, node, numbers);
  for (let turn = 0; left(made, shows).length && turn < 8; turn++) {
    const next = ended(made, shows, at, seen, !!numbers);
    if (next === made) break;
    made = next; shows = showsReopened(made, now, node, numbers);
  }
  for (const k of seen.values()) marks[k]++;
  return { made, marks, his: shows.his.length, way, stuck: left(made, shows) };
}
