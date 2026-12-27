/**
 * The decisions waiting on him now, anywhere in the org, as the lookup of ask-repeat.ts reads them
 * (experiment asks_once_across_org; 2026-12-16: one question about a restart stood in four places
 * of other teams at once). A later task asking the same is told where it is asked already, and
 * leaves it to that place.
 *
 *  - a card in needs on a node's Threads (openOn): open, here, with the question it asks
 *    (org/waiting-decision.ts; a card with none is known by its title, read by the model only:
 *    `byTitle`); a card he snoozed still holds its decision (he put it off, he is not asked it again
 *    elsewhere); never a letter's or a Board choice's card (their own doors hold those), a pointer to
 *    another task's ask or a card holding a task's own question (that task's status is read), or a
 *    card moved or merged away;
 *  - a task's own question on his Needs you (openStatusAsks): its report's ask while its status
 *    shows it as the session's own.
 * Each is a HisAnswer with `open` set and nothing chosen. The lookup leaves out those of a task that
 * is complete, those older than OPEN_ASK_MAX_MS, and the status asks of the writer's own tree
 * (same-ask-tree.ts refuses and folds those; the cards of its tree are read here, that check reads
 * them only by the model and only on the nodes above the writer).
 * The one that asked first keeps its ask (askedFirst): an ask the writer already shows, in the same
 * words or reworded, no later than the other place's, never gives way to it. Pure.
 */
import type { Task } from './types.js';
import type { OrgThread } from './org/threads-model.js';
import type { HisAnswer } from './ask-repeat.js';
import { isSignInCard, shows } from './human-inbox/sign-in-card.js';
import { cardStillAsks } from './org/card-pointer.js';
import { snoozedNow } from './org/thread-view.js';
import { waitingDecision } from './org/waiting-decision.js';
import { SAME_ASK_MIN_WORDS, askKey, askWords, sameAskReworded, sameAskText } from './same-ask.js';

/** The id an open ask is known by in the lookup: it has no answered decision yet. */
export const OPEN_ASK = 'open';
/** A decision waiting on him longer than this is not held against a new ask: its place went stale. */
export const OPEN_ASK_MAX_MS = 14 * 24 * 60 * 60_000;

/** The cards of `node` waiting on him now, each with the question it asks. Pure. */
export function openOn(node: string, threads: readonly OrgThread[]): HisAnswer[] {
  const out: HisAnswer[] = [];
  for (const t of threads) {
    if (!cardStillAsks(t) || t.letter || t.choice || t.reportAsk || t.mergedInto) continue;
    const waits = waitingDecision(t), asked = waits?.ask?.trim();
    const ask = asked || t.title;
    if (!ask?.trim()) continue;
    out.push({
      node, threadId: t.id, title: t.title, ask, decision: OPEN_ASK, certain: false, chose: '', open: true,
      // Since it began to ask, else since it was made: never its last change (a message or a read moves that, and an old card would read as the later one).
      at: waits?.at ?? t.createdAt, tasks: [...new Set([node, ...(t.tasks ?? [])])],
      ...(asked ? {} : { byTitle: true as const }),
      ...(waits?.words?.trim() ? { more: waits.words } : {}),
      ...(snoozedNow(t) ? { snoozed: true as const } : {}),
      ...(isSignInCard(t) ? { signIn: shows(t) } : {}),
    });
  }
  return out;
}

/** The questions tasks ask on his Needs you themselves (no card needed), each under its task. Pure. */
export function openStatusAsks(everything: readonly Task[]): HisAnswer[] {
  const out: HisAnswer[] = [];
  for (const t of everything) {
    const s = t.user_status;
    const r = t.status_report;
    if (t.phase === 'COMPLETE' || t.status === 'done' || s?.state !== 'needs' || s.source !== 'session' || r?.state !== 'needs' || !r.ask?.trim()) continue;
    out.push({ node: t.id, threadId: '', title: t.title, ask: r.ask, decision: OPEN_ASK, certain: false, chose: '', open: true, at: r.ask_since ?? r.at, tasks: [t.id], ...(r.ask_id ? { statusId: r.ask_id } : {}), ...(r.ask_more?.trim() ? { more: r.ask_more } : {}) });
  }
  return out;
}

/**
 * Whether the words of a new ask can be read against the open ask `a` by its words at all: never a
 * card known only by its title, and never a question of fewer than SAME_ASK_MIN_WORDS content words
 * ("Proceed?" on two teams' cards is two decisions). Those are the model's to judge. Pure.
 */
export function openWordsCount(text: string, a: Pick<HisAnswer, 'byTitle'>): boolean {
  return !a.byTitle && askWords(text).length >= SAME_ASK_MIN_WORDS;
}

/**
 * Whether the writer asked first: one of its own open asks (`own`: its cards in needs, its status
 * question), no later than `a`, says one of `texts` in the same words or reworded (same-ask.ts
 * sameAskReworded, the test for one task's ask over time: a first asker may say its ask more clearly),
 * or in any words under the decision id its status holds (`ids`: the ones the new ask carries).
 * A time that cannot be read is not first. Pure.
 */
export function askedFirst(texts: readonly string[], own: readonly HisAnswer[], a: Pick<HisAnswer, 'at'>, ids: readonly string[] = []): boolean {
  const at = Date.parse(a.at);
  return own.some((o) => Date.parse(o.at) <= at && ((!!o.statusId && ids.includes(o.statusId)) || texts.some((x) => askKey(x) === askKey(o.ask) || sameAskText(x, o.ask) || sameAskReworded(x, o.ask))));
}

/** The once-only key part of an open ask: the place's question, so another question there later is read anew. */
export const openKey = (a: Pick<HisAnswer, 'ask'>) => `${OPEN_ASK}:${askKey(a.ask)}`;
