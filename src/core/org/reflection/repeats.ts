/**
 * One complaint of his is one finding, however often the reflection looks at it (2026-12-25, the user's lead: 40 findings
 * of a day were about 25 complaints, one sentence of his recorded up to four times). A long talk is a moment again
 * each time it grows, and one message can be read in the chat and in a thread, so the same words were judged, filed and
 * read again. The judge is shown what was found in the task in the last day and says which one this is (`repeats`), by
 * meaning: the same words may hold two faults, and other words may be the same one.
 *
 * A repeat with nothing left to do is added to its first finding (`again`): no entry, rule or pain. One that still has
 * something to give (its correction, when none reached the session; a lesson or a pain the first had none of) goes the usual
 * way, as an entry that names the first (`repeats`), so nothing is lost and no restart rule changes. Said again after a
 * correction reached the session, it is a new finding: that correction did not help.
 */
import type { Finding } from './judge.js';
import { readDayEntries, type DayEntry } from './records.js';
import { localDate } from './state.js';

export const FOUND_BACK_MS = 24 * 3600_000;
/** What the judge is shown of one task's findings at most, the newest. */
export const FOUND_MAX = 12;

/** A finding already in the record: its name for the judge, and the day whose record holds it. */
export interface FoundBefore { id: string; date: string; entry: DayEntry }

/** When its correction reached the session, '' when none did. */
const told = (e: DayEntry): string => e.sentLater ?? (e.corrected === 'sent' ? e.at : '');

/** The task's findings about words of his in the last day, oldest first. */
export async function foundBefore(nodeId: string, taskId: string, nowMs: number): Promise<FoundBefore[]> {
  const out: Array<Omit<FoundBefore, 'id'>> = [];
  for (const date of new Set([localDate(nowMs - FOUND_BACK_MS), localDate(nowMs)])) {
    for (const entry of (await readDayEntries(nodeId, date)) ?? []) {
      if (entry.task.id === taskId && entry.finding.user_quote && Date.parse(entry.at) > nowMs - FOUND_BACK_MS) out.push({ date, entry });
    }
  }
  return out.sort((a, b) => a.entry.at.localeCompare(b.entry.at)).slice(-FOUND_MAX).map((x, i) => ({ id: `F${i + 1}`, ...x }));
}

/** One finding as the judge reads it. Pure. */
export function foundLine(f: FoundBefore): string {
  const { finding, saidAt } = f.entry;
  const quote = finding.user_quote.slice(0, 200);
  const at = told(f.entry);
  return `${f.id} he wrote${saidAt ? ` at ${saidAt}` : ''}: "${quote}" | wrong: ${finding.what_went_wrong.slice(0, 240)} | right: ${finding.correct_action.slice(0, 160)} | ${at ? `a correction was sent at ${at}` : 'no correction was sent'}`;
}

/** Whether its correction reached the session, or waits to and was found after `saidAt`. A note of the step check is no correction. Pure. */
export const stands = (e: DayEntry, saidAt: string): boolean => e.corrected === 'sent' || !!e.sentLater || (e.corrected === 'held' && !e.heldDropped && !(saidAt > e.at));

/** The complaint a finding is about: when its first finding was recorded. Pure. */
export const complaintOf = (e: DayEntry): string => e.repeats ?? e.at;

/** The finding the judge named; of several about that complaint, the one whose correction stands, so none goes twice. Pure. */
export function complaintSeen(found: readonly FoundBefore[], named: string | undefined, saidAt: string): FoundBefore | undefined {
  const f = found.find((x) => x.id === named);
  if (!f) return undefined;
  const all = found.filter((x) => complaintOf(x.entry) === complaintOf(f.entry));
  // He wrote it after its correction reached the session: that one did not help, so this is a finding of its own.
  if (all.some((x) => told(x.entry) && saidAt > told(x.entry))) return undefined;
  return all.find((x) => stands(x.entry, saidAt)) ?? f;
}

/** Whether the repeat adds nothing: its correction is not needed or stands, and the first has a lesson and a pain where this one has. Pure. */
export function addsNothing(first: DayEntry, f: Finding, saidAt: string, sends: boolean): boolean {
  return (!sends || stands(first, saidAt)) && (!lessonOf(f) || lessonOf(first.finding)) && (!f.pain || !!first.pain);
}
export const lessonOf = (f: Finding): boolean => !!f.guidance || f.same_as > 0 || !!f.skill;
