/**
 * The decision that waits on this card: the one answer to "what does this card ask him", for every place that says it (his Needs
 * you and its counts, a task that waits on the same decision, a push, the lists agents read, the reflection).
 *
 * 2026-12-27: an agent put a decision on a card, then answered another request there. The decision stayed his (undecided.ts), but
 * stored the card says that later answer (`reply`), and each reader of the stored card took it for the question: "Waiting on: the
 * same decision in ...: <the later answer>". So no reader takes the question off a card's `ask`, `reply`, `options` or `needsAt`
 * itself (tests/core/org/waiting-decision-readers-guard.test.ts).
 *
 * The card's own question while it waits (needs), else the question it keeps, the newest of several: the one the card draws first
 * (kept-served.ts keptAsked, which serves him the card). Undefined: nothing waits on it. Pure, browser-safe.
 */
import { shownAskId, withAskId } from './ask-id-words.js';
import { choicesAsked, keptAsked } from './kept-served.js';
import type { ThreadReply } from './thread-requests.js';
import { threadAskText } from './thread-view.js';
import type { OrgThread } from './threads-model.js';

/** `t` as the card that asks the question `r` it keeps, in the shape of a card in needs: that one's words, choices, time and id, an id given by likeness of words marked as the card marks its own. Never stored. Pure. */
export function asQuestion(t: OrgThread, r: ThreadReply, choices = choicesAsked(t, { r })): OrgThread {
  const { askId: own, askIdByWords: mark, ...card } = t;
  const as: OrgThread = {
    ...card, state: 'needs', ask: r.ask?.trim() || undefined, reply: r.text.trim() || undefined, replyAt: r.at, needsAt: r.at,
    options: choices.map((c, i) => ({ ...c, id: c.id ?? String(i + 1) })),
  };
  if (!r.askId) return as;
  return r.askIdAlike ? withAskId(as, r.askId, 'words') : { ...as, askId: r.askId, ...(mark && r.askId === own ? { askIdByWords: mark } : {}) };
}

/** `t` as it asks him the decision that waits on it: itself in needs, else as the question it keeps. Undefined: it asks nothing. Pure. */
export function askingCard(t: OrgThread): OrgThread | undefined {
  if (t.closed) return undefined;
  if (t.state === 'needs') return t;
  const kept = keptAsked(t);
  return kept && asQuestion(t, kept.r, choicesAsked(t, kept));
}

export interface WaitingDecision {
  /** The question in one line: its own line, else its words' first sentence. Null: it was put with neither (its title names it). */
  ask: string | null;
  /** The words it was put with. */
  words?: string;
  options: NonNullable<OrgThread['options']>;
  /** Its decision id; none when likeness of words gave it (ask-id-words.ts shownAskId). */
  id?: string;
  /** When it was put before him. */
  at?: string;
  /** The card's own `reply` says something newer than this question. */
  kept: boolean;
}

/** The decision that waits on him on `t`. Pure. */
export function waitingDecision(t: object): WaitingDecision | undefined {
  const as = askingCard(t as OrgThread), id = as && shownAskId(as);
  return as && {
    ask: threadAskText(as), ...(as.reply ? { words: as.reply } : {}), options: as.options ?? [], ...(id ? { id } : {}), ...(as.needsAt ? { at: as.needsAt } : {}), kept: as !== t,
  };
}

/** The question that waits on `t`, for a text that also gives the card's stored `reply`: of one it keeps, its words, which that reply does not say; else the line the card holds, if any. Undefined: none waits, or the reply is the question. Pure. */
export function askBesideReply(t: Pick<OrgThread, 'state' | 'ask'>): string | undefined {
  const d = waitingDecision(t);
  return (d?.kept ? d.ask : d && t.ask) || undefined;
}
