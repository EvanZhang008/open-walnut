/**
 * The one line under a card's title that says what the thread is about (experiment
 * threads_conversation_status, amendment 1 of 2026-12-15; the user: "I don't even know what thread
 * this belongs to ... the thread name needs to be carefully maintained, also the description or
 * TLDR"). Its thread's `ask` one-liner while the thread waits on him (state needs; an answered
 * decision leaves its `ask` behind, a stale question), or the held ask the card passes; else the first
 * sentence of its summary (`reply`); none when the thread has neither. The card cuts it to one line with an ellipsis, the whole on hover. Who keeps
 * the title and this line current is the server's (a later slice). Pure.
 *
 * It never says again what its card already draws (2026-12-17: a Board choice's card read its question
 * twice, its title and a TLDR that was its ask, which is also its title): `headTldrOf` reads it against
 * the title, always, and against the words each card kind draws whole, which each kind lists with its
 * own helper below (tests/web/card-head-tldr-repeat.test.ts runs every kind).
 */
import { nothingLeft, withoutCredentials } from '../../../../src/core/credential-text';
import { firstSentence } from '../../../../src/core/org/ask-card-context';
import { descriptionOf, type Described } from '../../../../src/core/org/thread-reply-view';
import { questionSaidByTitle } from './thread-decision-words';

/** The words of the line: one line, Markdown's leading marks off, its emphasis marks off. */
const plain = (s: string): string => firstSentence(s).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

/** An ask's line: its first line, Markdown's leading marks and emphasis marks off. */
const askLine = (s: string): string => (s.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*\-\s]+/, '').replace(/\*\*|__|`/g, '').trim();

/** Words with letters or digits once a code or a password is out of them (src/core/credential-text.ts), else null. */
const said = (s: string): string | null => (s && !nothingLeft(s) ? s : null);

/**
 * A thread's TLDR: its open ask (its first line), else its summary's first sentence; null with neither.
 * A code or a password never reaches the line (the credential rule, before the cut): an ask that held
 * nothing else gives way to the summary.
 */
export function tldrOf(t: Described & { ask?: string; state?: string }, ask?: string): string | null {
  const own = withoutCredentials((ask ?? (t.state === 'needs' ? t.ask : undefined)) ?? '').trim();
  const words = own ? said(askLine(own)) : null;
  if (words) return words;
  const summary = withoutCredentials(descriptionOf(t) ?? '').trim();
  return summary ? said(plain(summary)) : null;
}

/** Words a card draws whole (none: it draws nothing there). */
export type Drawn = string | null | undefined;

/**
 * The list a card kind's own helper made (drawnOnNodeCard, drawnOnPoppedCard, drawnOnChatCard): a
 * card head takes only this, so a card never hands it a list of its own making (`[]` says it draws
 * nothing, which a card with words never does).
 */
export type CardDrawn = readonly Drawn[] & { readonly __cardDrawn: true };
const cardDrawn = (x: Drawn[]): CardDrawn => x as Drawn[] & { readonly __cardDrawn: true };

/**
 * Words as a repeat is read: a credential masked as on the TLDR, a link's target, Markdown's leading
 * and emphasis marks off, case aside; newlines kept (a line ends a sentence).
 */
const cleaned = (s: string): string => withoutCredentials(s).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[ \t]*[#>*-]+[ \t]*/gm, '').replace(/\*\*|__|`/g, '').toLowerCase();

/** Han, kana: a script written without spaces, where each character is read as a word of its own. */
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
/** One word: a CJK character, or a run of letters and digits (an apostrophe inside it kept: "don't"). */
const WORD = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}])+(?:['\u2019](?:(?![${CJK}])[\\p{L}\\p{N}])+)*`, 'gu');
const CJK_CHAR = new RegExp(`^[${CJK}]$`, 'u');

/** A text's words, in order, punctuation and spaces aside. */
const wordsIn = (s: string): string[] => cleaned(s).match(WORD) ?? [];

/** How many words they count for: a CJK character half of one (about two make a word). */
const weight = (w: readonly string[]): number => w.reduce((n, x) => n + (CJK_CHAR.test(x) ? 0.5 : 1), 0);

/** A text's sentences, each as its words: a sentence ends at an end mark before a space or the end, a CJK end mark, or a line end. */
const sentencesIn = (s: string): string[][] => cleaned(s).split(/[.!?;:]+(?=\s|$)|[\u3002\uff01\uff1f\uff1b\uff1a]+|\n+/u).map((x) => x.match(WORD) ?? []).filter((w) => w.length > 0);

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Where `part` stands as a run of whole words inside `whole`, or -1. */
function runAt(whole: readonly string[], part: readonly string[]): number {
  if (!part.length) return -1;
  for (let i = 0; i + part.length <= whole.length; i++) if (part.every((x, j) => whole[i + j] === x)) return i;
  return -1;
}

/** A TLDR found inside a longer text repeats it from this many words on (shorter, it is a word the text happens to use, not its sentence). */
const HELD_WORDS = 3;

/**
 * The text says the TLDR's words: the same sentence (one of its sentences, or the whole of it), or, a
 * TLDR of HELD_WORDS words or more, the same words in a row inside it. A short TLDR ("No.", "Done.")
 * is never said by a longer sentence that only uses its word ("Cover the beds now", "Two rows are done").
 */
function says(text: string, tldr: readonly string[]): boolean {
  const all = wordsIn(text);
  if (same(all, tldr) || sentencesIn(text).some((s) => same(s, tldr))) return true;
  return weight(tldr) >= HELD_WORDS && runAt(all, tldr) >= 0;
}

/**
 * Words that turn a title into a question or a request and say nothing of their own ("Should we order
 * compost for the bed?" under "Order compost for the bed"). A CJK TLDR around its title keeps its words.
 */
const FILLER = new Set(['should', 'shall', 'we', 'i', 'you', 'do', 'does', 'can', 'could', 'will', 'would', 'is', 'are', 'it', 'please', 'the', 'a', 'an', 'so', 'ok', 'okay', 'then', 'just']);
/** At most this many filler words around a title held inside the TLDR. */
const FILLER_AROUND = 2;

/**
 * The title held inside the TLDR says it only when the TLDR adds nothing: a few filler words around it
 * at most. "Order compost for the bed before Friday?" keeps "before Friday" under "Order compost for
 * the bed". A title cut short (an ellipsis) says the words the TLDR starts with up to its cut.
 */
function titleHeld(tldr: readonly string[], named: readonly string[], cut: boolean): boolean {
  if (weight(named) < HELD_WORDS) return false;
  if (cut && runAt(tldr, named) === 0) return true;
  const at = runAt(tldr, named);
  if (at < 0) return false;
  const around = [...tldr.slice(0, at), ...tldr.slice(at + named.length)];
  return around.length <= FILLER_AROUND && around.every((w) => FILLER.has(w));
}

/** A title cut short ends in an ellipsis: it says the words before it. */
const ELLIPSIS = /(\u2026|\.\.\.)\s*$/u;

/**
 * The TLDR says what the card already draws, read by whole words (says): its title (the same words,
 * the TLDR inside the title, the title inside the TLDR with only filler around it, or the same question
 * reworded: questionSaidByTitle), or a whole text it draws holds it (its summary, its question row, a
 * box's words). Pure.
 */
export function tldrSaid(tldr: string, title: string, drawn: readonly Drawn[] = []): boolean {
  const x = wordsIn(tldr);
  if (!x.length) return false;
  const cut = ELLIPSIS.test(title);
  const bare = title.replace(ELLIPSIS, '');
  const named = wordsIn(bare);
  if (named.length && (says(bare, x) || titleHeld(x, named, cut) || questionSaidByTitle(title, tldr))) return true;
  return drawn.some((d) => !!d && says(d, x));
}

/** The TLDR a card head draws: its thread's (tldrOf), unless it says what the card already draws (tldrSaid). Pure. */
export function headTldrOf(t: Described & { title: string; ask?: string; state?: string }, { ask, drawn = [] }: { ask?: string; drawn?: readonly Drawn[] } = {}): string | null {
  const x = tldrOf(t, ask);
  return x && !tldrSaid(x, t.title, drawn) ? x : null;
}

/** A card's boxes as drawn open: each box's own words and the decision box's (behind Earlier: not drawn until he opens it). */
interface OpenBoxes { decision?: { text?: string } | null; open: readonly { text?: string }[] }
const openBoxTexts = (b: OpenBoxes | null | undefined): Drawn[] => (b ? [b.decision?.text, ...b.open.map((x) => x.text)] : []);

/**
 * What the node's own card draws whole besides its title (OrgThreads.tsx ThreadCard): its body's
 * summary, its head's latest line, its open boxes, its decision's question, background and summary
 * (thread-card-decision.tsx: the question unless the title says it, the held decision's detail, the
 * summary a box with no words takes), and a held ask drawn without boxes (its question and detail).
 * Folded (its copy in Watching, one line until he opens it) it draws its head alone: its latest line,
 * nothing of its decision, body or held ask, so its TLDR is read against that line only.
 */
export function drawnOnNodeCard(x: {
  folded?: boolean; body?: Drawn; latest?: Drawn; boxes?: OpenBoxes | null;
  decision?: { questions: readonly Drawn[]; detail?: Drawn; summary?: Drawn } | null;
  held?: Drawn;
}): CardDrawn {
  if (x.folded) return cardDrawn([x.latest]);
  return cardDrawn([x.body, x.latest, ...openBoxTexts(x.boxes), ...(x.decision ? [...x.decision.questions, x.decision.detail, x.decision.summary] : []), x.held]);
}

/**
 * What a thread of a task below draws whole besides its title (PoppedThreadCard.tsx): its question
 * row, which is its decision box's question when it decides; its detail (the held decision's, else the
 * summary); its reply body's summary; its open boxes.
 */
export function drawnOnPoppedCard(x: { ask?: Drawn; detail?: Drawn; summary?: Drawn; boxes?: OpenBoxes | null }): CardDrawn {
  return cardDrawn([x.ask, x.detail, x.summary, ...openBoxTexts(x.boxes)]);
}

/** What the chat card draws whole besides its title (sessions/chat-thread-card.tsx): its words, full or light. */
export function drawnOnChatCard(x: { words?: Drawn }): CardDrawn {
  return cardDrawn([x.words]);
}
