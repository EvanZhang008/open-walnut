/**
 * A question that waits for him stays asked while a turn of its task runs that is no answer of his: another task's message, a
 * trigger or a schedule started it. A running turn reads Working whatever the report says (user-status.ts derive), or the prompt
 * it waits at, and such a status asked nothing else. So the card that holds the question (org/thread-report-ask.ts withHeldAsk)
 * read as at work, went out of his sight, and was back at the turn's end: a press meanwhile went into nothing.
 *
 * The state stays what the turn makes it. What the task asked him before the turn (`before`, its stored status) and would ask him
 * now were no turn running (`rest`, user-status-sync.ts shownStatusOf at rest) rides beside it in `actions`, as a letter's or an
 * approval's item does. So whatever ends a question at rest ends it here, by the same rules: his words, an answer given for him, a
 * fold under another task's, a report that asks nothing or something else. What the turn itself comes to ask waits for its end.
 */
import { snoozeOfItem, type ActionItem, type ActionSnooze } from './action-needed.js';
import { askStands, reportAsksUser, reportWaitsOnUser, type UserStatus, type UserStatusInput } from './user-status.js';

/** The kinds a status asks by its own words alone; a prompt, an approval and a letter are items of their own in any state. */
const OWN: ReadonlySet<ActionItem['kind']> = new Set<ActionItem['kind']>(['ask', 'choice']);

/** One question: its item goes by its decision's id, or by its words while it stands from an older report (action-needed.ts ownItemOf). */
export const sameQuestion = (a: ActionItem, b: ActionItem): boolean =>
  a.kind === b.kind && (a.id === b.id || a.decision === b.id || b.decision === a.id || (!!a.decision && a.decision === b.decision));

/** Whether the turn running now (one that waits at a prompt too) may hide a question he had: only then is the status at rest worth making. Pure. */
export function mayHideAsks(before: UserStatus | null | undefined, status: UserStatus, input: UserStatusInput): boolean {
  if (status.state === 'done' || !(input.processStatus === 'running' || input.pendingPermissionTool) || !before?.actions?.some((i) => OWN.has(i.kind))) return false;
  const r = input.report;
  // He wrote to the task since it asked: this turn is his answer's.
  return !(r && (reportAsksUser(r) || reportWaitsOnUser(r))) || askStands(input, r);
}

/** `status` of a running turn with the questions of `before` that `rest` still asks, each under the id it had: a card, a field and his snooze go by it. Pure. */
export function withAsksThroughTurn(
  status: UserStatus, before: UserStatus | null | undefined, rest: UserStatus, snoozes: readonly ActionSnooze[] | null | undefined, nowMs: number,
): UserStatus {
  const has = status.actions ?? [];
  const kept = (before?.actions ?? []).flatMap((was): ActionItem[] => {
    if (!OWN.has(was.kind) || has.some((i) => sameQuestion(i, was))) return [];
    const now = rest.actions?.find((i) => sameQuestion(i, was));
    if (!now) return [];
    const { decision: named, snoozedUntil: slept, ...item } = now, until = snoozeOfItem(snoozes, was.id, nowMs) ?? slept, decision = was.decision ?? (now.id === was.id ? named : named ?? now.id);
    return [{ ...item, id: was.id, ...(decision && decision !== was.id ? { decision } : {}), ...(until ? { snoozedUntil: until } : {}) }];
  });
  return kept.length ? { ...status, actions: [...has, ...kept] } : status;
}
