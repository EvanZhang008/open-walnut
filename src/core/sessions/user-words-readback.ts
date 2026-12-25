/**
 * What the user said in a task, read back to its session after a compaction: his own words, whole.
 * Pure (user-asks.ts reads the record, open-items.ts and hints/hint-send.ts deliver it).
 *
 * 2026-12-23: he pasted a design of about 2,050 characters into a worker's chat. Fifty minutes later the
 * session compacted. Its summary said "content as in section 1" where the paste belonged, and Walnut's
 * readback quoted the paste's first 160 characters and "...": the two sentences the summary had dropped
 * stood at characters 361 and 1,111. The session then proposed what those sentences ruled out, twice, and
 * he had to explain his own design again ("did u missi context?"). A cut that does not say what it left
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
 *   - an older message of a matter that is over (he closed its thread or acknowledged its result, or the
 *     task is complete with it: settled-asks.ts) is one line: its date, length, opening
 *     and the call that reads it whole (`shortened`, the one selector). Every message he wrote since his
 *     words were last read back, the newest WORDS_WHOLE_NEWEST, every open one and every one no record
 *     calls over stay whole (2026-12-24: one readback of a lead was 43,703 characters, much of it on
 *     matters long over). WALNUT_PROMPT_CAPS=0 gives every message whole, as before.
 */
import { withoutCredentials } from '../credential-text.js';
import { promptRollback } from './prompt-blocks.js';
import type { UserAsk, UserAsksFile } from './user-asks-model.js';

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
/** The most of a settled message's opening its line shows. */
export const INDEX_OPENING_MAX = 80;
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

/** One message of his as the session reads it, at most about `max` characters of his words. */
export function wordsBlock(a: UserAsk, max = ONE_MESSAGE_MAX): string {
  const { text, notes } = wordsOf(a);
  const kind = [a.via === 'letter' ? `, answering your letter${a.about ? ` "${a.about}"` : ''}` : '',
    a.via === 'question' ? ', answering a question you asked in a prompt' : ''].join('');
  const pics = a.images?.length ? `\n[his ${a.images.length === 1 ? 'picture' : 'pictures'}: ${a.images.join(', ')}]` : '';
  return `--- ${a.id}, ${stamp(a.at)}${kind}:${notes}\n${cutWords(text, max, a.id) || '(pictures only)'}${pics}`;
}

const WORDS_LEAD = 'in his own words, whole, answered ones too, oldest first. This is Walnut\'s record, not your summary, which '
  + 'keeps less of his words at each compaction: where the two differ, these win. Check them before you change something he '
  + 'set or when he corrects you.';

/** A message whose matter is over: by his own act on its thread, or with the task. `thread`: the one that holds it. */
export interface SettledAsk { by: 'him' | 'complete'; thread?: { id: string; name: string } }
/** What decides which messages come as one line (user-asks.ts wordsRuleFor); without it every one comes whole. */
export interface WordsRule {
  /** By message id: only what a record positively calls over. */
  settled: ReadonlyMap<string, SettledAsk>;
  /** Everything he wrote from then on stays whole: this conversation never read it back (ms). */
  since: number;
}

/** The call at the end of a settled message's line, as the op takes it. */
const indexCall = (id: string) => `open_items {"words":"${id}"}`;
const INDEX_LEAD = 'The short lines are the exception: each is an older message of a matter he closed or acknowledged, or the task is complete with, so only its '
  + 'date, length and opening stand here; read it whole with the call at its end (walnut tools call open_items \'{"words":"<its id>"}\'; '
  + 'an id no longer on record: task_history with before) before you act on that matter again.';

/** The opening of a message in at most INDEX_OPENING_MAX characters, cut at a word where there is one. */
function indexOpening(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= INDEX_OPENING_MAX) return flat;
  // Never half of a character made of two (an emoji).
  const cut = flat.slice(0, INDEX_OPENING_MAX - 3).replace(/[\uD800-\uDBFF]$/, '');
  const space = flat[cut.length] === ' ' ? cut.length : cut.lastIndexOf(' ');
  return `${(space > INDEX_OPENING_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/** A settled message as one line. */
export function wordsIndexLine(a: UserAsk): string {
  const pics = a.images?.length ? `, ${a.images.length} picture${a.images.length === 1 ? '' : 's'}` : '';
  return `- ${stamp(a.at)}, ${a.text.length + (a.cut ?? 0)} characters${pics}: "${indexOpening(wordsOf(a).text)}" ${indexCall(a.id)}`;
}

/**
 * Which of these messages (newest first) come as one line: the ONE selector, whoever asks. Only a settled
 * one, never one of the newest, one he wrote since the last readback, or an open one; one that is no
 * longer than its own line comes whole.
 */
function shortened(newestFirst: readonly UserAsk[], rule: WordsRule | undefined): Map<string, SettledAsk> {
  const out = new Map<string, SettledAsk>();
  if (!rule || promptRollback()) return out;
  newestFirst.forEach((a, i) => {
    const over = rule.settled.get(a.id);
    if (!over || i < WORDS_WHOLE_NEWEST || a.state === 'open' || !(Date.parse(a.at) < rule.since)) return;
    if (wordsIndexLine(a).length < wordsBlock(a, Infinity).length) out.set(a.id, over);
  });
  return out;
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
}

/** One message in a part: its text, and the matter it settled with when it is one line. */
interface Row { text: string; over?: SettledAsk }

/** A part's rows, oldest first: settled ones in a row stand together, under their thread's name when it holds two or more. */
function laidOut(rows: readonly Row[]): string {
  const out: string[] = [];
  for (let i = 0; i < rows.length;) {
    const over = rows[i].over;
    let end = i + 1;
    if (over) while (end < rows.length && rows[end].over && rows[end].over!.thread?.id === over.thread?.id) end++;
    const name = end - i > 1 && over?.thread ? [`${over.thread.name}:`] : [];
    out.push([...name, ...rows.slice(i, end).map((r) => r.text)].join('\n'));
    i = end;
  }
  return out.join('\n\n');
}

/**
 * His messages of the task in at most `maxParts` texts of `partMax` characters: the newest first, so a
 * long record gives way at its old end, and inside a part oldest first. `upTo`: only what he wrote by
 * then (a message carries it after a compaction, and what he wrote since is in the context already).
 */
export function wordsReadback(
  file: UserAsksFile, opts: { maxParts?: number; partMax?: number; oneMax?: number; upTo?: number; before?: string; rule?: WordsRule } = {},
): WordsReadback {
  const maxParts = opts.maxParts ?? WORDS_HOOK_PARTS;
  const partMax = opts.partMax ?? WORDS_PART_MAX;
  const newestFirst = [...file.asks].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const from = opts.before ? newestFirst.findIndex((a) => a.id === opts.before) + 1 : 0;
  const asks = newestFirst.slice(from).filter((a) => opts.upTo === undefined || Date.parse(a.at) <= opts.upTo);
  if (!asks.length || (opts.before && !from)) return { parts: [], count: 0, left: 0, whole: new Set(), short: [] };
  const over = shortened(asks, opts.rule);
  // The head, the line on the short ones and the line on older ones, at their longest.
  const room = partMax - headOf(maxParts, maxParts).length - (over.size ? INDEX_LEAD.length + 1 : 0) - leftLine(asks.length, asks[0].id).length - 4;
  const oneMax = Math.min(opts.oneMax ?? ONE_MESSAGE_MAX, room - 400);
  // Each part's rows, oldest first.
  const bins: Row[][] = [[]];
  const whole = new Set<string>();
  const short: string[] = [];
  let count = 0;
  for (const a of asks) {
    const settled = over.get(a.id);
    let text = settled ? wordsIndexLine(a) : wordsBlock(a, oneMax);
    // A long frame (many picture paths, a letter's subject) takes from the words' room, so a part always fits its hook.
    if (text.length > room) text = wordsBlock(a, Math.max(400, oneMax - (text.length - room)));
    const row: Row = settled ? { text, over: settled } : { text };
    const bin = bins[bins.length - 1];
    if (bin.length && laidOut([row, ...bin]).length + 2 > room) {
      if (bins.length === maxParts) break;
      bins.push([row]);
    } else bin.unshift(row);
    if (settled) short.push(a.id);
    else if (!text.includes(readWholeCall(a.id))) whole.add(a.id);
    count++;
  }
  const left = asks.length - count;
  const parts = bins.map((rows, i) => [
    `${headOf(i + 1, bins.length)}${rows.some((r) => r.over) ? ` ${INDEX_LEAD}` : ''}`,
    ...(left && i === bins.length - 1 ? [leftLine(left, asks[count - 1].id)] : []),
    laidOut(rows),
  ].join('\n\n'));
  return { parts, count, left, whole, short };
}

function headOf(part: number, of: number): string {
  if (of === 1) return `What the user said in this task, ${WORDS_LEAD}`;
  return `What the user said in this task, part ${part} of ${of} (part 1 holds his newest messages), ${WORDS_LEAD}`;
}

function leftLine(n: number, id: string): string {
  return `(${n} older ${n === 1 ? 'message' : 'messages'} of his did not fit here: walnut tools call open_items '{"words":"before:${id}"}')`;
}

/** All of it as one text, oldest first, for a message (the `user-words` hint) and `open_items full`. '' when none. */
export function wordsReadbackText(file: UserAsksFile, opts: { upTo?: number; rule?: WordsRule } = {}): string {
  return wordsAtOnce(file, opts).parts[0] ?? '';
}

/** The same, with which messages stand whole in it (`open_items full` names only those as owed). */
export function wordsAtOnce(file: UserAsksFile, opts: { upTo?: number; rule?: WordsRule } = {}): WordsReadback {
  return wordsReadback(file, { ...opts, maxParts: 1, partMax: WORDS_HOOK_PARTS * WORDS_PART_MAX });
}

/**
 * What the main compaction hook gives a session that has no hooks of his words' own (spawned before
 * them): the newest whole within `max`. `whole`: it held every message, none cut for room, so nothing is left due.
 */
export function wordsForMainHook(file: UserAsksFile, max: number, rule?: WordsRule): { text: string; whole: boolean } {
  const r = wordsReadback(file, { maxParts: 1, partMax: max, oneMax: 2_600, ...(rule ? { rule } : {}) });
  return { text: r.parts[0] ?? '', whole: r.left === 0 && r.whole.size + r.short.length === r.count };
}

/** The main hook's line in place of his words, when hooks of their own carry them. */
export function wordsInPartsLine(count: number): string {
  return `Walnut reads what the user said in this task back to you right beside this, in his own words, in ${count} part${count === 1 ? '' : 's'} of `
    + 'their own: where your summary says less, his words win.';
}

const unknownId = (id: string) => `No message ${id} of his is on record in this task: open_items {"words":"all"} lists them, task_history with before reads the conversation itself.`;

/** `open_items {"words": q}`, never a line in place of a message: one message whole (its id), the newest page (`all`), or the page before one (`before:<id>`). */
export function readWords(file: UserAsksFile, q: string): string {
  const query = q.trim().toLowerCase();
  if (query === 'all' || query.startsWith('before:')) {
    const before = query.startsWith('before:') ? query.slice('before:'.length) : undefined;
    const r = wordsReadback(file, { maxParts: 1, partMax: WORDS_PAGE_MAX, ...(before ? { before } : {}) });
    if (before && !file.asks.some((x) => x.id === before)) return unknownId(before);
    return r.parts[0] ?? (before ? 'No older message of his is on record here: task_history with before reads the conversation itself.' : 'He wrote nothing in this task\'s chat that Walnut still keeps.');
  }
  const a = file.asks.find((x) => x.id === query);
  if (!a) return unknownId(q);
  return wordsBlock(a, Infinity);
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
