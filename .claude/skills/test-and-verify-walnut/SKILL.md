---
name: test-and-verify-walnut
description: "How one agent really uses a changed Walnut feature in the web UI (Playwright, an isolated Walnut) before it ships, and what waits until after. Reads walnut-console-ops first."
---

# /test-and-verify-walnut

**Before you plan, build, test or ship anything the user can see, read the `walnut-ui-requirements` skill** ([.claude/skills/walnut-ui-requirements/SKILL.md](../walnut-ui-requirements/SKILL.md)): the rules every UI change must meet, each with its real incident.

A simple change (a small UI change, copy, CSS, docs, a revert) does not need this skill: look at it once in
the running page and land.

For any other change, the flow is the root [AGENTS.md](../../../AGENTS.md)'s "Ship fast": the tests the change touches, one
real use, one review, land at once. This skill is the real use. One agent does it; it can take as
long as it needs, nobody waits on it but the ship.

Read `.claude/skills/walnut-console-ops/SKILL.md` first for the UI layout and interaction patterns.

## Before the ship: really use it once

1. Start an isolated Walnut (`bun run dev:ephemeral`), never :3456.
2. Walk what the change is for, by real clicks (no `page.goto()`), in Chromium (WebKit only for an
   engine bug). A bug is walked on the path that showed it.
3. Follow each action to its outcome, not to the first change on screen: a switched model answers
   the next message, a new task is still there after a reload, a started session prints output.
4. Ask of each check: would it pass with the change reverted? Then it proves nothing; drop it.
5. Give the main agent what you did, what happened and a screenshot of each outcome in
   `/tmp/<slug>/`. It works, or it does not and here is where.

## After it is live

The big tests, the full walk on a copy of real data, new E2E tests (`startServer({ port: 0, dev:
true })`, only the Claude CLI mocked, in `tests/e2e/`) and the video. None of them holds the ship; a
red one is fixed forward or reverted.
