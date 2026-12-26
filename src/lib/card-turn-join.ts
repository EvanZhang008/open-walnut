/**
 * One turn, one thread, its words from several messages (threads_reply_is_card; 2026-12-06, real
 * use: 24 of 976 turns with lines, a Stop hook that is not Walnut's sent the turn on and a second
 * message added a few sentences under the same thread's line; the card kept only those and the
 * answer was on no card). The card is what the conversation shows for that thread in that turn:
 *  - a later message's words for a thread are ADDED below the earlier ones, in the order written,
 *    whatever the state of either line. Words the agent wrote for him go only when the agent says so (a
 *    line with replaces; 2026-12-23, the user: "any deletion should be a conscious decision made by the AI").
 *    Before, words of a working, waiting or pending line went, unseen, once later words came: an answer
 *    given in an update line was lost to the few words the readback check asked for after it;
 *  - a piece that says an earlier one again takes its place, the others kept in order, so nothing reads
 *    twice and nothing is lost: each sentence and line of the earlier one is, whole, one of its own
 *    (rewrites). Anything else is an addition, and both stay (review 1206 r1, M2: a long head both
 *    messages shared outweighed the one line that was the answer; r2, M3: a short answer read as like
 *    a parallel addition);
 *  - a later line with no words changes no words (review r5, F2); across turns nothing joins;
 *  - over the card's cap (`max`), the newest words stay whole and the oldest lose their end (F3).
 * The one rule for every reader of a turn's words for a card: the turn-end write (turnWordsOf, via
 * core/org/turn-words.ts, and reply-card-earlier.ts, over lines named as the threads
 * are now: reply-card-decision.ts turnLinesNow), the per-question split after a merge
 * (reply-part-answers.ts), with or without opening lines (card-pairs.ts gives each message's pair its
 * own words), and the live card (card-stream.ts), so the words a card shows while the later message
 * is written are the words it keeps. Guard: tests/lib/turn-words-readers-guard.test.ts.
 */
export type TurnJoin = 'first' | 'added' | 'rewrite';

/** The sentences and lines of `text`: each line, cut after a sentence's end (. ! ? ; and their CJK forms). Pure. */
export function unitsOf(text: string): string[] {
  return text.split('\n').flatMap((l) => l.split(/(?<=[.!?;])\s+|(?<=[\u3002\uff01\uff1f\uff1b])/u)).map((u) => u.trim()).filter(Boolean);
}

/**
 * A unit as two are compared: white space collapsed, case folded, leading list or quote marks
 * ("- ", "* ", "1. ", ">") and trailing punctuation dropped. Pure.
 */
export function unitKey(unit: string): string {
  return unit.replace(/\s+/gu, ' ').trim().toLowerCase()
    .replace(/^(?:>\s*|[*+\-\u2022]\s+|\d+[.)]\s+)+/u, '')
    .replace(/[\s.,!?;:\u3002\uff01\uff1f\uff1b\uff0c\u3001\uff1a]+$/u, '');
}

/** How many of `earlier`'s units are, whole, also units of `later` (unitKey): counts only, for the log. Pure. */
export function unitsRepeated(earlier: string, later: string): { units: number; equal: number } {
  const keys = unitsOf(earlier).map(unitKey).filter(Boolean);
  const said = new Set(unitsOf(later).map(unitKey));
  return { units: keys.length, equal: keys.filter((k) => said.has(k)).length };
}

/**
 * `later` repeats `earlier`: every unit of it is, whole, a unit of `later` (review 1206 r2, M3: any
 * measure of likeness dropped an answer, a short one against a parallel addition, "No" inside "Note").
 * No share, no substring: unit equals unit. So a reply said again with one sentence changed, a
 * sentence split in two, or a long line partly repeated is an addition: said twice, nothing lost. Pure.
 */
export function rewrites(earlier: string, later: string): boolean {
  return rewritesUnits(unitsSaid(earlier), unitsSaid(later));
}

/** What a text says, unit by unit (unitKey), for one compared with many. Pure. */
export const unitsSaid = (text: string): ReadonlySet<string> => new Set(unitsOf(text).map(unitKey).filter(Boolean));
/** `rewrites` of two texts read by unitsSaid. Pure. */
export const rewritesUnits = (earlier: ReadonlySet<string>, later: ReadonlySet<string>): boolean => earlier.size > 0 && [...earlier].every((k) => later.has(k));

/** `text` cut to at most `n` characters, back to a space near the end when there is one. Pure. */
function cutTo(text: string, n: number): string {
  if (text.length <= n) return text;
  const head = text.slice(0, Math.max(0, n));
  const space = head.search(/\s\S*$/u);
  return (space > n - 80 && space > 0 ? head.slice(0, space) : head).trimEnd();
}

/** The kept pieces within `max` characters, joined: the newest whole, the oldest losing their end first. Pure. */
function within(kept: readonly string[], max: number | undefined): { words: string; total?: number } {
  const words = kept.join('\n\n');
  if (max === undefined || words.length <= max) return { words };
  const out: string[] = [];
  let room = max;
  for (let i = kept.length - 1; i >= 0 && room > 0; i--) {
    const sep = out.length ? 2 : 0;
    const k = kept[i]!;
    if (k.length + sep <= room) { out.unshift(k); room -= k.length + sep; continue; }
    const cut = cutTo(k, room - sep);
    if (cut) out.unshift(cut);
    break;
  }
  return { words: out.join('\n\n'), total: words.length };
}

/**
 * The words of one thread's pieces in a turn, oldest first, by the rule above, how each piece after
 * the first joined, and, when they were over `max` and cut, how long they were whole (`total`). Pure.
 */
export function joinTurnWords(pieces: readonly string[], opts: { max?: number } = {}): { words: string; joins: TurnJoin[]; total?: number } {
  const kept: string[] = [];
  const joins: TurnJoin[] = [];
  for (const p of pieces) {
    const words = p.trim();
    if (!words) continue;
    if (!kept.length) { kept.push(words); joins.push('first'); continue; }
    // The earlier pieces it rewrites: it takes the first one's place, the others it covers go, the rest stay in order.
    const covered = kept.flatMap((k, i) => (rewrites(k, words) ? [i] : []));
    if (covered.length) {
      kept[covered[0]!] = words;
      for (const i of covered.slice(1).reverse()) kept.splice(i, 1);
      joins.push('rewrite');
      continue;
    }
    kept.push(words);
    joins.push('added');
  }
  const fit = within(kept, opts.max);
  return { words: fit.words, joins, ...(fit.total !== undefined ? { total: fit.total } : {}) };
}

const flat = (s: string): string => s.replace(/\s+/gu, ' ').trim();

/** `text` says, from its start, all of `start`, white space aside. Pure. */
export function startsWithWords(text: string, start: string): boolean {
  return flat(text).startsWith(flat(start));
}

/** The characters two messages share from their start before the later one reads as the earlier one written again. */
const RETRY_MIN = 8;

/** `text` goes on from `start` inside the start's last word ("No" in "Note"): never in Han or kana, which write no space between words. Pure. */
function goesOnInWord(text: string, start: string): boolean {
  const [t, s] = [flat(text), flat(start)];
  const at = s.slice(-1) + t.slice(s.length, s.length + 1);
  return /^[\p{L}\p{N}]{2}$/u.test(at) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(at);
}

/**
 * What an earlier message left open for a thread (`left`), then `words`, the ones a later message gives it. A message
 * cut off and written again says the same from its start: the longer of the two is the words, once they share enough to
 * tell (RETRY_MIN), or the later goes on at a word's end (a "No" left open is no start of "Note ..."). Else both stay, by the rule above. The stored part and the live card read it alike (card-pairs.ts segWords, card-stream.ts). Pure.
 */
export function joinLeftOpen(left: string | undefined, words: string): string {
  if (!left) return words;
  if (startsWithWords(words, left) && (flat(left).length >= RETRY_MIN || !goesOnInWord(words, left))) return words;
  return startsWithWords(left, words) ? left : joinTurnWords([left, words]).words;
}
