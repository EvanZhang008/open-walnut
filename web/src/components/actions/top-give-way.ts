/**
 * What gives way in a card above a chat that needs more than its room (SessionActionStrip useTopRoom,
 * top-thread.css): the card takes at most half of what he sees between the panel's header and its
 * composer (more would push what he reads out of the window).
 * A decision's own words go first, down to DECISION_WORDS_MIN; then its options, which scroll inside
 * their own block: at least one whole and the start of the next (part of the first, when that one alone is taller than what is left). The question,
 * the field for his own answer and the card's keys never give way, so they stand in reach whatever
 * the options' scroll. Every kind of choice is the same block (AskOptions, a tick list), found by its
 * class, so a card drawn tomorrow is held by the same rule.
 *
 * More below reads at a glance: the block ends in the middle of an option (`cutAt`), under the fade
 * every cut block of the card has (data-clipped, top-thread.css), gone at the last option. Where not even half of
 * the next one's line shows (a low window), the block says how many more there are, at its side (data-counts, data-below).
 */
import { DECISION_WORDS_BLOCK, TOP_WORD_BLOCKS_SELECTOR } from '@/components/org/top-word-blocks';
import { newestAnswer } from '@/components/org/top-card-rows';
import { caretBackIn } from '@/utils/composer-caret-keep';

/** The block of a choice's options, one per choice on the card. */
export const OPTIONS_BLOCK = '.org-answer-options';
/** The words that take what the card's rows leave of its room: a decision's own, and the list of a card with no boxes (his question, its answer). */
const SAID_BLOCK = `:is(${DECISION_WORDS_BLOCK}, .top-thread-list > .org-thread > :is(.org-thread-entries, .org-thread-summary, .org-thread-boxes-ground:not(.has-decision)), .ask-card-detail:not(:has(.has-decision)))`;
/** The words of what he is asked when they stand outside that block: the question, or the title that is it. Held to a few lines, they scroll there. */
export const ASKED_BLOCK = ':is(.org-thread-title, .org-thread-decision-question, .ask-card-question)';
/** The least of a decision's words while anything else can still give way: about three lines. */
const DECISION_WORDS_MIN = 64;
/** How far into an option the block's end may fall, as parts of that option: enough of it to read as one more, never all of it. */
const CUT = { from: 0.6, to: 0.8 };
/** The least of an option whose words take several lines, where not even one stands whole: its first line. */
const OPTION_LINE = 28;
/** An option no taller than this has its words on one line. */
const ONE_ROW = 44;

const inCard = (top: HTMLElement, block: string) => [...top.querySelectorAll<HTMLElement>(`.top-thread-list ${block}`)].filter((b) => b.offsetHeight > 0);
const fieldOf = (top: HTMLElement) => [...top.querySelectorAll<HTMLElement>('.top-thread-list textarea')].filter((f) => f.offsetHeight > 0);

/** Whether the card has a field of its own at its end, beside the one of a question it asks (org/card-foot-field.ts). */
export const hasEndField = (top: HTMLElement): boolean => [...top.querySelectorAll('.top-thread-list textarea')].some((f) => !f.closest('.org-thread-box, .ask-card-answer, .org-thread-words-left'));

/** The lines of his own field that come before the options beside it, while he types: past them it scrolls. */
const FIELD_LINES = 2;
/** The least of his own field while he types: the one line it has at rest, its keys beside it; or `lines` of them. */
function lineOfField(f: HTMLElement, lines = 1): number {
  const cs = getComputedStyle(f), px = (v: string) => parseFloat(v) || 0;
  return Math.ceil(Math.max(px(cs.minHeight), lines * (px(cs.lineHeight) || px(cs.fontSize) * 1.45) + px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth)));
}

/** Each option's top and height in its block. */
function rowsOf(block: HTMLElement): Array<{ top: number; height: number }> {
  const from = block.getBoundingClientRect().top - block.scrollTop;
  return [...block.children].map((c) => c.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => ({ top: r.top - from, height: r.height }));
}

/**
 * The tallest height up to `most` that ends in the middle of an option, never above the one at `first` (from 0);
 * all of it when it fits. With no option that must stand whole (`first` 0), the first one is still whole where it
 * fits, the next one's edge under the fade, and else shows as much as there is, one line at least. Pure.
 */
export function cutAt(rows: ReadonlyArray<{ top: number; height: number }>, whole: number, most: number, first = 1): number {
  if (whole <= most) return whole;
  const from = (r: { top: number; height: number }) => r.top + r.height * CUT.from;
  const row = rows.slice(first).filter((r) => from(r) <= most).pop();
  const head = rows[first];
  if (!head) return whole;
  if (first === 0 && (!row || (row === head && most >= head.top + head.height))) return Math.max(most, head.top + Math.min(head.height * CUT.from, OPTION_LINE));
  return row ? Math.min(most, row.top + row.height * CUT.to) : from(head);
}

/** How much of an option in sight reads as one more: half of a one-line row (34 px, 44 on a phone), as much of a taller one. */
const partSeen = (r: { height: number }) => Math.min(r.height, 44) / 2;
/** Whether a block that ends at `end` shows by itself that more follows the first option: enough of another one is in sight. Pure. */
export const showsMore = (rows: ReadonlyArray<{ top: number; height: number }>, end: number): boolean => rows.length < 2 || end >= rows[1]!.top + partSeen(rows[1]!);
/** How many options stand below `end`, the last px of the block in sight. Pure. */
export const moreBelow = (rows: ReadonlyArray<{ top: number; height: number }>, end: number): number => rows.filter((r) => r.top + partSeen(r) > end).length;

const heightOf = (el: HTMLElement) => el.getBoundingClientRect().height;

/** The least a block of words ever keeps, however low the window: two lines of them, from where they start. The rest is reached by its scroll. */
export function twoLines(w: HTMLElement): number {
  const at = [...w.querySelectorAll<HTMLElement>('.org-thread-desc')].filter((d) => !d.closest(EARLIER)).pop() ?? w, cs = getComputedStyle(at);
  const from = at === w || at.classList.contains('is-whole') ? 0 : at.getBoundingClientRect().top - w.getBoundingClientRect().top + w.scrollTop;
  return Math.ceil(from + 2 * (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 || 20));
}

/** Cuts an options block to `height`, never above the one at `least` (cutAt); where its end says nothing of the next one, the block counts them. */
export function cutOptions(b: HTMLElement, height: number, least: number): void {
  const rows = rowsOf(b), whole = heightOf(b);
  const end = Math.max(cutAt(rows, whole, 0, least), cutAt(rows, whole, height, least));
  b.style.maxHeight = `${end}px`;
  if (showsMore(rows, end)) return;
  // The count takes a strip at the options' side: their words may wrap there, so they are measured again.
  b.dataset.counts = '';
  b.style.maxHeight = `${cutAt(rowsOf(b), b.scrollHeight, end, least)}px`;
}

/** The most of a decision's words kept so that the line under short ones, which opens what it said before, is whole. */
const WORDS_AND_LINE = 90;
/** What shows of the earlier words as he opens them: when they were said, and two lines (px). */
const EARLIER_SEEN = 60;
/** What a decision said before it was put again, opened under its words (org/EarlierVersions.tsx). */
const EARLIER = '.org-thread-versions-words';
/** Whether he opened the earlier words of the decision: they are read in the block of its words, and nothing else of the card changes for them. */
export const readsEarlier = (top: HTMLElement): boolean => !!top.querySelector(`.top-thread-list ${DECISION_WORDS_BLOCK} ${EARLIER}`);

/** The least of a block of words: DECISION_WORDS_MIN, or two lines of its answer where that stands under his question. An earlier version under it is none; `opened`: with the start of that, where he opened it. */
function leastOf(w: HTMLElement, opened = false): number {
  const answer = [...w.querySelectorAll<HTMLElement>('.org-thread-desc')].filter((d) => !d.closest(EARLIER)).pop();
  const line = w.querySelector<HTMLElement>('.org-thread-versions > .org-thread-toggle');
  const lineEnd = line ? Math.ceil(line.getBoundingClientRect().bottom - w.getBoundingClientRect().top + w.scrollTop) : 0;
  if (lineEnd && opened && w.querySelector(EARLIER)) return Math.min(w.scrollHeight, Math.max(DECISION_WORDS_MIN, Math.min(lineEnd, WORDS_AND_LINE) + EARLIER_SEEN));
  if (lineEnd && lineEnd <= WORDS_AND_LINE) return Math.max(DECISION_WORDS_MIN, lineEnd);
  // One he opened is read past his question, wherever he scrolled it: the question over it asks no room of its own (2026-12-28, 1280 x 700:
  // the last level that fits it fell to the card as one scroller, 38 px of the answer in sight for 99).
  if (!answer || answer.classList.contains('is-whole')) return DECISION_WORDS_MIN;
  return Math.max(DECISION_WORDS_MIN, Math.ceil(answer.getBoundingClientRect().top - w.getBoundingClientRect().top + w.scrollTop + 40));
}

/** Whether he opened the card's long answer (Show all, thread-reply-card.tsx) or its long question (org/ThreadAskCard.tsx): it then takes the room before the options do. */
export const readsWhole = (top: HTMLElement): boolean => !!top.querySelector('.top-thread-list .org-thread-desc.is-whole, .thread-ask-card[data-ask-whole]');

/** How tall the card's words stand (0: none drawn), and a cap to keep them so: what comes onto the card then moves nothing under them. */
export const saidHeight = (top: HTMLElement): number => { const [w] = inCard(top, SAID_BLOCK); return w ? heightOf(w) : 0; };
export function keepSaid(top: HTMLElement, height: number): void {
  const [w] = height > 0 ? inCard(top, SAID_BLOCK) : [];
  // Its floor too: the list of a card with no boxes shrinks before anything under it (thread-reply-entries.css).
  if (w) w.style.maxHeight = w.style.minHeight = `${height}px`;
}

/** The card itself: in the least room all of it is one scroller, its field held at the end (top-thread.css data-one). */
const CARD = '.top-thread-list > .org-thread';
/** The least of that scroller: his field, and a line of what it answers. */
const CARD_MIN = 64;
/** What is held at its end, and the least that stays in sight over it: two lines and the card's own padding. */
const HELD_AT_END = '.org-thread-box-choices, .ask-card-answer:not(.org-thread-box-choices), :scope > .org-thread-ask, :scope > .org-thread-follow, :scope > .org-thread-actions, .org-thread-words-left';
const SEEN_AS_ONE = 46;
/** The rows held at the end of the card where it is one scroller. */
const heldRows = (top: HTMLElement): HTMLElement[] => [...(top.querySelector<HTMLElement>(CARD)?.querySelectorAll<HTMLElement>(HELD_AT_END) ?? [])].filter((k) => k.offsetHeight > 0 && getComputedStyle(k).position === 'sticky');
/** How tall his field stood while it was empty. */
const atRest = new WeakMap<HTMLElement, number>();

/** How far the card's rows run past its own inner edge: a card held shorter than its rows draws the last of them over its padding first, which no scroll height says. */
function pastCard(top: HTMLElement): number {
  const card = top.querySelector<HTMLElement>('.top-thread-list > .org-thread');
  if (!card) return 0;
  const cs = getComputedStyle(card);
  let end = -Infinity;
  for (const row of card.children) {
    const r = row.getBoundingClientRect(), of = getComputedStyle(row);
    if (of.display !== 'none' && of.position !== 'absolute' && of.position !== 'fixed') end = Math.max(end, r.bottom + (parseFloat(of.marginBottom) || 0));
  }
  return end + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderBottomWidth) || 0) - card.getBoundingClientRect().bottom;
}

/**
 * The lighter card's rows are drawn whole, past its edge where it is held shorter, so a level has room for it only where they end in it: by the top's own
 * height alone its last row lay over the field of his words under it, and no press reached that one (2027-01-01).
 */
const drawnWhole = (top: HTMLElement): boolean => !!top.querySelector('.top-thread-list > .thread-light');

/** How much more the card needs than `cap`, past what its own flexible blocks already gave (to the fraction of a pixel: the card's height may not drift by one). */
const over = (top: HTMLElement, cap: number) => Math.max(heightOf(top) - cap, top.scrollHeight - top.clientHeight, pastCard(top));

/** The blocks `of` the card as tall as their words again: before a measure. */
function takeBack(top: HTMLElement, of: string): void {
  const card = top.querySelector<HTMLElement>(CARD);
  if (card) card.style.maxHeight = '';
  for (const b of top.querySelectorAll<HTMLElement>(`.top-thread-list :is(${of})`)) b.style.maxHeight = '';
}

/** A block of words while the card asks nothing, and the frame around the question once it does: one element all along. */
const WORDS_OR_FRAME = '.top-thread-list :is(.org-thread-boxes-ground, .ask-card-detail)';
/**
 * Before a fit, a frame that was a block of words has none of the height those words were held to (keepSaid, giveWay): nothing takes it
 * back from there, since it is no block of words any more. Left on, a few lines of room were all a question had at every level,
 * and the card came down to one scroller with half the window free.
 */
export function freeFrames(top: HTMLElement): void {
  for (const f of top.querySelectorAll<HTMLElement>(WORDS_OR_FRAME)) if (!f.matches(SAID_BLOCK)) f.style.maxHeight = f.style.minHeight = '';
}

/**
 * The card is one scroller in `cap`: its question and its words whole in it, his field and the first option (the others scroll under it,
 * counted) held at its end (top-thread.css data-one). Answers whether two lines stay in sight over them; past `cap`, up to `most`, it takes just what those need.
 */
function scrollAsOne(top: HTMLElement, cap: number, most = cap): boolean {
  for (const b of inCard(top, OPTIONS_BLOCK)) { const [first] = rowsOf(b); if (first) cutOptions(b, first.top + Math.min(first.height, 2 * OPTION_LINE), 0); }
  // As tall as it is empty, whatever he types in it: it scrolls, and what stands over it never moves by a pixel.
  for (const f of fieldOf(top)) {
    if (!(f as HTMLTextAreaElement).value) atRest.set(f, heightOf(f));
    f.style.maxHeight = `${atRest.get(f) ?? lineOfField(f)}px`;
  }
  const card = top.querySelector<HTMLElement>(CARD), past = heightOf(top) - cap;
  if (!card) return heightOf(top) <= cap + 0.5;
  if (past > 0) card.style.maxHeight = `${Math.max(CARD_MIN, heightOf(card) - past)}px`;
  const rows = heldRows(top);
  // What of the card is under them at its end: they are held that far up at every scroll.
  for (const k of rows) k.style.position = 'static';
  const start = card.getBoundingClientRect().top + card.clientTop - card.scrollTop, pad = parseFloat(getComputedStyle(card).paddingBottom) || 0;
  const under = rows.length ? card.scrollHeight - Math.max(...rows.map((k) => k.getBoundingClientRect().bottom - start)) : 0;
  for (const k of rows) k.style.position = '';
  card.style.setProperty('--one-end', `${under - pad}px`);
  const held = rows.reduce((h, k) => h + heightOf(k), under);
  const lacks = SEEN_AS_ONE - (card.clientHeight - held);
  if (lacks > 0 && past > 0) card.style.maxHeight = `${heightOf(card) + Math.min(lacks, Math.max(0, most - heightOf(top)))}px`;
  return heightOf(top) <= most + 0.5 && card.clientHeight - held >= SEEN_AS_ONE;
}

/**
 * Fits the card into `cap`: its words first where the level scrolls them (`words`), then its options,
 * at least `options` of them whole (none given: the options stand whole). `exact`: to the pixel, the
 * end of the options wherever it falls (he is typing: the card may not change its height), its words as tall as they
 * stand (or the options under them would move). His lines come out of the options down to the first one and the start of the next, then
 * the field scrolls, FIELD_LINES of it in sight; what is still missing the options give, and at last the field. `framed`: the card's own padding counts too.
 * `low`: the words down to two lines (twoLines), never less. `one`: nothing in the card gives way any more, the card itself scrolls. Answers whether it fits.
 */
export function giveWay(top: HTMLElement, cap: number, { words, options, exact = false, framed = exact, low = false, one = false, most = cap }: { words: boolean; options?: number; exact?: boolean; framed?: boolean; low?: boolean; one?: boolean; most?: number }): boolean {
  takeBack(top, exact ? `${OPTIONS_BLOCK}, textarea` : `${SAID_BLOCK}, ${OPTIONS_BLOCK}, textarea`);
  // The count's room at the options' side is part of the level: it never goes while he types, and comes only with his caret elsewhere.
  if (!exact) for (const b of top.querySelectorAll<HTMLElement>(`.top-thread-list ${OPTIONS_BLOCK}`)) delete b.dataset.counts;
  if (one) return scrollAsOne(top, cap, most);
  const said = words ? inCard(top, SAID_BLOCK) : [];
  const take = (b: HTMLElement, least: number) => {
    const o = over(top, cap);
    if (o > 0 && heightOf(b) > least) b.style.maxHeight = `${Math.max(least, heightOf(b) - o)}px`;
  };
  // He reads the long answer: the options are down to their least before its words give a line.
  if (said.length && options !== undefined && readsWhole(top)) for (const b of inCard(top, OPTIONS_BLOCK)) {
    const o = over(top, cap);
    if (o > 0) cutOptions(b, heightOf(b) - o, options);
  }
  for (const w of said) {
    const least = low ? twoLines(w) : leastOf(w, true);
    // Never under it by the card's own flex either: a list squeezed to its label read as an empty line (1568 x 900).
    w.style.minHeight = `${Math.min(least, w.scrollHeight > w.clientHeight + 1 ? w.scrollHeight : heightOf(w))}px`;
    take(w, least);
  }
  if (options !== undefined) {
    const rest = exact ? inCard(top, OPTIONS_BLOCK).map((b) => ({ b, rows: rowsOf(b), whole: heightOf(b) })) : [];
    if (exact) for (const least of [1, 0]) {
      for (const { b, rows, whole } of rest) {
        const o = over(top, cap);
        if (o > 0) b.style.maxHeight = `${Math.max(cutAt(rows, whole, 0, least), heightOf(b) - o)}px`;
      }
      for (const f of fieldOf(top)) take(f, lineOfField(f, least ? FIELD_LINES : 1));
    }
    // What comes over a card he has touched (a letter) can take the next option out of sight: then the block counts the rest.
    for (const { b, rows } of rest) if (b.style.maxHeight && !showsMore(rows, heightOf(b)) && !top.contains(document.activeElement)) b.dataset.counts = '';
    if (!exact) for (const b of inCard(top, OPTIONS_BLOCK)) {
      const o = over(top, cap);
      if (o <= 0) break;
      cutOptions(b, heightOf(b) - o, options);
    }
    // The start of the earlier words he opened, as far as the options could make room for it.
    for (const w of said) if (over(top, cap) > 0 && w.querySelector(EARLIER)) { const least = leastOf(w); w.style.minHeight = `${least}px`; take(w, least); }
    // Still past the lighter card: the options go on down to the first one alone, counted, or its frame ran over the card's own (2027-01-01, 1280 x 700).
    if (!exact && drawnWhole(top) && said.some((w) => w.querySelector(EARLIER))) for (const b of inCard(top, OPTIONS_BLOCK)) { const o = over(top, cap); if (o > 0) cutOptions(b, heightOf(b) - o, 0); }
    // What the options' end in the middle of one left over goes back to the words.
    const left = cap - heightOf(top);
    for (const w of said) if (left > 0 && w.style.maxHeight) { w.style.maxHeight = `${heightOf(w) + left}px`; break; }
  }
  // The words at their least, the first option still stands whole (one of several lines: two of them), or the card scrolls as one instead.
  // On the lighter card one of a single line does at every level: a tighter one, whose rows are lower, shows it whole.
  const whole = (r: { height: number }) => low || (options !== undefined && r.height <= ONE_ROW && drawnWhole(top));
  const short = inCard(top, OPTIONS_BLOCK).some((b) => { const [first] = rowsOf(b); return !!first && whole(first) && heightOf(b) < first.top + Math.min(first.height, 2 * OPTION_LINE) - 0.5; });
  return !short && heightOf(top) <= cap + 0.5 && top.scrollHeight - top.clientHeight <= 1 && (!(framed || drawnWhole(top)) || pastCard(top) <= 1);
}

/** The last block of words in `card` whose lines `y` runs through, never one of the rows held at its end. */
function blockAt(card: HTMLElement, held: readonly HTMLElement[], y: number): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (let at: HTMLElement | null = card; at;) {
    const next: HTMLElement | undefined = [...at.children].find((c): c is HTMLElement => {
      if (!(c instanceof HTMLElement) || held.includes(c)) return false;
      const r = c.getBoundingClientRect(), cs = getComputedStyle(c);
      return r.top < y && r.bottom > y && cs.display !== 'inline' && cs.position !== 'absolute' && cs.position !== 'sticky';
    });
    if (next) found = next;
    at = next ?? null;
  }
  return found;
}

/**
 * The card that is one scroller, once it is fitted: his choices stand whole in it with no scroll of his, whatever the length of what is
 * over them. They can stand no higher than the frame they are in, so a long title over that frame gives its lines first (800 letters of it filled the card,
 * three lines pushed the field off the line of its key: 2026-12-31, 800 x 600), then the question in it: whole lines, the rest a scroll away under
 * its ellipsis (markAsked). `--one-lead`: how far the ground of the first held row reaches up, over the part of a line it would cut.
 */
export function holdOne(top: HTMLElement): void {
  const card = top.querySelector<HTMLElement>(CARD);
  if (!card) return;
  for (const v of ['--one-title', '--one-ask']) card.style.removeProperty(v);
  for (const k of card.querySelectorAll<HTMLElement>(HELD_AT_END)) k.style.removeProperty('--one-lead');
  const rows = top.hasAttribute('data-one') ? heldRows(top) : [];
  if (!rows.length) return;
  const y0 = card.scrollTop, inner = () => card.getBoundingClientRect().top + card.clientTop;
  card.scrollTop = 0;
  const linesOf = (el: HTMLElement) => { const cs = getComputedStyle(el); return parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 || 20; };
  const hold = (el: HTMLElement | undefined, name: string, room: number) => {
    if (!el || heightOf(el) <= room + 0.5) return;
    const line = linesOf(el);
    card.style.setProperty(name, `${Math.max(1, Math.floor((room + 0.5) / line)) * line}px`);
  };
  const shown = (of: string) => [...card.querySelectorAll<HTMLElement>(of)].find((el) => el.offsetHeight > 0);
  // He opened the question whole: all of it is what he reads, the choices a scroll away.
  if (!readsWhole(top)) {
    const end = inner() + card.clientHeight - (parseFloat(getComputedStyle(card).getPropertyValue('--one-end')) || 0) - (parseFloat(getComputedStyle(card).paddingBottom) || 0);
    const title = shown('.org-thread-title'), low = Math.max(...rows.map((k) => k.getBoundingClientRect().bottom)) - end;
    if (title && low > 0.5) hold(title, '--one-title', heightOf(title) - low);
    const ask = shown('.org-thread-decision-question, .ask-card-question');
    if (ask) hold(ask, '--one-ask', Math.min(...rows.map((k) => k.getBoundingClientRect().top)) - ask.getBoundingClientRect().top);
  }
  const topOf = (k: HTMLElement) => k.getBoundingClientRect().top, first = rows.reduce((a, k) => (topOf(k) < topOf(a) ? k : a)), from = topOf(first), cut = blockAt(card, rows, from);
  if (cut) {
    const line = linesOf(cut), into = (from - cut.getBoundingClientRect().top - (parseFloat(getComputedStyle(cut).paddingTop) || 0)) % line;
    // Within the line's own leading nothing of its letters is cut.
    if (into > 0.5 && line - into > 2) first.style.setProperty('--one-lead', `${into}px`);
  }
  card.scrollTop = y0;
}

/**
 * Where the room folds a decision's last row, its Acknowledge stands in the line of his field (thread-card-boxes.css data-ack-key):
 * told how tall that field stands and how far its foot is from the box's and from its own row's, so the key is on its middle
 * whatever the padding of the room and the margins under the field, and where the card is one scroller at every scroll.
 */
export function seatAck(top: HTMLElement): void {
  for (const box of top.querySelectorAll<HTMLElement>('.top-thread-list .org-thread-box.is-decision[data-ack-key]')) {
    const row = box.querySelector<HTMLElement>(':scope > .org-thread-box-choices');
    const field = [...(row?.querySelectorAll<HTMLElement>('.wn-input') ?? [])].find((f) => f.offsetHeight > 0);
    if (!row || !field) { for (const v of ['--ack-line', '--ack-end', '--ack-row-end']) box.style.removeProperty(v); continue; }
    const f = field.getBoundingClientRect(), b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
    // An absolute key is placed from the box's padding edge, inside its border.
    const inner = b.bottom - (parseFloat(getComputedStyle(box).borderBottomWidth) || 0);
    box.style.setProperty('--ack-line', `${f.height}px`);
    box.style.setProperty('--ack-end', `${inner - f.bottom}px`);
    box.style.setProperty('--ack-row-end', `${r.bottom - f.bottom}px`);
  }
}

/** The row of what he wrote for a question another one took the place of and did not send (org/thread-box-reply.tsx WordsAtEnd). */
const UNSENT = '.top-thread-list .org-thread-words-left';
/** A room where the card is more than its question, its options and its field: past it, that row has none (top-thread.css data-words-out). */
export const holdsUnsent = (level: { room: string; one?: true }): boolean => !level.one && level.room !== 'min' && level.room !== 'box';

/**
 * Fits the card with that row in it; where `fit` says it has no room, once more without it: the new question keeps its own, and the bar
 * has a key to those words (TopThread.tsx). While he writes in it (the caret goes with his words) it stays, held at the card's end in
 * the place of the question's own field (top-thread.css data-words-held).
 */
export function withUnsent<T>(top: HTMLElement, fit: () => T, holds: (at: T) => boolean): T {
  top.removeAttribute('data-words-out');
  top.removeAttribute('data-words-held');
  const at = fit(), row = top.querySelector(UNSENT);
  if (!row || holds(at)) return at;
  top.setAttribute(row.contains(document.activeElement) ? 'data-words-held' : 'data-words-out', '');
  return fit();
}

/** The words he was writing went into that row while it was out, where no box takes a caret: it is drawn again with his caret in it, before the fit reads who writes. */
export function caretIntoUnsent(top: HTMLElement): void {
  const row = top.hasAttribute('data-words-out') && top.querySelector(UNSENT);
  if (!row) return;
  top.removeAttribute('data-words-out');
  caretBackIn(row);
}

/** What the card's scrolling blocks still hold out of sight (px): how much taller it would stand whole. */
export const lacksOf = (top: HTMLElement): number => [...top.querySelectorAll<HTMLElement>(`.top-thread-list :is(${TOP_WORD_BLOCKS_SELECTOR}, ${OPTIONS_BLOCK}, .org-thread-boxes-ground)`)]
  .reduce((px, b) => px + (/auto|scroll/.test(getComputedStyle(b).overflowY) ? Math.max(0, b.scrollHeight - b.clientHeight) : 0), 0);

/** Gives what is left up to `height` to the options that scroll, else to its words: new words on a card he is reading leave it as tall as it was. */
export function fillTo(top: HTMLElement, height: number): void {
  const left = height - heightOf(top);
  const cut = left > 0 ? [...inCard(top, OPTIONS_BLOCK), ...inCard(top, SAID_BLOCK)].find((b) => b.scrollHeight > b.clientHeight + 1) : undefined;
  if (cut) cut.style.maxHeight = `${heightOf(cut) + left}px`;
}

/** Marks an options block with more below its end (it fades there, and counts them where it must), and unmarks it at its last option. */
export function markOptions(b: HTMLElement): void {
  if (b.scrollTop + b.clientHeight < b.scrollHeight - 1) b.dataset.clipped = 'true';
  else delete b.dataset.clipped;
  const more = b.dataset.counts === undefined ? 0 : moreBelow(rowsOf(b), b.scrollTop + b.clientHeight);
  if (more) b.dataset.below = `${more} more`; else delete b.dataset.below;
}
export function markMore(top: HTMLElement): void {
  for (const b of top.querySelectorAll<HTMLElement>(`.top-thread-list ${OPTIONS_BLOCK}`)) markOptions(b);
  markAsked(top);
}
/**
 * A line of the words of `q`, scrolled to `at`, is under what shows. By its words alone, half a line at least: the eye of a watched thread stands in a
 * title too, taller than the line, or on one of its own where the words fill theirs, and a title whole in sight said there was more.
 */
function lineUnder(q: HTMLElement, at: number): boolean {
  const cs = getComputedStyle(q), words = q.querySelector('.org-thread-title-words'), end = q.clientHeight + at;
  const under = (words ? words.getBoundingClientRect().bottom - q.getBoundingClientRect().top - q.clientTop + q.scrollTop : q.scrollHeight) - end;
  return under > (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 || 20) / 2;
}
/** Marks a question held to a few lines with more of it below, and unmarks it at its end. Answers whether any is held so. */
export function markAsked(root: HTMLElement): boolean {
  let cut = false;
  for (const q of root.querySelectorAll<HTMLElement>(ASKED_BLOCK)) {
    const more = q.scrollHeight > q.clientHeight + 1;
    cut ||= more && lineUnder(q, 0);
    q.toggleAttribute('data-asked-more', more && lineUnder(q, q.scrollTop));
  }
  return cut;
}

/**
 * Where he scrolled each block that a measure draws whole, which starts it again at its top; answers how to put them back.
 * A boxed card's stack goes by where its newest answer stands: a row above it that a level hides or shows moves the
 * same scroll to other words (2026-12-28, 800 x 600: the answer stood 32 px low, one line and a half of it in sight).
 * `opened`: he opened what the decision said before, just now: its start comes into sight (earlierInSight). `other`: the card asks another
 * question now, read from its start: where he had scrolled the card, its words or its options for the one before says nothing of it.
 */
export function keepScrolls(top: HTMLElement): (opened?: boolean, other?: boolean) => void {
  const at = [...top.querySelectorAll<HTMLElement>(`.top-thread-list :is(${SAID_BLOCK}, ${OPTIONS_BLOCK}, ${ASKED_BLOCK}, textarea), ${CARD}`)].map((b) => [b, b.scrollTop] as const).filter(([, y]) => y > 0);
  const ground = top.querySelector<HTMLElement>('.top-thread-list .org-thread-boxes-ground'), card = top.querySelector<HTMLElement>(CARD);
  // What he reads the answer in: the stack, or the card where that is one scroller. The level may change which, and his place goes with him
  // (2026-12-28, 800 x 600: an answer opened there was out of sight, his question in the window).
  const reader = () => (ground && !ground.classList.contains('has-decision') && card ? (top.hasAttribute('data-one') ? card : ground) : ground);
  const was = reader();
  const answer = ground && was && was.scrollTop > 0 ? newestAnswer(ground)?.el : undefined;
  const place = (box: HTMLElement) => answer!.getBoundingClientRect().top - box.getBoundingClientRect().top;
  const stood = answer ? place(was!) : 0;
  return (opened = false, other = false) => {
    for (const [b, y] of at) { const to = other && b.tagName !== 'TEXTAREA' ? 0 : y; if (b.scrollTop !== to) b.scrollTop = to; }
    const now = answer ? reader() : null;
    if (now && now.clientHeight > 0 && Math.abs(place(now) - stood) >= 1) now.scrollTop += place(now) - stood;
    if (opened) earlierInSight(top, () => Math.min(...heldRows(top).map((k) => k.getBoundingClientRect().top)));
    if (drawnWhole(top)) fieldInSight(top);
  };
}

/**
 * The field his caret is in stands whole in sight on the lighter card, whose field is the last row of what scrolls: an answer that came over it in a low
 * window left its lower half under the card's end (2027-01-01, 1280 x 700). By the least scroll; to the end where that is near, for the fade says more is under it.
 */
function fieldInSight(top: HTMLElement): void {
  const at = document.activeElement, field = at instanceof HTMLTextAreaElement && top.contains(at) ? at.closest<HTMLElement>('.org-request-foot.is-own') : null, box = field?.closest<HTMLElement>('.org-thread-boxes-ground');
  if (!field || !box) return;
  const past = field.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom, left = box.scrollHeight - box.clientHeight - box.scrollTop;
  // A pixel or two, of the row's edge or of what is left to scroll, shows him nothing more of the field: nothing moves for it as he types.
  if (past > 2 && left > 2) box.scrollTop += left - past < 24 ? left : past;
}

/**
 * What a decision said before, opened under its line, starts in sight. With a line of it there already nothing moves; else
 * two lines come up by the least scroll of their box, the line he pressed still in it where both have room (2026-12-29,
 * 1280 x 700 and 390 px wide: the earlier words were all below the end of the box, and the press seemed to do nothing).
 * `foot`: where what stays pinned at that box's end starts.
 */
export function earlierInSight(root: HTMLElement, foot: () => number): void {
  const said = root.querySelector<HTMLElement>(EARLIER), text = said?.querySelector<HTMLElement>('p, li') ?? said;
  if (!text) return;
  let box = text.parentElement;
  while (box && box !== root && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1)) box = box.parentElement;
  if (!box) return;
  const cs = getComputedStyle(text), line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 || 20;
  const at = text.getBoundingClientRect(), view = box.getBoundingClientRect();
  const past = (lines: number) => at.top + Math.min(at.height, lines * line) - Math.min(view.bottom, foot());
  if (past(1) > 0.5) box.scrollTop += Math.ceil(Math.min(past(2), at.top - view.top));
}
