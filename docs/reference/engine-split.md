# The engine split: share new tasks between coding engines

New task work can take turns between coding engines instead of all running on one. Turn it
on in Settings, Sessions, "Share new tasks" (check two or more entries: an engine, or an engine on a
model added there, such as Claude Code on sonnet; its switch turns the split off in one step and back
on with the entries kept, `engine_split_off: true`), or in `config.yaml`:

```yaml
defaults:
  engine_split:
    - engine: claude
    - engine: codex
      weight: 1
    # Claude Code on another company's model, served through your own proxy:
    - engine: claude
      model: gpt-6.1-sol
```

A Claude Code entry may also name `subagent_model` (`sonnet`, `opus`, `fable`, or a full model id your proxy
serves), to compare leader and worker model pairs on real tasks. A task the split gives that entry runs its
Agent-tool subagents on that model when nothing names one: Walnut puts `CLAUDE_CODE_SUBAGENT_MODEL` in the session's
`--settings` env (a default only, never `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`), tells a session it launches so in its
task line,
keeps it on the session record, and sets it again on a cold resume, a restart, a rewind, a lane fork and a side
thread. A model the agent call passes (or a hook sets) and an agent type with its own model (a `sol` reviewer) keep
theirs: 2026-12-19 a session with FORCE ran its `sol` and code reviewers on Sonnet without a word. The entry's key is
`engine[:model][>subagent_model]` (`claude:opus>sonnet`, `claude>sonnet`), so `claude:opus>opus` and
`claude:opus>sonnet` are two entries, and a key with no subagent model stays as it was. The pick keeps it on the task
(`engine_pick.subagent_model`), and the entry is named "Claude Code · Opus, subagents Sonnet" in Settings and in
"Engines compared". It is ignored with a warning on an ACP engine, and a value that is not a single CLI value
(letters, digits and `._:[]/-`, at most 128 characters) is dropped with a warning before it reaches a key, a pick or
a record.

What to know before you read a comparison:

- **The subagent model fills only what nothing names.** A subagent the call gives a model (a hook that sets one
  counts), or whose agent type has its own model, runs on that; one that would inherit the leader's model (a
  `general-purpose` or `model: inherit` type with no model passed) runs the split's. Checked on Claude Code 2.1.322.
  So a worker arm compares only the subagents nothing named, and a cross-model reviewer stays cross-model; where a
  user hook sets a model on every call that passes none, an entry named "subagents Sonnet" may run no Sonnet at all.
- **Some starts carry no subagent model.** A fork into another task, a transfer, an engine switch and a start on a
  usage-limit fallback (which changes the leader's model or engine) start without it. Only the paths above that copy
  the session record carry it.
- **Going back to an older Walnut.** An older version keys entries by engine and model only, so it folds entries that
  differ only by subagent model into one, and its Settings page then keeps just one of them on save. Remove those
  entries before going back.
- **Not covered:** a task a host starts while the leader is away (no split pick there), and a daemon resume whose
  spawn record is lost (`daemon-session-resume.ts` rebuilds the command line with empty settings, which loses the
  effort too).

```yaml
defaults:
  engine_split:
    - engine: claude
      model: opus
      subagent_model: sonnet
    - engine: claude
      model: opus
      subagent_model: opus
```

## Which starts it picks for

A task start that names no engine, model or effort, for ordinary work: not Main, a VP or a
lead, not a Personal AI ask, not a routine's run, not a plugin's own task, and not a start
that continues, moves or recovers a session. A task that already has a conversation keeps
its engine. Naming `engine` (or a Claude `model` or `effort`) on `task_create` / `task_start`
is the per-task override.

## How it picks

Each entry's share is its weight. The picks of the last 14 days are replayed in order: each
pick hands every entry its share of one turn and takes one turn from the entry picked, and
the start takes the entry owed the most (ties go to the earlier entry). Weights 1 and 1
alternate; 2 and 1 give the first two of every three. No entry runs more than two turns
behind or ahead, so an entry added later, or one a host could not run for a while, catches
up with a short run of a few starts and then takes turns. Only entries that can run where
the start goes are offered: an ACP engine the launch host has not reported installed is
skipped (Claude Code always can). Settings offers a model only on an engine that takes one per
entry (Claude Code), with the models Claude Code lists as suggestions; a model outside that list (one
your proxy serves) is kept as typed, with a note to check the name. Reviewer subtasks (a subtask whose title starts with
"Review", "Reviewer", "Verifier", "Verify:" or "Verification:") take no turn: they count toward their parent's work. A model on an ACP entry is ignored; set `engines.<id>.model` instead.

The pick is kept on the task (`engine_pick`) and in `WALNUT_HOME/cache/engine-split.json`,
and the start's outcome names it with the shares it saw. A start that waited (the queue, a
workspace) or is tried again runs on that pick, as long as the split still lists it; a pick
whose entry was since removed is made again. A pick counts from the moment it is made, so a
start refused after it (a host that went away) still took its turn.

## Comparing them

Settings, Usage & Costs, "Engines compared" (`GET /api/usage/engines?start&end&project&split`):
per engine and model line (Claude Code on Opus and on Sonnet apart; a task whose usage names no
line joins its engine's one line when there is only one), the tasks finished in the period, still open, assigned by the
split, median time to done, median and total cost, median tokens, review subtasks per task and their cost (counts, never ranked: fewer reviews is not better work)
(subtasks whose title starts with "Review", "Reviewer", "Verifier", "Verify:" or "Verification:"; a top-level task so named is work of its own),
the share of finished tasks a reviewer on another company's model checked and gave a verdict on (Claude
work reviewed by a GPT model or the other way round: its usage's model, else its session's; only tasks
with a reviewer of a known company count, and none reads "-", never 0%), the reviewer score
(function, UX and UI out of 10: a reviewer gives it as `score` on its reply or its `task_complete`,
kept on its task as `review_score`, also when the host answered or closed it while the server was
away (the host journals it with the reply or the close); a score out of 0 to 10 is refused with 400, never dropped; per task,
each company's latest score, the lower on each, a reviewer of no known company counting on its own,
each company's parts its latest one by one, every company's parts counted (a lower part from
another company still lowers the verdict), and a verdict full only when some company scored all
three (parts from two companies alone are shown as partial and left out of the medians); the ops,
the HTTP routes and the offline host read a score by one rule: keys in any case or the text "n/n/n",
and an unknown key, an empty part or a part out of 0 to 10 is refused;
per column, the median of each over the finished tasks scored on all three, with how many those are,
ranked by the lowest of the three; the verdict says when too few are scored to rank;
each task in the list shows its own and which companies gave it), the
user's messages per task, reopens after completion, and tasks whose session had an error. A
task counts under the engine and model that carried most of its cost (dollars first,
tokens only for a tie); counting only the split's tasks, it counts under the engine the split
assigned it, and "Moved to another engine" counts those whose cost mostly ran elsewhere (another
engine, another company's model, or for an entry naming a model line, another known line). Per task,
the model line that carried the most cost names its column, never the first model by name (an Opus
task with a small Haiku subagent is Opus work). A
task with no usage recorded (or only requests with no token counts) has an unknown cost and
tokens, never a zero, and a start that failed counts as an error even after a later start
succeeded. A task counts in the period of the day it first finished, reopened or not, so its rework
stays with the work it reopened; one that never finished, by the day it started.

A line above the table names who is ahead where (fastest, cheapest, fewest reopens, and so on),
from the same marks as the bold values, or says why no one is yet. Counting only the split's tasks, each split entry is its own column, so two entries of one engine and family
(Claude Code and Claude Code on Sonnet) are compared side by side. A closed task that never
ran a turn (its start failed, on any engine) is neither finished nor open: it counts as not
started, as an error, and at a known cost of $0.

Time runs from when the work began to the first finish. The work begins at the earliest start of
a session that did work: Walnut keeps, once, when each session's first model turn ran
(`firstTurnAt` on the session record, from its first turn speed, prompt cache facts or an ACP turn's
context), so a CLI that died before its first reply and was resumed under the same id after a
reopen is timed from that turn. A session with no sign of a turn that died in error did no work;
an older record with no sign either way counts from its start. Every time a task completes is
kept (`completions` on the task, its earliest 8), so a close that came before the work began is no
finish: neither its date, its time nor its reopen counts, and the first completion after is.

`split=1` counts only the tasks the split assigned, the fair test (a lead may have picked an
engine by hand for the rest). `split=auto`, the card's default, does so while the split is on
and has assigned at least 10 tasks in the period, else counts every task; the answer says
which (`splitOnly`) and how many the split assigned (`splitTasks`). Code: `src/core/agents/engine-split.ts`,
`src/core/usage/engine-compare.ts`.
