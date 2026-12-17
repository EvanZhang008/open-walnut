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
import { sameWords } from '../../../../src/core/org/thread-card-boxes';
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
 * Words as a repeat is read: a credential masked as on the TLDR, a link's target, Markdown's leading
 * and emphasis marks off, then case, spaces and end punctuation aside (thread-card-boxes.ts sameWords).
 */
const readWords = (s: string): string => sameWords(withoutCredentials(s).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[ \t]*[#>*-]+[ \t]*/gm, '').replace(/\*\*|__|`/g, ''));

/** A title cut short ends in an ellipsis: it says the words before it. */
const titleWords = (title: string): string => readWords(title.replace(/(\u2026|\.\.\.)\s*$/u, ''));

/** A title held inside a TLDR repeats it from this many words on (shorter, it is a subject's name, not its sentence). */
const TITLE_HELD_WORDS = 3;

/**
 * The TLDR says what the card already draws: its title (the same words, the TLDR inside the title, the
 * title's words inside the TLDR, or the same question reworded: questionSaidByTitle), or a whole text it
 * draws holds it (its summary, its question row, a box's words). Pure.
 */
export function tldrSaid(tldr: string, title: string, drawn: readonly Drawn[] = []): boolean {
  const x = readWords(tldr);
  if (!x) return false;
  const named = titleWords(title);
  if (named && (named.includes(x) || (named.split(' ').length >= TITLE_HELD_WORDS && x.includes(named)) || questionSaidByTitle(title, tldr))) return true;
  return drawn.some((d) => !!d && readWords(d).includes(x));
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
 */
export function drawnOnNodeCard(x: {
  body?: Drawn; latest?: Drawn; boxes?: OpenBoxes | null;
  decision?: { questions: readonly Drawn[]; detail?: Drawn; summary?: Drawn } | null;
  held?: Drawn;
}): Drawn[] {
  return [x.body, x.latest, ...openBoxTexts(x.boxes), ...(x.decision ? [...x.decision.questions, x.decision.detail, x.decision.summary] : []), x.held];
}

/**
 * What a thread of a task below draws whole besides its title (PoppedThreadCard.tsx): its question
 * row, which is its decision box's question when it decides; its detail (the held decision's, else the
 * summary); its reply body's summary; its open boxes.
 */
export function drawnOnPoppedCard(x: { ask?: Drawn; detail?: Drawn; summary?: Drawn; boxes?: OpenBoxes | null }): Drawn[] {
  return [x.ask, x.detail, x.summary, ...openBoxTexts(x.boxes)];
}

/** What the chat card draws whole besides its title (sessions/chat-thread-card.tsx): its words, full or light. */
export function drawnOnChatCard(x: { words?: Drawn }): Drawn[] {
  return [x.words];
}
