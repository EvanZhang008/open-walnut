# Claude plan limits in Walnut

For people who sign Claude Code in with a Claude plan (Pro, Max, Team). An API key, Bedrock and
Vertex have no 5-hour limit, so none of this applies to them.

**In short:** the same work may use up the plan's 5-hour limit faster in Walnut than in a terminal,
for two separate reasons. The first is other users' measurement and Anthropic has not confirmed it.
The second is Walnut's own extra requests, which we measured.

## 1. How the plan counts `claude -p` (measured by others, not confirmed)

Walnut runs each session as `claude -p`, and Claude Code labels those requests `sdk-cli`; a terminal's
are labelled `cli`. In [claude-code issue 97074](https://github.com/anthropics/claude-code/issues/97074)
(opened 2026-09-25, still open when read on 2027-01-01), several people ran the same work both ways:

- **5-hour limit:** controlled tests found `claude -p` uses it about 1.5 to 3 times as fast for the
  same tokens. The newest was on Claude Code 2.1.358. In tests where only the label differed, the gap
  followed the label.
- **Weekly limit:** the reports disagree. Some saw no difference, others 1.1 to 1.75 times.
- **Which apps:** the gap is reported for `claude -p` and the Agent SDK. Claude Desktop and the VS Code
  extension were measured at about the terminal's rate.

No answer from Anthropic is in that issue. Its
[help page](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
says `claude -p` counts toward the plan's limits and names no different rate. Whether the gap is
intended is not known.

**We have not measured this in Walnut**: it takes a plan account. What we checked is that a Walnut
session's requests carry the `sdk-cli` label those tests are about.

Walnut leaves that label as Claude Code sets it and does not present its sessions as a terminal.
Some other apps set a name of their own; whether Anthropic allows that is an open question in
[issue 107106](https://github.com/anthropics/claude-code/issues/107106).

## 2. What Walnut adds (measured)

The same four short prompts over six made-up text files, typed into the terminal and sent in Walnut with
its default settings on an empty Walnut, every request counted by a local proxy (2027-01-01, Claude Code 2.1.358, Opus 5.6).
It ran on an API login with the 1-hour prompt cache turned on, the cache a plan uses; the quiet wait before
the summary was cut from 4 minutes to 15 seconds. Tokens are weighted by list price (input 1, cache write 2,
cache read 0.1, output 5), which is not how a plan is known to count. Averages of two rounds, within 3%:

| | Requests | Weighted tokens | Against the terminal |
|---|---|---|---|
| Terminal | 7 | 139K | 1 |
| Walnut before the title fix | 8 | 211K | 1.51 |
| Walnut now | 8 | 182K | 1.31 |

The run was short on purpose, so the extra weighs more here than in a long session. It is made of:

- **Walnut's instructions in every request:** about 6,900 tokens more, mostly read from the cache after
  the first.
- **Three questions Walnut asks the session itself:** a title at the start, the task's status after a
  turn, and a summary once the session has been quiet for 4 minutes. They go out from the session's own
  process, so they carry its `sdk-cli` label too.

**The title fix:** the title was asked beside the session's first request, before its prompt cache could
be read, so about 19,500 tokens of shared prompt were written to the cache twice. A side question now waits
for a new process's first output, 20 seconds at most, and reads the cache (`src/providers/first-output.ts`;
the wait is in `askSideQuestion`, so it holds on every host whose Walnut server has this version).

If section 1 holds for Walnut, the two multiply.

## What you can do

- Watch the limit: the model menu of a session shows the 5-hour and weekly use Claude Code reports.
- Settings > Tasks: a longer wait before the summary means fewer summaries.
- Use an API key, Bedrock or Vertex for heavy unattended work.

The sentence shown where you sign in is `web/src/components/common/ClaudePlanNote.tsx`. When the issue is
answered or fixed, change it and this page together.
