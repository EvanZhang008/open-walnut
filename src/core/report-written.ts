/**
 * When each sentence of a task's report was written. A report is stored again at every turn end, and a turn that said
 * nothing new keeps the sentences of the one before: `at` is the time of the store, never of those sentences. A reader
 * that took it for theirs showed "signed in" as written just now, hours after the sign-in had ended, over newer words.
 *
 * The one task writer (task-manager.ts prepareRawUpdate) times every report by its words, so a new writer needs to do
 * nothing: a sentence the stored report already had, letter for letter, keeps its time (`written`), and any other is as
 * new as its report. Guard: tests/core/report-written.test.ts.
 */
import type { StatusReport, UserStatus } from './user-status.js';

/** The sentences of a report a person reads, the one that dates the whole first. */
export const REPORT_SENTENCES = ['now', 'next', 'ask', 'waiting_on'] as const;
export type ReportSentence = (typeof REPORT_SENTENCES)[number];

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** When the report's sentence `field` was written. */
export function writtenAt(report: Pick<StatusReport, 'at' | 'written'>, field: ReportSentence): string {
  return report.written?.[field] ?? report.at;
}

/** When the report's words were written: where the work stands, else the first sentence it has. */
export function wordsWrittenAt(report: Pick<StatusReport, 'at' | 'written' | ReportSentence>): string {
  const field = REPORT_SENTENCES.find((f) => flat(report[f]));
  return field ? writtenAt(report, field) : report.at;
}

/** When the report last said something of the work: the newest of where it stands and what comes next, else of the rest. */
export function lastSaidAt(report: Pick<StatusReport, 'at' | 'written' | ReportSentence>): string {
  const has = (fields: readonly ReportSentence[]) => fields.filter((f) => flat(report[f])).map((f) => writtenAt(report, f));
  const said = has(['now', 'next']);
  return (said.length ? said : has(['ask', 'waiting_on'])).sort().pop() ?? report.at;
}

/** When any sentence of the report was last written. */
export function newestSentenceAt(report: Pick<StatusReport, 'at' | 'written' | ReportSentence>): string {
  return REPORT_SENTENCES.filter((f) => flat(report[f])).map((f) => writtenAt(report, f)).sort().pop() ?? report.at;
}

/** `next` as it is stored over `prev`: the sentences they share keep the time they were written. Pure. */
export function withWrittenTimes(next: StatusReport, prev: StatusReport | null | undefined): StatusReport {
  const { written: _said, ...rest } = next;
  const kept = Object.fromEntries(REPORT_SENTENCES.flatMap((f) => {
    const at = prev && next[f] !== undefined && next[f] === prev[f] ? writtenAt(prev, f) : next.at;
    return at === next.at ? [] : [[f, at]];
  }));
  return Object.keys(kept).length ? { ...rest, written: kept } : rest;
}

/** The time of the report a status was read from: which report it is, never when its words were written (`at`). */
export function statusReportAt(status: Pick<UserStatus, 'at' | 'reportAt'> | null | undefined): string | undefined {
  return status?.reportAt ?? status?.at;
}

/** When the question a status asks was written: its session's own by that sentence, any other by the report beside it. */
export function askWrittenAt(status: Pick<UserStatus, 'at' | 'reportAt' | 'state' | 'source' | 'line'> | null | undefined): string | undefined {
  return (status?.state === 'needs' && status.source === 'session' ? status.line?.at : undefined) ?? statusReportAt(status);
}
