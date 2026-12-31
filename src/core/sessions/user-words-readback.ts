/**
 * What the user said in a task, read back to its session after a compaction: his own words, whole.
 * Pure (user-asks.ts reads the record, open-items.ts and hints/hint-send.ts deliver it).
 *
 * 2026-12-23: he pasted a design of about 2,050 characters into a worker's chat. Fifty minutes later the
 * session compacted. Its summary said "content as in section 1" where the paste belonged, and Walnut's
 * readback quoted the paste's first 160 characters and "...": the two sentences the summary had dropped
 * stood at characters 361 and 1,111. The session then proposed what those sentences ruled out, twice, and
 * the design had to be explained again. A cut that does not say what it left
 * out reads as the whole message, so nothing sent the session to the original.
 *
 * So:
 *   - his words have compaction hooks of their own (WORDS_HOOK_PARTS, compact-open-items-hook.ts), beside
 *     the main one, as the changed instructions do: Claude Code's limit holds per hook;
 *   - a message is given whole, line breaks and picture paths kept. One too long for the room keeps its
 *     start and its end and says between them how many characters are missing and the call that reads it
 *     whole (cutWords). Nothing here, and no other text a session reads about his messages, shortens his
 *     words without that note (tests/core/sessions/user-words-never-cut-silently.test.ts);
 *   - what the hooks did not deliver is still due: the next message carries it (the `user-words` hint), for
 *     a session spawned before these hooks, a server that was away, and an engine with no such hook;
 *   - only a conversation whose record lists what it was given back (words-told.ts) gets a line at all: with no
 *     list, or with a message not in it, that message is whole, whatever its record says, the over ones included
 *     (since 2026-12-31; before, one that was over came as a line in a conversation that never had it);
 *   - an older message comes as a line, one for all of one request, when its matter is over (he closed its thread
 *     or acknowledged its result, or the task is complete with it: settled-asks.ts), or when it is answered and
 *     nothing is due on it, or when a task that was sent his words works on it now, once it was given whole while that
 *     task had it (`lineable`, the one selector). Everything due comes whole and is placed first: what he
 *     wrote since his words were last read back, the newest WORDS_WHOLE_NEWEST, what is open or not answered with
 *     nobody provably on it (handed-words.ts), what a decision of his waits on, what no thread holds, what is no longer
 *     than its line, and what an earlier readback gave whole when something on its request is new since. The lines come after it, and room left over
 *     stays empty (2026-12-30: four fifths of a lead's readback of 21,000 characters was the one before it again, and
 *     the room a line freed was filled with older messages). Lines never make a readback longer than the old one of the
 *     same record; what is due whole is never left out for its length, only past the hooks' room.
 *     WALNUT_PROMPT_CAPS=0 gives every message whole, as before.
 */
import { withoutCredentials } from '../credential-text.js';
import { promptRollback } from './prompt-blocks.js';
import type { UserAsk, UserAsksFile } from './user-asks-model.js';
import type { HandedTo } from './handed-words.js';

/** How many compaction hooks carry his words: about 27 KB, past the longest day seen (48 messages, about 10 KB). */
export const WORDS_HOOK_PARTS = 3;
/** The most a hook may name (the op's and the route's bound). */
export const WORDS_HOOK_PARTS_MAX = 8;
/** One part, inside HOOK_CONTEXT_MAX (open-items.ts, 9,500). */
export const WORDS_PART_MAX = 9_300;
/** One message's room in a part: a longer one is given as its start and its end. */
export const ONE_MESSAGE_MAX = 7_500;
/** The most one answer of `open_items {"words":...}` holds, unless it is one message read whole. */
export const WORDS_PAGE_MAX = 18_000;
/** The newest messages given whole whatever their record says: as many as can be open at once (user-asks-model.ts OPEN_MAX, pinned by a test). */
export const WORDS_WHOLE_NEWEST = 15;
/** The most of a message's opening its line shows, when no record gives its request a title. */
export const INDEX_OPENING_MAX = 80;
/** The most messages a session's record keeps in its list, the newest: one past it is on no list, so it always comes whole. */
export const READ_BACK_MAX = 300;
/** The length records were cut to before 2026-12-23, with nothing saying so. */
const OLD_TEXT_MAX = 2_000;

/** The call that reads one message of his whole. */
export const readWholeCall = (id: string) => `walnut tools call open_items '{"words":"${id}"}'`;

/**
 * His words within `max`: whole when they fit, else their start and their end (what a message asks for
 * often stands last), with what is missing and the call that reads it between them.
 */
export function cutWords(text: string, max: number, id: string): string {
  if (text.length <= max) return text;
  const note = (n: number) => ` [Walnut cut ${n} characters here: read the message whole before you act on it: ${readWholeCall(id)}] `;
  const room = Math.max(40, max - note(text.length).length);
  const tail = Math.floor(room / 3);
  const head = room - tail;
  return `${text.slice(0, head).trimEnd()}${note(text.length - head - tail)}${text.slice(text.length - tail).trimStart()}`;
}

/** His words within `max` where no record id is at hand (a hand-off, a quote): what is left out is said, never a bare "...". */
export function cutQuote(text: string, max: number, readIt = 'task_history has the message whole'): string {
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()} [Walnut left out the last ${text.length - max} characters of this message: ${readIt}]`;
}

/** His words with codes and passwords hidden, and what the record itself does not hold. */
function wordsOf(a: UserAsk): { text: string; notes: string } {
  const cleaned = withoutCredentials(a.text).trim();
  const notes = [
    ...(cleaned !== a.text.trim() ? ['a secret value is left out here; the original is in task_history'] : []),
    ...(a.cut ? [`the record holds this message without its last ${a.cut} characters; task_history has it whole`]
      : a.text.length === OLD_TEXT_MAX ? ['the record may end before this message does; task_history has it whole'] : []),
  ];
  return { text: cleaned, notes: notes.map((n) => ` (${n})`).join('') };
}

const stamp = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
/** The same on every message and line, so short: the head of the text says it is month-day, UTC (records are kept a month). */
const shortStamp = (iso: string) => iso.slice(5, 16).replace('T', ' ');

/** One message of his as the session reads it, at most about `max` characters of his words. `old`: the form of before 2026-12-30. */
export function wordsBlock(a: UserAsk, max = ONE_MESSAGE_MAX, old = promptRollback()): string {
  const { text, notes } = wordsOf(a);
  const kind = [a.via === 'letter' ? `, answering your letter${a.about ? ` "${a.about}"` : ''}` : '',
    a.via === 'question' ? ', answering a question you asked in a prompt' : ''].join('');
  const pics = a.images?.length ? `\n[his ${a.images.length === 1 ? 'picture' : 'pictures'}: ${a.images.join(', ')}]` : '';
  const head = old ? `--- ${a.id}, ${stamp(a.at)}${kind}:` : `${a.id} ${shortStamp(a.at)}${kind}`;
  return `${head}${notes}\n${cutWords(text, max, a.id) || '(pictures only)'}${pics}`;
}

const OLD_LEAD = 'in his own words, whole, answered ones too, oldest first. This is Walnut\'s record, not your summary, which '
  + 'keeps less of his words at each compaction: where the two differ, these win. Check them before you change something he '
  + 'set or when he corrects you.';
/** Never longer than OLD_LEAD, so a readback of one short message is not longer either (pinned by a test). */
const WORDS_LEAD = 'in his own words, whole, answered ones too, oldest first, each with its id and time (MM-DD, UTC). Your summary '
  + 'keeps less of them at each compaction: where the two differ, these win. Check them before you change something he set or when he '
  + 'corrects you.';

/** A message whose matter is over: by his own act on its thread, or with the task. */
export interface SettledAsk { by: 'him' | 'complete' }
/** What the threads that hold a message say of it (settled-asks.ts mattersOf). */
export interface AskMatter {
  /** Where its request stands, as one short key: another key is news on the matter (he wrote on it again, its state moved, a task took or lost it). */
  key: string;
  /** Answered on every thread that holds it, and no decision of his is out on it. */
  answered: boolean;
  /** Not answered, and this task was sent his words and works on it now, its result not in (handed-words.ts). */
  handed?: HandedTo;
  /** Every thread that holds it is closed. */
  closed: boolean;
  /** What an agent called its request, and what done looks like there. */
  title?: string;
  about?: string;
  /** Names that request, or the thread when the title is the thread's: messages of one come as one line. Only with a title. */
  request?: string;
}
/** What decides which messages come as a line (user-asks.ts wordsRuleFor); without it every one comes whole. */
export interface WordsRule {
  /** By message id: only what a record positively calls over. */
  settled: ReadonlyMap<string, SettledAsk>;
  /** By message id: those a thread holds. */
  matters?: ReadonlyMap<string, AskMatter>;
  /**
   * What earlier readbacks gave this conversation, by message id: the key of its matter when it was given whole, NOT_GIVEN
   * for one that had no room or was cut. One that is not in it (he wrote it since, to another session of the task too) is
   * whole. Absent: no record of it, so all of it is due and nothing is a line.
   */
  readBack?: Readonly<Record<string, string>>;
}

const INDEX_LEAD = 'Older messages with nothing new, one line for each request (when he wrote, what he asked for and what done looks like, where it '
  + 'stands, how long his words are). Before you act on one again, read his words whole with the call at its end: walnut tools call open_items '
  + '\'{"words":"..."}\' (no longer on record: task_history with before).';

/** The opening of a message in at most INDEX_OPENING_MAX characters, cut at a word where there is one. */
function indexOpening(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= INDEX_OPENING_MAX) return flat;
  // Never half of a character made of two (an emoji).
  const cut = flat.slice(0, INDEX_OPENING_MAX - 3).replace(/[\uD800-\uDBFF]$/, '');
  const space = flat[cut.length] === ' ' ? cut.length : cut.lastIndexOf(' ');
  return `${(space > INDEX_OPENING_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/** In the list, for a message a readback left out or cut: the conversation never had it whole. */
export const NOT_GIVEN = '~';

/** What a line says of the matter beside the messages' own record. */
export type IndexMatter = Pick<AskMatter, 'title' | 'about' | 'request' | 'handed'> & { closed?: boolean };

/** What the request is called and what done looks like, codes and passwords hidden as in his words; '' when no agent titled it. */
const calledIn = (m: IndexMatter | undefined): string => (m?.title ? withoutCredentials(`"${m.title}"${m.about ? ` (${m.about})` : ''}`) : '');

/**
 * One line for these messages of one request (oldest first): his own opening only when the request has no title
 * (he often speaks, and an opening then says little), and then for one message alone. Its call reads every
 * message of the request up to the newest of them.
 */
export function wordsIndexLine(asks: readonly UserAsk[], m?: IndexMatter): string {
  const [first, last] = [asks[0], asks[asks.length - 1]];
  const sum = (of: (a: UserAsk) => number): number => asks.reduce((n, a) => n + of(a), 0);
  const images = sum((a) => a.images?.length ?? 0);
  const when = asks.length === 1 ? shortStamp(first.at) : `${shortStamp(first.at)} to ${shortStamp(last.at)}, ${asks.length} messages`;
  const pics = images ? ` and ${images} picture${images === 1 ? '' : 's'}` : '';
  const stands = m?.handed ? `handed to ${m.handed.id} "${withoutCredentials(m.handed.title)}", its result not in` : m?.closed ? 'closed' : 'answered';
  // What the record itself does not hold, so the call at the end does not give it either.
  const cut = sum((a) => a.cut ?? 0);
  const lost = cut ? ` (the last ${cut} only in task_history)` : asks.some((a) => a.text.length === OLD_TEXT_MAX) ? ' (perhaps more in task_history)' : '';
  return `- ${when}, ${calledIn(m) || `he wrote "${indexOpening(wordsOf(first).text)}"`}, ${stands}, ${sum((a) => a.text.length) + cut} characters${lost}${pics}: `
    + `open_items {"words":"${asks.length > 1 ? 'request:' : ''}${last.id}"}`;
}

/**
 * Which of these messages (newest first) come as a line: the ONE selector and gate, whoever asks. Only one the
 * conversation's list holds; never one of the newest, an open one, or one no longer than its own line. Of the rest:
 *   - one whose matter is over (`settled`);
 *   - one that is answered, unless it is news: another key than when it was given whole, and it is whole once more. One
 *     that was left out or cut (NOT_GIVEN) is a line from then on, which says more than the omission did, and never
 *     takes the room a line freed;
 *   - one that is not answered but a task has it now (`handed`), only when it was given whole and nothing is news
 *     since: the task losing it (complete, stopped, errored) is, and it is whole again.
 */
function lineable(newestFirst: readonly UserAsk[], rule: WordsRule | undefined): Map<string, IndexMatter> {
  const out = new Map<string, IndexMatter>();
  if (!rule?.readBack || promptRollback()) return out;
  const list = rule.readBack;
  newestFirst.forEach((a, i) => {
    const given = list[a.id];
    if (!given || i < WORDS_WHOLE_NEWEST || a.state === 'open') return;
    const over = rule.settled.get(a.id);
    const m = rule.matters?.get(a.id);
    if (!over && !(m?.answered && (given === m.key || given === NOT_GIVEN)) && !(m?.handed && given === m.key)) return;
    const says: IndexMatter = { ...m, closed: over?.by === 'complete' || !!m?.closed };
    if (over) delete says.handed;
    if (wordsIndexLine([a], says).length < wordsBlock(a, Infinity).length) out.set(a.id, says);
  });
  return out;
}

/** What stands for a message with no matter when it was given whole (open, or on no thread): any key later is news. */
const NO_MATTER = '-';

/**
 * The conversation's list once this readback is out: the key of its matter for what this one gives whole, what the list
 * said before for the rest, and NOT_GIVEN for one of `asks`, the messages it is made from, that had no room or was cut.
 */
function readBackAfter(asks: readonly UserAsk[], whole: ReadonlySet<string>, rule: WordsRule): Record<string, string> {
  return Object.fromEntries(asks.slice(0, READ_BACK_MAX)
    .map((a) => [a.id, whole.has(a.id) ? rule.matters?.get(a.id)?.key ?? NO_MATTER : rule.readBack?.[a.id] ?? NOT_GIVEN]));
}

export interface WordsReadback {
  /** The texts, the newest messages in the first. Empty when he wrote nothing here. */
  parts: string[];
  /** The messages in them. */
  count: number;
  /** Older ones no part had room for, named in the last part with the call that reads them. */
  left: number;
  /** The ids given whole in them. */
  whole: ReadonlySet<string>;
  /** The ids given as one line, in their order here: part of what names this readback (open-items.ts). */
  short: string[];
  /** With a rule: what the conversation was given whole once this one reached it (WordsRule.readBack of the next). Recorded only then (words-told.ts). */
  readBack?: Record<string, string>;
}

/** What a part holds, one after another: a message whole, or the line of a request. */
interface Item { text: string; ids: string[]; line?: true }
/** What the texts are laid out with. `old`: the form of before 2026-12-30, every message whole. */
interface Shape { maxParts: number; partMax: number; oneMax?: number; old: boolean }

/**
 * `items` (whole ones first, the newest first in each kind) in at most `maxParts` texts, filled one after
 * another; inside a text the lines stand first and all of it is oldest first. What no text has room for is
 * counted, with the call that reads it. `total`: the texts' length together.
 */
function laidOut(asks: readonly UserAsk[], items: readonly Item[], s: Shape): Pick<WordsReadback, 'parts' | 'count' | 'left'> & { total: number; given: Item[] } {
  const room = roomOf(asks, s);
  const bins: Item[][] = [[]];
  const size = (bin: readonly Item[]): number => bin.reduce((n, x) => n + x.text.length + 2, 0);
  let leadIn = -1;
  const given: Item[] = [];
  for (const item of items) {
    const need = (): number => item.text.length + 2 + (item.line && leadIn < 0 ? INDEX_LEAD.length + 2 : 0);
    if (bins[bins.length - 1].length && size(bins[bins.length - 1]) + (leadIn === bins.length - 1 ? INDEX_LEAD.length + 2 : 0) + need() > room) {
      if (bins.length === s.maxParts) break;
      bins.push([]);
    }
    if (item.line && leadIn < 0) leadIn = bins.length - 1;
    bins[bins.length - 1].push(item);
    given.push(item);
  }
  const has = new Set(given.flatMap((x) => x.ids));
  const out = asks.findIndex((a) => !has.has(a.id));
  const parts = bins.map((bin, i) => {
    const lines = bin.filter((x) => x.line).map((x) => x.text).reverse();
    return [
      headOf(i + 1, bins.length, s.old),
      // The page before the newest one left out holds them all.
      ...(out >= 0 && i === bins.length - 1 ? [leftLine(asks.length - has.size, asks[Math.max(0, out - 1)].id)] : []),
      ...(lines.length ? [`${leadIn === i ? `${INDEX_LEAD}\n` : ''}${lines.join('\n')}`] : []),
      ...bin.filter((x) => !x.line).map((x) => x.text).reverse(),
    ].join('\n\n');
  });
  return { parts, count: has.size, left: asks.length - has.size, total: parts.reduce((n, p) => n + p.length, 0), given };
}

/** A part's room beside its head and the line on the messages left out, at their longest: the same in both forms, so both cut a long message alike. */
const roomOf = (asks: readonly UserAsk[], s: Shape): number => s.partMax - headOf(s.maxParts, s.maxParts, true).length - leftLine(asks.length, asks[0].id).length - 4;

const wholeItem = (a: UserAsk, asks: readonly UserAsk[], s: Shape): Item => {
  const room = roomOf(asks, s);
  const oneMax = Math.min(s.oneMax ?? ONE_MESSAGE_MAX, room - 400);
  const text = wordsBlock(a, oneMax, s.old);
  // A long frame (many picture paths, a letter's subject) takes from the words' room, so a part always fits its hook.
  return { ids: [a.id], text: text.length > room ? wordsBlock(a, Math.max(400, oneMax - (text.length - room)), s.old) : text };
};

/** The line of each request `over` has messages of, the one he wrote on last first; those a task has now are a line of their own. */
function lineItems(asks: readonly UserAsk[], over: ReadonlyMap<string, IndexMatter>): Item[] {
  const by = new Map<string, UserAsk[]>();
  for (const a of asks) {
    const m = over.get(a.id);
    if (!m) continue;
    const key = m.title && m.request ? `${m.request} ${m.handed?.id ?? ''}` : a.id;
    by.set(key, [a, ...(by.get(key) ?? [])]);
  }
  return [...by.values()].map((list) => ({ line: true, ids: list.map((a) => a.id), text: wordsIndexLine(list, { ...over.get(list[list.length - 1].id), closed: list.every((a) => !!over.get(a.id)!.closed) }) }));
}

/**
 * His messages of the task in at most `maxParts` texts of `partMax` characters: what is due whole, the newest
 * first, so a long record gives way at its old end, then the lines (see the header). `upTo`: only what he wrote by
 * then (a message carries it after a compaction, and what he wrote since is in the context already).
 */
export function wordsReadback(
  file: UserAsksFile, opts: { maxParts?: number; partMax?: number; oneMax?: number; upTo?: number; before?: string; rule?: WordsRule } = {},
): WordsReadback {
  const shape: Shape = { maxParts: opts.maxParts ?? WORDS_HOOK_PARTS, partMax: opts.partMax ?? WORDS_PART_MAX, ...(opts.oneMax ? { oneMax: opts.oneMax } : {}), old: promptRollback() };
  const newestFirst = [...file.asks].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const from = opts.before ? newestFirst.findIndex((a) => a.id === opts.before) + 1 : 0;
  const asks = newestFirst.slice(from).filter((a) => opts.upTo === undefined || Date.parse(a.at) <= opts.upTo);
  if (!asks.length || (opts.before && !from)) return { parts: [], count: 0, left: 0, whole: new Set(), short: [] };
  const all = (s: Shape): Item[] => asks.map((a) => wholeItem(a, asks, s));
  const over = lineable(asks, opts.rule);
  let r = laidOut(asks, [...asks.filter((a) => !over.has(a.id)).map((a) => wholeItem(a, asks, shape)), ...lineItems(asks, over)], shape);
  if (opts.rule && !shape.old) {
    // Lines never make it longer than the old readback of the same record, which one or two with the sentence that
    // explains them can: then all of it comes whole, or, where the old one left messages out, fewer lines come. What is
    // due whole always stays: the old one may have stopped early, at a long message that is a line here.
    const oldShape = { ...shape, old: true };
    const old = laidOut(asks, all(oldShape), oldShape);
    if (r.total > old.total && over.size && !old.left) r = laidOut(asks, all(shape), shape);
    for (let given = r.given; r.total > old.total && given.at(-1)?.line;) {
      given = given.slice(0, -1);
      const fewer = laidOut(asks, given, shape);
      if (fewer.total <= old.total) r = fewer;
    }
  }
  const whole = new Set<string>();
  const short: string[] = [];
  for (const item of r.given) {
    if (item.line) short.push(...item.ids);
    else if (!item.text.includes(readWholeCall(item.ids[0]))) whole.add(item.ids[0]);
  }
  const readBack = opts.rule && !shape.old ? readBackAfter(asks, whole, opts.rule) : undefined;
  return { parts: r.parts, count: r.count, left: r.left, whole, short, ...(readBack ? { readBack } : {}) };
}

function headOf(part: number, of: number, old: boolean): string {
  const lead = old ? OLD_LEAD : WORDS_LEAD;
  if (of === 1) return `What the user said in this task, ${lead}`;
  return `What the user said in this task, part ${part} of ${of} (part 1 holds his newest messages), ${lead}`;
}

function leftLine(n: number, id: string): string {
  return `(${n} older ${n === 1 ? 'message' : 'messages'} of his did not fit here: walnut tools call open_items '{"words":"before:${id}"}')`;
}

/** All of it as one text, for a message (the `user-words` hint) and `open_items full`, which names only what stands whole in it as owed. No part when none. */
export function wordsAtOnce(file: UserAsksFile, opts: { upTo?: number; rule?: WordsRule } = {}): WordsReadback {
  return wordsReadback(file, { ...opts, maxParts: 1, partMax: WORDS_HOOK_PARTS * WORDS_PART_MAX });
}

/**
 * What the main compaction hook gives a session that has no hooks of his words' own (spawned before
 * them): the newest whole within `max`. `whole`: it held every message, none cut for room, so nothing is left due.
 */
export function wordsForMainHook(file: UserAsksFile, max: number, rule?: WordsRule): { text: string; whole: boolean; readBack?: Record<string, string> } {
  const r = wordsReadback(file, { maxParts: 1, partMax: max, oneMax: 2_600, ...(rule ? { rule } : {}) });
  return { text: r.parts[0] ?? '', whole: r.left === 0 && r.whole.size + r.short.length === r.count, ...(r.readBack ? { readBack: r.readBack } : {}) };
}

/** The main hook's line in place of his words, when hooks of their own carry them. */
export function wordsInPartsLine(count: number): string {
  return `Walnut reads what the user said in this task back to you right beside this, in his own words, in ${count} part${count === 1 ? '' : 's'} of `
    + 'their own: where your summary says less, his words win.';
}

const unknownId = (id: string) => `No message ${id} of his is on record in this task: open_items {"words":"all"} lists them, task_history with before reads the conversation itself.`;

/**
 * `open_items {"words": q}`, never a line in place of a message: one message whole (its id), the newest page
 * (`all`), the page before one (`before:<id>`), or the messages of its request up to that one (`request:<id>`, at
 * most a page; the call for the earlier ones when they are more). `matters`: which request each is of; null: the
 * threads that say so cannot be read. A request holds what it holds now: an agent may have retitled or merged it since
 * the line that named it was written, so the answer always ends with where the rest is.
 */
export function readWords(file: UserAsksFile, q: string, matters?: ReadonlyMap<string, AskMatter> | null): string {
  const query = q.trim().toLowerCase();
  if (query === 'all' || query.startsWith('before:')) {
    const before = query.startsWith('before:') ? query.slice('before:'.length) : undefined;
    const r = wordsReadback(file, { maxParts: 1, partMax: WORDS_PAGE_MAX, ...(before ? { before } : {}) });
    if (before && !file.asks.some((x) => x.id === before)) return unknownId(before);
    return r.parts[0] ?? (before ? 'No older message of his is on record here: task_history with before reads the conversation itself.' : 'He wrote nothing in this task\'s chat that Walnut still keeps.');
  }
  const id = query.startsWith('request:') ? query.slice('request:'.length) : query;
  const a = file.asks.find((x) => x.id === id);
  if (!a) return unknownId(id);
  if (id === query) return wordsBlock(a, Infinity);
  const m = matters?.get(id);
  const its = m?.request ? file.asks.filter((x) => x.at <= a.at && x.id !== id && matters?.get(x.id)?.request === m.request).sort((x, y) => y.at.localeCompare(x.at)) : [];
  const rest = `(Messages can move to another request: walnut tools call open_items '{"words":"before:${id}"}' reads all he wrote before this one, of any request.)`;
  if (!its.length) {
    const alone = matters === null ? 'Walnut could not read which request this message is of just now, so it stands alone here: run this call again for the others.'
      : m?.request ? 'It is the only message of its request now.' : 'No request holds this message now, so it stands alone here.';
    return `(${alone})\n${rest}\n\n${wordsBlock(a, Infinity)}`;
  }
  const out = [wordsBlock(a)];
  const head = `What the user said on ${calledIn(m)}, oldest first:\n${rest}`;
  let used = head.length + out[0].length + 200;
  for (const x of its) {
    const text = wordsBlock(x);
    if (used + text.length + 2 > WORDS_PAGE_MAX) {
      const n = its.length + 1 - out.length;
      return [head, `(${n} earlier ${n === 1 ? 'message' : 'messages'} of it: walnut tools call open_items '{"words":"request:${x.id}"}')`, ...out.reverse()].join('\n\n');
    }
    out.push(text);
    used += text.length + 2;
  }
  return [head, ...out.reverse()].join('\n\n');
}

const roundsServed = new Map<string, { parts: Set<number>; at: number }>();
/** The hooks of one compaction run at once, each at most 20 s (compact-open-items-hook.ts). */
const ROUND_MS = 30_000;

/**
 * Part `part` of `count` reached the session. True once per round of hooks: when this part completes the
 * set. `snapshot` names the messages the parts were cut from: parts of two different records are no set.
 */
export function noteWordsPartServed(sessionId: string, part: number, count: number, now = Date.now(), snapshot = ''): boolean {
  for (const [k, v] of roundsServed) if (now - v.at > ROUND_MS) roundsServed.delete(k);
  const key = `${sessionId}:${count}:${snapshot}`;
  const entry = roundsServed.get(key) ?? { parts: new Set<number>(), at: now };
  entry.parts.add(part);
  if (entry.parts.size < count) { roundsServed.set(key, entry); return false; }
  roundsServed.delete(key);
  return true;
}
