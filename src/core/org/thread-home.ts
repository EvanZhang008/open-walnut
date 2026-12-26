/**
 * Where a message goes when a split or a move of it is taken back: one rule for every such Undo
 * (thread-change-undo.ts), worked out from the changes that stand NOW, never from where it was then.
 *
 * A message began in one thread (TakenFrom `homes`, homeOf). From there it follows the changes that stand:
 * the newest split or move that still holds it, then every merge its thread went into since (placeNow). So
 * its own thread when that is open, else the thread that one is merged into now, with that merge's mark on
 * it, so the merge's own Undo takes it along. Undos pressed in any order end in the same place: with none
 * left, every message is in the thread it began in.
 *
 * Its place may be on another node's Threads now (`away`): thread-change-undo.ts takes it there. Pure.
 */
import { reopened } from './thread-closed-by.js';
import { waitsForAnswer } from './thread-answer-facts.js';
import { changedFields, fieldsKept, keptSteps, repliesAsBefore, replyFieldsOf, sameThreadWord, stepKeys, takeStepOff, withFields, withKeptSteps } from './thread-kept-fields.js';
import { noUndo as no, said } from './thread-undo-words.js';
import type { MergeMarks, TakenFrom } from './thread-undoable.js';
import { fallbackTitle, movedAway, threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';

type Lang = Parameters<typeof fallbackTitle>[1];
type Mark = MergeMarks[string];
type Ids = Pick<OrgThread, 'was' | 'wasBy'>;

/** Where a message goes: a thread here, with the merge mark it carries there and the marks the merges on its way wrote over; or a thread of another node. */
export type Place = { id: string; mark: Mark; over: Array<{ record: string; mark: Mark }>; away?: undefined } | { id: string; away: string };

const sameTake = (a: TakenFrom, b: TakenFrom): boolean => a.id === b.id && a.at === b.at && a.messages[0] === b.messages[0];

/** The splits and moves of messages that stand on `file`, with the thread each brought them to: a merged thread's too, on its record. */
function standing(file: Pick<ThreadsFile, 'threads'>): Array<{ k: TakenFrom; to: string }> {
  return file.threads.flatMap((t) => [t, t.mergeKept?.from].flatMap((x) => (x ? [...(x.splitFrom ? [x.splitFrom] : []), ...(x.tookIn ?? [])] : [])).map((k) => ({ k, to: t.id })));
}

const newestOf = (file: Pick<ThreadsFile, 'threads'>, m: string, but: (x: { k: TakenFrom; to: string }) => boolean) =>
  standing(file).filter((x) => x.k.messages.includes(m) && !but(x)).reduce<{ k: TakenFrom; to: string } | undefined>((a, x) => (!a || x.k.at > a.k.at ? x : a), undefined);

const beganIn = (k: TakenFrom, m: string): string => k.homes?.[m] ?? k.marks?.[m]?.mergedFrom ?? k.id;

/** The thread message `m` of `t` began in, as far as what stands here says. Pure. */
export function homeOf(file: Pick<ThreadsFile, 'threads'>, t: Pick<OrgThread, 'id'>, m: Pick<ThreadMessage, 'id' | 'mergedFrom'>): string {
  const last = newestOf(file, m.id, () => false);
  if (last) return beganIn(last.k, m.id);
  const seen = new Set<string>();
  let id = m.mergedFrom;
  while (id && !seen.has(id)) {
    seen.add(id);
    const before = file.threads.find((x) => x.id === id)?.mergeKept?.marks?.[m.id]?.mergedFrom;
    if (!before) return id;
    id = before;
  }
  return id ?? t.id;
}

/** Where thread `start` is on `file` now, with the marks a message of it carries there. Null: nowhere. Pure. */
function followed(file: ThreadsFile, start: string): Place | null {
  let id = start, mark: Mark = {};
  const over: Array<{ record: string; mark: Mark }> = [];
  for (let hop = 0; hop < 64; hop++) {
    const t = file.threads.find((x) => x.id === id);
    if (!t) {
      const now = threadIdNow(file, id);
      if (now === id) return null;
      id = now;
    } else if (movedAway(t)) return { id, away: t.movedTo!.task };
    else if (t.closed && t.mergedInto) {
      if (t.mergedInto.task) return { id, away: t.mergedInto.task };
      over.push({ record: t.id, mark });
      mark = { mergedFrom: t.id, mergedAt: t.mergedInto.at };
      id = t.mergedInto.id;
    } else return { id, mark, over };
  }
  return null;
}

/** Where message `m` of the split or move `k` goes once that is taken back. `from`: the thread it leaves; `gone`: that thread goes with it. Null: nowhere. Pure. */
export function placeNow(file: ThreadsFile, k: TakenFrom, m: string, from: string, gone: boolean): Place | null {
  const last = newestOf(file, m, (x) => sameTake(x.k, k) || (gone && x.to === from));
  // The merged thread it was taken from has its record on another node now, moved there with the thread it went into: what stands of it is there.
  const on = last ? undefined : k.marks?.[m]?.mergedFrom, there = on ? followed(file, on) : null;
  if (there?.away !== undefined) return there;
  for (const start of [last?.to, beganIn(k, m), k.marks?.[m]?.mergedFrom, k.id]) {
    const place = start === undefined || (gone && start === from) ? null : followed(file, start);
    if (!place) continue;
    // Back in the very thread it was taken out of: the marks it had there, the record of an old merge gone or not.
    const had = k.marks?.[m];
    if (place.away === undefined && place.id === k.id && had && (!place.mark.mergedFrom || place.mark.mergedAt === had.mergedAt)) return { ...place, mark: had };
    return place;
  }
  // None of them is known here: the thread that has it moved to another node since.
  return k.on && k.on !== file.taskId ? { id: k.id, away: k.on } : null;
}

/** The arrival time a message with no answer of its own gets from the merge on its mark: it came under replies already there (threads-model.ts arrived). */
function arrivalOf(t: OrgThread, m: ThreadMessage, mark: Mark): Mark {
  if (!mark.mergedAt || mark.arrivedAt || m.answer) return mark;
  const spoke = [t.replyAt, ...t.messages.map((x) => x.answer?.at)].some((at) => !!at && at <= mark.mergedAt! && at > m.at);
  return spoke ? { ...mark, arrivedAt: mark.mergedAt } : mark;
}

export const withMark = (m: ThreadMessage, mark: Mark): ThreadMessage => {
  const { mergedFrom: _f, mergedAt: _a, arrivedAt: _r, ...rest } = m;
  return { ...rest, ...mark };
};

/** `file` with the thread `id` open for the words of `k`: opened again when the split closed it, nothing being left on it. Throws, in words for him. Pure. */
export function openFor(file: ThreadsFile, id: string, k: TakenFrom, at: string): ThreadsFile {
  const home = file.threads.find((t) => t.id === id)!;
  if (!home.closed) return file;
  // Closed by the split itself, nothing being left on it: it opens again. A close made since stands.
  if (!k.closed || home.id !== k.id || home.closed.at !== k.at) throw no(`${said(home.title)} is closed now. Reopen it first, then press Undo.`);
  return { ...file, threads: file.threads.map((t) => (t === home ? reopened(t, at) : t)) };
}

/** `t` with the ids `ids` naming it from now on, but those a live thread of `file` has. Pure. */
export function namedToo(file: ThreadsFile, t: OrgThread, ids: Ids): OrgThread {
  const open = new Set(file.threads.filter((x) => !x.mergedInto && !movedAway(x)).map((x) => x.id));
  const more = (ids.was ?? []).filter((id) => id !== t.id && !open.has(id) && !t.was?.includes(id));
  if (!more.length) return t;
  const by = Object.fromEntries(Object.entries(ids.wasBy ?? {}).filter(([id]) => more.includes(id)));
  return { ...t, was: [...(t.was ?? []), ...more], ...(t.wasBy || Object.keys(by).length ? { wasBy: { ...by, ...t.wasBy } } : {}) };
}

/** The marks the merges on a message's way wrote over, on their records, so each of those Undos gives them back. Pure. */
export function withMarksOver(file: ThreadsFile, m: string, place: Place): ThreadsFile {
  const over = place.away !== undefined ? [] : place.over.filter((x) => Object.keys(x.mark).length);
  if (!over.length) return file;
  return { ...file, threads: file.threads.map((t) => {
    const x = over.find((o) => o.record === t.id);
    return x && t.mergeKept && !t.mergeKept.marks?.[m] ? { ...t, mergeKept: { ...t.mergeKept, marks: { ...t.mergeKept.marks, [m]: x.mark } } } : t;
  }) };
}

/**
 * `file` with `messages` back in the open thread `id`, each with the mark `marks` gives it: it holds them as
 * it did before `k` took them, so its summary and its decision stay as they are; one that still waits for its
 * answer makes an answered thread work again. `ids`: the merged threads that went along. Pure.
 */
export function putBack(file: ThreadsFile, id: string, k: TakenFrom, messages: ReadonlyArray<{ m: ThreadMessage; mark: Mark }>, by: ThreadWriter, at: string, lang: Lang, ids: Ids = {}): ThreadsFile {
  return { ...file, threads: file.threads.map((t) => {
    if (t.id !== id) return t;
    const had = new Set(t.messages.map((m) => m.id));
    const { left, back } = repliesOnce(file, t.messages, messages.filter(({ m }) => !had.has(m.id)).map(({ m, mark }) => withMark(m, arrivalOf(t, m, mark))));
    const all = [...left, ...back].sort((a, b) => a.at.localeCompare(b.at));
    let next: OrgThread = { ...t, messages: all, updatedAt: at, by };
    if (!next.titled && all.length) next.title = fallbackTitle(all[0]!.text, lang);
    if (next.state === 'answered' && back.some((m) => waitsForAnswer(next, m))) next.state = 'working';
    next = withSeenMark(next, k);
    return namedToo(file, next, ids);
  }) };
}

type Filed = { id?: string; at?: string; filedAt?: string; text?: string; from?: string; acted?: unknown; carried?: unknown };
const repliesOf = (m: ThreadMessage): Filed[] => (m as { replies?: Filed[] }).replies ?? [];
const butReplies = (ms: readonly ThreadMessage[], off: (r: Filed) => boolean): ThreadMessage[] =>
  ms.map((m) => (repliesOf(m).some(off) ? { ...m, replies: repliesOf(m).filter((r) => !off(r)) } as ThreadMessage : m));

/**
 * The replies of a thread that gets messages back (`left`: what it holds, `back`: what comes), each once.
 * The thread's own words (its summary, its question) hang under a message: with that one taken out, the next
 * write filed them again under another, so of two copies the one filed first stays, with his act on either, and the other goes. One filed only
 * because the words had lost their message (`carried`, dated as the summary: thread-requests-write.ts summariesSaid) is the copy whatever its time. And the note of
 * a merge taken back meanwhile (OrgThread `notesGone`) stays gone, though it hung under one of `back`. Pure.
 */
export function repliesOnce(file: Pick<ThreadsFile, 'threads'>, left: readonly ThreadMessage[], back: readonly ThreadMessage[]): { left: ThreadMessage[]; back: ThreadMessage[] } {
  const notes = file.threads.flatMap((t) => [t.notesGone, t.mergeKept?.from.notesGone].flatMap((x) => x ?? []));
  const gone = new Set(notes.flatMap((x) => x.replies));
  const as = (m: ThreadMessage): ThreadMessage => notes.reduce((x, n) => (n.fields ? repliesAsBefore(x, n.fields) : x), m);
  // The one of `r` in the other half filed before it, or at the same time when that is `back`'s.
  const older = (h: Filed, r: Filed, ties: boolean): boolean => (!!h.carried !== !!r.carried ? !h.carried : (h.filedAt ?? '') < (r.filedAt ?? '') || (ties && (h.filedAt ?? '') === (r.filedAt ?? '')));
  const first = (r: Filed, others: readonly Filed[], ties: boolean): boolean => others.some((h) => h.id !== r.id && sameThreadWord(h, r) && older(h, r, ties));
  const [here, home] = [left.flatMap(repliesOf), back.flatMap(repliesOf)];
  const read = [...here, ...home].filter((r) => r.acted);
  const acted = (m: ThreadMessage): ThreadMessage => {
    const by = (r: Filed): unknown => (r.acted ? undefined : read.find((x) => x.id !== r.id && sameThreadWord(x, r))?.acted);
    return repliesOf(m).some(by) ? { ...m, replies: repliesOf(m).map((r) => { const act = by(r); return act ? { ...r, acted: act } : r; }) } as ThreadMessage : m;
  };
  return {
    left: butReplies(left, (r) => first(r, home, true)).map(acted),
    back: butReplies(back, (r) => (!!r.id && gone.has(r.id)) || first(r, here, false)).map(as).map(acted),
  };
}

/** His seen mark, when it stood on a message `k` took and that one is here again: back on it, unless a later one is there now. Pure. */
export function withSeenMark(t: OrgThread, k: TakenFrom): OrgThread {
  const at = (id: string | undefined): number => t.messages.findIndex((m) => m.id === id);
  if (!k.known || t.id !== k.id || at(k.known.through) < 0 || at(t.known?.through) > at(k.known.through)) return t;
  return { ...t, known: k.known };
}

/**
 * The records of the threads merged into `gone`, which leaves no record, name `id` now, so each keeps its own
 * Undo. `into`: what each of them changed of `id`, by its id (goneStepsOf); none: nothing. Pure.
 */
export function mergedHereNow(file: ThreadsFile, gone: string, id: string, into: ReadonlyMap<string, { on: string; fields: NonNullable<TakenFrom['into']> }>): ThreadsFile {
  const title = file.threads.find((t) => t.id === id)?.title ?? '';
  return { ...file, threads: file.threads.map((t) => {
    if (t.mergedInto?.id !== gone || t.mergedInto.task) return t;
    const kept = t.mergeKept, mine = into.get(t.id);
    return { ...t, mergedInto: { ...t.mergedInto, id, title }, ...(kept ? { mergeKept: { ...withFields(kept, mine?.fields ?? {}), ...(mine ? { on: mine.on } : {}), ...(kept.note ? { note: withFields(kept.note, replyFieldsOf(fieldsKept(kept.note))) } : {}) } } : {}) };
  }) };
}

/**
 * What each merge into `t` changes of the thread `t` goes back into, as if it had been made there: `t` as it was
 * before each of them (its steps taken off, newest first) put into that thread by `put`, one after the other. So a
 * merge into a thread that was a split, taken back after the split, takes its words off the thread they are on. Pure.
 */
export function goneStepsOf(file: ThreadsFile, t: OrgThread, at: string, home: OrgThread, put: (t: OrgThread) => OrgThread): Map<string, { on: string; fields: NonNullable<TakenFrom['into']> }> {
  const out = new Map<string, { on: string; fields: NonNullable<TakenFrom['into']> }>();
  const records = file.threads.filter((r) => r.mergeKept && r.mergedInto?.id === t.id && !r.mergedInto.task).sort((a, b) => a.mergedInto!.at.localeCompare(b.mergedInto!.at));
  let threads = file.threads, before = t;
  const stages = [t];
  for (const r of [...records].reverse()) {
    for (const key of [stepKeys.note(r.id), stepKeys.merge(r.id)]) {
      const off = takeStepOff(before, keptSteps(threads, t.id), key, key === stepKeys.merge(r.id) ? { from: r.mergeKept!.from as unknown as Record<string, unknown> } : {});
      before = off.thread;
      threads = withKeptSteps(threads, t.id, off.steps);
    }
    // Its own steps are off: what is left of them is no later step of the ones before it.
    threads = threads.filter((x) => x.id !== r.id);
    stages.unshift(before);
  }
  let last = home;
  stages.forEach((stage, i) => {
    const next = put(stage);
    if (i) out.set(records[i - 1]!.id, { on: new Date(Date.parse(at) + i).toISOString(), fields: changedFields(last, next) });
    last = next;
  });
  return out;
}
