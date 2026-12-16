# Summarizer Self-Report

Status: accepted and implemented 2026-07-16; note format revised 2026-07-18.

## Summary

The per-turn task summarizer subagent (`BUILTIN_TURN_COMPLETE_TRIAGE`) and its
support machinery (hourly rate limiter, report buffer, and milestone bypass)
were deleted. The session writes the summary through the native `side_question`
control channel. A deterministic lookup, `decideNotify`, makes the phase and
notification decisions.

Summary quality is prompt-bound rather than model-bound, but models disagree on
phase and notification decisions. The party with first-hand turn context writes
the text; code makes the decisions.

This record applies to changes in `src/core/session-hooks/builtins.ts`,
especially `runTriage`, `buildSelfReportPrompt`, `parseNoteSections`,
`parseSectionAnswer`, `assembleNote`, `noteShrinkRejected`, and
`decideNotify`. It also applies to proposals to restore a summarizer or
notification-deciding agent.

## Context

Every session turn previously ended with a triage and summary subagent. That
model reread the session output, rewrote `task.summary` and `note`, chose the
task phase, and decided whether to notify the main agent. Usage analysis showed
this family of calls costing roughly $520 per month.

Successive mitigations changed per-turn execution to debouncing and then to a
two-tier design with an hourly limiter, `pendingSelfReports` buffer, and
milestone bypass. Those changes added machinery without answering whether a
model should make deterministic workflow decisions.

## Options Considered

1. Keep the subagent and choose a cheaper or better model.
2. Keep the subagent and replace text JSON output with tool calling.
3. Delete it: have the session self-report through `side_question`, then make
   phase and notification decisions in code.

Option 3 was selected.

## Evidence

A four-model evaluation on 2026-07-15 covered Opus 4.8, Sonnet 4.6, Sonnet 5,
and Haiku 4.5. It used 10 scenarios with two text-JSON runs each (80 calls), and
four scenarios with two real tool-loop runs each (32 runs).

- **Summary quality was prompt-bound.** All four models produced accurate,
  self-contained summaries. The weakest initial behavior, fabricating a summary
  on no-op turns, became 8/8 correct after one prompt clarification. Other
  apparent model gaps traced to ambiguous wording.
- **Notification decisions were inconsistent.** One model falsely notified on
  a pure Q&A turn, one missed a genuine verification failure, and one corrupted
  4/8 tool calls by serializing tool-call markup into the first parameter.
- **Tool form cost roughly twice as much as text form.** It required an extra
  round trip and tool schemas without improving quality for one deterministic
  write.

Raw provider outputs were intentionally not committed. This record retains the
method, aggregate outcomes, and resulting constraints needed to reevaluate the
decision.

## Decision

### Self-Report Timing

After the trailing-debounce quiet window
(`config.agent.triage.debounce_minutes`, default four minutes), the session
answers `buildSelfReportPrompt` through `side_question`. The labeled response
contains the note sections (`EXEC_SUMMARY`, `USER_REQUEST`, `CONTEXT`,
`PROGRESS`, `REFERENCES`, `WORK_LOG`) plus `TITLE`, `OVERVIEW`, `RECAP`,
`WHAT_I_DID`, `STATUS`, `PHASE_SIGNAL`, `NEXT_STEPS`, `BLOCKERS`, `USER_INTENT`,
and `VERIFIED`.

### Recap Tip

`OVERVIEW` (1-2 sentences on the whole session) and `RECAP` (one line on the
latest turn) are the only fields the user reads directly: the session panel
shows them as the "Overall" and "Latest" rows of the tip above the composer
(`web/src/components/sessions/SessionRecapTip.tsx`). They are stored on the
session record (`overview`, `recap`, with timestamps), never on the task, and a
`session:recap-updated` event carries each write to open panels, because the
report fires minutes after the turn when nothing else refetches the record.

Both fields follow `config.agent.language`, the same setting the diff captions
use (added 2026-09-18 after a `language: zh` user got English tips). The note
does not: it is a search surface and a hand-off document for a fresh AI, and
plugin content rules validate it, so its English contract stands. The prompt
adds the language directive only when the setting is set and is not English,
so a default install's prompt is unchanged.

The × on the tip hides one version of it, remembered per session in the
browser; the next self-report brings it back. It is not a switch that turns
recaps off.

### One Living Note

The note is the single living task document and replaces the separate summary
and milestones pair:

- **Executive Summary:** human-facing and freely rewritten.
- **Goal:** the search entry point. It starts with the user's request verbatim
  in a `Request:` line, followed by an `Objective:` line containing the derived
  goal and acceptance criteria. A pivot preserves a `(pivoted from: ...)`
  trace.
- **Context:** self-contained background for a newcomer; frozen once correct.
- **Progress:** one high-level line per work item, prefixed with `DONE`, `WIP`,
  `TODO`, or `BLOCKED/WAIT`. Details belong in Work Log.
- **References:** optional curated index of external artifacts (tickets,
  issues, incident reports, tracking tasks, docs) as markdown links carrying
  both the ID and the title in plain text, so the task is findable by either
  (added 2026-08-20).
- **Work Log:** append-only `did` / `found` / `result` entries retaining every
  ID and decision, without timestamps.

`task.summary` is derived from Executive Summary for lists, search, and iOS
short text. It is never independently authored. The Summary (AI) and Milestones
UI cards were removed.

### Existing-Note Feedback

The current `task.note` is included in every prompt. Multi-day and
post-compaction sessions therefore receive the task's origin and accumulated
facts rather than relying on conversational memory.

Each section normally answers `unchanged` or supplies replacement content.
Work Log normally answers `append: <entry>`. After `NOTE_REORG_CAP` (6,000
characters, `src/core/note-budget.ts`), every fire is a mandatory
reorganization pass. The prompt lists each section's size, largest first, and
asks the session to cut the largest sections first (on 2026-11-19 the bulk of
an over-cap note was usually outside the Work Log) and to merge old Work Log
entries, keeping every ID, decision and acceptance criterion. One reorganize
that comes back longer is logged as info (about half of them do); the warn is
a task whose note is longer after three misses in a row than before them.

### Fact-Loss Guards

- The assembler never shrinks a note on its own; unchanged sections remain
  byte-for-byte.
- A pre-migration free-form note remains as a preamble until a complete
  response covering every mandatory section supersedes it (References is
  optional).
- `noteShrinkRejected` blocks a rewrite that drops more than 60 percent of a
  large note or of a durable section, and logs a warn. On a reorganize fire it
  judges against the cap instead: 40 percent of the cap for the whole note, and
  for a section 40 percent of its share of the cap (between 600 and 1,200
  characters), since a floor proportional to a big note rejects exactly the
  reorganize the prompt demands and freezes the note.
- The prompt forbids deleting facts. Changed facts are superseded with
  `(was: ...)`.

### Kept Entries and Left-Out Lines

The summary owns the six sections and nothing else (2026-12-15: an agent's
appended, dated entries landed in the Work Log, the last section, and the next
summaries folded them; the lines of the sections it shortened were kept
nowhere, and nothing told the writer).

- **Kept entries.** An append (`task_note_write` mode `append`, the Note box's
  "add a line", a plugin, a replica's queued append) goes through
  `appendNoteEntry` (`src/core/note-sections.ts`): the entry lands under its
  time in UTC (`### YYYY-MM-DD HH:MM UTC`) below a `## Kept Entries` header at
  the end of the note. Everything from the first line that is exactly that
  header is the writers': the parser reads it as no section, it counts in no
  budget (`managedNoteLength`), and the assembler puts it back word for word
  whatever the report answers. The prompt shows the summary only the newest
  1,200 characters of it, to read (a line the user just added reaches the
  session), never as part of the note it may rewrite. No reading of the text
  above the header (a code fence, a quote) can hide it: a fence rule did, for
  any odd number of fence lines, and the entries were the Work Log's again.
- **A replace keeps them.** A replace by anything but the person editing the
  note (`task_note_write` mode `replace`, a plugin's note write:
  `updateNote(..., { keepEntries: true })`) sets the sections and leaves the
  kept entries, unless its content carries the header itself; the entry lines
  such a content drops go to the left-out file first, and a replace that
  cannot keep them writes nothing. The web and phone editors send the person's
  own text, which is the whole note.
- **Left-out lines.** Four sections are a record (`RECORD_SECTIONS`: User
  Request, Context, References, Work Log): every line a rewrite takes out of
  one is kept, whatever the section's new length. Executive Summary and
  Progress are the state now, rewritten every turn by design: their lines are
  kept only on a fire over the budget, when the prompt orders them cut.
  Free-form text a migration replaces is always kept. Kept means appended,
  word for word and dated, to `note-left-out.md` in the task's memory folder
  before the note is written (`keepNoteLinesLeftOut`). Where the lines cannot
  be kept (a follower holds no memory folder; a failed write), the note is
  assembled again with `cannotKeep`: the sections that would lose lines stay
  as they were and the rest of the report lands.
- **The writer is told.** The `task_note_write` description and its answer say
  which part the summary rewrites and which part it never changes, and the
  answer names the left-out file once the task has one (`note_left_out` on the
  note routes' answers).
- A notice Walnut writes itself (the stop hook's `[date] Session: ...`, a
  routine that did not run, a watch that closed the task) goes to the end of
  the sections (`appendToSections`, `addNote(..., { walnutLine: true })`),
  never among the entries.
- **Away from the main computer** (2026-12-16: an agent's replace made on a
  host that could not reach it dropped its `keep_entries` flag, the main
  computer took the bare text, and the entries were gone while the op answered
  that they stayed). The away host queues the sections with the entries it
  shows (`src/replica/away-writes.ts`); content that carries the header and
  leaves out an entry, or that this host cannot judge because its rows hold no
  note, waits for the main computer, which keeps those lines first. The merge
  of a queued write (`src/core/offline-merge/task-fields.ts`) marks every note
  write of a host that is not a person's (a session, a trigger, a plugin job,
  a record that names no writer: `keepEntries`, set in `apply-fields.ts`,
  never read off the wire). Such a write sets the sections when it carries no
  header (the bare text an older host queued), and it never takes out an entry
  line the main computer holds: those stay word for word and in order, and the
  write's own entries follow them whole (`withMacEntries`). A companion's op is
  applied as sent: its own route already kept the entries for an agent's
  replace, and its note events name no writer, so a person's edit there cannot
  be told from Walnut's own. A note that holds kept entries merges by its two parts:
  an append and a replace never meet, and a part both sides changed takes the
  newer side's part while the other part keeps its merge. A person's edit from
  a paired device is applied as sent.
- **The same rule for the two other texts a model rewrites.** A project
  SKILL.md body the overview maintainer replaces (`src/core/overview-maintainer.ts`):
  the lines the new body leaves out go first, word for word, to the skill's
  `history/left-out.md` (`keepSkillLinesLeftOut`), a rewrite whose lines
  cannot be kept leaves the body as it was, and once the body is written the
  progress log says where the lines are. A task title the summary renames
  (`applyTitleDirective`): a rename that drops words of the old title (a
  `rewrite:`, a topic that replaces another) first writes the old title as a
  kept entry of the note (`keepTitleBeforeRename`), once per old title; one
  that cannot keep it, or whose new title the task's plugin would refuse, is
  dropped. A push outward that fails after the entry is stored is no failed
  keep.
- `tests/core/note-rewrite-keeps-ratchet.test.ts` holds the class: no code
  joins text onto a note beside the helper, every caller of a note writer is
  listed with what it is, every hidden question or fast-model call is listed
  with what its answer becomes (Walnut's own text, or a rewrite with the
  function that keeps what it leaves out: there is no third kind), and every
  place code sets a task title or rewrites a skill file is listed with why no
  word of a person is lost there. Its header names what it cannot see.
- Not covered: the kept entries have no size limit (the op's answer says so
  past 20,000 characters); an older release reads the kept entries as Work Log
  text again; a notice Walnut writes on a follower reaches the main computer as
  a dated entry; a note over its budget on a server that cannot keep lines
  stays as it is until one that can keeps them; a session that writes the note
  through the raw `api` route while away has its text treated as the sections
  (online that route sets the whole note); a sync plugin's pull of a note; a
  comment a person wrote in a SKILL.md's frontmatter, which a body rewrite
  writes again from its fields; a conflict of a note's two parts is listed as
  one conflict that names the newer side, though the other part kept its merge.

### Plain-Text Protocol

The report uses labeled plain text rather than JSON:

- Strict labels are mandatory.
- `extractField` ends fields only at known labels, so wrapped content such as
  `API:` does not truncate a value, and bold labels are tolerated.
- `parseSectionAnswer` tolerates case, backticks, and quotes around markers.
  Markerless non-empty content is accepted as new content. A missing label
  means unchanged.
- If no note label parses, the code logs an error. Shrink rejection also logs
  an error. Empty or failed `side_question` calls log a warning and skip the
  update so the next turn can self-heal.

Labeled text was selected because strict labeled parsing was at least as
reliable as JSON in the evaluation. JSON introduced fence wrapping, escaping,
and tool-markup failures, while a JSON parse failure discards the whole report.
The labeled protocol degrades field by field.

### Workflow Decisions

- `decideNotify` notifies only for `plan-written`, `verify-fail`, `committed`,
  or `blocked`.
- `USER_INTENT: question-pending` always suppresses notification.
- Repeated identical signals are deduplicated per session and task. A different
  signal resets the gate.
- `applySessionPhase('triage-sync')` permits only
  `NEED_ACTION -> AWAIT_HUMAN_ACTION`.
- Notifications continue to use `subagent:result` with
  `agentId: 'turn-complete-triage'`, preserving the server's `notify_mode`
  gate, UI behavior, and usage classification.
- The event contains only the compact notification in `result`. The full
  self-report is consumed into task and session fields and never enters the
  main chat.
- If the session is dead when the debounce fires, skip with an info log. The
  next turn's merge covers the gap.

## Do Not Rebuild

- Do not restore a summarizer subagent. The
  `BUILTIN_TURN_COMPLETE_TRIAGE` ID survives only as an event and usage
  classifier. A model-driven summarizer or notification decider must first
  refute the evaluation evidence.
- Do not restore the rate limiter, report buffer, or milestone bypass. They
  existed only to amortize the removed subagent.
- If summaries degrade, fix `buildSelfReportPrompt` before considering a model
  change.
- Do not change the report to JSON without rerunning the reliability
  comparison.

## References

- [Session hook implementation](../../src/core/session-hooks/builtins.ts)
- [Agent registry deletion guard](../../src/core/agent-registry.ts)
- [Notification mode gate](../../src/web/server.ts)
- [Self-report unit tests](../../tests/core/turn-complete-self-report.test.ts)
- [Retired-agent guard tests](../../tests/core/summary-agent-no-session-send.test.ts)
- [Session-hook E2E tests](../../tests/e2e/session-hooks.test.ts)
- [Notification-mode E2E tests](../../tests/e2e/triage-notify-mode.test.ts)
- [No session-end gist](no-session-end-gist.md)
