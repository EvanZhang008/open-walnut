/**
 * A card's decision id that rests on likeness of words (2026-12-15). With threads_reply_tag on, a
 * card line asking a decision can be given the decision id of the question its task asks when their
 * words look alike (thread-report-ask.ts cardDecision, and askNowOnThread through needsThreadOf):
 * "Which day should the hedge be trimmed?" got the id of "Which day should the apple trees be
 * pruned?" (both Monday or Tuesday). A merge then read the shared id as certain and one of the two
 * decisions was gone. The rule of the merge (thread-merge-way.ts): two cards are one decision only by
 * a shared id or the caller's word, never by likeness; so an id given by likeness is no shared id.
 *
 * The mark: `OrgThread.askIdByWords` holds the id it marks, the value `askId` had when Walnut gave it
 * by words. It applies only while it equals `askId`, so every write that gives the card another id
 * (a mint, a move, an older release that spreads the thread with a new id) leaves it stale and inert
 * with no code of its own; normalizeThread drops a stale one on read. Absent: the id is certain,
 * as every thread file written before this mark reads. Pure.
 */
import type { OrgThread } from './threads-model.js';

/** How a card's decision id was given: by likeness of words, or certain (minted for it, carried with it, named). */
export type AskIdHow = 'words' | 'certain';

/** The card's decision id was given by likeness of words (and has not been given again since). Pure. */
export function askIdByWords(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): boolean {
  return !!t.askId && t.askIdByWords === t.askId;
}

/** The card's decision id when it is certain, else undefined: what a merge may match on. Pure. */
export function certainAskId(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): string | undefined {
  return askIdByWords(t) ? undefined : t.askId;
}

/** How the id `t` holds now was given. Pure. */
export function askIdHow(t: Pick<OrgThread, 'askId' | 'askIdByWords'>): AskIdHow {
  return askIdByWords(t) ? 'words' : 'certain';
}

/** `t` holding the decision id `id`, given `how`: the mark set for words, gone for certain. Pure. */
export function withAskId<T extends OrgThread>(t: T, id: string, how: AskIdHow): T {
  const { askIdByWords: _mark, ...rest } = t;
  return { ...rest, askId: id, ...(how === 'words' ? { askIdByWords: id } : {}) } as T;
}

/**
 * Every place in src/ that writes a card's decision id (`askId`, or the task's decision an
 * `askOwner` names), and how it decides; tests/core/org/ask-id-words-guard.test.ts enumerates the
 * writes from the source against this list, so a writer added later with no row fails it, and a
 * row of `words` must set the mark. Keyed `<file under src/core/org>#<enclosing function>`.
 *  - words: gives an id because words look alike; sets the mark (withAskId 'words', or passes 'words').
 *  - certain: mints a new id for this card, or the caller named it; likeness at most decides to keep
 *    the card's own id, never to give it another's.
 *  - carries: moves an id with its mark from one card or value to another, deciding nothing.
 *  - clears: takes the id off.
 *  - view: a read's projection, never stored.
 */
export const ASK_ID_WRITERS: Readonly<Record<string, { how: 'words' | 'certain' | 'carries' | 'clears' | 'view'; why: string }>> = {
  'thread-popup-rules.ts#stampAskIds': { how: 'certain', why: 'mints a card id (ak-) when a card enters needs, else keeps the id the card holds' },
  'thread-popup-rules.ts#keepThreadDecisions': { how: 'certain', why: 'mints a new id when the card asks another question; likeness only keeps the card\'s own id' },
  'thread-report-ask.ts#markThreadDecision': { how: 'carries', why: 'stores the id with the how its caller decided (cardDecision, askNowOnThread)' },
  'thread-report-ask.ts#askNowOnThread': { how: 'words', why: 'gives the report\'s id to the card needsThreadOf found by its words' },
  'thread-report-ask.ts#heldOn': { how: 'view', why: 'the task\'s own question read on the card that holds its place; never stored' },
  'reply-card-decision.ts#applyNeedsCard': { how: 'carries', why: 'stores what cardDecision decided, with its how' },
  'thread-merge-way.ts#carriedDecision': { how: 'carries', why: 'the moving card\'s id and mark go onto the card that stays' },
  'thread-merge-way.ts#heldAsTaskAsk': { how: 'clears', why: 'a needs held as the task\'s ask holds no id of its own' },
  'threads-store.ts#patchThread': { how: 'certain', why: 'askOwner: the caller named the task (ask_owner); or taken off' },
  'thread-supersede.ts#setAsideNamed': { how: 'clears', why: 'a superseded card points at no task\'s ask' },
};
