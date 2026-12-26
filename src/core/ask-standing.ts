/**
 * Two places that ask him one decision at the same time, found after the fact (experiment
 * asks_once_across_org; 2026-12-22: a lead's card and the card of the task it had handed the work to
 * asked him one decision for two weeks. Both were opened before the write check of ask-repeat.ts
 * existed, and that check reads an ask only when it is written, never the asks already in front of
 * him; it also leaves out, on purpose, a card that lists the writer among its tasks).
 *
 * The pass (sessions/standing-asks.ts, on the re-check clock) reads every decision waiting on him
 * now (ask-repeat.ts openAsksNow: the same read the write check takes) and, for each, the places it
 * gives way to. One order over all of them (standingOrder), so of any number of places asking one
 * decision exactly one keeps it and no two are ever told to give way to each other:
 *  - a card that lists the task of another open ask among its tasks retells an ask from above: it
 *    comes after every ask that retells none (the task does the work, and its ask is the one he
 *    answers), whichever came first;
 *  - then the one that asked first; on the same instant, by the place's key.
 * An ask gives way only to one before it in that order. Never two asks of one node (its own record
 * and thread-supersede.ts hold those; two of its cards that ask one decision in other words are found
 * apart, sameTaskKeepers, for the log alone), never where either of the two may not be told the other's
 * words (card-end.ts mayBeToldIn: those of the place that keeps the ask are told to the one that
 * gives way, which is told to send that place what its own ask says; so a private task of no project
 * is left out because a pair whose note may not name the other is of no use to either, not to keep
 * its words from the model), and never a status question of
 * the giver's own tree (same-ask-tree.ts folds those on every read). Which of them are one decision
 * is read as at the write: by the words first, then by the fast model. The one that gives way is
 * told once per pair of places, with where the decision is asked already; nothing is hidden or
 * closed on a match, so a wrong one costs its task one turn.
 * A place is its node and its card, or its status with the decision id its report holds: never the
 * words of its question, which a session rewrites at every turn (placeKey). Pure.
 */
import type { Task } from './types.js';
import type { HisAnswer, Projects } from './ask-repeat.js';
import { mayBeToldIn } from './sessions/card-end.js';
import { treeAround } from './task-tree-index.js';

/**
 * A place as a mark on disk names it: the node and the card, or its status with the decision id its
 * report holds (another decision asked in that status later is another place). Never the question's
 * words: reworded, it is the same place, told once.
 */
export const placeKey = (a: Pick<HisAnswer, 'node' | 'threadId' | 'statusId'>): string => `${a.node}:${a.threadId || `status${a.statusId ? `:${a.statusId}` : ''}`}`;

/**
 * Two places as one key, for what a pass remembers of a pair. Two cards of one task have no giver and
 * no keeper (nobody is told), so theirs is the same whichever of them comes first now: a card that
 * asked anew, or whose listed task began to ask, changes the order and never makes it a new pair.
 */
export const pairKey = (gives: HisAnswer, keeps: HisAnswer): string => {
  const pair = [placeKey(gives), placeKey(keeps)];
  return (gives.node === keeps.node ? pair.sort() : pair).join('|');
};

/** `x`'s card lists `y`'s task: it retells that task's ask from above. */
export const retells = (x: Pick<HisAnswer, 'node' | 'tasks'>, y: Pick<HisAnswer, 'node'>): boolean => x.node !== y.node && x.tasks.includes(y.node);

/**
 * The open asks in the one order by which a place keeps a decision: those that retell no other open
 * ask's task first, then by when each began to ask, then by its key. Pure.
 */
export function standingOrder(open: readonly HisAnswer[]): HisAnswer[] {
  const above = new Map(open.map((x) => [x, open.some((y) => retells(x, y))] as const));
  return [...open].sort((x, y) => Number(above.get(x)) - Number(above.get(y)) || Date.parse(x.at) - Date.parse(y.at) || (placeKey(x) < placeKey(y) ? -1 : placeKey(x) > placeKey(y) ? 1 : 0));
}

/**
 * The open asks `gives` would give way to, were they the same decision, the one that keeps it
 * first: those before it in `order` (standingOrder of every open ask), of another node, each of the
 * two free to be told the other's words, and never a status question of its own tree. Pure.
 */
export function keepersFor(
  gives: HisAnswer, order: readonly HisAnswer[], ctx: { byId: ReadonlyMap<string, Task>; projects: Projects; everything: readonly Task[] },
): HisAnswer[] {
  const writer = ctx.byId.get(gives.node);
  const at = order.indexOf(gives);
  // The sign-in card is Walnut's own: its node is never told to take it off him.
  if (!writer || at <= 0 || gives.signIn) return [];
  let near: Set<string> | null = null;
  const inTree = (id: string) => (near ??= new Set(treeAround(gives.node, ctx.everything).map((r) => r.task.id))).has(id);
  return order.slice(0, at).filter((k) => {
    const keeper = ctx.byId.get(k.node);
    return k.node !== gives.node && !!keeper && mayBeToldIn(writer, k.node, k.tasks, ctx) && mayBeToldIn(keeper, gives.node, gives.tasks, ctx)
      && (!!k.threadId || !inTree(k.node));
  });
}

/**
 * The other cards on `gives`'s own task's Threads that wait on him now, those before it in `order`:
 * the pairs of one task (2026-12-24: one decision stood on two cards of one lead, in other words, with
 * no id in common). Cards only (its status question beside its card is its own record's to fold),
 * neither of them snoozed, and under the same rule: the words of both go to the model. Pure.
 */
export function sameTaskKeepers(gives: HisAnswer, order: readonly HisAnswer[], ctx: { byId: ReadonlyMap<string, Task>; projects: Projects }): HisAnswer[] {
  const self = ctx.byId.get(gives.node);
  const shown = (a: HisAnswer) => !!self && a.node === gives.node && !!a.threadId && !a.snoozed && mayBeToldIn(self, a.node, a.tasks, ctx);
  return shown(gives) ? order.slice(0, Math.max(0, order.indexOf(gives))).filter(shown) : [];
}
