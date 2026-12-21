/**
 * One subject is one thread, when the node names his new thread (2026-11-23, the thread monitor's
 * [dup]: his second word on acknowledged cards, 40 minutes after his first, opened a thread the node
 * then titled like the open one, so he had two cards for one subject). Words alone never merge: in
 * review, a merge on the title match put "build fails on Sonoma" under "build fails in CI".
 *
 *   in the answer  an untitled thread that is the subject of another listed thread is merged into it
 *                  (one holding his words is proposed to the chat instead, below):
 *                  FOR_USER_THREAD_MERGE: <ref> | <other ref>, before the answer's lines
 *   held           a title the answer gives instead that clearly repeats another open thread is not
 *                  written; the thread keeps Walnut's stand-in title and `titleHeld`
 *   asked          the next question names it with that thread when that thread is listed too (and
 *                  asks it no title): FOR_USER_THREAD_MERGE: <ref> merges it; an answer with thread
 *                  lines and no such line writes the held title
 * A merged thread's line and marks speak for the thread it went into when that one has none. A word
 * of his in it since the question keeps it as it is, and the next question asks again.
 * With threads_each_question on (org/thread-question.ts), a thread his question opened is never
 * offered for a merge: a held title of it is asked again as a title of its own, and a merge of it
 * the threads refuse (own_question) keeps its title held.
 * A thread holding his words is never merged by the answer, whatever it says (hasHisMessage): the side
 * question is no word of the chat's, so its merge is a proposal the chat answers (2026-12-16).
 */
import { mergeThreads, ThreadError, type OrgThread, type ThreadsFile, type ThreadWriter } from '../org/threads-model.js';
import { candidatesIn, sameSubjectCandidates, strongMatch, subjectIndex, type SubjectIndex } from '../org/thread-same-subject.js';
import { markerRe } from './status-marker.js';
import { isQuestionThread, OWN_QUESTION_DO } from '../org/thread-question.js';
import { walnutMayMerge } from '../org/thread-one-reply.js';
import { hasHisMessage } from '../org/thread-agent-files.js';

/** Held threads one question asks about at most. */
export const MERGES_ASKED_MAX = 3;
const TITLE_SHOWN_MAX = 60;

/** A listed thread holding a title, and the open thread it reads like; `own`: his question opened it (no merge is offered). */
export interface HeldTitle { title: string; like: string; likeTitle: string; own?: boolean }
/** A merge the answer may make: its thread and the one it goes into, with each one's newest message when asked. */
export interface MergeMark { id: string; into: string; upTo?: string; intoUpTo?: string }
/**
 * A title an answer gives (status-threads.ts ThreadMark, or a split line's). A split's is compared
 * with its own source too (2026-11-24, his VP: a message split out under its source's very title
 * left two cards with one title; the answer said another subject and named the same one).
 */
interface TitleMark { id: string; title?: string }

const clean = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > TITLE_SHOWN_MAX ? `${t.slice(0, TITLE_SHOWN_MAX - 3)}...` : t;
};
const newest = (t: Pick<OrgThread, 'messages'>): string => t.messages[t.messages.length - 1]?.id ?? '';

/** The open thread of the node a title for `id` clearly repeats, if any. Pure. */
export function repeatedBy(file: ThreadsFile, id: string, title: string, now: number): string | undefined {
  const others = file.threads.filter((t) => t.id !== id && !t.closed);
  return strongMatch(sameSubjectCandidates(title, [{ task: { id: file.taskId, title: '' }, threads: others }], now))?.id;
}

/** What the question says of `t` when it still holds a title and the thread it reads like is open. Pure. */
export function heldTitleOf(file: ThreadsFile, t: OrgThread): HeldTitle | undefined {
  if (!t.titleHeld || t.titled) return undefined;
  const like = file.threads.find((x) => x.id === t.titleHeld!.like && !x.closed);
  return like ? { title: t.titleHeld.title, like: like.id, likeTitle: like.title, ...(isQuestionThread(t) ? { own: true } : {}) } : undefined;
}

/**
 * Hold each title of the answer that repeats another open thread (pure, inside the answer's locked
 * write, before its lines): the ids held, whose title marks the plan then leaves out. A thread already
 * held, or titled since, is not held again: its title is written.
 */
export function holdRepeatTitles(file: ThreadsFile, titles: readonly TitleMark[], at: string): { file: ThreadsFile; held: Set<string> } {
  const held = new Set<string>();
  const now = Date.parse(at);
  const threads = file.threads.map((t) => {
    const m = titles.find((x) => x.id === t.id);
    if (!m?.title || t.closed || t.titled || t.titleHeld) return t;
    const like = repeatedBy(file, t.id, m.title, now);
    if (!like) return t;
    held.add(t.id);
    return { ...t, titleHeld: { title: m.title, like, at } };
  });
  return { file: held.size ? { ...file, threads } : file, held };
}

/** Threads he wrote in last before an untitled one opened, listed beside it, and how far back. */
export const NEAR_RECENT = 2;
const NEAR_WINDOW_MS = 24 * 3600_000;
/** Telling title words a thread shares with an untitled one's first message to be listed beside it. */
const NEAR_WORDS = 2;

/**
 * The open threads an untitled thread of his may be the subject of, listed beside it so the answer
 * can merge it there (2026-11-24, the threads inspection, item 5: a message of his more than three
 * minutes after his last opens a thread, and only a listed thread could take it, so on his VP about
 * nine subjects had two or three threads each). Title words found 1 of 11 such repeats: his short
 * follow-ups share none. The threads he wrote in last before it found 6 (2 of them): the
 * NEAR_RECENT he wrote in last within NEAR_WINDOW_MS, then the one his first words read most like.
 * Only a thread his message opened, not one the node opened. Pure.
 */
export function nearThreads(file: ThreadsFile, t: OrgThread, now: number, index?: SubjectIndex): string[] {
  const first = t.messages[0];
  // One kept apart (by anyone) is no merge of the answer's: nothing is listed beside it.
  if (t.titled || t.closed || t.movedTo || t.opener || t.apart || !first || isQuestionThread(t)) return [];
  const inPool = (x: OrgThread) => x.id !== t.id && !x.closed && !x.movedTo && x.createdAt <= first.at;
  const pool = file.threads.filter(inPool);
  const lastBefore = (x: OrgThread) => x.messages.reduce((a, m) => (m.at < first.at && m.at > a ? m.at : a), '');
  const recent = pool.map((x) => ({ id: x.id, at: lastBefore(x) }))
    .filter((r) => r.at && Date.parse(first.at) - Date.parse(r.at) <= NEAR_WINDOW_MS)
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, NEAR_RECENT).map((r) => r.id);
  const ids = new Set(pool.map((x) => x.id));
  const like = candidatesIn(index ?? openIndex(file, now), first.text)
    .find((c) => c.shared >= NEAR_WORDS && ids.has(c.id) && !recent.includes(c.id))?.id;
  return like ? [...recent, like] : recent;
}

/** The node's open threads with their telling words, read once for every untitled thread (nearAll). Pure. */
function openIndex(file: ThreadsFile, now: number): SubjectIndex {
  return subjectIndex([{ task: { id: file.taskId, title: '' }, threads: file.threads.filter((x) => !x.closed && !x.movedTo) }], now);
}

/** nearThreads of each untitled thread of `threads` that has any, the index built once. Pure. */
export function nearAll(file: ThreadsFile, threads: readonly OrgThread[], now: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const todo = threads.filter((t) => !t.titled && !t.opener);
  if (!todo.length) return out;
  const index = openIndex(file, now);
  for (const t of todo) {
    const near = nearThreads(file, t, now, index);
    if (near.length) out.set(t.id, near);
  }
  return out;
}

/** The line the question adds beside its title line: an untitled thread that is another listed one's subject. */
export const MERGE_UNTITLED_LINE = 'One that is the subject of another listed thread instead: FOR_USER_THREAD_MERGE: <ref> | <that ref> (a thread of his messages is never merged here: Walnut asks your chat, whose own line joins it, so give it its title line too; one waiting on him takes no line: answer his words there with thread_update). Unsure: keep it apart.';

/** The question's part for the held threads it asks about (each with the listed ref it reads like), '' for none. Pure. */
export function mergeQuestionPart(asked: ReadonlyArray<{ ref: string; held: HeldTitle; likeRef: string }>): string {
  const item = ({ ref, held, likeRef }: (typeof asked)[number]) => `${ref}, which you titled "${clean(held.title)}", reads like ${likeRef} "${clean(held.likeTitle)}"`;
  const merge = asked.filter((a) => !a.held.own);
  const own = asked.filter((a) => a.held.own);
  return [
    merge.length ? `Threads whose title repeats another listed one: ${merge.map(item).join('; ')}. The same subject: FOR_USER_THREAD_MERGE: <ref> | <that ref> (Walnut puts it under that one before your lines, so that one's line speaks for both; one holding his messages is only proposed to your chat);`
      + ' another subject: leave the line out, and the title you gave is written.' : '',
    // threads_each_question: his own question stays its own thread, so only its title is asked again.
    own.length ? `His own questions whose title repeats another listed thread: ${own.map(item).join('; ')}. Each stays its own thread: ${OWN_QUESTION_DO} (FOR_USER_THREAD_TITLE: <ref> | <title>).` : '',
  ].filter(Boolean).join('\n');
}

const MERGE_RE = markerRe('FOR_USER_THREAD_MERGE', 'gm');

/** A listed ref as the merge lines read it (status-threads.ts ThreadRef). */
interface MergeRef { id: string; untitled?: boolean; mergeInto?: string; upTo?: string }

/**
 * The merges an answer asks for, and the held threads the question asked about (`merges_checked`:
 * each is asked once, only when the answer has thread lines: one that lost them asked nothing). A
 * held thread merges only into the thread it was asked with; an untitled one into any other listed
 * thread. `ref` normalizes a ref as the thread lines do. Pure.
 */
export function readMergeLines(answer: string, refs: ReadonlyMap<string, MergeRef>, ref: (raw: string) => string, answered: boolean): { threads_merge?: MergeMark[]; merges_checked?: MergeMark[] } {
  const byId = new Map([...refs.values()].map((r) => [r.id, r]));
  const mark = (r: MergeRef, into: string): MergeMark => {
    const to = byId.get(into);
    return { id: r.id, into, ...(r.upTo !== undefined ? { upTo: r.upTo } : {}), ...(to?.upTo !== undefined ? { intoUpTo: to.upTo } : {}) };
  };
  const merges = new Map<string, MergeMark>();
  for (const m of answer.matchAll(MERGE_RE)) {
    const [a, b] = m[1].split(/[|｜]/);
    const from = refs.get(ref(a ?? ''));
    const into = b !== undefined ? refs.get(ref(b)) : undefined;
    const target = from?.mergeInto ?? (from?.untitled && into && into.id !== from.id ? into.id : undefined);
    if (from && target && (!into || into.id === target) && !merges.has(from.id)) merges.set(from.id, mark(from, target));
  }
  const checked = answered || merges.size ? [...refs.values()].filter((r) => !!r.mergeInto).map((r) => mark(r, r.mergeInto!)) : [];
  return { ...(merges.size ? { threads_merge: [...merges.values()] } : {}), ...(checked.length ? { merges_checked: checked } : {}) };
}

/** A merge the answer made: its thread, the one it went into, and that one's newest message before and after, and when asked. */
export interface HeldMerge { from: string; into: string; before: string; after: string; intoUpTo?: string }
/** A merge the answer asked for on a thread holding his words: never made, proposed to the session's chat instead. */
export interface ProposedMerge { from: string; into: string }

/**
 * A thread holding a message of his, or one his message opened: the status answer never merges it
 * (2026-12-16, a walk with a real session: the side question's FOR_USER_THREAD_MERGE put three new
 * questions of his into one open thread with no word from the chat, one of them after Walnut's own
 * check had read the pair as different subjects; his "ok, thanks" there then closed them all). The
 * chat agent files his messages; the answer's read is a proposal (org/thread-for-now.ts proposeRead).
 * Any message counts: a thread's messages are only ever his words as filed (thread-capture.ts; an
 * agent's reply on his card is his action too), and the per-message rule (thread-readable.ts
 * isHisMessage) needs the write's own `posted` ids, which an answer does not have: without them a post
 * of his on the node's Threads (`import`) would read as nobody's and be merged. Pure. One copy, shared
 * with Walnut's own placing (org/thread-agent-files.ts).
 */
export { hasHisMessage };

/**
 * The threads of `ids` still open and untitled keep the title they show as their own (pure, inside the
 * answer's write): a thread of his whose merge was proposed, with no title line in the answer, is
 * otherwise asked its title and offered the merge again at every turn end. Answers the ids written.
 */
export function titleAsShown(file: ThreadsFile, ids: readonly string[], by: ThreadWriter, at: string): { file: ThreadsFile; titled: string[] } {
  const titled: string[] = [];
  const threads = file.threads.map((t) => {
    if (!ids.includes(t.id) || t.closed || t.titled || t.titleHeld) return t;
    titled.push(t.id);
    return { ...t, titled: true, updatedAt: at, by };
  });
  return { file: titled.length ? { ...file, threads } : file, titled };
}

/**
 * Carry out the answer's merges and its word on the held threads it was asked about (pure, inside
 * the answer's locked write, before its lines). A thread he wrote in since the question, or one
 * titled since, is left as it is; a merge the threads refuse writes a held title instead; every other
 * held thread asked about takes its held title. A merge of a thread holding his words is never made
 * (hasHisMessage): it is `proposed`, and its held title is written, as a refused merge's is. Nor is
 * one of a pair kept apart, by anyone (walnutMayMerge: Walnut's own check reading them as different
 * subjects included).
 */
export function settleHeldTitles(file: ThreadsFile, checked: readonly MergeMark[], merges: readonly MergeMark[], by: ThreadWriter, at: string): { file: ThreadsFile; merged: HeldMerge[]; titled: string[]; proposed: ProposedMerge[] } {
  const merged: HeldMerge[] = [];
  const proposed: ProposedMerge[] = [];
  const titled: string[] = [];
  const settled = new Set<string>();
  const still = (c: MergeMark): OrgThread | undefined => {
    const t = file.threads.find((x) => x.id === c.id);
    return t && !t.closed && !t.titled && (c.upTo === undefined || newest(t) === c.upTo) ? t : undefined;
  };
  const writeHeld = (id: string) => {
    file = { ...file, threads: file.threads.map((x) => (x.id !== id || !x.titleHeld ? x : titledFrom(x, by, at))) };
    titled.push(id);
  };
  for (const m of merges) {
    settled.add(m.id);
    const t = still(m);
    if (!t) continue;
    const into = file.threads.find((x) => x.id === m.into);
    // His own question (threads_each_question) was offered no merge: its title stays held and is asked again.
    if (isQuestionThread(t)) continue;
    // His words: the chat agent's own line joins them, never this answer; one kept apart is not even proposed (status-threads.ts).
    if (hasHisMessage(t)) {
      if (into && walnutMayMerge(t, into)) proposed.push({ from: m.id, into: m.into });
      if (t.titleHeld) writeHeld(m.id);
      continue;
    }
    if (!into || !walnutMayMerge(t, into)) { if (t.titleHeld) writeHeld(m.id); continue; }
    try {
      const done = mergeThreads(file, m.id, m.into, by, at);
      merged.push({ from: m.id, into: m.into, before: newest(into!), after: newest(done.thread), ...(m.intoUpTo !== undefined ? { intoUpTo: m.intoUpTo } : {}) });
      file = done.file;
    } catch (err) {
      if (!(err instanceof ThreadError)) throw err;
      // No join is kept for later (threads_join_later): only a thread holding no word of his gets here, and no join of one waits on his decision.
      if (t.titleHeld) writeHeld(m.id);
    }
  }
  for (const c of checked) if (!settled.has(c.id) && still(c)?.titleHeld) writeHeld(c.id);
  return { file, merged, titled, proposed };
}

function titledFrom(t: OrgThread, by: ThreadWriter, at: string): OrgThread {
  const { titleHeld, ...rest } = t;
  return { ...rest, title: titleHeld!.title, titled: true, updatedAt: at, by };
}

/**
 * The answer's lines or marks after its merges (pure). One of the thread that went into another
 * speaks for that one when it has none of its own (else it is dropped), and one of the thread it went
 * into, written when that one's newest message was the question's, reads up to the merged newest (the
 * question showed both). A retargeted one reads that far only when the other had nothing newer than
 * the question; otherwise it keeps that one's fence, and holds.
 */
export function throughMerges<T extends { id: string; upTo?: string }>(items: readonly T[], merged: readonly HeldMerge[]): T[] {
  let out = [...items];
  for (const m of merged) {
    const own = out.some((x) => x.id === m.into);
    out = out.flatMap((x) => {
      if (x.id === m.into) return [x.upTo === m.before ? { ...x, upTo: m.after } : x];
      if (x.id !== m.from) return [x];
      if (own) return [];
      const fence = m.intoUpTo === undefined || m.intoUpTo === m.before ? m.after : m.intoUpTo;
      return [{ ...x, id: m.into, ...(x.upTo !== undefined ? { upTo: fence } : {}) }];
    });
  }
  return out;
}
