/**
 * A merge taken back (Organize's Split back): the thread a merge merged away is a thread again, under
 * its own id, and the thread it went into gives back what the merge brought in. Before (2026-12-23,
 * QA): the messages went out into a NEW thread, so the card that came back had another id and no
 * summary, and the closed record of the merged one stayed in Closed beside it, two cards of one title.
 *
 * One rule, in one pure step (unmergeThread), so the caller writes it once under the node's lock:
 *  - the messages the merge brought in (`mergedFrom`) leave the kept thread, as they are now (an
 *    answer or a read mark they got since goes with them), each with the merge's own marks off and
 *    the ones it carried before the merge back on;
 *  - the merged thread's record becomes the live thread again, in its place: what the merge kept on
 *    the record (thread-merged-record.ts MergeKept `from`: its summary and latest line, its first
 *    post, its state, its read marks, its numbers) with those messages. A record of a merge made
 *    before the record kept that gives back its id, title, state and messages; its summary went
 *    into the kept thread's words at the merge and is not taken out of them: the node's next write
 *    gives the thread a summary again. With no record left (swept after its week), the thread is
 *    made new under the same id from its messages;
 *  - the kept thread gets each field the merge changed back as it was, only while that field still
 *    reads as the merge left it (MergeKept `into`), in the groups that belong together (withFieldsBack:
 *    a summary whole, the state only with its summary): a summary, a state or a watch written since
 *    stays. The ids the merge put under it (`was`) go back with the merged thread, and so do the
 *    marks of the turns that wrote it (`turnWrites`) the kept thread did not hold before;
 *  - a first post of the merged thread that the merge filed on the kept thread as a reply
 *    (thread-message-numbers.ts carryFirstPosts) comes off it: it is the thread's first post again,
 *    once, with his act on it;
 *  - the thread that came back is marked split out (`splitOut`), as every thread someone took out
 *    is: the pair is not proposed or joined again by a check;
 *  - the threads that hung under the merged one hang under it again;
 *  - a later merge into the same kept thread whose record remembers this merge's value as "before"
 *    remembers the value before this merge instead, so two merges are taken back in either order.
 * Message numbers are the write layer's (thread-message-numbers.ts: a message that comes home takes
 * its own number back). Pure.
 */
import { keptSig, mergedAway, type KeptField, type MergeKept } from './thread-merged-record.js';
import { branchesAfterUnmerge } from './thread-layers.js';
import { fallbackTitle, ThreadError, threadIdNow, withoutMessages, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';

/** `taken`: ids of replies this step took off on purpose (the merged thread's first post, filed on the kept thread by the merge). */
export interface Unmerged { file: ThreadsFile; thread: OrgThread; messages: string[]; into: string; taken: string[] }

export interface UnmergeOptions {
  /** The merged thread's title where no record of it is left (the Organize record's). */
  title?: string;
  lang?: Parameters<typeof fallbackTitle>[1];
}

type Fields = Record<string, unknown>;

/** The fields that are one summary: its words, their time and writer, its parts, its note, its latest line. They go back together or not at all. */
const SUMMARY_FIELDS: ReadonlySet<string> = new Set([
  'reply', 'replyAt', 'reply_by', 'reply_sid', 'reply_host', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'seenNote',
  'latest', 'latest_at', 'latestCut', 'wordsOver', 'lineReplyAt', 'compact',
]);

/**
 * `t` with the fields the merge changed (`kept`) given their value before, each only while it still
 * reads as the merge left it, and in the groups that belong together: the summary's fields go back
 * only when every one of them still reads so (never old words under a new time or writer), and the
 * state goes back only with its summary, on a thread nothing was said on since the merge (`mergedAt`):
 * a summary the node wrote since keeps the state it wrote it in. A list field (its tasks, the marks
 * of the turns that wrote it) that changed since gives back only the items the merge added. Pure.
 */
function withFieldsBack(t: OrgThread, kept: Record<string, KeptField>, from: Fields, mergedAt: string): OrgThread {
  const next = { ...t } as unknown as Fields;
  const stands = (k: string): boolean => keptSig(next[k]) === kept[k]!.left;
  const keys = Object.keys(kept).filter((k) => k !== 'state');
  const summaryBack = keys.filter((k) => SUMMARY_FIELDS.has(k)).every(stands) && !(t.replyAt && t.replyAt > mergedAt);
  const since = t.messages.some((m) => m.at > mergedAt || (m.answer?.at ?? '') > mergedAt);
  const back = keys.filter((k) => (SUMMARY_FIELDS.has(k) ? summaryBack : stands(k)));
  if (kept.state && stands('state') && summaryBack && !since) back.push('state');
  for (const k of back) { const f = kept[k]!; if (f.was === undefined) delete next[k]; else next[k] = f.was; }
  // A list the merge added the merged thread's items to, and something else was added to since (a
  // task linked, a turn's mark): only what the merge added goes, each item the thread held before stays.
  for (const k of keys) {
    const [now, theirs, was] = [next[k], from[k], kept[k]!.was];
    if (back.includes(k) || SUMMARY_FIELDS.has(k) || !Array.isArray(now) || !Array.isArray(theirs) || (was !== undefined && !Array.isArray(was))) continue;
    const [had, added] = [new Set((was as unknown[] | undefined ?? []).map(keptSig)), new Set(theirs.map(keptSig))];
    const left = now.filter((x) => had.has(keptSig(x)) || !added.has(keptSig(x)));
    if (left.length) next[k] = left; else delete next[k];
  }
  return next as unknown as OrgThread;
}

type Reply = { id?: string; was?: { thread?: string }; acted?: unknown; replyTo?: { thread: string; id: string } };
type WithReplies = { replies?: Reply[]; replyTo?: { thread: string; id: string } };

/**
 * The first post of a thread the node opened, as the merge filed it on the kept thread (a reply
 * with the first post's own id, thread-message-numbers.ts carryFirstPosts), taken off again: the
 * first post is back on its own thread (MergeKept `from`), never twice. `acted`: his act on that
 * reply, which goes to the first post; a reply-to that named it there names it at home. Pure.
 */
function withoutFirstPost<M extends ThreadMessage>(messages: readonly M[], id: string, fromId: string, intoId: string): { messages: M[]; taken: boolean; acted?: unknown } {
  let taken = false;
  let acted: unknown;
  const home = <X extends WithReplies>(x: X): X => (x.replyTo?.id === id && x.replyTo.thread === intoId ? { ...x, replyTo: { thread: fromId, id } } : x);
  const out = messages.map((m) => {
    const replies = (m as unknown as WithReplies).replies;
    const moved = home(m as unknown as WithReplies) as unknown as M;
    if (!replies?.length) return moved;
    const left = replies.filter((r) => {
      if (r.id !== id || r.was?.thread !== fromId) return true;
      taken = true;
      acted ??= r.acted;
      return false;
    }).map(home);
    return { ...moved, replies: left } as M;
  });
  return { messages: out, taken, ...(acted !== undefined ? { acted } : {}) };
}

/**
 * `cur` with the merge of `fromId` into `intoRaw` taken back (the header). Null: the kept thread holds
 * no message of that merge. Throws ThreadError for a kept thread that is not on the file, or one the
 * merge's messages are all it holds, or when another thread holds the merged thread's id: then
 * nothing of it stands. Pure.
 */
export function unmergeThread(cur: ThreadsFile, intoRaw: string, fromId: string, by: ThreadWriter, at: string, opts: UnmergeOptions = {}): Unmerged | null {
  const intoId = threadIdNow(cur, intoRaw);
  const into = cur.threads.find((t) => t.id === intoId);
  if (!into || intoId === fromId) throw new ThreadError('no_thread', 404, 'The thread to split back out of is not on this node.');
  // A thread that lives on another node now is not this node's to change: its messages are there.
  if (into.movedTo || mergedAway(into)) throw new ThreadError('thread_closed', 409, 'The thread it was merged into is no longer on this node, so the merge cannot be split back here.');
  const going = into.messages.filter((m) => m.mergedFrom === fromId);
  const record = cur.threads.find((t) => t.id === fromId && mergedAway(t) && !t.mergedInto!.task);
  const kept: MergeKept | undefined = record?.mergeKept;
  // A merged thread that held only its first post (the node opened it) comes back from what its record kept.
  if (!going.length && !kept?.from.opener) return null;
  // Anything else under that id (a thread open or closed here, a pointer) is not this merge's record: nothing is made over it.
  if (cur.threads.some((t) => t.id === fromId && t !== record)) throw new ThreadError('bad_input', 409, 'A thread with the merged thread\'s id is on this node already, so the merge cannot be split back.');
  const mergedAt = record?.mergedInto?.at;

  // Its first post, filed on the kept thread by the merge, comes off wherever it hangs: it is on its own thread again.
  const firstPost = kept?.from.opener?.id;
  const home = firstPost ? withoutFirstPost(going, firstPost, fromId, intoId) : { messages: going, taken: false };
  const back = home.messages.map((m): ThreadMessage => {
    const { mergedFrom: _from, arrivedAt, ...rest } = m;
    // The arrival time the merge gave it goes; one it had before, or got since, stays.
    return { ...rest, ...(arrivedAt && arrivedAt !== mergedAt ? { arrivedAt } : {}), ...(kept?.marks?.[m.id] ?? {}) };
  });
  // Read only where there is no kept thread to come back: then the merge's messages are all there is of it.
  const first = back[0]!;
  // The ids merged into it before go back with it: the ones it held, or those whose record still names it.
  const pointsHere = (id: string) => cur.threads.some((t) => t.id === id && mergedAway(t) && t.mergedInto!.id === fromId);
  const own = new Set(kept ? kept.from.was ?? [] : (into.was ?? []).filter(pointsHere));
  const base: OrgThread = kept ? { ...kept.from, messages: [] }
    : record ? {
        id: fromId, title: record.title, state: record.state, messages: [], createdAt: record.createdAt, updatedAt: at, by,
        // A title its first message does not give was given to it: it stays when messages come and go.
        ...(record.title !== fallbackTitle(first.text, opts.lang) ? { titled: true } : {}),
        ...(record.apart ? { apart: record.apart } : {}),
        ...(own.size ? { was: [...own] } : {}),
      } : {
        id: fromId, title: opts.title || fallbackTitle(first.text, opts.lang), state: 'new', messages: [], createdAt: first.at, updatedAt: at, by,
        ...(opts.title ? { titled: true } : {}),
      };
  // The marks of the turns that wrote it, as its record holds them now.
  const marks = record?.turnWrites ?? base.turnWrites;
  let next = withoutMessages(into, new Set(going.map((m) => m.id)), by, at);
  const stay = firstPost ? withoutFirstPost(next.messages, firstPost, fromId, intoId) : { messages: next.messages, taken: false };
  if (firstPost) next = { ...next, messages: stay.messages };
  const taken = firstPost && (home.taken || stay.taken) ? [firstPost] : [];
  // His act on the first post while it was a reply there (he read it, acknowledged it) is on the first post's own copy.
  const acted = 'acted' in home ? home.acted : 'acted' in stay ? stay.acted : undefined;
  const opener = base.opener as (OrgThread['opener'] & WithReplies) | undefined;
  const firstBack = acted !== undefined && opener?.replies?.some((r) => (r as { from?: string }).from === 'opener' && r.acted === undefined)
    ? { opener: { ...opener, replies: opener.replies.map((r) => ((r as { from?: string }).from === 'opener' && r.acted === undefined ? { ...r, acted } : r)) } as OrgThread['opener'] } : {};
  const thread: OrgThread = {
    ...base, ...firstBack, messages: [...base.messages, ...back].sort((a, b) => a.at.localeCompare(b.at)), updatedAt: at, by,
    ...(marks?.length ? { turnWrites: marks } : {}),
    // He took it back out: its own matter by his word, so no check or follow-up puts it back (thread-audit-merge.ts cardRefusal).
    splitOut: at,
  };

  // Its id, and the ids that went back with it, name the kept thread no longer (threadIdNow).
  const was = (next.was ?? []).filter((id) => id !== fromId && !own.has(id));
  const wasBy = Object.fromEntries(Object.entries(next.wasBy ?? {}).filter(([id]) => was.includes(id)));
  const { was: _w, wasBy: _b, ...rest } = next;
  next = { ...rest, ...(was.length ? { was } : {}), ...(Object.keys(wasBy).length ? { wasBy } : {}) };
  // The turns that wrote the merged thread wrote this one only through the merge: the marks it did not hold before go (the list rule).
  if (kept) next = withFieldsBack(next, kept.into, { ...kept.from, turnWrites: marks } as Fields, mergedAt ?? at);
  const placed = cur.threads.flatMap((t): OrgThread[] => {
    if (t.id === intoId) return [next];
    if (t.id === fromId) return [thread];
    // A later merge into the same thread that remembers this merge's value as its "before": the value before this one.
    if (kept && t.mergeKept && mergedAway(t) && t.mergedInto!.id === intoId) {
      let changed = false;
      const theirs: Record<string, KeptField> = { ...t.mergeKept.into };
      for (const [k, mine] of Object.entries(kept.into)) {
        const f = theirs[k];
        if (!f || keptSig(f.was) !== mine.left) continue;
        theirs[k] = { ...(mine.was !== undefined ? { was: mine.was } : {}), left: f.left };
        changed = true;
      }
      if (changed) return [{ ...t, mergeKept: { ...t.mergeKept, into: theirs } }];
    }
    return [t];
  });
  if (!record) placed.push(thread);
  // What hung under the merged thread hangs under it again (thread-layers.ts), one level deep.
  const threads = branchesAfterUnmerge(placed, fromId, intoId, new Set(kept?.branches ?? []));
  return { file: { ...cur, threads }, thread: threads.find((t) => t.id === fromId) ?? thread, messages: going.map((m) => m.id), into: intoId, taken };
}
