/**
 * A question its session says is "new" is no earlier one in the very same words, or an answer to one would count for
 * the other. The id alone says so only where both places have one for certain; a
 * card and a report written in one turn get an id each for one question, and are joined by their words. So the
 * report keeps which ones it is not (StatusReport.ask_apart).
 */
import { besideAsks, isDecisionId, readDeclared, sentTwice, type AskRead } from '../ask-decision.js';
import { askedInWords } from '../same-ask.js';
import type { StatusReport } from '../user-status.js';
import { askedExactly, cardRead, decisionsAsked, inNeeds, sameDecisionExactly } from './ask-alike.js';
import { sameDecisionId, shownAskId } from './ask-id-words.js';
import { reportWords } from './card-decision.js';
import type { OrgThread } from './threads-model.js';

/** `said`, as its session wrote it, with the ids of the questions of `prev` and of the task's cards (`threads`) in its very words that it is not. Pure. */
export function withApart(said: StatusReport, prev: StatusReport | null | undefined, threads: readonly OrgThread[]): StatusReport {
  const { id, isNew } = readDeclared(said.ask_id, undefined);
  const all = [prev, ...besideAsks(prev)].filter((q): q is StatusReport => q?.state === 'needs' && !!q.ask_id), waits = all.filter((q) => askedInWords(q.ask, said.ask));
  // The same one put again, by its id in any words, is still none of those it was not before.
  const again = id ? all.find((q) => sameDecisionId(q.ask_id, id)) : waits.find((q) => !isNew || sentTwice(q, said));
  const ids = again ? again.ask_apart ?? [] : isNew ? [...waits.map((q) => q.ask_id!), ...onCards(said, prev, threads)] : [];
  if (!ids.length && !said.ask_apart) return said;
  const { ask_apart: _was, ...rest } = said;
  return ids.length ? { ...rest, ask_apart: [...new Set(ids)] } : rest;
}

/** Those a card of the task asked him before the report `prev`: one put on a card since is of the same turn, the question of `said` itself. */
function onCards(said: StatusReport, prev: StatusReport | null | undefined, threads: readonly OrgThread[]): string[] {
  const words = reportWords(said, undefined);
  return threads.flatMap((t) => [t, ...decisionsAsked(t)]).filter((as) => !!as.needsAt && !!prev && as.needsAt <= prev.at && askedExactly(as, words))
    .flatMap((as) => shownAskId(as) ?? []);
}

/** The question asked already that `said`, which its session calls "new", is counted as all the same (withApart): the one of `prev` sent twice, or one a card asks in its very words. Undefined: it says no "new", or is another. Pure. */
export function newCountedAs(said: StatusReport, prev: StatusReport | null | undefined, threads: readonly OrgThread[]): string | undefined {
  if (said.state !== 'needs' || !said.ask?.trim() || !readDeclared(said.ask_id, undefined).isNew) return undefined;
  const twice = [prev, ...besideAsks(prev)].find((q): q is StatusReport => q?.state === 'needs' && !!q.ask_id && sentTwice(q, said));
  if (twice) return twice.ask_id;
  const not = withApart(said, prev, threads).ask_apart ?? [], words = reportWords(said, undefined);
  return threads.flatMap(decisionsAsked).filter((as) => askedExactly(as, words)).map(shownAskId).find((id) => !!id && !not.includes(id));
}

/** A question a card asks, or is about to: its id there, and all he reads of it. */
export interface AskedOnCard { id: string | undefined; read: AskRead }
/** The one card `t` asks in needs. Pure. */
export const askedOn = (t: OrgThread | undefined): AskedOnCard | undefined => (t && inNeeds(t) ? { id: shownAskId(t), read: cardRead(t) } : undefined);

/**
 * The other way round: a write puts the question `q` on a card as a new one, in the very words of the question the task's `report` asks already.
 * `apart`: `report` with that id among those it is not. `same`: it is that one all the same: put by the turn that reported it (`since`: when
 * the turn before ended), or the same write sent twice. No such time known: nothing says it is that turn's, and two wait, for one too many is
 * seen and one joined is not. Without `apart` the report's question goes to the card, and ends unanswered. Undefined: they are not in the same words. Pure.
 */
export function newOnCard(report: StatusReport | null | undefined, q: AskedOnCard | undefined, since: string | undefined): { apart: StatusReport } | { same: true } | undefined {
  if (report?.state !== 'needs' || !report.ask_id || !q || sameDecisionId(q.id, report.ask_id)) return undefined;
  if (!sameDecisionExactly({ ask: q.read.ask, options: (q.read.ask_options ?? []).map((o) => o.label) }, reportWords(report, undefined))) return undefined;
  if ((since && (report.ask_since ?? report.at) > since) || sentTwice(report, q.read)) return { same: true };
  return { apart: !isDecisionId(q.id) || report.ask_apart?.includes(q.id) ? report : { ...report, ask_apart: [...(report.ask_apart ?? []), q.id] } };
}
