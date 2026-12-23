/**
 * What the "Hidden by Walnut" fold under a reply shows for its card lines (2026-11-29: the user keeps
 * the developer switch on and wants to read the card lines a session ends its reply with, each
 * thread one click away; 2026-11-30: as the session wrote them, with only the thread id a link).
 * Pure: the component is hidden-card-lines.tsx.
 *
 * The lines are read by the one card line parser, src/lib/card-tag.ts (cardSpans says which lines
 * each tag holds, one line or several, and readCardTags reads each tag whole). The text stays exactly
 * as written; in a tag the parser reads, the value of thread="..." and of merge="..." is cut out as an
 * id piece, which the fold draws as a link to the thread that holds that id now (threadNow). A line
 * that is no card line, or a tag the parser refuses, has no link and stays raw text.
 *
 * With the same switch his own message says where Walnut filed it when he only typed it in the chat
 * (2026-11-29, the user: a new thread Walnut opened for his message should show with the hidden
 * lines too): its `threads` hint, read by the shared reply-thread.ts, becomes "New thread" or
 * "Filed under", then the thread. A message he sent ON a thread has its thread line already.
 */
import { CARD_SHOW_READ, cardSpans, readCardTags } from '@open-walnut/card-tag';
import { isCardLinesOnly } from '../../../../src/lib/card-lines-out';
import { outsideFence } from '@open-walnut/message-about';
import { threadLineForm } from '@open-walnut/turn-end-marker';
import { apartOutTo, sentOnThread, threadOfHintText, type ReplyThread } from '@open-walnut/reply-thread';
import { TRIAGE_MAX_MS } from '@open-walnut/thread-groups';

/**
 * One of the chat's threads as its host read it (reply-thread-line.tsx HostThread is this): `was` the
 * ids merged into it, `movedTo` the task it moved on to, `mergedInto` the thread a merged record went
 * into, `forNow` set while the turn that answers his message has not placed the thread it opened
 * (experiment threads_one_matter).
 */
export interface LiveThread {
  id: string;
  title: string;
  movedTo?: { task: string; merged?: string };
  was?: readonly string[];
  mergedInto?: { id: string; task?: string };
  forNow?: string;
  /** His tangents that left it for a card of their own (experiment threads_apart_own_card): the line with that title opens that card (a line with no title: its reason, `why`). */
  apartOut?: ReadonlyArray<{ to: string; title: string; why?: string }>;
}

/** The hidden text in order: raw text (newlines included, character for character) and thread ids to link. */
export type HiddenPiece =
  | { kind: 'text'; text: string }
  | { kind: 'id'; id: string; attr: 'thread' | 'merge' | 'open'; line?: LineNamed };

/** What of a card line says which card it names, past its id (threadNow). */
export type LineNamed = { title?: string | undefined; apart?: string | undefined; merge?: string | undefined };

/** An id value of a card line: `thread="..."`, `merge="..."` or an opening line's `open="..."`, the value cut out. */
const ID_ATTRIBUTE = /(\s(thread|merge|open)=")([^"]+)(?=")/gu;

/** The hidden text cut into raw runs and the thread ids of the card tags the shared parser reads. Pure. */
export function hiddenPieces(text: string): HiddenPiece[] {
  const lines = text.split('\n');
  // Each tag whole, by its first line: one over several lines is one item, read as one.
  const ends = new Map(cardSpans(lines).filter((s) => s.closed).map((s) => [s.start, s.end] as const));
  const out: HiddenPiece[] = [];
  let run = '';
  const flush = () => { if (run) out.push({ kind: 'text', text: run }); run = ''; };
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) run += '\n';
    const end = ends.get(i);
    const tag = end === undefined ? lines[i] : lines.slice(i, end + 1).join('\n');
    if (end !== undefined) i = end;
    // A tag the parser reads: a card line, or an opening line (threads_card_stream).
    const read = end === undefined ? null : readCardTags(tag, CARD_SHOW_READ);
    if (!read || (!read.cards[0] && !read.opens?.length)) { run += tag; continue; }
    let at = 0;
    for (const m of tag.matchAll(ID_ATTRIBUTE)) {
      const start = m.index + m[1].length;
      run += tag.slice(at, start);
      flush();
      // Only a line kept apart may name another card than its id (threadNow): the rest carry no line.
      const c = m[2] === 'thread' ? read.cards[0] : undefined;
      const line = c?.apart ? { title: c.title, apart: c.apart } : undefined;
      out.push({ kind: 'id', id: m[3], attr: m[2] as 'thread' | 'merge' | 'open', ...(line ? { line } : {}) });
      at = start + m[3].length;
    }
    run += tag.slice(at);
  }
  flush();
  return out;
}

/**
 * The thread an id names in this chat now, as a thread link opens it (ReplyThread): its own record,
 * else the thread it was merged into (`was`), else `away`: this chat's list does not hold it, which
 * says nothing of whether it is kept (2026-12-22: a lead's answer on a subtask's live thread read
 * "No longer kept"). Where it lives is asked by whoever draws more than its id (thread-elsewhere.ts),
 * and by the click. With no list read yet the id is taken as it is. A thread that moved on opens where it went. `row`: the
 * ids of the reply row's own thread entries as served; a line kept apart with no title follows its
 * card's record only to one of them (review r27 M3), never without them. Pure.
 */
export function threadNow(id: string, threads: readonly LiveThread[] | null, line?: LineNamed, row?: readonly string[]): { thread: ReplyThread; title?: string } {
  return threadNowIn(id, threads, 0, line, row);
}

function threadNowIn(id: string, threads: readonly LiveThread[] | null, depth: number, line?: LineNamed, row?: readonly string[]): { thread: ReplyThread; title?: string } {
  if (!threads) return { thread: { id } };
  const own = threads.find((t) => t.id === id);
  // The line's tangent left this card for its own (reply-thread.ts apartOutTo, the turn end's rule): that card.
  const apart = line ? apartOutTo(own, line, row ? (e) => row.includes(e.to) : undefined) : null;
  if (apart && depth < 8 && threads.some((t) => t.id === apart)) return threadNowIn(apart, threads, depth + 1);
  // A merged record (thread-merged-record.ts) opens the thread it went into, here or on its node. One
  // merged across the tree names that task, yet the chat may read that thread itself (a lead's thread
  // this task answers): followed here, so its card stands on it (2026-12-13: such cards drew no foot).
  if (own?.mergedInto && depth < 8) {
    const into = own.mergedInto;
    if (into.task && !threads.some((t) => t.id === into.id)) return { thread: { id: into.id, node: into.task } };
    return threadNowIn(into.id, threads, depth + 1);
  }
  if (own?.movedTo) return { thread: { id: own.movedTo.merged ?? id, node: own.movedTo.task }, title: own.title || undefined };
  if (own) return { thread: { id }, title: own.title || undefined };
  const holder = threads.find((t) => !t.movedTo && !t.mergedInto && t.was?.includes(id)) ?? threads.find((t) => t.was?.includes(id));
  if (holder && depth < 8) return threadNowIn(holder.id, threads, depth + 1);
  return { thread: { id, away: true } };
}

/** A hint as a row carries it (hints/hint-format.ts CarriedHint). */
interface HintLike { kind: string; text: string }

/** How many lines one other tag of Walnut's written over several lines may take (hiddenItems). */
const TAG_SPAN_MAX = 6;

/**
 * A hidden run as the items drawn where they were written (experiment chat_hidden_parts,
 * hidden-card-lines.tsx HiddenMarks): each card tag whole (one over several lines is one item, by
 * the shared parser's cardSpans), so is any other tag of Walnut's written over several lines (a
 * `<walnut-about` line, its `tasks="..."` and its `/>`: its lines are never marks of their own), every
 * other line an item of its own; a blank line is none. Pure.
 */
export function hiddenItems(text: string): string[] {
  const lines = text.split('\n');
  const ends = new Map(cardSpans(lines).filter((s) => s.closed).map((s) => [s.start, s.end] as const));
  lines.forEach((l, i) => {
    const name = walnutTagOf(l);
    // A card tag is the parser's (cardSpans above): one that never closes is its start line alone.
    if (ends.has(i) || name === null || l.includes('>') || isCardLinesOnly(l)) return;
    for (let k = i + 1; k < Math.min(lines.length, i + 1 + TAG_SPAN_MAX); k++) {
      if (walnutTagOf(lines[k]) !== null) return;
      if (lines[k].includes('>')) { ends.set(i, k); return; }
    }
  });
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const end = ends.get(i);
    const item = end === undefined ? lines[i] : lines.slice(i, end + 1).join('\n');
    if (end !== undefined) i = end;
    if (item.trim()) out.push(item);
  }
  return out;
}

/**
 * Hidden items cut into runs (experiment chat_hidden_parts): items in a row that are Walnut's own
 * lines are one folded run, which replyDrawn gathers with every other folded run of the reply into
 * its one closed line, so no bare tag stands in a reply (2026-12-10: an opening card line at the top of every reply and three merge lines at the
 * end of one read as raw text; 2026-12-14: a status block a session wrote, its wrapper tag and the
 * card lines after it, each a pink line of its own; 2026-12-15: the tasks line drawn raw between two
 * folded card lines). Folded: a thread line, which is a card tag (whole, refused or still being
 * written, any id, one Walnut never gave too, or a line that starts as one with words after its
 * close: the shared parser's rule, src/lib/card-lines-out.ts isCardLinesOnly, says so) or a line of
 * a thread block the strip takes out with
 * it (internal-lines.ts threadLineForm: a thread's status line, a list item naming one, the wrapper
 * tag around them, their heading or a rule, or a line of an agent's own thread list), a line indented
 * under one, and every other line that
 * is one of Walnut's tags (`<walnut-...>`: the tasks line, the turn-end marker). Every other item (the
 * status report, a version tag) is a run of marks, as before. Pure.
 */
export interface HiddenRun { folded: boolean; items: string[] }

const CARRIED_ON = /^\s+\S/u;
/** A hidden item that is one of Walnut's tags, by its name (`<walnut-about`, `</walnut-turn-status`). */
const WALNUT_TAG = /^\s*<\/?(walnut-[a-z0-9-]+)/iu;

/** Whether one hidden item is a thread line (hiddenRuns), past a thread line when `after`. */
export const isThreadLine = (item: string, after = false): boolean =>
  isCardLinesOnly(item) || threadLineForm(item) !== null || (after && CARRIED_ON.test(item));

/** The name of the Walnut tag a hidden item is (`walnut-about`), or null for any other line. */
export const walnutTagOf = (item: string): string | null => WALNUT_TAG.exec(item)?.[1]?.toLowerCase() ?? null;

export function hiddenRuns(items: readonly string[]): HiddenRun[] {
  const out: HiddenRun[] = [];
  let afterThread = false;
  for (const item of items) {
    const last = out[out.length - 1];
    const thread = isThreadLine(item, afterThread);
    const folded = thread || walnutTagOf(item) !== null;
    afterThread = thread;
    if (last && last.folded === folded) last.items.push(item);
    else out.push({ folded, items: [item] });
  }
  return out;
}

/** A part of a reply drawn with its hidden parts shown (replyDrawn): its words, or marks where they were written. */
export type DrawnPart =
  | { kind: 'words'; text: string; key: string; n: number }
  | { kind: 'marks'; items: string[]; key: string };

/** A reply as drawn with its hidden parts shown: its parts in order, then the one closed line of Walnut's own lines. */
export interface ReplyDrawn { parts: DrawnPart[]; fold: string[] }

/**
 * A reply cut where Walnut hides something (reply-parts.ts replyPartsOf), as the chat draws it
 * with hidden parts shown (experiment chat_hidden_parts). Everything Walnut hid of its own lines
 * (every run hiddenRuns folds: thread lines in every form, the ids cut off kept list lines, Walnut's
 * tags of every kind), wherever in the reply it was written, is gathered into ONE closed line at
 * the reply's end, its items in the order written (2026-12-15: a reply that updated two threads
 * drew six closed lines, a kept list of four lines eight rows, the last one jumped in at the turn's
 * end). Every other hidden item (the status report, a version tag) stays a mark where it was
 * written. Words with only Walnut's own lines between them are one part, their runs joined by a
 * line break, so the words read as they do with hidden parts off and a line hidden mid-stream never
 * cuts the words it stands in. `after`: lines drawn after the words (SessionMessage hiddenAfter),
 * their marks last, their own lines into the same closed line. Words parts are counted `n` in
 * order (the first keeps the reply's scope). Pure.
 */
export function replyDrawn(parts: readonly { hidden: boolean; text: string }[], after = ''): ReplyDrawn {
  const out: DrawnPart[] = [];
  const fold: string[] = [];
  let words = 0;
  let marks = 0;
  const take = (text: string) => {
    for (const run of hiddenRuns(hiddenItems(text))) {
      if (run.folded) { fold.push(...run.items); continue; }
      const last = out[out.length - 1];
      if (last?.kind === 'marks') last.items.push(...run.items);
      else out.push({ kind: 'marks', items: [...run.items], key: `m${marks++}` });
    }
  };
  for (const p of parts) {
    if (p.hidden) { take(p.text); continue; }
    const last = out[out.length - 1];
    if (last?.kind === 'words') last.text += `\n${p.text}`;
    else out.push({ kind: 'words', text: p.text, key: '', n: -1 });
  }
  if (after.trim()) take(after);
  // Blank words are no part; the rest are counted in order.
  const drawn = out.filter((p) => p.kind === 'marks' || p.text.trim()).map((p) => (p.kind === 'words' ? { ...p, key: `w${words}`, n: words++ } : p));
  return { parts: drawn, fold };
}

/** Of hidden text, only Walnut's own lines (the runs hiddenRuns folds), as one text: they wait for nothing to be drawn, since the one closed line holding them stands at the reply's end. Pure. */
export function ownLinesOf(text: string): string {
  return hiddenRuns(hiddenItems(text)).filter((r) => r.folded).flatMap((r) => r.items).join('\n');
}

/** A text still being written, up to its last finished line (all of it when it ends with a line break). Pure. */
export const finishedLines = (text: string): string => (text.endsWith('\n') ? text : text.slice(0, text.lastIndexOf('\n') + 1));

/**
 * The lines of a reply still being written that already read as one of Walnut's tags, finished or
 * not (the tag's name begun, a card line half typed, `<walnut-about tasks="ab`, a wrapper
 * `<walnut-status>` with its block still coming), outside a code fence: Walnut's own from then on, so
 * while the strip holds them from the words the reply's closed line takes them at once and keeps them
 * at every character (2026-12-15 review: a card line's head counted, the head and one letter of its
 * first attribute did not, its `open="` did again, so the closed line came, went and came). A line the
 * words show is no hidden line (replyPartsOf). Pure.
 */
export function tagLinesSoFar(text: string): string[] {
  const lines = text.split('\n');
  const outside = outsideFence(lines);
  return lines.filter((l, i) => outside[i] && walnutTagOf(l) !== null).map((l) => l.trim());
}

/** What a folded line is, for the words of its fold line. */
export type FoldKind = 'thread' | 'tasks' | 'turn' | 'tag';

/**
 * Each tag the server reads from a reply, by name, as its fold line counts it. A tag of Walnut's not
 * named here still folds, counted as "other Walnut lines"; tests/web/hidden-walnut-tags-guard.test.ts
 * fails for a tag the server reads that is not named here, so each has words of its own. The card
 * line is none of them: the shared parser reads it (isCardLinesOnly), and it counts as a thread line.
 */
export const FOLD_TAG_KINDS: Readonly<Record<string, FoldKind>> = {
  'walnut-about': 'tasks',
  'walnut-turn': 'turn',
};

/** What one folded item counts as: a thread line (or one carried on under it), else its tag's kind. */
export function foldKindOf(item: string): FoldKind {
  if (isThreadLine(item)) return 'thread';
  const tag = walnutTagOf(item);
  return tag === null ? 'thread' : FOLD_TAG_KINDS[tag] ?? 'tag';
}

/** Each kind's name in the fold line, one and many, and what it is in the about sentence. */
const KIND_WORDS: Readonly<Record<FoldKind, { one: string; many: string; about: string }>> = {
  thread: { one: 'thread line', many: 'thread lines', about: 'card lines, status lines, and the tags, headings, rules and thread ids around them' },
  tasks: { one: 'task line', many: 'task lines', about: 'the line that names the tasks the reply is about' },
  turn: { one: 'turn-end line', many: 'turn-end lines', about: 'the line that tells Walnut the turn needs no answer from you' },
  tag: { one: 'other Walnut line', many: 'other Walnut lines', about: 'other lines for Walnut alone' },
};
const KIND_ORDER: readonly FoldKind[] = ['thread', 'tasks', 'turn', 'tag'];

/** The fold line's count of a run of thread lines (HiddenMarks: "Walnut hid 6 thread lines"): never a tag, an id or a `|`. */
export const threadLinesCount = (n: number): string => `${n} ${n === 1 ? KIND_WORDS.thread.one : KIND_WORDS.thread.many}`;
/** True of every line a run of thread lines holds (THREAD_LINE_FORMS and card lines): none of them is said to be read by Walnut. */
export const THREAD_RUN_ABOUT = `Lines the agent wrote about its threads that Walnut keeps out of the reply: ${KIND_WORDS.thread.about}.`;

const listed = (words: readonly string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/**
 * The words of a reply's closed line, true for every line it holds (ReplyOwnLines): "Walnut hid 6
 * thread lines", or with other kinds among them each counted under its own name ("Walnut hid 2 thread
 * lines and 1 task line"), and the sentence said first once it is open; `what` is the label past
 * "Walnut hid ". Never a tag, an id or a `|`. Pure.
 */
export function foldWords(items: readonly string[]): { label: string; about: string; what: string } {
  const counts = new Map<FoldKind, number>();
  for (const kind of items.map(foldKindOf)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const kinds = KIND_ORDER.filter((k) => counts.has(k));
  const what = listed(kinds.map((k) => { const n = counts.get(k)!; return `${n} ${n === 1 ? KIND_WORDS[k].one : KIND_WORDS[k].many}`; }));
  const label = `Walnut hid ${what}`;
  if (kinds.length === 1 && kinds[0] === 'thread') return { label, about: THREAD_RUN_ABOUT, what };
  return { label, what, about: `Lines the agent wrote for Walnut that Walnut keeps out of the reply: ${kinds.map((k) => KIND_WORDS[k].about).join('; ')}.` };
}

/** A tag name of Walnut's in raw text (`<walnut-turn`, `</walnut-message`): it never breaks at its hyphen. */
const TAG_NAME = /<\/?walnut-[a-z0-9-]+/gu;

/** Raw text cut at Walnut's tag names, so a drawer can keep each name on one line. Pure. */
export function tagNameRuns(text: string): { text: string; name: boolean }[] {
  const out: { text: string; name: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(TAG_NAME)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), name: false });
    out.push({ text: m[0], name: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), name: false });
  return out;
}

export type FiledHow = 'new' | 'under';

/** The words before the thread on his message: what Walnut did with it. */
export const FILED_WORDS: Readonly<Record<FiledHow, string>> = { new: 'New thread', under: 'Filed under' };

export interface FiledRow { how: FiledHow; thread: ReplyThread; title: string; titled: boolean }

/**
 * How long a thread his message opened may read as not placed yet: a `forNow` mark older than this
 * (a daemon that died with no turn end, a switch turned off with the mark still on) no longer hides
 * the line, nor does a just-filed thread the list does not hold yet once the message is this old.
 */
export const FOR_NOW_MAX_MS = TRIAGE_MAX_MS;

const within = (at: string | undefined, now: number): boolean => {
  const t = Date.parse(at ?? '');
  return Number.isFinite(t) && now - t < FOR_NOW_MAX_MS;
};

/**
 * Where Walnut filed a message he only typed in the chat, as its line says it: from its `threads`
 * hint ("filed as new thread", "filed under thread", "already filed under thread"), the thread as
 * this chat has it now. Null for a message sent on a thread (its own thread line says that) or with
 * no such hint, and while a new thread it opened is not placed yet (no line rather than one that
 * changes): its `forNow` mark is on, or, for a message sent (`sentAt`) within FOR_NOW_MAX_MS, the
 * chat's list is not read yet or does not hold that thread yet (filing and the list's refresh are
 * apart, review 2026-11-30). Pure (`now` for tests).
 */
export function filedRow(hints: readonly HintLike[] | undefined, threads: readonly LiveThread[] | null, sentAt?: string, now = Date.now()): FiledRow | null {
  const hint = hints?.find((h) => h.kind === 'threads');
  if (!hint || sentOnThread(hint.text)) return null;
  const told = threadOfHintText(hint.text);
  if (!told) return null;
  let how: FiledHow = /^filed as new thread /.test(hint.text.trim()) ? 'new' : 'under';
  if (how === 'new' && !told.node) {
    const own = threads?.find((t) => t.id === told.id);
    // threads_one_matter: a thread his message opened for now is drawn once the turn placed it, never before.
    if (own?.forNow && within(own.forNow, now)) return null;
    // Just filed, and the list has not caught up: not placed yet, so no line (never "New thread" gone, then another).
    if (!own && within(sentAt, now) && (!threads || !threads.some((t) => t.was?.includes(told.id)))) return null;
  }
  // Held by a task below or moved on: opened there, by the hint's own words.
  const shown = told.node ? { thread: told, title: told.title } : threadNow(told.id, threads);
  // The new thread joined the thread of its subject: his message is filed under that one.
  if (how === 'new' && !told.node && !shown.thread.gone && shown.thread.id !== told.id) how = 'under';
  const title = shown.title ?? told.title;
  return { how, thread: shown.thread, title: title ?? shown.thread.id, titled: title !== undefined };
}
