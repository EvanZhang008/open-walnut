/**
 * Experiment threads_list_hidden (core/sessions/thread-list-stop.ts; the lead, 2026-12-14): he never
 * sees an agent's own list of thread ids and states, whether or not it obeys. This is the rule the strip
 * of Walnut's lines (internal-lines.ts stripInternalLines) runs on what a reply shows when the switch is
 * on. `listHidden` is a parse argument: the caller reads the switch and passes it, and a cache of the
 * result keys on it (the legacyHintCutoffMs precedent, history-parse.ts); no reader of these modules
 * holds it. Off, or not passed, is the strip's rule byte for byte.
 *
 * On, a list LINE goes (isThreadListLine: a thread's id first, its state, then fields after a `|`),
 * wherever it stands outside code, with a heading right over a run of them and the blank lines
 * around it folded into one. A sentence that names a thread is prose and stays, a single
 * `th-...: answered, <words>` too. Never proof: a list line holding a URL or path the reply keeps
 * nowhere else stays, and when taking the lines out would leave no words of the reply's own (he asked
 * for the list: nothing else, or only a lead-in ending in a colon), every list line stays. A line that
 * stays reads as words (listLineWords: its mark, title and sentence, never the id, a state word, a
 * field separator or `known`), and a made-up wrapper tag around the list goes. A line that is only an
 * id and a state has no words: it goes even then, and a list he asked for left with nothing to read
 * that way (`bare`, words of the reply's own or not) is sent back once a turn by the Stop check to say
 * in words what each thread is; held a second time, it shows as the hide leaves it (the lead, 2026-12-15).
 *
 * Pure and shared with the web client; the patterns it shares with the strip are thread-line-patterns.ts,
 * and the readers that need the strip's own view of a reply (the Stop check, a card's part) are
 * thread-list-hide.ts.
 */
import { CLOSING_TAG, ENDS_WITH_COLON, EVIDENCE, EVIDENCE_TAIL, ID_FIRST, ID_SO_FAR_END, isWrapperOpen, LEAD_IN, LIST_ID_SO_FAR, MADE_UP_WRAPPER_LINE, RULE_LINE,
  TABLE_OR_QUOTE, TAG_START_SO_FAR, THREAD_AFTER_ID, THREAD_HEADING, THREAD_ID, THREAD_STATE, THREAD_TAG_LINE, TITLE_FIRST, TITLE_ID_CLOSE, TITLE_ITEM_SO_FAR,
  WALNUT_TAG_LINE } from './thread-line-patterns.js';

/**
 * A line of an agent's own thread list: a thread's id first (or a short title, the id in brackets and
 * a colon), its state, then fields after a `|` or a `\u00b7`. Never inside inline code. Pure.
 */
export function isThreadListLine(line: string): boolean {
  const after = afterIdOf(line);
  if (after === null) return false;
  const state = THREAD_STATE.exec(after);
  return state !== null && LIST_FIELDS.test(after.slice(state[0].length));
}
/** The words after a list line's id (its title and separators off); null for no such line. */
function afterIdOf(line: string): string | null {
  const m = THREAD_ID.exec(line);
  if (!m || TABLE_OR_QUOTE.test(line) || THREAD_TAG_LINE.test(line)) return null;
  const before = line.slice(0, m.index);
  const rest = line.slice(m.index + m[0].length);
  // An id inside inline code that runs on past it is code: the format written as an example.
  if ((before.split('`').length - 1) % 2 === 1 && rest.indexOf('`') > 0) return null;
  if (ID_FIRST.test(before)) return rest.slice(THREAD_AFTER_ID.exec(rest)?.[0].length ?? 0);
  const close = TITLE_FIRST.test(before) ? TITLE_ID_CLOSE.exec(rest) : null;
  return close ? rest.slice(close[0].length) : null;
}
const LIST_FIELDS = /^\s*[|\u00b7]/u;
const LIST_MARK = /^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])\s+)?/u;
/** A list item: a list mark, then words. */
const LIST_ITEM_LINE = /^\s{0,3}(?:[-*+]|[0-9]+[.)])\s+\S/u;
const TITLE_OPEN = /\s*[(\uff08]$/u;
/**
 * The separators between a list line's fields: a `|`, or a `\u00b7` with a space on a side (review listkept
 * r1: "Li\u00b7Wei sent seeds" read "Li; Wei sent seeds"). The one right after the state is cut first.
 */
const FIELD_SEPARATOR = /\s*\|\s*|\s+\u00b7\s*|\s*\u00b7\s+/u;
const FIRST_SEPARATOR = /^\s*[|\u00b7]\s*/u;
/** A title written in quotes or brackets right after an id-first line's id (THREAD_AFTER_ID's title). */
const TITLE_AFTER_ID = /"([^"\n]{0,160})"|\u201c([^\u201d\n]{0,160})\u201d|\u300c([^\u300d\n]{0,160})\u300d|\uff08([^\uff09\n]{0,160})\uff09|\(([^)\n]{0,160})\)/u;
/** A field that is a title (`title Seed order`). */
const TITLE_FIELD = /^title\s+(\S[^\n]*)$/iu;
/** A field he never reads: whether the thread was known before (`known`, `unknown`, `new?`). */
const KNOWN_FIELD = /^(?:(?:un)?known|new)\??$/iu;
/**
 * A list line as he reads it (the lead, 2026-12-15: "answered | one sentence | known" is the format he
 * complains about): its list mark, its title if it has one, and its sentence, as words. Never the id,
 * a state word, a `|` or `\u00b7` between fields, or a trailing `known`/`unknown`. '' for a line with
 * no words beyond its id and state: it goes. `open`: the line still streams in, so its last field may
 * still grow into one of those (`unkn`): it waits until a separator or the line's end comes. Only for a
 * line isThreadListLine says is one. Pure.
 */
export function listLineWords(line: string, open = false): string {
  return listLineCut(line, open).words;
}
/**
 * A kept list line read once (listLineWords): its words, and what it loses for them (`lost`: its id,
 * its state and every field he never reads, as one thread list line, `th-...: waiting | known`), so a
 * chat that draws hidden parts in place shows the line once as words and once as what Walnut took
 * (reply-parts.ts replySteps). A field still streaming in that waits is neither. Pure.
 */
export function listLineCut(line: string, open = false): { words: string; lost: string } {
  const m = THREAD_ID.exec(line)!;
  const before = line.slice(0, m.index);
  const rest = line.slice(m.index + m[0].length);
  const mark = LIST_MARK.exec(line)![0];
  let title = '';
  let after: string;
  if (ID_FIRST.test(before)) {
    const sep = THREAD_AFTER_ID.exec(rest)?.[0] ?? '';
    const t = TITLE_AFTER_ID.exec(sep);
    if (t) title = (t.slice(1).find((g) => g !== undefined) ?? '').trim();
    after = rest.slice(sep.length);
  } else {
    title = before.slice(mark.length).replace(TITLE_OPEN, '').trim();
    after = rest.slice(TITLE_ID_CLOSE.exec(rest)![0].length);
  }
  const state = THREAD_STATE.exec(after);
  const fields = (state ? after.slice(state[0].length) : after).replace(FIRST_SEPARATOR, '').split(FIELD_SEPARATOR).map((f) => f.trim());
  if (open && mayStillHide(fields[fields.length - 1])) fields.pop();
  const said: string[] = [];
  const dropped: string[] = state ? [state[0]] : [];
  for (const field of fields) {
    if (!field) continue;
    if (KNOWN_FIELD.test(field) || STATE_WORDS.includes(field.toLowerCase())) { dropped.push(field); continue; }
    const named = TITLE_FIELD.exec(field);
    if (named && !title) title = named[1].trim();
    else said.push(field);
  }
  const lost = `${m[0]}: ${dropped.join(' | ')}`.trimEnd();
  const words = said.join('; ');
  if (!words) return { words: title ? mark + title : '', lost };
  return { words: mark + (title ? `${title}: ${words}` : words), lost };
}
/**
 * A last field still streaming in that may yet grow into one he never reads as written: nothing yet,
 * a state word or `known`/`unknown` as far as it has come, or a title field (it moves to the front).
 * Any other field shows as it grows, like any words of a reply.
 */
const mayStillHide = (field: string): boolean => {
  const f = field.toLowerCase();
  return !f || /^t(?:i(?:t(?:l(?:e(?:\s[^\n]*)?)?)?)?)?$/u.test(f) || ['known?', 'unknown?', 'new?', ...STATE_WORDS].some((w) => w.startsWith(f));
};

/** THREAD_STATE's words, lowercase: for a state still coming in, and a field that is only one. */
export const STATE_WORDS = ['working', 'waiting', 'answered', 'done', 'needs', 'pending', 'new', 'closed', '\u5904\u7406\u4e2d',
  '\u8fdb\u884c\u4e2d', '\u7b49\u5f85\u4e2d', '\u5df2\u56de\u7b54', '\u7b49\u4f60\u51b3\u5b9a', '\u7b49\u4f60\u5b9a',
  '\u5df2\u5b8c\u6210', '\u5b8c\u6210', '\u5df2\u5173\u95ed'];
/** After the id while it streams in: closing marks, then a title in brackets or quotes not closed yet. */
const AFTER_ID_SO_FAR = /^[`*"\u300d\uff09)\u201d]*\s*["\u201c\u300c\uff08(][^"\u201d\u300d\uff09)\n]{0,160}$/u;
/** After a title-first id while it streams in: its closing bracket and a colon, as far as they came. */
const TITLE_CLOSE_SO_FAR = /^(?:[)\uff09][`*]*\s*[:\uff1a]?\s*[`*]*\s*)?$/u;
/**
 * While a reply streams in, a last line that may still become a list line: a list mark alone, an id as
 * far as it has come, or an id with its state and no field after it yet. It waits until it shows
 * whether it is one (the lead, 2026-12-14: no raw id may flash). A short list item that may still
 * become a title-first one (TITLE_ITEM_SO_FAR) waits too where no lead-in is over it (hideListLines). Pure.
 */
export function listLineSoFar(line: string): boolean {
  return waitsFrom(line) >= 0;
}
/**
 * Where a last line that may still become a list line starts to wait: 0 for the whole line, the
 * bracket that may open its id for a title-first line (review r3: a sentence ending `(` was taken back
 * while its id came in; listkept: "- Rain barrel (" showed, then read "- Rain barrel: ..."), -1 for a
 * line that shows. The title before the bracket shows only under a lead-in (hideListLines).
 */
function waitsFrom(line: string): number {
  if (TABLE_OR_QUOTE.test(line) || THREAD_TAG_LINE.test(line)) return -1;
  const m = THREAD_ID.exec(line);
  if (!m) {
    // A title and its bracket, then the id as far as it has come (none yet included).
    if (TITLE_FIRST.test(line)) return line.length - 1;
    const end = ID_SO_FAR_END.exec(line);
    if (end && TITLE_FIRST.test(line.slice(0, end.index))) return end.index - 1;
    return line.trim() !== '' && LIST_ID_SO_FAR.test(line) ? 0 : -1;
  }
  const before = line.slice(0, m.index);
  const rest = line.slice(m.index + m[0].length);
  let after: string;
  let from = 0;
  if (ID_FIRST.test(before)) {
    if (AFTER_ID_SO_FAR.test(rest)) return 0;
    after = rest.slice(THREAD_AFTER_ID.exec(rest)?.[0].length ?? 0);
  } else {
    if (!TITLE_FIRST.test(before)) return -1;
    from = m.index - 1;
    if (TITLE_CLOSE_SO_FAR.test(rest)) return from;
    const close = TITLE_ID_CLOSE.exec(rest);
    if (!close) return -1;
    after = rest.slice(close[0].length);
  }
  const t = after.trimEnd().toLowerCase();
  if (!t || STATE_WORDS.some((w) => w.startsWith(t))) return from;
  const state = THREAD_STATE.exec(after);
  return state !== null && !after.slice(state[0].length).trim() ? from : -1;
}

/**
 * A lead-in over a list he asked for, colon or not (the lead, 2026-12-14): today's (LEAD_IN, a colon at
 * its end) and the ways replies say one ("Sure, here they are", "Here is where they stand.").
 */
const LIST_LEAD_IN = /(?<![A-Za-z])(?:here(?:'s|\u2019s| is| are)|here (?:they|it|that|those|these) (?:are|is)|where (?:they|things|each|it|everything) stands?)(?![A-Za-z])/iu;
/** An old question tag on a line of its own (web/src/utils/question-tag.ts TAG_HEAD): no words of the reply's. */
const QUESTION_TAG_LINE = /^\s*(?:\*\*|__)?\[Q\s?\d{1,5}\](?:\*\*|__)?[ \t]*:?[ \t]*$/u;
const isLeadIn = (line: string) => QUESTION_TAG_LINE.test(line)
  || (!THREAD_HEADING.test(line) && (ENDS_WITH_COLON.test(line) || LEAD_IN.test(line) || LIST_LEAD_IN.test(line)));
/**
 * Proof in a list line, relative paths too (`src/lib/x.ts:42`, `./notes/plan.md`): a path with a slash
 * whose last part has an extension, or one that starts with `./` or `../`. Only the list hide reads it;
 * today's rule keeps EVIDENCE as it is.
 */
const LIST_EVIDENCE = new RegExp(`${EVIDENCE.source}|(?<![A-Za-z0-9._~/:@-])(?:\\.\\.?\\/[A-Za-z0-9._@-]+(?:\\/[A-Za-z0-9._@-]+)*|[A-Za-z0-9_@-][A-Za-z0-9._@-]*(?:\\/[A-Za-z0-9._@-]+)*\\/[A-Za-z0-9_@-]+\\.[A-Za-z0-9]{1,10}(?![A-Za-z0-9]))`, 'gu');
const listEvidenceIn = (line: string) => [...line.matchAll(LIST_EVIDENCE)].map((m) => m[0].replace(EVIDENCE_TAIL, ''));

/**
 * What the hide did to a reply: list lines taken out, whether it was only a list, the list lines it
 * kept, as written, and each of them as he reads it (`keptAs`, listLineWords; '' for one that goes).
 * `bare`: every list line it kept is only an id and a state, so he reads nothing of the list, whatever
 * words the reply has elsewhere (review listkept r2 H1: a lead-in over it pointed at nothing). The Stop
 * check sends it back once: thread-list-hide.ts threadListSendBack.
 */
export interface ListView { removed: number; onlyList: boolean; kept: string[]; keptAs: string[]; bare: boolean }

/**
 * The list lines a whole reply's hide kept, as written and as he reads them (ListView `kept`, `keptAs`):
 * a piece of the reply (a thread card's part) keeps those and no others, so each piece reads as the whole
 * reply does. Taken from as they are used.
 */
export interface ListPool { kept: string[]; keptAs: string[] }

/**
 * Which of a reply's lines (`code`: which are code) are list lines, a heading over them and a made-up
 * wrapper around them, and whether a lead-in introduces line `i`: the nearest line above it, past
 * blank lines, list lines, a heading over them, a rule, tags of Walnut's and a made-up wrapper, is a
 * lead-in. A plain list item stops the walk: the stream and the final read go by this one rule, so a
 * title shown while it streams is never taken back (review listkept r3 B1, B2: "- Status:" is a lead-in,
 * and an agent's own list under its work summary's bullets is no list he asked for).
 * `asList`: a line read as a list line (a last line still coming in, as it would be once whole);
 * `items`: every list item but a lead-in ("- Status:") reads as one too (ListHideOptions keptAsWords, and
 * only then).
 */
function shapeOf(head: readonly string[], code: readonly boolean[], asList = -1, items = false) {
  const b = (l: string) => l.replace(/\r$/u, '');
  const list = head.map((l, i) => i === asList || (!code[i] && (isThreadListLine(b(l)) || (items && LIST_ITEM_LINE.test(l) && !isLeadIn(b(l))))));
  const next = (i: number) => { let j = i + 1; while (j < head.length && !head[j].trim()) j++; return j; };
  const headingOver = (i: number) => !code[i] && THREAD_HEADING.test(b(head[i])) && list[next(i)] === true;
  const wrapper = madeUpWrappers(head.map(b), code, list);
  const passOver = (j: number) => list[j] || wrapper[j] || !head[j].trim() || headingOver(j) || (!code[j] && (RULE_LINE.test(b(head[j])) || WALNUT_TAG_LINE.test(b(head[j]))));
  const introduced = (i: number) => {
    let j = i - 1;
    while (j >= 0 && passOver(j)) j--;
    return j >= 0 && !code[j] && isLeadIn(b(head[j]));
  };
  return { list, next, headingOver, wrapper, introduced };
}

/** How hideListLines reads the lines; nothing passed is the one rule at the top of this file. */
export interface ListHideOptions {
  /** The lines stream in. */
  streaming?: boolean;
  /** The lines are a piece of a reply, whose hide decided which list lines stay (ListPool). */
  pool?: ListPool;
  /**
   * The lines are a card's piece whose kept list lines the whole reply's hide already turned into their
   * words (thread-list-hide.ts listPiecesAsShown), drawn again while it streams: a title-first line right
   * under such a plain item is still under the lead-in that kept it, so its title shows as it did in the
   * whole reply. Only that caller says so (review listkept r3: read everywhere, it walked past "- Status:"
   * and took an agent's own list under its summary's bullets for one he asked for).
   */
  keptAsWords?: boolean;
}

/**
 * With the switch on, the list lines of the lines a reply shows (`code`: which are code, by index;
 * `holdAt`: while it streams in, the index of its last line, which waits while it may still become a
 * list line; -1 for none). The rule is at the top of this file; `opts`: ListHideOptions.
 */
export function hideListLines(all: readonly string[], code: readonly boolean[], holdAt: number, opts: ListHideOptions = {}): ListView & { lines: string[] } {
  const { streaming = false, pool, keptAsWords = false } = opts;
  const b = (l: string) => l.replace(/\r$/u, '');
  const hold = holdAt >= 0 && holdAt < all.length && !code[holdAt] ? b(all[holdAt]) : null;
  let from = hold === null ? -1 : waitsFrom(hold);
  // A title-first line (its title so far, or up to the bracket of its id) shows while it comes in only
  // under a lead-in: a list line no lead-in introduces goes (words of the reply's own over it) or waits
  // whole (none yet), so what showed of it would be taken back (review listkept r1 H1: "- Rain barrel"
  // showed, then went with the list). A line with no list mark is any prose so far: its words before
  // the bracket show (review r3: "I merged it into the login thread (" took its sentence back).
  if (hold !== null && from !== 0 && TITLE_ITEM_SO_FAR.test(from > 0 ? hold.slice(0, from) : hold)
    && !shapeOf(all.slice(0, holdAt + 1), code, holdAt, keptAsWords).introduced(holdAt)) from = 0;
  const head = from < 0 ? all : from === 0 ? all.slice(0, holdAt) : [...all.slice(0, holdAt), all[holdAt].slice(0, from)];
  const { list, next, headingOver, wrapper, introduced: introducedAt } = shapeOf(head, code);
  if (!list.some(Boolean)) return { lines: streaming ? withoutWrapperSoFar([...head], (k) => code[k] === true) : [...head], removed: 0, onlyList: false, kept: [], keptAs: [], bare: false };
  const onlyList = head.every((l, i) => list[i] || !l.trim() || headingOver(i) || wrapper[i]);
  // Words of the reply's own: a line that is no list line, heading, rule, tag of Walnut's, made-up
  // wrapper around the list or lead-in (`<thread-status>` read as a lead-in naming threads).
  const own = head.some((l, i) => {
    const line = b(l);
    if (list[i] || wrapper[i] || !line.trim()) return false;
    if (code[i]) return true;
    return !THREAD_HEADING.test(line) && !RULE_LINE.test(line) && !WALNUT_TAG_LINE.test(line) && !isLeadIn(line);
  });
  const introduced = head.map((_l, i) => list[i] && introducedAt(i));
  if (!own && streaming && !pool) {
    // While it streams in, a list no lead-in introduces may still get words of the reply's own after it,
    // and then it goes (review r3: it showed without ids, then vanished once the prose came): it waits,
    // with the heading over it, and nothing of it shows (a title-first line's title waited with it).
    let wait = list.findIndex((l, i) => l && !introduced[i]);
    if (wait >= 0) {
      while (wait > 0 && (!head[wait - 1].trim() || headingOver(wait - 1) || wrapper[wait - 1])) wait--;
      return { lines: head.slice(0, wait), removed: 0, onlyList, kept: [], keptAs: [], bare: false };
    }
  }
  // The reply's only words, or proof a list line holds that no other line keeps: that line stays, as words.
  const elsewhere = head.filter((_l, i) => !list[i]).join('\n');
  const fromPool = (l: string) => {
    const at = pool!.kept.indexOf(b(l));
    if (at < 0) return null;
    const [as] = pool!.keptAs.splice(at, 1);
    pool!.kept.splice(at, 1);
    return as;
  };
  const pooled = pool ? head.map((l, i) => (list[i] ? fromPool(l) : null)) : [];
  const keep = head.map((l, i) => list[i] && (pool ? pooled[i] !== null : !own || introduced[i] || listEvidenceIn(b(l)).some((e) => !elsewhere.includes(e))));
  // A kept line as he reads it (listLineWords); while it streams in, its last line's last field waits.
  const open = streaming && from < 0 && holdAt === all.length - 1;
  const words = head.map((l, i) => (!keep[i] ? '' : pool ? pooled[i]! : listLineWords(b(l), open && i === holdAt)));
  const gone = (i: number) => list[i] && !words[i];
  // A heading goes when the run of list lines under it goes whole.
  const headingGoes = (i: number) => {
    if (!headingOver(i)) return false;
    for (let j = next(i); j < head.length && (list[j] || !head[j].trim()); j++) if (words[j]) return false;
    return true;
  };
  const lines: string[] = [];
  const at: number[] = [];
  let removed = 0;
  let gap = false;
  head.forEach((l, i) => {
    // A kept line with no words beyond its id and state goes too, but it was no line taken out of the
    // reply: a list he asked for goes back only when nothing of it is left to read (`bare`).
    if (gone(i) || headingGoes(i) || wrapper[i]) { if (gone(i) && !keep[i]) removed++; gap = true; return; }
    const blank = !l.trim();
    // The blank lines around what went fold into one, and none is left at the start.
    if (blank && gap && (!lines.length || !lines[lines.length - 1].trim())) return;
    if (!blank) gap = false;
    lines.push(keep[i] ? words[i] : l);
    at.push(i);
  });
  const shown = withoutEmptiedWrappers(lines, at, gone);
  const keptAs = words.filter((_w, i) => keep[i]);
  const bare = keptAs.length > 0 && keptAs.every((w) => !w);
  return { lines: streaming ? withoutWrapperSoFar(shown, (k) => code[at[k]] === true) : shown, removed, onlyList, kept: head.filter((_l, i) => keep[i]).map(b), keptAs, bare };
}

/**
 * While it streams in, `lines` without a made-up wrapper (or a tag as far as it has come) at their end:
 * it may open a list that goes with it, and kept it starts a raw-HTML block that draws the lines after
 * it as one paragraph until it goes (QA 2026-12-15: a row changed height once the list under it came).
 * It shows once a line of the reply's own follows. `isCode`: whether the line at an index is code.
 */
function withoutWrapperSoFar(lines: string[], isCode: (k: number) => boolean): string[] {
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  let cut = end;
  const waits = (k: number) => {
    const line = lines[k].replace(/\r$/u, '');
    return !isCode(k) && ((MADE_UP_WRAPPER_LINE.test(line) && !CLOSING_TAG.test(line)) || TAG_START_SO_FAR.test(line));
  };
  while (cut > 0 && (!lines[cut - 1].trim() || waits(cut - 1))) cut--;
  while (cut < end && !lines[cut].trim()) cut++;
  return cut < end ? lines.slice(0, cut) : lines;
}

/**
 * Which lines are such a wrapper around list lines: an opening one with a list line below it, a closing
 * one with a list line above it, past blank lines, headings and other such tags. It goes with the list.
 */
function madeUpWrappers(lines: readonly string[], code: readonly boolean[], list: readonly boolean[]): boolean[] {
  const tag = lines.map((l, i) => !code[i] && MADE_UP_WRAPPER_LINE.test(l));
  const reaches = (i: number, step: number) => {
    for (let j = i + step; j >= 0 && j < lines.length; j += step) {
      if (list[j]) return true;
      if (code[j] || !(tag[j] || !lines[j].trim() || THREAD_HEADING.test(lines[j]))) return false;
    }
    return false;
  };
  const goes = lines.map((l, i) => tag[i] && reaches(i, CLOSING_TAG.test(l) ? -1 : 1));
  // A closing tag goes or stays with its opening one (review listkept r2 L1: an opening tag over a lead-in
  // stayed, its closing one went, and the lone opening tag ran the lines under it into one raw-HTML
  // paragraph). The opening decides: it shows while the reply streams in, so it is never taken back.
  const open: number[] = [];
  lines.forEach((l, i) => {
    if (!tag[i]) return;
    if (!CLOSING_TAG.test(l)) { open.push(i); return; }
    const at = open.map((k) => wrapperName(lines[k])).lastIndexOf(wrapperName(l));
    if (at >= 0) goes[i] = goes[open.splice(at)[0]];
  });
  return goes;
}
/** A tag line's name, to pair it with its other end (a made-up wrapper, or a wrapper of Walnut's). */
const wrapperName = (line: string) => /^\s*<\/?([A-Za-z][A-Za-z0-9-]*)/u.exec(line)?.[1].toLowerCase();

/**
 * `lines` (each from line `at[k]` of the reply) without a wrapper tag pair of Walnut's the hide left
 * with nothing between it, and a blank line after it that the fold no longer needs (review r3: an
 * empty `<walnut-turn-status>` pair stayed, which a phone printing raw tags shows). A pair that held
 * nothing before the hide stays.
 */
function withoutEmptiedWrappers(lines: string[], at: number[], gone: (i: number) => boolean): string[] {
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k].replace(/\r$/u, '');
    if (!isWrapperOpen(line)) continue;
    let m = k + 1;
    while (m < lines.length && !lines[m].trim()) m++;
    const close = m < lines.length ? lines[m].replace(/\r$/u, '') : '';
    if (!CLOSING_TAG.test(close) || wrapperName(close) !== wrapperName(line)) continue;
    let emptied = false;
    for (let i = at[k] + 1; i < at[m] && !emptied; i++) emptied = gone(i);
    if (!emptied) continue;
    const blankAround = (k === 0 || !lines[k - 1].trim()) && m + 1 < lines.length && !lines[m + 1].trim();
    const n = m - k + 1 + (blankAround ? 1 : 0);
    lines.splice(k, n);
    at.splice(k, n);
    // An outer pair may be left empty now: it is looked at again.
    k = Math.max(-1, k - 2);
  }
  return lines;
}
