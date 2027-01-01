/**
 * What a reply written with `covers` says again, the user does not read twice: without this, one matter
 * written several times stands on the card as often. The writer named the newest reply its own holds
 * (thread-keep-one.ts coversRefusal checked it under the lock); every reply up to it is stored handled by the
 * node's word (`acted.how` "done"), with the time of the reply that holds it (`in`), and the older read marks
 * of the same words move with it (thread-sweep-batch.ts readOlder). Its words stay on the thread, one press
 * away. Never touched: the reply that holds them, his decisions, a reply he put aside until later. Pure.
 *
 * The words above a decision line say the decision its own turn already asked by thread_update (withSaidByAsk): that
 * reply alone is held by the question, whose words and choices stay the op's (reply-card-op.ts).
 */
import { setReply, ThreadError, type OrgThread, type ThreadPatch, type ThreadTextSource, type ThreadsFile } from './threads-model.js';
import type { ThreadWriter } from './thread-message-types.js';
import { coversSaid, requestNamed } from './covers-scope.js';
import { asideNow } from './thread-message-fields.js';
import { clipTo, THREAD_ANSWER_MAX } from './thread-answer-max.js';
import { NO_LINE_REPLY } from './thread-known.js';
import { fileCarried, fileSummary, hisOwnWords, tellWaiting } from './thread-requests-replies.js';
import { summaryUnsaid, type Status5Thread } from './thread-status5.js';
import { keptDecisions } from './undecided.js';
import { requestAt } from './thread-requests-said.js';
import { keepAsWaited, namedAlone, noteLeft, unnamedAnswer, type WaitingSaid } from './unnamed-answer.js';
import { Edit } from './thread-requests-edit.js';
import type { SaidLine } from './reply-said.js';
import { FIRST_ROUND, isTold, numberedHolds, requestKey, standingAsk, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { carriedNote, descriptionOf, notesIn, reportSaidOn, splitEarlier, withoutCarriedNote } from './thread-reply-view.js';
import { wordsOf } from './thread-keep-one.js';
import { readOlder } from './thread-sweep-batch.js';
import { sweepUnseen } from './thread-sweep.js';
import { says } from './thread-text-stands.js';
import { nodeShared } from './thread-view.js';

/** The one reply a call with `covers` puts in the place of the unread ones. */
export interface Summary { at: string; text: string; by: ThreadWriter; source?: ThreadTextSource; /** Its writer says it answers none of his messages (reply-said.ts SaidLine `owed`): what waits goes on waiting, and is told of no more. */ owed?: true }

/** One write's `covers` as sent (covers-scope.ts coversSaid), its thread, and the reply that holds them where the call brought one. */
export interface Covers { thread: string; covers: string; summary?: Summary }

/**
 * The summary of a call with `covers`, taken out of its patch: it is one new message and the marks on those it holds, and
 * NOTHING else on the card changes for it (written as the card's own words it would take the place of a waiting
 * decision's, make its earlier note a message anew, and give a pending card a snooze). So the card's question, choices,
 * description, notes, state and snooze are no part of it, on a card of any age; what else the call names (a title, a state)
 * is written as ever. Null: a call that asks him something, closes or opens the card, or brings no words, is no summary.
 *
 * A reply with neither `covers` nor a state on a card whose decision waits is one more message in the same way (else it would become the
 * decision's words, and what the user should decide by would be stored as read): new words for the decision come with needs, or decision="same".
 */
export function takeSummary(t: OrgThread, patch: ThreadPatch, by: ThreadWriter, at: string, source?: ThreadTextSource, said?: readonly SaidLine[]): { summary: Summary; rest: ThreadPatch } | null {
  const { reply, reply_is: _is, news: _news, since_you_wrote: _since, state, ...others } = patch;
  if (by === 'human' || typeof reply !== 'string' || !reply.trim() || t.closed || t.movedTo || t.mergedInto) return null;
  const beside = t.state === 'needs' && state === undefined && patch.decision === undefined && !!(t.opener || t.messages.length) && reply.trim() !== descriptionOf(t)?.trim();
  if (patch.covers === undefined && !beside) return null;
  if (patch.ask !== undefined || patch.options !== undefined || patch.decision !== undefined || patch.close || patch.reopen || patch.outdated !== undefined || (patch.since_you_wrote !== undefined && state !== undefined) || (state === 'needs' && t.state !== 'needs')) return null;
  return { summary: { at, text: clipTo(reply.trim(), THREAD_ANSWER_MAX), by, ...(source ? { source } : {}), ...(said?.some((l) => l.thread === t.id && l.owed) ? { owed: true as const } : {}) }, rest: { ...others, ...(state !== undefined && state !== t.state ? { state } : {}) } };
}

/** The messages that say `s` on `t` word for word: the same call sent again files nothing, read by him since or not. */
export const saidAlready = (t: OrgThread, s: Summary): ThreadReply[] => [t.opener, ...t.messages].flatMap((m) => validReplies(m?.replies)).filter((r) => r.kind !== 'ask' && r.text === s.text);

/**
 * The card's own words, and the note under them, that no message says: filed as messages of their own first, two more the summary
 * holds. Under a newer message the next write would take them for said, and drop them. A decision's words stay the card's.
 */
function fileUnsaid(e: Edit, at: string): void {
  const t = e.t, on = e.latestRead();
  if (t.state === 'needs' || !on) return;
  // Words older than all he wrote there have no request of their own to stand under: they are kept as a note is.
  const older = headUnsaid(t) && !fileSummary(e) ? [headOf(t).trim()] : [], done = { acted: { at, how: 'done' as const, in: at } };
  for (const text of [...older, ...notesOf(t)]) if (text && !numberedHolds(e.t as unknown as RequestThread, text)) {
    const since = t.replyAt ?? t.updatedAt;
    fileCarried(e.head(on)!, e.round(on, FIRST_ROUND), { at: since, filedAt: since, kind: 'update', text, from: 'summary', noAnswer: true, placed: true, ...(t.reply_by === 'human' && text === older[0] ? { by: 'human' as const, acted: { at: since, how: 'reply' as const } } : done) });
  }
}

/** The card's own words, without a note under them. */
const headOf = (t: OrgThread): string => splitEarlier(descriptionOf(t) ?? '').head;
/** The earlier notes the card keeps under or beside its own words. */
const notesOf = (t: OrgThread): string[] => [...new Set([...notesIn(descriptionOf(t) ?? ''), ...(t.replyEarlier?.trim() ? [t.replyEarlier.trim()] : [])])];
/** No message says the card's own words: his own (thread-requests-replies.ts hisOwnWords) or the agent's. */
const headUnsaid = (t: OrgThread): boolean => summaryUnsaid(t as unknown as Status5Thread) && (t.reply_by !== 'human' || !!hisOwnWords(t));
/** Every word of the card's own stands in a message, each note too. */
const allSaid = (t: OrgThread): boolean => notesOf(t).every((n) => numberedHolds(t as unknown as RequestThread, n)) && !headUnsaid(t);

/** What the call's answer says of a plain reply beside a waiting decision: an agent that meant new wording learns how to send it. */
export const BESIDE_DECISION = 'Filed as a message under the question, which stays as it was; to reword the question send it with state="needs".';

/**
 * Files `s` on `e` as one more message, and answers what the agent is to be told of his that wait; null where one says it already. It stands
 * under the message its call names (`names`, else `covers`) and answers that one alone. Naming none, a plain reply answers the one that waits;
 * a summary says again what stands there and answers none, for it says nothing of a message it does not name. Else under the last he wrote that the agent read.
 */
export function putSummary(e: Edit, s: Summary, covers: string, names?: readonly number[], readTo?: string): { waits: WaitingSaid | null | undefined } | null {
  fileUnsaid(e, s.at);
  if (saidAlready(e.t, s).length) return null;
  const { ref, time } = coversSaid(covers), named = ref === undefined ? undefined : requestNamed(e.t, ref);
  const before = noteLeft(e, e.t as unknown as RequestThread, readTo, s.at), its = names?.length ? requestAt(e, names[0]!)?.key : undefined;
  const waits = named || its || s.owed ? undefined : unnamedAnswer(before, false, !!covers || !!names), none = !!s.owed || !!waits?.which.length;
  const on = its ?? (waits && !none ? e.msgs.flatMap((m) => (waits.to.includes(m.id) && m.req !== undefined ? [requestKey(m.req, m.reqNode)] : [])).at(-1) : undefined), key = its ?? (named?.key || on || e.latestRead());
  if (!key) throw new ThreadError('bad_input', 409, `Not written: thread ${e.t.id} has no message for a summary to stand under. Send the reply without covers.`);
  const holds = (named ? [key] : e.keys()).flatMap((k) => e.head(k)!.replies()).filter((r) => !r.acted && Date.parse(r.at) <= Date.parse(time || s.at));
  // It says what those say: an answer where one of them is, or where he waits for one. Under a decision that waits it is no answer to it.
  const answers = !s.owed && !standingAsk(e.head(key)!.replies(), e.t as never) && (!!on || holds.some((r) => r.kind === 'answer'));
  const { name } = fileCarried(e.head(key)!, e.round(key, FIRST_ROUND), { at: s.at, filedAt: s.at, kind: answers ? 'answer' : 'update', text: s.text, from: 'summary', placed: true, ...(none ? { noAnswer: true as const } : {}), by: s.by, ...(s.source ? { sid: s.source.sid, host: s.source.host } : {}) });
  const byLine = !!(its || named), filed = [{ key, name, keys: s.owed ? [] : [key], named: byLine, byLine }];
  namedAlone(e, before, filed, s.at);
  if (byLine) keepAsWaited(e, before, s.at, readTo, true);
  return { waits: s.owed ? undefined : tellWaiting(e, before, filed, { none, again: false, apart: byLine }, s.at, undefined) };
}

/**
 * The card's own words are the summary's now, where a message says every word they were (fileUnsaid): else the older, void ones would stand on the phone and in
 * an agent's thread_list as what the card says now. A decision's words stay, the task's own question too.
 */
function headed(t: OrgThread, s: Summary, id: string | undefined): OrgThread {
  // They say it already: only the note an older build left under them goes, where a message holds it.
  if (carriedNote(t).head.trim() === s.text) return numberedHolds(t as unknown as RequestThread, carriedNote(t).note) ? withoutCarriedNote(t, s.text) ?? t : t;
  // A report under a question still open is that question's: the next report takes its place there (report-said.ts settleReport).
  if (t.state === 'needs' || t.reportAsk || (reportSaidOn(t) && keptDecisions(t).length > 0) || !allSaid(t)) return t;
  const next = { ...t, replyAt: s.at, lineReplyAt: NO_LINE_REPLY };
  setReply(next, s.text, s.by, s.source);
  next.replyAt = s.at;
  if (id) next.last = id;
  delete next.wordsOver;
  return next;
}

function coveredOn(t: OrgThread, covers: string, at: string, shared: ReadonlySet<string>, only = false, by?: Summary): OrgThread {
  if (t.closed || t.movedTo || t.mergedInto) return t;
  const e = new Edit(t);
  const { ref, time } = coversSaid(covers), until = Date.parse(time || at), now = Date.parse(at);
  const named = ref === undefined ? undefined : requestNamed(t, ref);
  if (ref !== undefined && !named) return t;
  // `only`: the reply said at that very time, and none before it.
  const meant = (x: { at: string }): boolean => (only ? Date.parse(x.at) === until : Date.parse(x.at) <= until);
  const aside = (x: object | undefined): boolean => !!x && asideNow(x, t.opener, now);
  const all = e.keys().flatMap((k) => e.head(k)?.replies() ?? []);
  const newest = (of: readonly ThreadReply[]): ThreadReply | undefined => of.reduce<ThreadReply | undefined>((a, r) => (!a || r.at >= a.at ? r : a), undefined);
  // The reply that holds them is known by its words: filed into an older reply it adds to, it keeps that one's time.
  const summary = headOf(t);
  const holder = by ? saidAlready(t, by).filter((r) => !r.acted).at(-1) : only ? newest(all.filter((r) => r.kind === 'ask' && !r.acted)) : newest(all.filter((r) => says(r.text, summary))) ?? newest(all.filter((r) => !r.acted && !isTold(r) && Date.parse(r.at) > until));
  // A thread not numbered yet has no replies: its read marks alone say what he has to read.
  if (!holder && all.length) return t;
  const under = new Map([[t.opener, undefined] as const, ...t.messages.map((m) => [m, m.id] as const)].flatMap(([h, id]) => validReplies((h as { replies?: unknown } | undefined)?.replies).map((r) => [r.id ?? r.name + r.at, id] as const)));
  const itsOwn = (r: ThreadReply): boolean => !named || named.holds(under.get(r.id ?? r.name + r.at));
  const goes = (r: ThreadReply): boolean => r !== holder && !r.acted && r.kind !== 'ask' && meant(r) && !aside(r) && itsOwn(r);
  if (holder) {
    const acted = { at, how: 'done' as const, in: holder.at };
    for (const key of e.keys()) {
      const head = e.head(key)!;
      const replies = head.replies();
      if (replies.some(goes)) head.set({ replies: replies.map((r) => (goes(r) ? { ...r, acted } : r)) });
    }
  }
  const held = new Set([...(aside(t.opener) ? ['opener'] : []), ...t.messages.filter((m) => ((m as { replies?: object[] }).replies ?? []).some(aside)).map((m) => m.id)]);
  // The card's own words are the reply that holds them, whatever their time; beside a summary they are one more it holds, save a decision's or its very words.
  // A box is meant by its time, or by its words: an old copy of a reply that goes can carry a later time than that reply.
  const went = all.filter(goes);
  const marks = sweepUnseen(e.t, now, shared).filter((u) => (u.id !== 'description' || (!!by && t.state !== 'needs' && carriedNote(t).head.trim() !== by.text)) && !held.has(u.id) && (!named || named.holds(u.id === 'opener' ? undefined : u.id)) && (meant(u) || went.some((r) => says(r.text, wordsOf(t, u)))));
  const read = marks.length ? readOlder(e.t, marks, at, shared) : e.changed ? e.t : t;
  return by && holder ? headed(read, by, holder.id) : read;
}

function onThread(file: ThreadsFile, id: string, of: (t: OrgThread) => OrgThread): ThreadsFile {
  const t = file.threads.find((x) => x.id === id), next = t && of(t);
  return !next || next === t ? file : { ...file, threads: file.threads.map((x) => (x === t ? next : x)) };
}

/** `file` with what `c`'s reply holds no longer his to read. */
export const withCovered = (file: ThreadsFile, c: Covers, at: string): ThreadsFile =>
  onThread(file, c.thread, (t) => coveredOn(t, c.covers, at, nodeShared(file.threads), false, c.summary));

/** `file` with the reply said at `x.at` held by the question that waits on its thread; none waits there: as it is. */
export const withSaidByAsk = (file: ThreadsFile, x: { thread: string; at: string }, at: string): ThreadsFile =>
  onThread(file, x.thread, (t) => (t.state === 'needs' ? coveredOn(t, x.at, at, nodeShared(file.threads), true) : t));

/** Each reply `said` names (its thread, its time) held by the question that waits there, on `taskId`'s threads. */
export async function writeSaidByAsk(taskId: string, said: ReadonlyArray<{ thread: string; at: string }>): Promise<void> {
  if (!said.length) return;
  const at = new Date().toISOString();
  await (await import('./threads-store.js')).writeThreadsFor(taskId, (cur) => {
    const file = said.reduce((f, x) => withSaidByAsk(f, x, at), cur);
    return { file, out: undefined, ...(file === cur ? {} : { changed: { kind: 'swept' as const } }) };
  });
}
