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
 *    reads as the merge left it (MergeKept `into`), in the groups that belong together (thread-kept-fields.ts:
 *    a summary whole, the state only with its summary): a summary, a state or a watch written since
 *    stays. The ids the merge put under it (`was`) go back with the merged thread, and so do the
 *    marks of the turns that wrote it (`turnWrites`) the kept thread did not hold before;
 *  - a first post of the merged thread and the replies under it, which the merge filed on the kept thread as
 *    replies (thread-message-numbers.ts carryFirstPosts), come off it: they are the thread's first post and
 *    its replies again, once each, with his act on them; so does a message the merge filed of a summary
 *    that says it again (thread-requests-replies.ts withoutCarried);
 *  - the thread that came back is marked split out (`splitOut`), as every thread someone took out
 *    is: the pair is not proposed or joined again by a check;
 *  - the threads that hung under the merged one hang under it again;
 *  - what the merge left open, written on the kept thread with it (MergeKept `note`), goes with it;
 *  - the later merges, notes and moves into the same kept thread remember what stood before this one, so
 *    they are taken back in any order (thread-kept-fields.ts takeStepOff).
 * What he did on the kept thread since is never asked of him twice (settledSince): a decision the two asked
 * as one and he answered there is asked no more, his answer staying where he wrote it; a question answered
 * there comes back answered, not new or working again; a reply he acknowledged there is acknowledged on the
 * thread that comes back, which closes as his Acknowledge would have closed it (thread-acked-since.ts).
 * Message numbers are the write layer's (thread-message-numbers.ts: a message that comes home takes
 * its own number back). Pure.
 */
import { fieldsKept, keptSteps, repliesAsBefore, replyFieldsOf, replyIdsOf, sameThreadWord, stepKeys, takeStepOff, withKeptSteps, type StepOff } from './thread-kept-fields.js';
import { mergedAway, type MergeKept } from './thread-merged-record.js';
import { branchesAfterUnmerge } from './thread-layers.js';
import { answeredEmpty } from './thread-answered-readable.js';
import { filedOf, isFiled, postInAsk, postInReply, type FiledReply as Reply, type FirstPost } from './thread-first-post-filed.js';
import { named as namedIn, saysHead } from './which-message-name.js';
import { descriptionOf } from './thread-said.js';
import { fallbackTitle, moveStands, ThreadError, threadIdNow, withoutMessages, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { actedOn, FIRST_ROUND, hisOwnAct, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { withoutWordingsOf } from './ask-wordings.js';
import { fileCarried, repliedTo, withoutCarried } from './thread-requests-replies.js';
import { ackedSince } from './thread-acked-since.js';
import { waitsForAnswer } from './thread-answer-facts.js';
import { sharedAnswers } from './thread-view.js';
import { EARLIER_LABEL } from './thread-reply-view.js';
import { repliedSinceAsk } from './ask-threads.js';

/** `taken`: ids of replies this step took off on purpose (the merged thread's first post and the replies under it as the merge filed them on the kept thread, still with their words). `home`: the node it came from to be merged here. `noted`: the file without the merge's own note, what the rest of the step started from; `notes`: what it said. `plain`: the file before what he read of its words on the kept thread since is counted on it (thread-acked-since.ts), for the rule that reads must not change. */
export interface Unmerged { file: ThreadsFile; thread: OrgThread; messages: string[]; into: string; taken: string[]; home?: string; noted: ThreadsFile; notes: string[]; plain: ThreadsFile }

export interface UnmergeOptions {
  lang?: Parameters<typeof fallbackTitle>[1];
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
  const { options: _o, userKind: _u, needsAt: _n, needsBuzzedAt: _b, askOwner: _w, ...rest } = t;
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
  const holds = (h: unknown): boolean => !!(h as WithReplies | undefined)?.replies?.some((r) => r.id && ids.has(r.id));
  if (!holds(t.opener) && !t.messages.some(holds)) return t;
  return { ...t, messages: t.messages.map(left), ...(t.opener ? { opener: left(t.opener) } : {}) };
}

/** `file` with one change of the thread `id` off it (thread-kept-fields.ts takeStepOff), and what the later ones hold since. Pure. */
function withoutStep(file: ThreadsFile, id: string, key: string, o?: StepOff): ThreadsFile {
  const t = file.threads.find((x) => x.id === id)!;
  const off = takeStepOff(t, keptSteps(file.threads, id), key, o);
  return { ...file, threads: withKeptSteps(file.threads.map((x) => (x.id === id ? off.thread : x)), id, off.steps) };
}

/** The record of the merge into `intoId` made next after the one of `record`, if one stands. Pure. */
const nextMerge = (file: Pick<ThreadsFile, 'threads'>, record: OrgThread, intoId: string): OrgThread | undefined =>
  file.threads.filter((t) => t.mergeKept && t.mergedInto?.id === intoId && t.mergedInto.at > record.mergedInto!.at).sort((a, b) => a.mergedInto!.at.localeCompare(b.mergedInto!.at))[0];

/**
 * `file` with the note the merge of `record` left on the kept thread off it (thread-merged-record.ts withMergeNote):
 * its replies, the merge's own message and the earlier wordings it brought (`mergeOf`) gone, the fields it changed as they were, each while it still reads so. A later merge's summary that
 * holds its words still says so on its record (MergeKept `notesOff`). `said`: the words of the notes that go. `asksOn`: the question both
 * held stays here (answeredThere), and what it said before stays with it. Pure.
 */
function withoutMergeNote(file: ThreadsFile, record: OrgThread | undefined, intoId: string, asksOn: boolean): { file: ThreadsFile; said: string[] } {
  const { note, notesOff = [] } = record?.mergeKept ?? {};
  const own = record ? file.threads.flatMap((t) => [t.opener, ...t.messages] as Array<WithReplies | undefined>).flatMap((h) => h?.replies ?? []).flatMap((r) => (r.id && r.mergeOf === record.id && !(asksOn && r.stoodUnder) ? [r.id] : [])) : [];
  if (!record || (!note && !notesOff.length && !own.length)) return { file, said: [] };
  const gone = new Set([...(note?.replies ?? []), ...own]), said = [...notesOff], changed = fieldsKept(note);
  for (const t of file.threads) for (const h of [t.opener, ...t.messages] as Array<WithReplies | undefined>) for (const r of h?.replies ?? []) if (r.id && r.text && (gone.has(r.id) || changed[`reply/${r.id}/text`])) said.push(r.text);
  // Its message went along with a split, and the kept thread filed the same words again as its own last word (thread-requests-write.ts summariesSaid): that one goes with them.
  for (const t of file.threads) if (t.id === intoId) for (const h of [t.opener, ...t.messages] as Array<WithReplies | undefined>) for (const r of h?.replies ?? []) if (r.id && r.text && (r as { carried?: unknown }).carried === intoId && said.includes(r.text)) gone.add(r.id);
  const here = new Set(file.threads.flatMap((t) => [t.opener, ...t.messages] as Array<WithReplies | undefined>).flatMap((h) => (h?.replies ?? []).flatMap((r) => r.id ?? [])));
  const filed = [...gone].filter((id) => !here.has(id));
  // A reply it changed that is not on the kept thread now: as it was, wherever it is, or when it comes back to this node.
  const words = replyFieldsOf(changed), away = [...replyIdsOf(words)].some((id) => !here.has(id));
  const next = nextMerge(file, record, intoId);
  // A message it was filed under may have been taken to another thread since: it comes off wherever it is.
  let off: ThreadsFile = { ...file, threads: file.threads.map((t) => withoutWordingsOf(withoutReplies(t, gone), record.id, asksOn)) };
  if (note) off = withoutStep(off, intoId, stepKeys.note(record.id));
  if (Object.keys(words).length) off = { ...off, threads: off.threads.map((t) => (t.id === intoId ? t : { ...t, messages: t.messages.map((m) => repliesAsBefore(m, words)) })) };
  return { said, file: { ...off, threads: off.threads.map((t) => {
    if ((filed.length || away) && t.id === intoId) return { ...t, notesGone: { replies: [...(t.notesGone?.replies ?? []), ...filed], ...(away ? { fields: { ...t.notesGone?.fields, ...words } } : {}) } };
    if (!t.mergeKept || (t.id !== record.id && t.id !== next?.id)) return t;
    if (t.id === next?.id) return { ...t, mergeKept: { ...t.mergeKept, notesOff: [...(t.mergeKept.notesOff ?? []), ...said] } };
    const { note: _gone, ...mergeKept } = t.mergeKept;
    return { ...t, mergeKept };
  }) } };
}

/** The paragraphs of a summary, the label of an earlier one in it left out. Pure. */
const paragraphs = (words: string | undefined): string[] => (words ?? '').split(/\n{2,}/).map((p) => Object.values(EARLIER_LABEL).reduce((x, l) => (x.startsWith(l) ? x.slice(l.length) : x), p.trim()).trim()).filter(Boolean);

/**
 * `file` with every reply that is the kept thread's own, or another merge's, off the messages that go home with
 * `fromId`: a write since the merge filed the thread's summary or question, a later merge its first post or its note,
 * under whichever message was newest then. Each is filed again under the newest message that stays, his act on it with
 * it, once; and the merged thread's own summary, filed on the kept one with it, goes home the same way. Pure.
 */
function keptWordsStay(file: ThreadsFile, intoId: string, fromId: string, kept: MergeKept | undefined): { file: ThreadsFile; summaryRead?: OrgThread['entriesRead'] } {
  const mergedAt = file.threads.find((x) => x.id === fromId)?.mergedInto?.at, post = kept?.from.opener as FirstPost | undefined;
  const t = file.threads.find((x) => x.id === intoId)!;
  const mine = post?.text ? filedOf(post) : [];
  const others = new Set(file.threads.flatMap((x) => {
    if (x.id === fromId || !x.mergeKept || x.mergedInto?.id !== intoId) return [];
    const o = x.mergeKept.from.opener as FirstPost | undefined;
    return [...(o?.text ? filedOf(o).flatMap((r) => r.id ?? []) : []), ...(x.mergeKept.note?.replies ?? [])];
  }));
  // Its summary may be filed on no request of its own yet: then the thread's field is the one.
  const field: Reply = { from: 'summary', at: kept?.from.replyAt, text: kept?.from.reply };
  // Filed in the very millisecond of the merge, its own last words were there already (two requests sent together): what a merge files of a summary is `carried`, and one that says more holds the kept thread's words too.
  const itsLast = (r: Reply & { filedAt?: string; carried?: unknown }): boolean => r.filedAt === mergedAt && !r.carried && sameThreadWord(r, field) && field.text!.startsWith(r.text!);
  // Its summary is part of the kept thread's by the merge, and a write since may have filed that part there: its words, under the kept thread's time.
  const said = new Set(paragraphs(kept?.from.reply));
  const filedSince = (r: Reply & { filedAt?: string }): boolean => !!r.text && r.from === 'summary' && !!mergedAt && (r.filedAt ?? '') >= mergedAt && !others.has(r.id ?? '') && !itsLast(r) && paragraphs(r.text).every((p) => said.has(p));
  // The kept thread's summary as it reads now, written into a message the merge had filed, and none of what the merged one said: it stays with that summary.
  const says = (of: unknown, r: Reply): boolean => !!of && saysHead(descriptionOf(of as OrgThread) ?? '', { text: r.text! });
  const itsNow = (r: Reply): boolean => r.from === 'summary' && !!r.text && says(t, r) && !says(kept?.from, r);
  const stays = (r: Reply & { filedAt?: string }): boolean => !!r.id && !filedSince(r) && !itsLast(r) && !mine.some((f) => isFiled(r, f)) && (others.has(r.id) || ((r.from === 'summary' || r.from === 'ask') && !!mergedAt && (r.filedAt ?? '') >= mergedAt) || itsNow(r));
  const repliesAt = (m: ThreadMessage): Reply[] => (m as unknown as WithReplies).replies ?? [];
  const isGoing = (m: ThreadMessage): boolean => m.mergedFrom === fromId;
  // The merged thread's own summary, filed again on the kept one (its summary holds it): once, on the thread it is of, with his act.
  const its = [...t.messages.filter(isGoing).flatMap(repliesAt).filter((r) => !stays(r) && !filedSince(r)), ...((post as WithReplies | undefined)?.replies ?? [])];
  if (!its.some((x) => sameThreadWord(x, field))) its.push(field);
  const ownOf = (r: Reply, going: boolean): Reply | undefined => (!r.id || others.has(r.id) ? undefined : (going ? undefined : its.find((x) => x.id !== r.id && sameThreadWord(x, r))) ?? (its.includes(field) && filedSince(r) ? field : undefined));
  const twice = new Map(t.messages.flatMap((m) => repliesAt(m).flatMap((r) => { const own = ownOf(r, isGoing(m)); return own ? [[r, own] as const] : []; })));
  const acts = new Map([...twice].flatMap(([r, own]) => (own !== field && r.acted && !own.acted ? [[own.id, r.acted] as const] : [])));
  const read = [...twice].some(([r, own]) => own === field && !!r.acted) ? { summaryRead: { description: field.at! } } : {};
  const messages = !twice.size ? t.messages : t.messages.map((m) => {
    const rs = repliesAt(m), next = rs.filter((r) => !twice.has(r)).map((r) => (isGoing(m) && acts.has(r.id) ? { ...r, acted: acts.get(r.id) } : r));
    return next.length === rs.length && next.every((r, i) => r === rs[i]) ? m : { ...m, replies: next } as unknown as ThreadMessage;
  });
  const going = messages.filter(isGoing), back = going.flatMap(repliesAt).filter(stays);
  if (!back.length) return twice.size ? { ...read, file: { ...file, threads: file.threads.map((x) => (x.id === intoId ? { ...t, messages } : x)) } } : { file };
  const e = new Edit({ ...t, messages: messages.filter((m) => !isGoing(m)) });
  const key = e.latest(), head = key ? e.head(key) : null;
  if (!key || !head) return { file };
  for (const { name: _n, ...r } of back as unknown as ThreadReply[]) {
    const here = e.t.messages.flatMap(repliesAt).some((x) => sameThreadWord(x, r));
    if (!here) fileCarried(head, e.round(key, FIRST_ROUND), r);
  }
  const gone = new Set(back.map((r) => r.id));
  const next: OrgThread = { ...e.t, messages: [...e.t.messages, ...going.map((m) => (repliesAt(m).some((r) => gone.has(r.id)) ? { ...m, replies: repliesAt(m).filter((r) => !gone.has(r.id)) } as unknown as ThreadMessage : m))].sort((x, y) => x.at.localeCompare(y.at)) };
  return { ...read, file: { ...file, threads: file.threads.map((x) => (x.id === intoId ? next : x)) } };
}

type Ref = { thread: string; id: string };
type WithReplies = { replies?: Reply[]; replyTo?: Ref };

/**
 * `t` with what the merge filed of that first post (filedOf) taken off, each from the ONE place it stands (under a
 * message, or under its own first post), and what was taken: its id, and his act on it. One reply at most for each: two
 * merged threads may open with the same words at the same time, and the other's filed post is not this merge's.
 * The reply that holds its id is the one; it stays when it holds other words by now (isFiled), and then none is taken.
 * Only when no reply holds that id, the first by its words (never with `byId`: on a thread the merge did not go into).
 */
function threadWithoutFiled(t: OrgThread, filed: readonly Reply[], took: Map<Reply, Reply>, byId = false): OrgThread {
  const opener = t.opener as (OrgThread['opener'] & WithReplies) | undefined;
  const all = [...t.messages.map((m) => (m as unknown as WithReplies).replies), opener?.replies].flatMap((rs) => rs ?? []), off = new Set<Reply>();
  for (const f of filed) {
    const own = f.id ? all.find((r) => r.id === f.id) : undefined;
    const one = own ? (isFiled(own, f) ? own : undefined) : byId ? undefined : all.find((r) => !off.has(r) && isFiled(r, f));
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
  const recordOf = (f: ThreadsFile) => f.threads.find((t) => t.id === fromId && mergedAway(t) && !t.mergedInto!.task);
  const asRead = recordOf(cur);
  // Only out of the thread its record says it went into: one merged on since has its messages elsewhere.
  if (asRead && asRead.mergedInto!.id !== intoId) {
    const went = cur.threads.find((t) => t.id === asRead.mergedInto!.id);
    const title = (t: { title?: string } | undefined) => {
      const words = (t?.title ?? '').replace(/\s+/g, ' ').trim();
      return words ? JSON.stringify(words) : 'another thread';
    };
    throw new ThreadError('bad_input', 409, went && mergedAway(went)
      ? `That thread went into ${title(went)}, which was merged into ${title(cur.threads.find((t) => t.id === threadIdNow(cur, went.id)))} since: split that merge back first.`
      : `That thread was not merged into this one: it went into ${title(went ?? asRead.mergedInto)}.`);
  }
  const mergedAt = asRead?.mergedInto?.at;
  // He answered on the kept card since the merge: the task's question both held is that card's, and does not go back.
  const answeredThere = !!mergedAt && repliedSinceAsk({ messages: found.messages.filter((m) => m.mergedFrom !== fromId) }, mergedAt);
  const noted = withoutMergeNote(cur, asRead, intoId, answeredThere);
  const own = keptWordsStay(noted.file, intoId, fromId, asRead?.mergeKept);
  cur = own.file;
  const record = recordOf(cur);
  const into = cur.threads.find((t) => t.id === intoId)!;
  const going = into.messages.filter((m) => m.mergedFrom === fromId);
  const kept: MergeKept | undefined = record?.mergeKept && { ...record.mergeKept, from: settledCard(record.mergeKept.from) };
  // A merged thread that held only its first post (the node opened it) comes back from what its record kept.
  if (!going.length && !kept?.from.opener) return null;
  // Anything else under that id (a thread open or closed here, a pointer) is not this merge's record: nothing is made over it.
  if (cur.threads.some((t) => t.id === fromId && t !== record)) throw new ThreadError('bad_input', 409, 'A thread with the merged thread\'s id is on this node already, so the merge cannot be split back.');
  const notesOf = into.notesGone;

  // Its first post and the replies under it, filed on the kept thread by the merge, come off wherever they hang (under a
  // message that goes home, one that stays, the kept thread's own first post): each is on its own thread again, once.
  const post = kept?.from.opener as FirstPost | undefined;
  const filed = post?.text ? filedOf(post) : [], took = new Map<Reply, Reply>();
  const held = filed.length ? threadWithoutFiled(into, filed, took) : into;
  const start = cur;
  // One whose message was taken to another thread since comes off there; one on no thread of this node, when it is back.
  const elsewhere = filed.filter((f) => f.id && !took.has(f));
  if (elsewhere.length) cur = { ...cur, threads: cur.threads.map((t) => (t.id === intoId || t.closed ? t : threadWithoutFiled(t, elsewhere.filter((f) => f.id && !took.has(f)), took, true))) };
  // The first post itself is not gone when the merge filed only the question, or the answer to him, that says its words.
  const said = post && (postInAsk(post) || postInReply(post, held.messages)) ? filed[0] : undefined;
  const lost = elsewhere.flatMap((f) => (took.has(f) || !f.id || f === said ? [] : [f.id]));
  const back = held.messages.filter((m) => m.mergedFrom === fromId).map((m): ThreadMessage => {
    const { mergedFrom: _from, mergedAt: _at, arrivedAt, ...rest } = m;
    // The arrival time the merge gave it goes; one it had before, or got since, stays.
    return { ...rest, ...(arrivedAt && arrivedAt !== mergedAt ? { arrivedAt } : {}), ...(kept?.marks?.[m.id] ?? {}) };
  });
  // Read only where there is no kept thread to come back: then the merge's messages are all there is of it.
  const first = back[0]!;
  // The ids merged into it before go back with it: the ones it held, or those whose record still names it.
  const pointsHere = (id: string) => cur.threads.some((t) => t.id === id && mergedAway(t) && t.mergedInto!.id === fromId);
  const ownIds = new Set(kept ? kept.from.was ?? [] : (into.was ?? []).filter(pointsHere));
  // With no record left, by the title the kept thread remembers it by.
  const title = into.wasBy?.[fromId]?.title?.trim() || undefined;
  const base: OrgThread = kept ? { ...kept.from, messages: [] }
    : record ? {
        id: fromId, title: record.title, state: record.state, messages: [], createdAt: record.createdAt, updatedAt: at, by,
        // A title its first message does not give was given to it: it stays when messages come and go.
        ...(record.title !== fallbackTitle(first.text, opts.lang) ? { titled: true } : {}),
        ...(record.apart ? { apart: record.apart } : {}),
        ...(ownIds.size ? { was: [...ownIds] } : {}),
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
  const notesGone = lost.length ? { ...notesOf, replies: [...(notesOf?.replies ?? []), ...lost] } : notesOf;
  const { movedFrom, ...plainBase } = base;
  const built: OrgThread = {
    ...plainBase, ...moveStands(movedFrom, kept?.home ?? cur.taskId), ...firstBack, messages: [...base.messages, ...back].sort((a, b) => a.at.localeCompare(b.at)), updatedAt: at, by,
    ...(marks?.length ? { turnWrites: marks } : {}),
    ...(notesGone ? { notesGone } : {}),
    // He took it back out: its own matter by his word, so no follow-up puts it back (thread-followup-joins.ts).
    splitOut: at,
  };
  // A record from before it kept the thread whole: the summary stayed in the kept thread's words, so a state of
  // answered with nothing under it to read (thread-answered-readable.ts) is work still open, until the node writes.
  const asks = kept?.asked !== undefined ? into.state === 'needs' && (!kept.asked || into.askId === kept.asked) : !answeredThere;
  const askStays = answeredThere ? ASK_PLACE : [];
  const settled = kept ? settledSince(built, into, asks, mergedAt ?? at) : answeredEmpty(built) ? { ...built, state: 'working' as const } : built;
  const unasked: OrgThread = answeredThere ? (({ reportAsk: _r, askThread: _a, ...rest }) => rest)(settled) : settled;
  // Messages filed while it was merged went home with it: which of them its words are is told anew before it is asked what he has read.
  const thread = kept && mergedAt ? ackedSince(namedIn(own.summaryRead ? { ...unasked, entriesRead: { ...unasked.entriesRead, ...own.summaryRead } } : unasked, undefined, true), mergedAt, sharedAnswers(cur.threads)) : unasked;

  // Its id, and the ids that went back with it, name the kept thread no longer (threadIdNow).
  const was = (next.was ?? []).filter((id) => id !== fromId && !ownIds.has(id));
  const wasBy = Object.fromEntries(Object.entries(next.wasBy ?? {}).filter(([id]) => was.includes(id)));
  const { was: _w, wasBy: _b, ...rest } = next;
  next = { ...rest, ...(notesGone ? { notesGone } : {}), ...(was.length ? { was } : {}), ...(Object.keys(wasBy).length ? { wasBy } : {}) };
  // The turns that wrote the merged thread wrote this one only through the merge: the marks it did not hold before go (the list rule).
  const without = { ...cur, threads: cur.threads.map((t) => (t.id === intoId ? next : t)) };
  const off = kept ? withoutStep(without, intoId, stepKeys.merge(fromId), { from: { ...kept.from, turnWrites: marks }, stays: askStays }) : without;
  const placed = off.threads.map((t) => (t.id === fromId ? thread : t));
  if (!record) placed.push(thread);
  // A reply-to that named one of them, or a message or reply that goes home, on the kept thread names it at home, on whichever thread the reply-to is.
  const homeIds = back.flatMap((m) => [m.id, ...((m as unknown as WithReplies).replies ?? []).flatMap(idOf)]);
  const home = new Map<string, Ref | null>([...homeIds.map((id) => [id, { thread: fromId, id }] as const), ...[...took].flatMap(([f, r]) => idOf(r).map((id) => [id, f.id && !stays.has(f.id) ? { thread: fromId, id: f.id } : null] as const))]);
  // What hung under the merged thread hangs under it again (thread-layers.ts), at any depth.
  const all = branchesAfterUnmerge(home.size ? placed.map((t) => repointed(t, home, intoId)) : placed, fromId, intoId, new Set(kept?.branches ?? []));
  // The next merge's summary may hold its words still: that one's Undo finds them on its own card (MergeKept `cardsOff`).
  const later = record && kept ? nextMerge({ threads: all }, record, intoId) : undefined;
  const cards = [...(kept?.cardsOff ?? []), { id: fromId, task: kept?.home ?? cur.taskId }];
  const made = later ? all.map((t) => (t === later ? { ...t, mergeKept: { ...t.mergeKept!, cardsOff: [...(t.mergeKept!.cardsOff ?? []), ...cards] } } : t)) : all;
  // The summary each of the two has again needs no message of the merge's beside it.
  const named = repliedTo(made);
  const clean = new Map(made.flatMap((t) => (t.id === intoId || t.id === fromId ? [[t.id, withoutCarried(t, made, at, named)] as const] : [])));
  const threads = made.map((t) => clean.get(t.id)?.thread ?? t), dropped = [...clean.values()].flatMap((c) => c.off);
  const plain = made.map((t) => (t.id === fromId && thread !== unasked ? withoutCarried(unasked, made, at, named).plain : clean.get(t.id)?.plain ?? t));
  return { file: { ...cur, threads }, thread: threads.find((t) => t.id === fromId) ?? thread, messages: going.map((m) => m.id), into: intoId, taken: [...taken, ...dropped], noted: start, notes: noted.said, plain: { ...cur, threads: plain }, ...(kept?.home ? { home: kept.home } : {}) };
}
