/**
 * A question its session says is "new" is no earlier one in the very same words, or an answer to one would count for
 * the other. The id alone says so only where both places have one for certain; a
 * card and a report written in one turn get an id each for one question, and are joined by their words. So the
 * report keeps which ones it is not (StatusReport.ask_apart).
 */
import { besideAsks, isDecisionId, readDeclared, sentTwice } from '../ask-decision.js';
import { askedInWords } from '../same-ask.js';
import type { StatusReport } from '../user-status.js';
import { askedExactly, cardRead, decisionsAsked, inNeeds } from './ask-alike.js';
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

/**
 * The other way round: a write put the question of card `t` as a new one, in the very words of the question the task's `report` asks already.
 * `report` with that card's id among those it is not; undefined where it is the same one: put by the turn that reported it (`since`: when
 * the turn before ended), or the same write sent twice. Without it the report's question goes to the card, and ends unanswered. Pure.
 */
export function apartFromCard(report: StatusReport | null | undefined, t: OrgThread | undefined, since: string | undefined): StatusReport | undefined {
  if (report?.state !== 'needs' || !report.ask_id || !t || !inNeeds(t) || !since || (report.ask_since ?? report.at) > since) return undefined;
  if (!askedExactly(t, reportWords(report, undefined)) || sentTwice(report, cardRead(t))) return undefined;
  const id = shownAskId(t);
  if (sameDecisionId(id, report.ask_id)) return undefined;
  return !isDecisionId(id) || report.ask_apart?.includes(id) ? report : { ...report, ask_apart: [...(report.ask_apart ?? []), id] };
}
