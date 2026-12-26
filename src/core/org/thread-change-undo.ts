/**
 * One change an agent or Walnut made to a thread, taken back (thread-undoable.ts names them): the one
 * door of every Undo on a card (POST /tasks/:id/threads/:thread/undo). It asks undoableChanges first,
 * so what the card offers and what the server takes are one rule, and each kind has its own way back:
 *
 *   merge   the thread comes back under its own id with what the merge brought (thread-merge-back.ts); one
 *           that came from another node to be merged goes back there;
 *   split   its words go back into the thread they came from, opened again when the split closed it;
 *   take    the messages go back, the same way;
 *   move    the thread goes back to the node it came from;
 *   group   back under the parent it had, else under none; `out`: back under that parent.
 *
 * What was written since is kept: nothing here deletes a word. A refusal is a sentence for a person, a
 * thread by its title. Each Undo is heard once, with the next message: by the node whose session made the
 * change, so it does not make it again, by the one that loses the thread and by the one it is back on.
 */
import { log } from '../../logging/index.js';
import { branchesAfterMerge, branchFor, LayerRefusal, THREADS_LAYERS_OFF, threadsLayersOn, walnutPlacementsUndone, WALNUT_PLACES, WALNUT_UNDONE_LOG, WALNUT_WRITER, withBranch } from './thread-layers.js';
import { goneStepsOf, mergedHereNow, namedToo, openFor, placeNow, putBack, repliesOnce, withMark, withMarksOver, withSeenMark, type Place } from './thread-home.js';
import { keptSteps, stepKeys, takeStepOff, withKeptSteps } from './thread-kept-fields.js';
import { splitBack, undoRefusal, wayHome } from './thread-merge-back.js';
import { CHANGE_GONE, MOVE_UNDONE, noUndo as no, said, WORDS_BACK } from './thread-undo-words.js';
import { changeRecords, mergeMarks, undoableChanges, type ChangeKind, type TakenFrom, type UndoableChange } from './thread-undoable.js';
import { fallbackTitle, mergeThreads, splitThreadMessage, ThreadError, withoutMessages, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { repliedTo, withoutCarried } from './thread-requests-replies.js';
import { mergedTurnWrites } from './turn-write-mark.js';

type Lang = Parameters<typeof fallbackTitle>[1];

export { CHANGE_GONE };

/** The merge rule's refusals name ids and the call to make instead (thread-merge-way.ts): for him, what stands in the way, as he sees it. */
function joined<R>(by: ThreadWriter, fn: () => R): R {
  try {
    return fn();
  } catch (err) {
    if (by !== 'human' || !(err instanceof ThreadError)) throw err;
    throw no(err.code === 'last_message' ? 'Nothing would be left on this thread, so its words stay here.' : 'One of the two threads waits on your decision, so they stay apart. Answer it first, then press Undo.');
  }
}

/** `away`: threads this step left standing, each to go to the node its words belong on now and be taken back there (takeBack). */
export interface GivenBack { file: ThreadsFile; into: string; away: Array<{ id: string; task: string }> }

type Here = Exclude<Place, { away: string }>;

/** Where each of the words `k` took, still on `t`, goes now (thread-home.ts placeNow). Throws when one has no place, in words for him. */
function placesOf(file: ThreadsFile, t: OrgThread, k: TakenFrom, gone: boolean): Map<string, Place> {
  return new Map(t.messages.filter((m) => k.messages.includes(m.id)).map((m) => [m.id, placeNow(file, k, m.id, t.id, gone) ?? lost(k)]));
}
const lost = (k: TakenFrom): never => { throw no(`${said(k.title)} is no longer here, so the words cannot go back to it.`); };

/**
 * The words of `t` that belong on another node now, each node's in a thread of their own, still split out of
 * where they came from: it goes there and is taken back there (takeBack). Pure.
 */
function carved(file: ThreadsFile, t: OrgThread, k: TakenFrom, places: ReadonlyMap<string, Place>, by: ThreadWriter, at: string, lang: Lang, but?: string): { file: ThreadsFile; away: GivenBack['away'] } {
  const away: GivenBack['away'] = [];
  for (const task of new Set([...places.values()].flatMap((p) => (p.away && p.away !== but ? [p.away] : [])))) {
    const ids = [...places].filter(([, p]) => p.away === task).map(([m]) => m);
    const r = joined(by, () => splitThreadMessage(file, t.id, ids[0]!, by, at, undefined, lang, { along: ids.slice(1), keepOpen: true, undoes: true }));
    file = { ...r.file, threads: r.file.threads.map((x) => (x.id === r.thread.id ? { ...x, splitFrom: { ...k, messages: ids } } : x)) };
    away.push({ id: r.thread.id, task });
  }
  return { file, away };
}

/** `file` with `ids` (messages of `t`) each in its place here, one put-back per thread; those whose place is `t` itself only take their marks. Pure. */
function placed(file: ThreadsFile, t: OrgThread, k: TakenFrom, ids: readonly string[], places: ReadonlyMap<string, Place>, by: ThreadWriter, at: string, lang: Lang): ThreadsFile {
  const here = new Map(ids.map((m) => [m, places.get(m) as Here] as const));
  for (const [m, p] of here) file = withMarksOver(file, m, p);
  for (const id of new Set([...here.values()].map((p) => p.id))) {
    const back = t.messages.filter((m) => here.get(m.id)?.id === id).map((m) => ({ m, mark: here.get(m.id)!.mark }));
    const marks = new Map(back.map(({ m, mark }) => [m.id, mark]));
    if (id === t.id) file = { ...file, threads: file.threads.map((x) => (x.id === id ? { ...x, messages: x.messages.map((m) => (marks.has(m.id) ? withMark(m, marks.get(m.id)!) : m)) } : x)) };
    else file = putBack(openFor(file, id, k, at), id, k, back, by, at, lang, { was: [...new Set(back.flatMap(({ mark }) => mark.mergedFrom ?? []))], wasBy: t.wasBy });
  }
  return file;
}

/** What a thread made by a split has while nothing was written on it but answers under its messages. */
const BARE = new Set(['id', 'title', 'titled', 'state', 'messages', 'createdAt', 'updatedAt', 'by', 'splitOut', 'splitFrom', 'tookIn', 'was', 'wasBy', 'nextN', 'tno', 'branchOf', 'branchBefore', 'turnWrites', 'reactedAt', 'known', 'entered', 'enteredOn']);
const bare = (t: OrgThread): boolean => t.state !== 'needs' && Object.entries(t).every(([k, v]) => v === undefined || BARE.has(k));

/** `file` with the thread `id`, split out of another, taken back: its words each in the place they have now, what was written on it since with the first of them. Pure; throws ThreadError. */
export function unsplit(file: ThreadsFile, id: string, by: ThreadWriter, at: string, lang?: Lang): GivenBack {
  let cur = file.threads.find((t) => t.id === id);
  const k = cur?.splitFrom;
  if (!cur || !k) throw no(CHANGE_GONE);
  const places = placesOf(file, cur, k, true);
  const first = cur.messages.find((m) => places.has(m.id));
  const main = first ? places.get(first.id)! : placeNow(file, k, '', id, true) ?? lost(k);
  const out = carved(file, cur, k, places, by, at, lang, main.away);
  file = out.file;
  cur = file.threads.find((t) => t.id === id)!;
  // Its first words belong on another node: it goes there with what is left on it, and is taken back there.
  if (main.away) {
    const mine = new Set(cur.messages.filter((m) => places.has(m.id) && !places.get(m.id)!.away).map((m) => m.id));
    file = placed(file, cur, k, [...mine], places, by, at, lang);
    const left: OrgThread = { ...cur, messages: cur.messages.filter((m) => !mine.has(m.id)), splitFrom: { ...k, messages: k.messages.filter((m) => !mine.has(m)) } };
    return { file: mine.size ? { ...file, threads: file.threads.map((t) => (t.id === id ? left : t)) } : file, into: id, away: [{ id, task: main.away }, ...out.away] };
  }
  const others = cur.messages.filter((m) => places.has(m.id) && places.get(m.id)!.id !== main.id).map((m) => m.id);
  file = placed(file, cur, k, others, places, by, at, lang);
  const rest: OrgThread = { ...cur, messages: cur.messages.filter((m) => !others.includes(m.id)) };
  file = openFor(file, main.id, k, at);
  let merges: ReturnType<typeof goneStepsOf> = new Map();
  if (bare(rest) && rest.messages.every((m) => places.has(m.id))) {
    file = placed(file, rest, k, rest.messages.map((m) => m.id), places, by, at, lang);
    file = { ...file, threads: branchesAfterMerge(file.threads.filter((t) => t.id !== id), cur, main.id) };
  } else {
    // The one merge rule carries what was written on it since; it never stood as a card of its own, so it leaves no record.
    const whole = file;
    const carried = (t: OrgThread) => mergeThreads({ ...whole, threads: whole.threads.map((x) => (x.id === id ? t : x)) }, id, main.id, by, at, { carry: true, record: false });
    file = joined(by, () => carried(rest)).file;
    const home = whole.threads.find((t) => t.id === main.id)!;
    // Before its first merge it was a split and no more: put back so, it changes nothing of its home.
    merges = goneStepsOf(whole, rest, at, home, (t) => (bare(t) ? home : carried(t).thread));
    const marks = { ...mergeMarks(rest.messages), ...Object.fromEntries(rest.messages.flatMap((m) => (places.has(m.id) ? [[m.id, (places.get(m.id) as Here).mark]] : []))) };
    for (const m of rest.messages) if (places.has(m.id)) file = withMarksOver(file, m.id, places.get(m.id)!);
    const came = new Set(rest.messages.map((m) => m.id));
    file = { ...file, threads: file.threads.map((t) => {
      if (t.id !== main.id) return t;
      const { left, back } = repliesOnce(file, t.messages.filter((m) => !came.has(m.id)), t.messages.filter((m) => came.has(m.id)));
      const messages = [...left, ...back.map((m) => (marks[m.id] ? withMark(m, marks[m.id]!) : m))].sort((a, b) => a.at.localeCompare(b.at));
      return withSeenMark(titledByFirst({ ...t, messages }, lang), k);
    }) };
  }
  // What was moved into it goes on in the thread that holds it now, each move with its own Undo still.
  const had = cur;
  const turnWrites = (t: OrgThread) => mergedTurnWrites(t.turnWrites, had.turnWrites);
  file = { ...file, threads: file.threads.map((t) => (t.id !== main.id ? t : {
    ...namedToo(file, t, { was: [id, ...(had.was ?? [])], wasBy: { ...had.wasBy, [id]: { by, at, title: had.title } } }),
    ...(turnWrites(t) ? { turnWrites: turnWrites(t) } : {}), ...(had.tookIn?.length ? { tookIn: [...had.tookIn, ...(t.tookIn ?? [])] } : {}),
  })) };
  return { file: mergedHereNow(file, id, main.id, merges), into: main.id, away: out.away };
}

/** `t` under the title Walnut gives a thread nobody named: its first message's. Pure. */
const titledByFirst = (t: OrgThread, lang: Lang): OrgThread => (t.titled || !t.messages.length ? t : { ...t, title: fallbackTitle(t.messages[0]!.text, lang) });

/** `file` with the messages `k` brought into `id` each in the place it has now. Pure; throws ThreadError. */
export function untake(file: ThreadsFile, id: string, k: TakenFrom, by: ThreadWriter, at: string, lang?: Lang): GivenBack {
  let cur = file.threads.find((t) => t.id === id)!;
  const places = placesOf(file, cur, k, false);
  const out = carved(file, cur, k, places, by, at, lang);
  file = out.file;
  cur = file.threads.find((t) => t.id === id)!;
  const here = cur.messages.filter((m) => places.has(m.id)).map((m) => m.id);
  file = placed(file, cur, k, here, places, by, at, lang);
  const going = new Set(here.filter((m) => places.get(m)!.id !== id));
  const steps = keptSteps(file.threads, id);
  let next = file.threads.find((t) => t.id === id)!;
  if (going.size) next = joined(by, () => withoutMessages(next, going, by, at));
  const off = takeStepOff(titledByFirst(next, lang), steps, stepKeys.take(k));
  file = { ...file, threads: withKeptSteps(file.threads.map((t) => (t.id === id ? off.thread : t)), id, off.steps) };
  // The merged threads whose last words went along name the thread those words are in (threadIdNow).
  const left = new Set(next.messages.map((m) => m.mergedFrom));
  const went = new Set(cur.messages.filter((m) => going.has(m.id) && m.mergedFrom && !left.has(m.mergedFrom)).map((m) => m.mergedFrom!));
  file = { ...file, threads: file.threads.map((t) => {
    if (t.id !== id) return t;
    const { tookIn, was, wasBy, ...rest } = t;
    const [kept, ids] = [(tookIn ?? []).filter((x) => x.at !== k.at || x.id !== k.id || x.messages[0] !== k.messages[0]), (was ?? []).filter((x) => !went.has(x))];
    const byId = Object.fromEntries(Object.entries(wasBy ?? {}).filter(([x]) => ids.includes(x)));
    return { ...rest, ...(kept.length ? { tookIn: kept } : {}), ...(ids.length ? { was: ids } : {}), ...(Object.keys(byId).length ? { wasBy: byId } : {}) };
  }) };
  const to = here.map((m) => places.get(m)!.id).find((x) => x !== id);
  return { file, into: to ?? out.away[0]?.id ?? id, away: out.away };
}

/** `file` with `id` back under the parent it had before its last move, else under none. Pure; throws ThreadError. */
export function regrouped(file: ThreadsFile, id: string, by: ThreadWriter, at: string): ThreadsFile {
  const t = file.threads.find((x) => x.id === id);
  const now = t?.branchOf;
  const before = t?.branchBefore && t.branchBefore.to === (now?.id ?? '') ? t.branchBefore.was : undefined;
  if (!t || (!now && !before)) throw no(CHANGE_GONE);
  const out = now ? withBranch(file, id, null, { by, at }) : file;
  const forget = (f: ThreadsFile): ThreadsFile => ({ ...f, threads: f.threads.map((x) => { if (x.id !== id || !x.branchBefore) return x; const { branchBefore: _b, ...rest } = x; return rest; }) });
  if (!before) return forget(out);
  try {
    // Walnut's own grouping is put back as Walnut's by him alone (thread-layers.ts WALNUT_PLACES).
    const walnuts = before.via === 'walnut' || (!before.via && before.by === WALNUT_WRITER);
    const target = { id: before.id, back: true, ...(before.name ? { name: before.name } : {}), via: walnuts && by !== 'human' ? 'said' as const : before.via ?? (walnuts ? 'walnut' as const : 'said' as const), ...(before.from ? { from: before.from } : {}) };
    const own = walnuts && by !== 'human';
    const branch = branchFor(out, id, target, own ? by : before.by as ThreadWriter, own ? at : before.at);
    return forget(withBranch(out, id, branch, { by, at, ...(walnuts && by === 'human' ? { walnut: WALNUT_PLACES } : {}) }));
  } catch (err) {
    if (!(err instanceof LayerRefusal)) throw err;
    // The parent it had is gone, or hangs under this thread now: out from under this one is the way back that is left.
    if (now) return forget(out);
    throw no(`${said(before.name)} is no longer here, so this thread cannot go back under it.`);
  }
}

/** Which change he means: its kind and time, and for a merge, a split or a take the other thread. */
export interface ChangeNamed { kind: ChangeKind; at: string; thread?: string }

/**
 * The changes of `rows` he can take back, by thread id (only those with one), as the thread list serves
 * them. `stored`: the node's threads as the store holds them, the same records the Undo itself reads
 * (undoThreadChange): the list's own rows leave out what a merge keeps (node-view.ts).
 */
export async function undoableOf(stored: readonly OrgThread[], rows: ReadonlyArray<{ id: string }>, now: number): Promise<Map<string, UndoableChange[]>> {
  const opts = { now, layers: await threadsLayersOn() };
  const records = changeRecords(stored);
  const out = new Map<string, UndoableChange[]>();
  for (const { id } of rows) {
    const t = records.byId.get(id);
    const changes = t ? undoableChanges(t, records, opts) : [];
    if (changes.length) out.set(id, changes);
  }
  return out;
}

/** What the node whose session made the change is told, one line with the ids it needs. `who`: who took it back. Pure. */
export function undoneLine(id: string, c: UndoableChange, who = 'The user'): string {
  const what = c.kind === 'merge' ? `your merge of ${c.thread} into ${id}: they are two threads again`
    : c.kind === 'split' ? `your split of ${id} out of ${c.thread}: its messages are back in ${c.thread}`
    : c.kind === 'take' ? `your move of messages from ${c.thread} to ${id}: they are back in ${c.thread}`
    : c.kind === 'move' ? `your move of ${id}: it is back on the Threads it came from`
    : c.kind === 'group' ? `where you put ${id}: it hangs under that parent no more`
    : `your taking ${id} out from under its parent: it hangs there again`;
  return `${who} undid ${what}. Leave it so unless the user asks for it again.`;
}

/** Who hears of an Undo, and its one line: the node that made the change, and with a thread that went back to another node, both nodes. The one that took it back knows. Pure. */
export function undoTold(node: string, id: string, c: UndoableChange, out: { thread: Pick<OrgThread, 'id' | 'title'> | null; node: string }, by: ThreadWriter): Array<{ node: string; line: string }> {
  const who = by === 'human' ? 'The user' : by === 'agent' ? 'Walnut' : 'Another task';
  const lines = new Map<string, string[]>();
  const add = (to: string, line: string) => { if (by !== `task:${to}`) lines.set(to, [...(lines.get(to) ?? []), line]); };
  if (c.by.startsWith('task:')) add(c.by.slice('task:'.length), undoneLine(id, c, who));
  if (out.node !== node && out.thread && (c.kind === 'split' || c.kind === 'take')) {
    add(out.node, `Thread ${out.thread.id} ${JSON.stringify(out.thread.title)} on your Threads has messages back that were taken out of it: ${who === 'The user' ? 'the user' : who} undid that. It is yours to keep current.`);
  } else if (out.node !== node && out.thread) {
    const thread = `Thread ${out.thread.id} ${JSON.stringify(out.thread.title)}`;
    add(node, `${thread} left your Threads: ${who === 'The user' ? 'the user' : who} undid ${c.kind === 'merge' ? `its merge into ${id}` : 'its move here'}, so it is on task ${out.node} again and no longer yours.`);
    add(out.node, `${thread} is back on your Threads, yours to keep current: ${who === 'The user' ? 'the user' : who} undid ${c.kind === 'merge' ? 'its merge into a thread of another task' : 'its move to another task'}.`);
  }
  return [...lines].map(([to, said]) => ({ node: to, line: said.join(' ') }));
}

/**
 * Take back one change of thread `id` on `node`. Returns the thread he should see now: the one that came
 * back (merge), the one the words are in again (split, take), else the thread itself. Throws
 * ThreadError: `undo_gone` when the change is not one the card offers now.
 */
export async function undoThreadChange(node: string, id: string, named: ChangeNamed, by: ThreadWriter): Promise<{ thread: OrgThread | null; node: string }> {
  const store = await import('./threads-store.js');
  const file = await store.readThreads(node);
  const t = file.threads.find((x) => x.id === id);
  if (!t) throw new ThreadError('no_thread', 404, 'That thread is not on this node.');
  const change = undoableChanges(t, changeRecords(file.threads), { now: Date.now(), layers: await threadsLayersOn() })
    .find((c) => c.kind === named.kind && c.at === named.at && (named.thread === undefined || c.thread === named.thread));
  if (!change) {
    if ((named.kind === 'group' || named.kind === 'out') && !await threadsLayersOn()) throw new ThreadError('bad_input', 409, THREADS_LAYERS_OFF);
    throw no(CHANGE_GONE);
  }
  const kept = change.kind === 'merge' && t.mergedInto ? t.mergedInto.id : id;
  const out = await takeBack(node, kept, change, file, by);
  log.task.info('org thread change undone', { taskId: node, threadId: id, kind: change.kind, of: change.thread, madeBy: change.by, by, now: out.thread?.id, node: out.node });
  const told = undoTold(node, kept, change, out, by);
  // One line per Undo: a second one of the same thread is news of its own, never in the first one's place.
  if (told.length) { const { rideToNode } = await import('./thread-ack.js'); for (const x of told) await rideToNode(x.node, `undo:${change.kind}:${change.thread ?? id}:${change.at}`, x.line); }
  return out;
}

async function takeBack(node: string, id: string, c: UndoableChange, read: ThreadsFile, by: ThreadWriter): Promise<{ thread: OrgThread | null; node: string }> {
  const store = await import('./threads-store.js');
  const now = async (at: string, tid: string) => (await store.readThreads(at)).threads.find((x) => x.id === tid) ?? null;
  if (c.kind === 'merge') {
    const back = await splitBack(node, id, c.thread!, by).catch((err: unknown) => { throw undoRefusal(err); });
    if (!back.thread) throw no(CHANGE_GONE);
    return { thread: back.thread, node: back.node };
  }
  if (c.kind === 'move') {
    const home = read.threads.find((x) => x.id === id)!.movedFrom!.task;
    const ends = await wayHome(node, home);
    await store.moveThread({ ...ends, threadId: id, by, kind: 'hand', why: MOVE_UNDONE, back: true });
    return { thread: await now(home, id), node: home };
  }
  if (c.kind === 'split' || c.kind === 'take') return giveBack(node, id, c, by);
  const at = new Date().toISOString();
  let undone: ReturnType<typeof walnutPlacementsUndone> = [];
  await store.writeThreadsFor(node, (cur) => {
    const t = cur.threads.find((x) => x.id === id);
    if (!t || (t.branchOf?.at ?? t.branchBefore?.at) !== c.at) throw no(CHANGE_GONE);
    const next = regrouped(cur, id, by, at);
    undone = walnutPlacementsUndone(cur.threads, next.threads);
    return { file: next, out: null, changed: { kind: 'updated', threadId: id } };
  }, { move: true });
  for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId: node, ...u, by });
  return { thread: await now(node, id), node };
}

/**
 * A split or a take taken back: one write here, and for words whose place is on another node now, the thread
 * that holds them moves there and is taken back there. That node is asked first whether it takes a thread, so
 * a refusal leaves everything as it was. A failure in between leaves a split thread with its own Undo.
 */
async function giveBack(node: string, id: string, c: Pick<UndoableChange, 'kind' | 'at' | 'thread'>, by: ThreadWriter, hops = 0): Promise<{ thread: OrgThread | null; node: string }> {
  const store = await import('./threads-store.js');
  const lang = await (await import('../human-inbox/walnut-letters/languages.js')).walnutLetterLanguage();
  const at = new Date().toISOString();
  const step = (cur: ThreadsFile): GivenBack => {
    const t = cur.threads.find((x) => x.id === id);
    const k = c.kind === 'split' ? t?.splitFrom : t?.tookIn?.find((x) => x.at === c.at && x.id === c.thread);
    if (!k || k.at !== c.at) throw no(CHANGE_GONE);
    const back = c.kind === 'split' ? unsplit(cur, id, by, at, lang) : untake(cur, id, k, by, at, lang);
    // A message a merge filed of a summary may have gone along with them, that merge taken back since: it comes off here.
    const named = repliedTo(back.file.threads);
    const threads = back.file.threads.map((t) => (t.id === back.into || t.id === id ? withoutCarried(t, back.file.threads, at, named).thread : t));
    return threads.some((t, i) => t !== back.file.threads[i]) ? { ...back, file: { ...back.file, threads } } : back;
  };
  for (const { task } of step(await store.readThreads(node)).away) await wayHome(node, task);
  let r: GivenBack | undefined;
  await store.writeThreadsFor(node, (cur) => {
    r = step(cur);
    return { file: r.file, out: null, ...(r.file === cur ? {} : { changed: { kind: 'merged' as const, threadId: r.into } }) };
  }, { move: true });
  let out: { thread: OrgThread | null; node: string } | undefined;
  for (const a of r!.away) {
    await store.moveThread({ ...await wayHome(node, a.task), threadId: a.id, by, kind: 'hand', why: WORDS_BACK, back: true });
    // Two nodes that each name the other hold it no further than this: it stays a split thread there, with its Undo.
    const far = hops < 4 ? await giveBack(a.task, a.id, { kind: 'split', at: c.at }, by, hops + 1) : { thread: null, node: a.task };
    if (a.id === r!.into) out = far;
  }
  return out ?? { thread: (await store.readThreads(node)).threads.find((x) => x.id === r!.into) ?? null, node };
}
