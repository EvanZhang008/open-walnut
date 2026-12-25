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
import { reopened } from './thread-closed-by.js';
import { branchFor, LayerRefusal, THREADS_LAYERS_OFF, threadsLayersOn, walnutPlacementsUndone, WALNUT_PLACES, WALNUT_UNDONE_LOG, WALNUT_WRITER, withBranch } from './thread-layers.js';
import { CHANGE_GONE, noUndo as no, said, splitBack, undoRefusal, wayHome } from './thread-merge-back.js';
import { changeRecords, mergeMarks, undoableChanges, type ChangeKind, type MergeMarks, type TakenFrom, type UndoableChange } from './thread-undoable.js';
import { fallbackTitle, mergeThreads, movedAway, splitMessageInto, ThreadError, threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';

type Lang = Parameters<typeof fallbackTitle>[1];

export { CHANGE_GONE };

/** The thread the words of `k` go back to, open: `file` with it opened again when the split closed it. Throws when they have no place there. */
function placeBack(file: ThreadsFile, k: TakenFrom, at: string): { file: ThreadsFile; id: string } {
  const id = threadIdNow(file, k.id);
  const home = file.threads.find((t) => t.id === id);
  if (!home || movedAway(home)) throw no(`${said(home?.title ?? k.title)} is no longer here, so the words cannot go back to it.`);
  if (!home.closed) return { file, id };
  // Closed by the split itself, nothing being left on it: it opens again. A close made since stands.
  if (!k.closed || home.closed.at !== k.at) throw no(`${said(home.title)} is closed now. Reopen it first, then press Undo.`);
  return { file: { ...file, threads: file.threads.map((t) => (t === home ? reopened(t, at) : t)) }, id };
}

/** The merge rule's refusals name ids and the call to make instead (thread-merge-way.ts): for him, what stands in the way, as he sees it. */
function joined<R>(by: ThreadWriter, fn: () => R): R {
  try {
    return fn();
  } catch (err) {
    if (by !== 'human' || !(err instanceof ThreadError)) throw err;
    throw no(err.code === 'last_message' ? 'Nothing would be left on this thread, so its words stay here.' : 'One of the two threads waits on your decision, so they stay apart. Answer it first, then press Undo.');
  }
}

/**
 * The words `marks` names back on `id` as they were there: with the marks of the merges that brought them
 * (none: no mark), never this way back's own, and the thread's stand-in title from its first message
 * again. `gone`: the thread they came back out of, which leaves no record: a thread merged into it names
 * this one now, so that merge has its own Undo still. Pure.
 */
function settledBack(file: ThreadsFile, id: string, marks: MergeMarks, lang: Lang, gone?: string): ThreadsFile {
  const title = (t: OrgThread, first: ThreadMessage | undefined): string => (!t.titled && first ? fallbackTitle(first.text, lang) : t.title);
  const threads = file.threads.map((t) => {
    if (t.id !== id) return t;
    const messages = t.messages.map((m) => {
      if (!marks[m.id]) return m;
      const { mergedFrom: _f, mergedAt: _a, arrivedAt: _r, ...rest } = m;
      return { ...rest, ...marks[m.id] };
    });
    return { ...t, messages, title: title(t, messages[0]) };
  });
  const home = threads.find((t) => t.id === id)!;
  return { ...file, threads: gone ? threads.map((t) => (t.mergedInto?.id === gone && !t.mergedInto.task ? { ...t, mergedInto: { ...t.mergedInto, id, title: home.title } } : t)) : threads };
}

/** `file` with the thread `id`, split out of another, back in it whole. Pure; throws ThreadError. */
export function unsplit(file: ThreadsFile, id: string, by: ThreadWriter, at: string, lang?: Lang): { file: ThreadsFile; into: string } {
  const cur = file.threads.find((t) => t.id === id);
  if (!cur?.splitFrom) throw no(CHANGE_GONE);
  const place = placeBack(file, cur.splitFrom, at);
  // The one merge rule carries what was written on it since; it never stood as a card of its own, so it leaves no record.
  const merged = joined(by, () => mergeThreads(place.file, id, place.id, by, at, { carry: true, record: false }));
  return { file: settledBack(merged.file, place.id, { ...mergeMarks(cur.messages), ...cur.splitFrom.marks }, lang, id), into: place.id };
}

/** `file` with the messages `k` brought into `id` back in the thread they came from. Pure; throws ThreadError. */
export function untake(file: ThreadsFile, id: string, k: TakenFrom, by: ThreadWriter, at: string, lang?: Lang): { file: ThreadsFile; into: string } {
  const place = placeBack(file, k, at);
  let next = place.file;
  for (const m of k.messages) {
    if (!next.threads.find((t) => t.id === id)?.messages.some((x) => x.id === m)) continue;
    const from = next;
    next = joined(by, () => splitMessageInto(from, id, m, place.id, by, at, lang, { keepOpen: true, undoes: true })).file;
  }
  const back = settledBack(next, place.id, { ...Object.fromEntries(k.messages.map((m) => [m, {}])), ...k.marks }, lang);
  return {
    into: place.id,
    file: { ...back, threads: back.threads.map((t) => {
      if (t.id !== id || !t.tookIn) return t;
      const { tookIn, ...rest } = t;
      const left = tookIn.filter((x) => x.at !== k.at || x.id !== k.id);
      return left.length ? { ...rest, tookIn: left } : rest;
    }) },
  };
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
  if (out.node !== node && out.thread) {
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
    await store.moveThread({ ...ends, threadId: id, by, kind: 'hand', why: 'the move was undone', back: true });
    return { thread: await now(home, id), node: home };
  }
  const lang = await (await import('../human-inbox/walnut-letters/languages.js')).walnutLetterLanguage();
  const at = new Date().toISOString();
  let shown = id;
  let undone: ReturnType<typeof walnutPlacementsUndone> = [];
  await store.writeThreadsFor(node, (cur) => {
    const t = cur.threads.find((x) => x.id === id);
    if (!t) throw no(CHANGE_GONE);
    if (c.kind === 'group' || c.kind === 'out') {
      if ((t.branchOf?.at ?? t.branchBefore?.at) !== c.at) throw no(CHANGE_GONE);
      const next = regrouped(cur, id, by, at);
      undone = walnutPlacementsUndone(cur.threads, next.threads);
      return { file: next, out: null, changed: { kind: 'updated', threadId: id } };
    }
    const k = c.kind === 'split' ? t.splitFrom : t.tookIn?.find((x) => x.at === c.at && x.id === c.thread);
    if (!k || k.at !== c.at) throw no(CHANGE_GONE);
    const r = c.kind === 'split' ? unsplit(cur, id, by, at, lang) : untake(cur, id, k, by, at, lang);
    shown = r.into;
    return { file: r.file, out: null, changed: { kind: 'merged', threadId: r.into } };
  }, { move: true });
  for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId: node, ...u, by });
  return { thread: await now(node, shown), node };
}
