/**
 * What a host's last report says its service does (the capabilities its service names, switch.ts):
 * read by the leader to judge what a host's own service takes. Split from leader-side.ts, which
 * re-exports them.
 */
import { SESSION_COMPLETE_STOP_CAP, SESSION_HOST_CHECKS_CAP, SESSION_HISTORY_CAP, SESSION_JUDGE_CAP, SESSION_RESUME_ACP_CAP, SESSION_RESUME_CAP, SESSION_TASK_ROWS_CAP, SESSION_SEND_ROWS_CAP, SESSION_LINE_ROWS_CAP, SESSION_RESTART_RECOVERY_CAP, SESSION_QUIET_NOTES_CAP, SESSION_BIND_CAP } from './switch.js'

/** Does a host's last report say its service runs and judges sessions? */
export function reportJudges(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportNames(report, SESSION_JUDGE_CAP)
}

/** Does a host's last report say its start route resumes a session the leader ran (host-resume.ts)? */
export function reportResumes(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportNames(report, SESSION_JUDGE_CAP) && reportNames(report, SESSION_RESUME_CAP)
}

/** Does it also resume an ACP engine's session (host-resume.ts, SESSION_RESUME_ACP_CAP)? */
export function reportResumesAcp(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportResumes(report) && reportNames(report, SESSION_RESUME_ACP_CAP)
}

/** Does it answer the checks of its own sessions as lifecycle calls (SESSION_HOST_CHECKS_CAP)? */
export function reportHostChecks(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_HOST_CHECKS_CAP)
}

/** Does it answer the transcript reads of its sessions (sessions/host-history-reads.ts, SESSION_HISTORY_CAP)? */
export function reportReadsHistory(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_HISTORY_CAP)
}

/** Does it take the stop of a completed task's session itself (sessions/host-judged-complete.ts, SESSION_COMPLETE_STOP_CAP)? */
export function reportTakesCompleteStop(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_COMPLETE_STOP_CAP)
}

/** Does its start route take the leader's rows of the start's task (start-task-rows.ts, SESSION_TASK_ROWS_CAP)? */
export function reportTakesTaskRows(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_TASK_ROWS_CAP)
}

/** Does its send route take them too (start-task-rows.ts withSwitchedRows, SESSION_SEND_ROWS_CAP)? */
export function reportTakesSendRows(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_SEND_ROWS_CAP)
}

/** Does it say the rows of every line its CLI starts (org/host-held-lines.ts, SESSION_LINE_ROWS_CAP)? */
export function reportSaysLineRows(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_LINE_ROWS_CAP)
}

/** Does it resume its own rows a restart killed (sessions/restart-recovery-side.ts, SESSION_RESTART_RECOVERY_CAP)? */
export function reportRecoversRestarts(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_RESTART_RECOVERY_CAP)
}

/** Does it carry a quiet line of held notes in a quiet turn of its own (sessions/host-quiet-notes.ts, SESSION_QUIET_NOTES_CAP)? */
export function reportCarriesQuietNotes(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_QUIET_NOTES_CAP)
}

/** Does it change what a session of its own is bound to when its leader asks (sessions/session-binding.ts, SESSION_BIND_CAP)? */
export function reportBindsSessions(report: { capabilities?: unknown } | null | undefined): boolean {
  return reportJudges(report) && reportNames(report, SESSION_BIND_CAP)
}

function reportNames(report: { capabilities?: unknown } | null | undefined, cap: string): boolean {
  return Array.isArray(report?.capabilities) && (report!.capabilities as unknown[]).includes(cap)
}
