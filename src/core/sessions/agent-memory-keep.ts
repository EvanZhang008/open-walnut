/**
 * What a whole rewrite of a task's own MEMORY.md leaves out (agent-memory.ts). 2026-11-29, the org
 * reflection: a VP compacting its file to under the size dropped rules another agent had given it,
 * with no word to anyone (one kept a line's first sentence and lost "So do reports that ask nothing of
 * him", then wrote 14 such reports to the user in a night; another dropped "one audit, one message"
 * and split two audits the same day).
 *
 * Two kinds of what leaves:
 *  - a guarded line: an entry another session or the user appended (it carries "(by <writer>)" after
 *    its date). No line is guarded for its words (the owner, 2026-12-23; until then any line with "he
 *    said" or a quote was); left-out.md keeps what a rewrite leaves out. A rewrite never drops one silently: every
 *    rewrite (agent_memory_write, the turn-end answer, a replay of one made while away) keeps it under
 *    KEPT_HEADING, and only a replace with confirm_drop lets it go;
 *  - every other sentence that left: said back to the writer once (the write's answer, the next
 *    turn-end ask), so a rule it rewrote away is read again.
 * A sentence counts as kept when one line of the new text holds most of its word pairs (pairs of
 * characters in Chinese text) or nearly all of its longer words, so a merge or a shorter line keeps
 * it, and a rule cut from a line does not. Pure.
 */

/** Where a rewrite's guarded lines are kept when nobody confirmed dropping them. */
export const KEPT_HEADING = '## Kept: lines another session or the user wrote, or his own words';
/** A sentence most of whose word pairs one new line still holds was kept (merged or said shorter). */
const KEPT_SHARE_MIN = 0.5;
/** A sentence of fewer tokens than this is a fragment, never listed. */
const ITEM_TOKENS_MIN = 3;
/** How many left sentences a write lists back. */
export const DROPPED_LISTED_MAX = 12;
const ITEM_SHOWN_MAX = 240;

/** A writer as the user reads it: "the user", "the Walnut VP", "an agent". */
export function writerName(by: string | undefined, byName: string | undefined): string {
  return by === 'human' ? 'the user' : byName?.trim() || 'an agent';
}
/** The tag an entry another session or the user appends carries: "(by the Walnut VP)", "(by the user)". */
export const writerTag = (stamp: { by: string; by_name?: string }): string => `(by ${writerName(stamp.by, stamp.by_name).replace(/[()]/g, '')})`;
// Only right after an entry's date: "(by the way)" in a line is no writer.
const TAG_RE = /^(?:[-*]\s+)?\d{4}-\d{2}-\d{2} \(by [^()\n]{1,90}\):/;
const TAG_PREFIX_RE = /^(?:[-*]\s+)?\d{4}-\d{2}-\d{2} \(by [^()\n]{1,90}\):\s*/;
// An entry the user appended himself: his words, though its mark is a writer's.
const USER_TAG_RE = /^(?:[-*]\s+)?\d{4}-\d{2}-\d{2} \(by the user\):/;
// For the team guidance alone (org/reflection/guidance-lost.ts, `whole`): a line that says it holds the user's own words, or quotes what he said or asked; Chinese "original
// words", "he said", "he asked".
const HIS_WORDS_RE = /\b(?:his|her|their|(?:the )?user's) (?:own |exact )?words\b|\bin his words\b|\b(?:the user|he|she) (?:said|says|wrote|asked|told)\b|\b(?:the user|he|she)\b[^"\u201c\n]{0,24}:\s*["\u201c\u300c]|\u539f\u8bdd|\u4ed6\u8bf4|\u4ed6\u95ee/i;

// A line that quotes someone, the way a node writes the user's words down without saying "he said"
// (2026-12-17 audit: a VP's rewrite let 13 such lines go, shaped like `- Paint (03-12): "keep the blue
// gate"` or `- "talk to the subtasks"`): a dated label and a colon before a closed quote (`- Paint (03-12):`,
// `- 03-16:`), a line that opens with one, or a closed quote in brackets after its words. Without a date a
// label's quote is often the writer's own (`- Status: "waiting on review"`), so it is not his words.
const QUOTE_OPEN = '"\u201c\u300c'
const QUOTE_CLOSE = '"\u201d\u300d'
const QUOTED = `[${QUOTE_OPEN}][^${QUOTE_CLOSE}\n]{4,}[${QUOTE_CLOSE}]`
const DATE = '(?:\\d{4}-)?\\d{1,2}-\\d{1,2}'
const QUOTE_LINE_RE = new RegExp(
  `^\\s*(?:[-*]\\s+)?(?:[^${QUOTE_OPEN}\\n]{0,60}\\(${DATE}\\)|${DATE})\\s*[:\\uff1a]\\s*${QUOTED}`
  // A line that opens with a quote is his words when the quote stands alone (`- "talk to the subtasks"; ...`), not
  // a quoted command a sentence goes on about (`- "make land" runs the guards`); a quote in brackets after a space,
  // not a call's argument (`log.info("...")`).
  + `|^\\s*(?:[-*]\\s+)?${QUOTED}\\s*(?:$|[;,.:(\\uff1b\\uff0c\\u3002])|(?:^|\\s)\\(${QUOTED}\\)`,
)

/**
 * The closed quotes of a line, paired left to right (a short one such as `"no"` is passed over whole, so the gap after
 * it never reads as a quote), their insides of 4 characters or more.
 */
const QUOTE_PAIR_RE = new RegExp(`[${QUOTE_OPEN}]([^${QUOTE_CLOSE}\\n]*)[${QUOTE_CLOSE}]`, 'g')
const quotesOf = (line: string): string[] => [...line.matchAll(QUOTE_PAIR_RE)].map((m) => m[1]!.trim()).filter((q) => q.length >= 4)
/** A line of his words as compared word for word: no bullet, date or writer before it, no end mark, one case and spacing. */
const hisLineKey = (line: string): string => line.trim().replace(/^[-*]\s+/, '').replace(/^\d{4}-\d{2}-\d{2}(?: \(by [^()\n]*\))?:\s*/, '')
  .replace(/[\s.;,\u3002\uff1b\uff0c]+$/, '').replace(/\s+/g, ' ').toLowerCase()

/** A line another writer appended (its tag says so): it never leaves silently. */
export const isAnothersLine = (line: string): boolean => TAG_RE.test(line.trim());
const holdsHisWords = (line: string): boolean => HIS_WORDS_RE.test(line) || QUOTE_LINE_RE.test(line);

/** A text's tokens: its words, and each character of Chinese or Japanese script. */
function tokens(s: string): string[] {
  return s.toLowerCase().match(/[\u3040-\u30ff\u3400-\u9fff]|[a-z0-9][a-z0-9'_-]*/g) ?? [];
}
// Words that say nothing alone: a pair of two of them ("go to", "to the") holds no rule.
const FILLER = new Set(('a an the to of in on at by for and or is are be was it its that this these with as from into go goes get gets do does '
  + 'so he him his she her they them their we our you your i me my user have has will what when then than there only also each just been were some more most very about').split(' '));
function pairsOf(t: readonly string[]): Set<string> {
  if (t.length < 2) return new Set(t);
  const out = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) if (!(FILLER.has(t[i]) && FILLER.has(t[i + 1]))) out.add(`${t[i]} ${t[i + 1]}`);
  return out;
}

/** For each line, whether it is a code fence or inside one: none of them is weighed or kept (agent-memory.ts moveOverflow too). */
export function codeLines(lines: readonly string[]): boolean[] {
  let code = false;
  return lines.map((raw) => {
    if (/^(```|~~~)/.test(raw.trim())) { code = !code; return true; }
    return code;
  });
}

/** The file's lines worth weighing (no headings, table rules or code), each with its sentences. */
function linesOf(text: string): Array<{ line: string; sentences: string[] }> {
  const out: Array<{ line: string; sentences: string[] }> = [];
  const lines = text.split('\n');
  const code = codeLines(lines);
  for (const [i, raw] of lines.entries()) {
    const t = raw.trim();
    if (code[i] || !t || /^#+\s/.test(t) || t === KEPT_HEADING || /^\|?[\s:|-]+\|?$/.test(t)) continue;
    // A sentence (or a clause after ";") ends at its mark and a space, or after Chinese end marks; a piece of
    // fewer than three tokens ("e.g.") is left out.
    const sentences = t.split(/(?<=[.!?;])\s+(?=\S)|(?<=[\u3002\uff01\uff1f\uff1b])/)
      .map((p) => p.replace(/^[-*]\s+/, '').replace(/^\d{4}-\d{2}-\d{2}(?: \(by [^()\n]*\))?:\s*/, '').trim())
      .filter((p) => tokens(p).length >= ITEM_TOKENS_MIN);
    out.push({ line: t, sentences });
  }
  return out;
}

/** A line as weighed: its word pairs and its longer words (a terse merge keeps the words, not the pairs). */
type Weighed = { pairs: Set<string>; words: Set<string> };
const weigh = (s: string): Weighed => { const t = tokens(s); return { pairs: pairsOf(t), words: new Set(t.filter(isWord)) }; };
// A latin word of 4 letters or more: "the", "by", "is" and single Chinese characters say nothing alone.
const isWord = (t: string): boolean => t.length >= 4 && /^[a-z0-9]/.test(t) && !FILLER.has(t);
const WORDS_KEPT_MIN = 0.75;

/** Whether one line of `lines` still holds a sentence: most of its word pairs, or nearly all of its longer words. */
function heldBy(sentence: string, lines: readonly Weighed[]): boolean {
  const s = weigh(sentence);
  if (!s.pairs.size) return true;
  // Two pairs at least: one shared pair of a short sentence is a coincidence, not the sentence.
  const share = (part: Set<string>, whole: Set<string>) => { let hit = 0; for (const x of part) if (whole.has(x)) hit++; return hit >= Math.min(2, part.size) ? hit / part.size : 0; };
  return lines.some((l) => share(s.pairs, l.pairs) >= KEPT_SHARE_MIN || (s.words.size >= 3 && share(s.words, l.words) >= WORDS_KEPT_MIN));
}

export interface RewriteLeft {
  /** Guarded lines the rewrite dropped (or kept without their mark), whole. */
  guarded: string[];
  /** Every other sentence it left out, as the writer reads it back. */
  dropped: string[];
}

/**
 * What a rewrite of `before` into `after` leaves out, the sentences listed at most DROPPED_LISTED_MAX. `whole`: every
 * one, uncut, and a line holding the user's words guarded too, for a caller that keeps them (org/reflection/guidance-lost.ts).
 */
export function rewriteLeft(before: string, after: string, whole = false): RewriteLeft {
  const all = leftAll(before, after, whole);
  if (whole) return all;
  return { guarded: all.guarded, dropped: capped(all.dropped) };
}

function leftAll(before: string, after: string, whole = false): RewriteLeft {
  const isGuarded = (line: string) => isAnothersLine(line) || (whole && holdsHisWords(line));
  const now = linesOf(after).map((l) => ({ line: l.line, w: weigh(l.line) }));
  // Another writer's line is kept only by a line that still says whose it is, or that it holds his words.
  const marked = now.filter((l) => isGuarded(l.line)).map((l) => l.w);
  // His words are kept only word for word, by a line that still reads as his (or another writer's), never code or a
  // heading (linesOf): each quote of his a whole quote there, a line telling them unquoted that line. A quote in a line
  // that no longer reads as his would leave silently on the next rewrite.
  const markedLines = now.filter((l) => isGuarded(l.line)).map((l) => l.line);
  const quotesNow = new Set(markedLines.flatMap(quotesOf));
  const hisNow = new Set(markedLines.map(hisLineKey));
  const all = now.map((l) => l.w);
  const guarded: string[] = [];
  const dropped: string[] = [];
  for (const { line, sentences } of linesOf(before)) {
    if (isGuarded(line)) {
      // The user's words stay word for word (2026-12-17 fuzz: a dropped line of his counted as kept by another of
      // his that shared most of its words, and over many rewrites his words drifted away): a line quoting him is
      // kept while each of its quotes is, one telling them unquoted (his own append too) while the line is, its
      // bullet, date and end mark aside. Another writer's line may be kept in other words.
      const hisLine = !isAnothersLine(line) || USER_TAG_RE.test(line);
      const quotes = hisLine ? quotesOf(line) : [];
      const held = !hisLine ? heldBy(line.replace(TAG_PREFIX_RE, ''), marked)
        : quotes.length ? quotes.every((q) => quotesNow.has(q)) : hisNow.has(hisLineKey(line));
      if (!held) guarded.push(line);
      continue;
    }
    for (const s of sentences) if (!heldBy(s, all)) dropped.push(whole ? s : shownItem(s));
  }
  return { guarded: [...new Set(guarded)], dropped: [...new Set(dropped)] };
}

/** At most DROPPED_LISTED_MAX, the last saying how many more there were. */
export function capped(items: string[]): string[] {
  return items.length <= DROPPED_LISTED_MAX ? items : [...items.slice(0, DROPPED_LISTED_MAX - 1), `(and ${items.length - DROPPED_LISTED_MAX + 1} more)`];
}

/** Of what a rewrite left out, what `text` still does not hold: an entry put back since is not asked for again. */
export function stillLeft(items: readonly string[], text: string): string[] {
  const all = linesOf(text).map((l) => weigh(l.line));
  return items.filter((x) => /^\(and \d+ more\)$/.test(x) || !heldBy(x, all));
}

/** A dropped sentence as the writer reads it back: one line, cut. */
export const shownItem = (s: string): string => (s.length > ITEM_SHOWN_MAX ? `${s.slice(0, ITEM_SHOWN_MAX - 1)}\u2026` : s);

/**
 * A rewrite as written: its guarded lines that left go back under KEPT_HEADING at its end unless the
 * writer confirmed dropping them, and what else left is named (the confirmed guarded lines first).
 */
export function keepGuarded(before: string, after: string, confirmDrop = false): { text: string; kept: string[]; dropped: string[] } {
  const left = leftAll(before, after);
  const kept = confirmDrop ? [] : left.guarded;
  const dropped = capped(confirmDrop ? [...left.guarded.map(shownItem), ...left.dropped] : left.dropped);
  if (!kept.length) return { text: after, kept, dropped };
  const body = after.trimEnd();
  const text = body.includes(KEPT_HEADING) ? `${body}\n${kept.join('\n')}` : `${body}\n\n${KEPT_HEADING}\n${kept.join('\n')}`;
  return { text, kept, dropped };
}
