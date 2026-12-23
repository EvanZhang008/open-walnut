/**
 * The readback check and a report made hours ago (src/providers/readback-guard-hook.ts, claim(); its awk is
 * src/providers/readback-old-report-awk.ts).
 *
 * 2026-12-21: the user asked why a model swap he had ordered was still not done. The lead read the owning task's
 * report (task_get), whose newest status was 6 hours old, told it as the reason ("the quota is still 0, the
 * request is still in review") and closed with "Source: task <id>, its status of 16:21Z; not checked by me". The
 * source line passed the cause and the numbers, as it is meant to; nobody had read the quota since 16:21. The
 * same day two other teams told a cause or a figure out of a report that was hours, or months, old.
 *
 * The class: a source line (lib/readback-kinds.ts SOURCE_LINE) names a task, the newest report of that task this
 * session has was made more than OLD_REPORT_HOURS ago, and the text gives a cause or a number that is a status of
 * something live: that newest report was a task's status read by its id (task_get's latest line of a kind in
 * REPORT_LIVE_KINDS), or
 * the sentence that gives the cause or the number tells it as holding now (PRESENT_STATE: "still", "not yet",
 * "currently"). A finding about a fixed thing (a review of a commit, a finished task's result, what a past run
 * showed) does not go old and is not held, nor is a text that passes no cause and no number on. When a report was made: the time the task's words reached this session (a reply, a
 * note, whatever they carried), or, for a report read by its id, the time the read itself gives (REPORT_TIME_KEYS;
 * a read that gives none counts as made now). The reply or the op goes back once a turn: the task reads it again
 * first, or the session reads the source itself; until then the reader is told it is not known yet.
 *
 * What it cannot see: a status passed on with no source line; one that came by a reply or a note and is told with
 * no word for "now" in the sentence of its cause or number; newer words of the task
 * about something else (an "on it" makes its old status look new), a record that is no task's report (a note, a
 * file, a dashboard), and whether the status really changed.
 */

/** A report older than this is no longer "now": longer than a land and its deploy take, shorter than a working session. */
export const OLD_REPORT_HOURS = 2

/**
 * The fields of a report read that say when the report was made, both UTC. `latest`: task_get's line for a task's
 * newest report, which opens with "YYYY-MM-DD HH:MM UTC" (src/core/task-deliverable.ts latestLine). `timestamp`: the
 * time of a row of a conversation (task_history) that the task itself wrote (REPORT_ROW_ROLE): a note this session
 * sent it is no report of it. The newest of them in one read is the report's time.
 */
export const REPORT_TIME_KEYS = ['latest', 'timestamp'] as const

const TIME = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][t ][0-9][0-9]:[0-9][0-9]'
/** `latest` with its time, in a read's text lowercased with its backslashes removed: the match ends with "YYYY-MM-DD HH:MM". */
export const REPORT_LATEST = `"latest" *: *"${TIME}`
/** A conversation row opens with its role; what follows it up to the next row is that row. */
export const REPORT_ROW = '[{]"role" *: *"'
/** The role of the rows the task wrote itself. */
export const REPORT_ROW_ROLE = 'assistant'
/** A row's time, wherever it stands in the row: the match ends with "YYYY-MM-DDTHH:MM". */
export const REPORT_ROW_TIME = `"timestamp" *: *"${TIME}`

/** A report time this far past the hook's own clock is still taken (two machines' clocks); a later one is not a time of this report. */
export const REPORT_TIME_SLACK_SECS = 300

/**
 * The kinds of task_get's latest line that are a status of something live (latestLine: the state of the task's own
 * status report, "status" when it has none). A finished result, and a status that says it is done or was read, are
 * not: a review's verdict stands.
 */
export const REPORT_LIVE_KINDS = ['working', 'waiting', 'needs', 'status'] as const
/** Such a kind right after the time of a latest line (lowercased). */
export const REPORT_LIVE = `^ utc (${REPORT_LIVE_KINDS.join('|')}):`

/**
 * Words that tell a thing as holding now, counted only in a sentence that gives a cause or a number. With one of them
 * the sentence passes an old report on as today's state; without one it tells what was found, which stays true.
 * (Chinese: "still" before a number, "still not", "still at", "still un-", "is still", "not yet", "not yet", "still",
 * "at present", "now", "currently", "for the time being", "to this day", "not yet", "as before", "as ever". The bare
 * word for "still is" also means "or": it counts only before a number, a "not" or an "at".)
 */
export const PRESENT_STATE_EN = ['still', 'yet', 'currently', 'at the moment', 'at present', 'so far', 'right now', 'as of now', 'for now', 'until now'] as const
export const PRESENT_STATE_ZH = ['\u8fd8\u662f ?[0-9]', '\u8fd8\u662f\u6ca1', '\u8fd8\u662f\u5728', '\u8fd8\u662f\u4e0d', '\u8fd8\u5728', '\u8fd8\u6ca1', '\u8fd8\u672a', '\u4ecd', '\u76ee\u524d', '\u73b0\u5728', '\u5f53\u524d', '\u6682\u65f6', '\u81f3\u4eca', '\u5c1a\u672a', '\u4f9d\u7136', '\u4f9d\u65e7'] as const
export const PRESENT_STATE = `((^|[^a-z])(${PRESENT_STATE_EN.join('|')})([^a-z]|$)|${PRESENT_STATE_ZH.join('|')})`

/** What the hold asks for; the site's own words follow it ("write below your reply what you read"). */
export const OLD_REPORT_ASK = 'What it reported then may no longer hold: ask that task to read it again now (task_send, then wait for its answer), or read the source yourself (the log, the service\'s own state), and'

/** And what to tell the reader meanwhile. */
export const OLD_REPORT_BELOW = 'Until then write below your reply only that it is not known yet whether that still holds, and who is reading it.'
/** The same for a refused message, which nobody has read. */
export const OLD_REPORT_UNTIL = 'Until then say of it only that it is not known yet and who is reading it, and write the rest of your reply again as it was.'
