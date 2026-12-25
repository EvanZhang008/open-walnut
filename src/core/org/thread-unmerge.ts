/**
 * A merge taken back (the card's Undo, thread-change-undo.ts; Organize's row): the thread a merge merged away is a thread again, under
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
 *  - a first post of the merged thread and the replies under it, which the merge filed on the kept thread as
 *    replies (thread-message-numbers.ts carryFirstPosts), come off it: they are the thread's first post and
 *    its replies again, once each, with his act on them;
 *  - the thread that came back is marked split out (`splitOut`), as every thread someone took out
 *    is: the pair is not proposed or joined again by a check;
 *  - the threads that hung under the merged one hang under it again;
 *  - a later merge into the same kept thread whose record remembers this merge's value as "before"
 *    remembers the value before this merge instead, so two merges are taken back in either order;
 *  - what the merge left open, written on the kept thread with it (MergeKept `note`), goes with it.
 * What he did on the kept thread since is never asked of him twice (settledSince): a decision the two asked
 * as one and he answered there is asked no more, his answer staying where he wrote it; a question answered
 * there comes back answered, not new or working again.
 * Message numbers are the write layer's (thread-message-numbers.ts: a message that comes home takes
 * its own number back). Pure.
 */
import { keptSig, mergedAway, type KeptField, type MergeKept } from './thread-merged-record.js';
import { branchesAfterUnmerge } from './thread-layers.js';
import { answeredEmpty } from './thread-answered-readable.js';
import { filedOf, isFiled, type FiledReply as Reply, type FirstPost } from './thread-first-post-filed.js';
import { fallbackTitle, ThreadError, threadIdNow, withoutMessages, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { actedOn, hisOwnAct, type ThreadReply } from './thread-requests.js';
import { waitsForAnswer } from './thread-answer-facts.js';
import { repliedSinceAsk } from './ask-threads.js';

/** `taken`: ids of replies this step took off on purpose (the merged thread's first post and the replies under it as the merge filed them on the kept thread, still with their words). `home`: the node it came from to be merged here. `noted`: the file without the merge's own note, what the rest of the step started from. */
export interface Unmerged { file: ThreadsFile; thread: OrgThread; messages: string[]; into: string; taken: string[]; home?: string; noted: ThreadsFile }

export interface UnmergeOptions {
  lang?: Parameters<typeof fallbackTitle>[1];
}

type Fields = Record<string, unknown>;

/** The fields that are one summary: its words, their time and writer, its parts, its note, its latest line. They go back together or not at all. */
const SUMMARY_FIELDS: ReadonlySet<string> = new Set([
  'reply', 'replyAt', 'reply_by', 'reply_sid', 'reply_host', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'seenNote', 'replyJoined',
  'latest', 'latest_at', 'latestCut', 'wordsOver', 'lineReplyAt', 'compact',
]);

/**
 * `t` with the fields the merge changed (`kept`) given their value before, each only while it still
 * reads as the merge left it, and in the groups that belong together: the summary's fields go back
 * only when every one of them still reads so (never old words under a new time or writer), and the
 * state goes back only with its summary, on a thread nothing was said on since the merge (`mergedAt`):
 * a summary the node wrote since keeps the state it wrote it in. `stays`: fields that stay on the kept thread whatever they read. A list field (its tasks, the marks
 * of the turns that wrote it) that changed since gives back only the items the merge added. Pure.
 */
function withFieldsBack(t: OrgThread, kept: Record<string, KeptField>, from: Fields, mergedAt: string, stays: readonly string[] = []): OrgThread {
  const next = { ...t } as unknown as Fields;
  const stands = (k: string): boolean => keptSig(next[k]) === kept[k]!.left;
  const keys = Object.keys(kept).filter((k) => k !== 'state' && !stays.includes(k));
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

/** The merged thread's own fields without its marks of a chat message no card took yet: he took it back out, so it is a card. */
function settledCard(from: MergeKept['from']): MergeKept['from'] {
  const { forNow: _placed, chatOnly: _chat, ...rest } = from as MergeKept['from'] & { forNow?: string; chatOnly?: string };
  return rest as MergeKept['from'];
}

/** The fields of a task's own question placed on a thread: they stay where he answered it, or it would be asked again on another card. */
const ASK_PLACE = ['reportAsk', 'askThread'] as const;

/** `t` without the fields only a thread that waits on his decision has. Pure. */
function withoutAsk(t: OrgThread): OrgThread {
  const { options: _o, needsAt: _n, needsBuzzedAt: _b, askOwner: _w, ...rest } = t;
  return rest;
}

/**
 * The merged thread `t` as what happened on the kept thread `into` since leaves it. `asks`: the decision
 * the two were one for still waits on him there; false: he answered it, or the node took it back, so it is
 * not asked again, and `t` is worked on only while the kept thread is. Pure.
 */
function settledSince(t: OrgThread, into: OrgThread, asks: boolean, since: string): OrgThread {
  const waits = t.messages.some((m) => waitsForAnswer(t, m));
  if (t.state === 'needs' && !asks) return { ...withoutAsk(t), state: waits || (into.state === 'working' && !into.closed) ? 'working' : 'answered' };
  const replied = t.messages.some((m) => (m.answer?.at ?? '') > since);
  return (t.state === 'new' || t.state === 'working') && replied && !waits ? { ...t, state: 'answered' } : t;
}

/** `t` without the replies `ids`, wherever they hang. Pure. */
function withoutReplies(t: OrgThread, ids: ReadonlySet<string>): OrgThread {
  if (!ids.size) return t;
  const left = <X extends object | undefined>(h: X): X => {
    const replies = (h as WithReplies | undefined)?.replies;
    return replies?.some((r) => r.id && ids.has(r.id)) ? { ...h, replies: replies.filter((r) => !r.id || !ids.has(r.id)) } : h;
  };
  return { ...t, messages: t.messages.map(left), ...(t.opener ? { opener: left(t.opener) } : {}) };
}

/** `file` with the note a merge left on the kept thread off it (thread-merged-record.ts withMergeNote): its replies gone, the fields it changed as they were, each while it still reads so. Pure. */
function withoutMergeNote(file: ThreadsFile, record: OrgThread | undefined, intoId: string): ThreadsFile {
  const note = record?.mergeKept?.note;
  if (!note) return file;
  return { ...file, threads: file.threads.map((t) => (t.id === intoId ? withFieldsBack(withoutReplies(t, new Set(note.replies)), note.into, {}, note.at) : t)) };
}

type Ref = { thread: string; id: string };
type WithReplies = { replies?: Reply[]; replyTo?: Ref };

/**
 * `t` with what the merge filed of that first post (filedOf) taken off, each from the ONE place it stands (under a
 * message, or under its own first post), and what was taken: its id, and his act on it. One reply at most for each: two
 * merged threads may open with the same words at the same time, and the other's filed post is not this merge's.
 * The reply that holds its id is the one; it stays when it holds other words by now (isFiled), and then none is taken.
 * Only when no reply holds that id, the first by its words.
 */
function threadWithoutFiled(t: OrgThread, filed: readonly Reply[], took: Map<Reply, Reply>): OrgThread {
  const opener = t.opener as (OrgThread['opener'] & WithReplies) | undefined;
  const all = [...t.messages.map((m) => (m as unknown as WithReplies).replies), opener?.replies].flatMap((rs) => rs ?? []), off = new Set<Reply>();
  for (const f of filed) {
    const own = f.id ? all.find((r) => r.id === f.id) : undefined;
    const one = own ? (isFiled(own, f) ? own : undefined) : all.find((r) => !off.has(r) && isFiled(r, f));
    if (one) { took.set(f, one); off.add(one); }
  }
  if (!off.size) return t;
  const without = (rs: Reply[] | undefined): Reply[] | undefined => (rs?.some((r) => off.has(r)) ? rs.filter((r) => !off.has(r)) : rs);
  const messages = t.messages.map((m) => {
    const replies = (m as unknown as WithReplies).replies;
    const left = without(replies);
    return left === replies ? m : { ...m, replies: left } as unknown as ThreadMessage;
  });
  const under = without(opener?.replies);
  return { ...t, messages, ...(opener && under !== opener.replies ? { opener: { ...opener, replies: under } as OrgThread['opener'] } : {}) };
}

/** `t` with every reply-to that named a taken reply on the kept thread (`home`, by id) naming it at home, or none when it has no id yet. */
function repointed(t: OrgThread, home: ReadonlyMap<string, Ref | null>, intoId: string): OrgThread {
  let changed = false;
  const fix = <X extends { replyTo?: Ref }>(x: X): X => {
    const to = x.replyTo?.thread === intoId ? home.get(x.replyTo.id) : undefined;
    if (to === undefined) return x;
    changed = true;
    const { replyTo: _r, ...rest } = x;
    return (to ? { ...rest, replyTo: to } : rest) as X;
  };
  const each = (rs: Reply[] | undefined) => rs?.map(fix);
  const messages = t.messages.map((m) => { const x = fix(m as unknown as WithReplies); return (x.replies ? { ...x, replies: each(x.replies) } : x) as unknown as ThreadMessage; });
  const o = t.opener as (OrgThread['opener'] & WithReplies) | undefined;
  const opener = o ? { ...fix(o), ...(o.replies ? { replies: each(o.replies) } : {}) } : undefined;
  return changed ? { ...t, messages, ...(opener ? { opener: opener as OrgThread['opener'] } : {}) } : t;
}

/**
 * `cur` with the merge of `fromId` into `intoRaw` taken back (the header). Null: the kept thread holds
 * no message of that merge. Throws ThreadError for a kept thread that is not on the file, or one the
 * merge's messages are all it holds, one that is not the thread the merged one's record says it went
 * into, or when another thread holds the merged thread's id: then nothing of it stands. Pure.
 */
export function unmergeThread(cur: ThreadsFile, intoRaw: string, fromId: string, by: ThreadWriter, at: string, opts: UnmergeOptions = {}): Unmerged | null {
  const intoId = threadIdNow(cur, intoRaw);
  const found = cur.threads.find((t) => t.id === intoId);
  if (!found || intoId === fromId) throw new ThreadError('no_thread', 404, 'The thread to split back out of is not on this node.');
  // A thread that lives on another node now is not this node's to change: its messages are there.
  if (found.movedTo || mergedAway(found)) throw new ThreadError('thread_closed', 409, 'The thread it was merged into is no longer on this node, so the merge cannot be split back here.');
  const record = cur.threads.find((t) => t.id === fromId && mergedAway(t) && !t.mergedInto!.task);
  // Only out of the thread its record says it went into: one merged on since has its messages elsewhere.
  if (record && record.mergedInto!.id !== intoId) {
    const went = cur.threads.find((t) => t.id === record.mergedInto!.id);
    const title = (t: { title?: string } | undefined) => {
      const words = (t?.title ?? '').replace(/\s+/g, ' ').trim();
      return words ? JSON.stringify(words) : 'another thread';
    };
    throw new ThreadError('bad_input', 409, went && mergedAway(went)
      ? `That thread went into ${title(went)}, which was merged into ${title(cur.threads.find((t) => t.id === threadIdNow(cur, went.id)))} since: split that merge back first.`
      : `That thread was not merged into this one: it went into ${title(went ?? record.mergedInto)}.`);
  }
  cur = withoutMergeNote(cur, record, intoId);
  const into = cur.threads.find((t) => t.id === intoId)!;
  const going = into.messages.filter((m) => m.mergedFrom === fromId);
  const kept: MergeKept | undefined = record?.mergeKept && { ...record.mergeKept, from: settledCard(record.mergeKept.from) };
  // A merged thread that held only its first post (the node opened it) comes back from what its record kept.
  if (!going.length && !kept?.from.opener) return null;
  // Anything else under that id (a thread open or closed here, a pointer) is not this merge's record: nothing is made over it.
  if (cur.threads.some((t) => t.id === fromId && t !== record)) throw new ThreadError('bad_input', 409, 'A thread with the merged thread\'s id is on this node already, so the merge cannot be split back.');
  const mergedAt = record?.mergedInto?.at;

  // Its first post and the replies under it, filed on the kept thread by the merge, come off wherever they hang (under a
  // message that goes home, one that stays, the kept thread's own first post): each is on its own thread again, once.
  const post = kept?.from.opener as FirstPost | undefined;
  const filed = post?.text ? filedOf(post) : [], took = new Map<Reply, Reply>();
  const held = filed.length ? threadWithoutFiled(into, filed, took) : into;
  const back = held.messages.filter((m) => m.mergedFrom === fromId).map((m): ThreadMessage => {
    const { mergedFrom: _from, mergedAt: _at, arrivedAt, ...rest } = m;
    // The arrival time the merge gave it goes; one it had before, or got since, stays.
    return { ...rest, ...(arrivedAt && arrivedAt !== mergedAt ? { arrivedAt } : {}), ...(kept?.marks?.[m.id] ?? {}) };
  });
  // Read only where there is no kept thread to come back: then the merge's messages are all there is of it.
  const first = back[0]!;
  // The ids merged into it before go back with it: the ones it held, or those whose record still names it.
  const pointsHere = (id: string) => cur.threads.some((t) => t.id === id && mergedAway(t) && t.mergedInto!.id === fromId);
  const own = new Set(kept ? kept.from.was ?? [] : (into.was ?? []).filter(pointsHere));
  // With no record left, by the title the kept thread remembers it by.
  const title = into.wasBy?.[fromId]?.title?.trim() || undefined;
  const base: OrgThread = kept ? { ...kept.from, messages: [] }
    : record ? {
        id: fromId, title: record.title, state: record.state, messages: [], createdAt: record.createdAt, updatedAt: at, by,
        // A title its first message does not give was given to it: it stays when messages come and go.
        ...(record.title !== fallbackTitle(first.text, opts.lang) ? { titled: true } : {}),
        ...(record.apart ? { apart: record.apart } : {}),
        ...(own.size ? { was: [...own] } : {}),
      } : {
        id: fromId, title: title ?? fallbackTitle(first.text, opts.lang), state: 'new', messages: [], createdAt: first.at, updatedAt: at, by,
        ...(title ? { titled: true } : {}),
      };
  // The marks of the turns that wrote it, as its record holds them now.
  const marks = record?.turnWrites ?? base.turnWrites;
  let next = withoutMessages(held, new Set(going.map((m) => m.id)), by, at);
  const idOf = (r: Reply | undefined): string[] => (r?.id ? [r.id] : []);
  const taken = [...took.values()].flatMap(idOf);
  const opener = base.opener as (OrgThread['opener'] & WithReplies) | undefined;
  // One that still holds an id of theirs with other words (written into it since) keeps the id it is named by: at home
  // it takes a new one at this write (thread-message-numbers.ts), never two items one id.
  const stays = new Set([...held.messages, held.opener].flatMap((x) => ((x as unknown as WithReplies | undefined)?.replies ?? []).flatMap(idOf)));
  const idFree = <X extends { id?: string }>(x: X): X => (x.id && stays.has(x.id) ? (({ id: _id, ...rest }) => rest)(x) as X : x);
  // His act on one while it was a reply there (he read it, acknowledged it) comes home with it, on the first post's own copy too.
  const atHome = (r: Reply): Reply => {
    const acted = actedOn((took.get(r.from === 'opener' ? filed[0]! : r) ?? {}) as Pick<ThreadReply, 'acted'>), is = r.from === 'opener' ? r : idFree(r);
    return acted && !actedOn(r as Pick<ThreadReply, 'acted'>) && (r.from === 'opener' || hisOwnAct(acted.how)) ? { ...is, acted } : is;
  };
  const openerHome = opener ? { ...idFree(opener as WithReplies & { id?: string }), ...(opener.replies ? { replies: opener.replies.map(atHome) } : {}) } : undefined;
  const firstBack = openerHome ? { opener: openerHome as OrgThread['opener'] } : {};
  const built: OrgThread = {
    ...base, ...firstBack, messages: [...base.messages, ...back].sort((a, b) => a.at.localeCompare(b.at)), updatedAt: at, by,
    ...(marks?.length ? { turnWrites: marks } : {}),
    // He took it back out: its own matter by his word, so no check or follow-up puts it back (thread-audit-merge.ts cardRefusal).
    splitOut: at,
  };
  // A record from before it kept the thread whole: the summary stayed in the kept thread's words, so a state of
  // answered with nothing under it to read (thread-answered-readable.ts) is work still open, until the node writes.
  const answeredThere = !!mergedAt && repliedSinceAsk({ messages: into.messages.filter((m) => m.mergedFrom !== fromId) }, mergedAt);
  const asks = kept?.asked !== undefined ? into.state === 'needs' && (!kept.asked || into.askId === kept.asked) : !answeredThere;
  const askStays = answeredThere ? ASK_PLACE : [];
  const settled = kept ? settledSince(built, into, asks, mergedAt ?? at) : answeredEmpty(built) ? { ...built, state: 'working' as const } : built;
  const thread: OrgThread = answeredThere ? (({ reportAsk: _r, askThread: _a, ...rest }) => rest)(settled) : settled;

  // Its id, and the ids that went back with it, name the kept thread no longer (threadIdNow).
  const was = (next.was ?? []).filter((id) => id !== fromId && !own.has(id));
  const wasBy = Object.fromEntries(Object.entries(next.wasBy ?? {}).filter(([id]) => was.includes(id)));
  const { was: _w, wasBy: _b, ...rest } = next;
  next = { ...rest, ...(was.length ? { was } : {}), ...(Object.keys(wasBy).length ? { wasBy } : {}) };
  // The turns that wrote the merged thread wrote this one only through the merge: the marks it did not hold before go (the list rule).
  if (kept) next = withFieldsBack(next, kept.into, { ...kept.from, turnWrites: marks } as Fields, mergedAt ?? at, askStays);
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
  // A reply-to that named one of them where the merge filed it names it at home, on whichever thread the reply-to is.
  const home = new Map([...took].flatMap(([f, r]) => idOf(r).map((id) => [id, f.id && !stays.has(f.id) ? { thread: fromId, id: f.id } : null] as const)));
  // What hung under the merged thread hangs under it again (thread-layers.ts), at any depth.
  const threads = branchesAfterUnmerge(home.size ? placed.map((t) => repointed(t, home, intoId)) : placed, fromId, intoId, new Set(kept?.branches ?? []));
  return { file: { ...cur, threads }, thread: threads.find((t) => t.id === fromId) ?? thread, messages: going.map((m) => m.id), into: intoId, taken, noted: cur, ...(kept?.home ? { home: kept.home } : {}) };
}
