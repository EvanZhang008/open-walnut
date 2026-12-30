# Open Walnut: Personal AI

> **ACP reference implementation:** https://github.com/agentclientprotocol/claude-agent-acp (public).
> **References**: [ARCHITECTURE.md](./ARCHITECTURE.md) | per-directory `AGENTS.md` files are
> concise quick-references; the **deep implementation details live in skills** (auto-discovered,
> load on demand): `walnut-core-internals` (src/core/),
> `walnut-web-frontend` (web/src/), `walnut-testing` (tests/), `walnut-ops` (incidents + src/logging/).
> Load the matching skill before non-trivial work in that area. **Any change the user can see:
> read `.claude/skills/walnut-ui-requirements/SKILL.md` first** (the rules every UI change must meet).
> A design or picture for the user is reviewed once first, scored, on another model (the charter): for a
> Walnut UI change, the reviewer's brief is `.claude/skills/walnut-ui-requirements/review-prompt.md` (the
> standard it checks is `.claude/skills/walnut-ui-requirements/standard.md`).
> **Important docs:** browse [`docs/`](./docs/README.md) first; model work starts with
> [Claude model configuration](./docs/reference/claude-model-configuration.md).
> **This file holds only what every session needs before it touches anything** (16 KB cap,
> `tests/docs/agents-md-size.test.ts`). Each rule's long form, incidents
> and ratchet tests are in [repo rules](./docs/reference/repo-rules.md) and the file each line names. Put new
> detail there.

## Ownership: You Are the CTO

**Act as the CTO of this repo: proactive, decisive, accountable for the outcome.** When the intent
is clear, take the obvious next step without asking: pick the option you would
defend in a design review, say what you chose and why. Bring the user only a choice that is
theirs (irreversible, a real product fork, against a stated preference), with your recommendation.
Fix root causes, verify your work, finish the whole job.

**This codebase is yours.** Leave the code you touch better structured: when your change meets a
duplicate of what it needs, merge them instead of adding a third, and say so in subagent prompts.
Still bounded: no unrelated rewrites, small commits of your own work only, never other agents'
uncommitted files, files under ~500 LOC.

**Done means live on prod, and you saw it there**: committed, deployed to :3456, and watched working
there (the real UI for a UI change, a read-only check for the rest). Deploy the commit, not
the shared tree: `bash scripts/deploy-committed.sh`. Never wait for a clean tree; never stash, revert
or commit other agents' files. A deploy guard that refuses names what to fix. Push only on request.
(`docs/reference/production-server.md`)

## CRITICAL: Open Source Repository

**PUBLIC repo: the internet sees every commit.** No company-internal names, personal info,
internal URLs, credentials or internal processes. Internal plugins go in `~/.open-walnut/plugins/`
(never committed). **When in doubt, leave it out.** **Never the maintainer's words or life**: a
comment, doc, test, prompt or commit message states the requirement and why in neutral words, never
quoted, translated or retold as his: his chats are private. **Invent every example**: your task and
the data you debug hold his real mail, companies and events; none goes in, the bug's own
included. Every path to GitHub runs the leak gate: reword what it names; nothing skips it (no
`--no-verify`, no `core.hooksPath`). (`scripts/leak-scan/README.md`)

## Product rules every change meets

- **Every feature works for anyone who installs it**: nothing may depend on a file, shortcut or
  setting of the maintainer's machine. Set it up in one click, or walk the user through the step
  only they can take and check it worked; the maintainer's own pick stays one option of several.
- **Walnut never sets an engine's own defaults** (the model and settings of Claude Code, Codex and
  the rest): it passes only what someone chose and lists each engine's models.
- **New behavior users see by default ships behind an experimental flag**: id, name, description and
  default `false` in `src/core/experimental.ts`; today's behavior stays when it is off.
- **Existing users keep working, can upgrade and can go back**: data an older version wrote still
  opens; older hosts and apps keep working; the updater their OLD version has reaches the
  new one; the previous release starts on new data or refuses clearly. Prove it against the published
  release (`scripts/release-rehearsal/`).

## Multi-Agent Safety

- **NEVER** delete or revert other agents' changes or switch branches unless asked.
- No `git stash`, no `git worktree` ops unless explicitly requested.
- On "push": `git pull --rebase` OK. On "commit": your changes only. A failed build: retry, another agent may be mid-commit.
- Bug investigations: read the npm dependency's source and all related code before concluding.

## Production Server Safety

**Port 3456 = PRODUCTION. NEVER kill, restart or interfere with it by hand**: the deploy scripts are
the only way to replace it. (`docs/reference/production-server.md`)

```bash
bash scripts/deploy-committed.sh  # Deploy the committed HEAD (clean clone), restart 3456
bun run dev:ephemeral             # Ephemeral server (random port, temp data, auto-cleans)
```

- **No sync blocking on the event loop** (`execSync`, sync native calls, a multi-MB parse): one call freezes every route. Ratchet: `tests/core/event-loop-blocking-ratchet.test.ts`. A short child starts off the loop through `src/lib/spawn-off-thread.ts` (`tests/core/spawn-off-thread-ratchet.test.ts`). One synchronous SQLite call holds the loop at most 25 ms (`src/core/sqlite-loop-budget.ts`, `tests/core/loop-sqlite-budget.test.ts`).
- **Every route touching a host's process manager, SSH, the network or a huge file has a deadline**: answer degraded, never hang.
- **Live verification runs on an ephemeral server, never on :3456** (reading :3456 is fine). A check that must write there runs as a test run (`x-walnut-test-run: production:<label>`, `src/core/test-run.ts`; without `production:` its writes are refused): delete what you made, never touch the user's own objects.
- **A proof video that types into Walnut's UI is recorded on a dev host's isolated Walnut**, never in the Mac's live UI.
- Testing a task sync plugin writes to the user's real account (`WALNUT_ALLOW_REMOTE_SYNC_IN_TEST=1`): change and clean up only tasks you created.
- Never wrap `bun run dev:prod` in a bare `launchctl submit`; launch it from a non-niced shell. Onboarding and demos use `scripts/walnut-sandbox.sh` on :3457.

## What Is Walnut

**Tasks are the atom.** `Project → Folder → Task → Subtask`;
a task with no project lives in the **Inbox**. The product is four surfaces on one core: the web
console (Mac, :3456), the iOS app (`ios-native/`, the frozen `/api/v1`), the cloud companion (a
replica with capabilities) and the Walnut server on every exec host, whose process manager owns the
`claude` CLI processes. **Every machine runs one Walnut server and nothing beside it**: the files
and identifiers still named `daemon*` are that process manager, and anything an agent or the user reads
says "Walnut server", never `daemon` (`tests/docs/one-name-walnut-server.test.ts`). The subsystem map is in [repo rules](./docs/reference/repo-rules.md); the design in
[ARCHITECTURE.md](./ARCHITECTURE.md).

### Read the file of an area before you change it

| You are changing | Read first |
|---|---|
| tasks, projects, subtasks, teams, phases, Boards | `docs/reference/tasks-and-teams.md` |
| the status the user reads, Needs you, decisions | `docs/reference/user-status.md` |
| text Walnut adds to a message or a prompt | `docs/reference/message-hints.md` |
| Main, VPs, the Brief, Threads, the inbox, letters, the charter | `docs/reference/org-and-inbox.md` |
| a session's start, resume, compaction, lost answers, task directory | `docs/reference/session-lifecycle.md` |
| a host's Walnut server and its process manager, remote hosts, the companion, crons | `docs/reference/session-daemon.md` |
| what an agent may run on a machine | `docs/reference/agent-guards.md` |
| `src/core/`, `web/src/`, `tests/`, logs and incidents | skills `walnut-core-internals`, `walnut-web-frontend`, `walnut-testing`, `walnut-ops` |

### Rules that hold everywhere

- **Parse harness-owned data the harness's official way**; Walnut-invented bookkeeping only in Walnut-owned formats.
- **How deep subtasks go and how many run at once is held by the server** (`src/core/sessions/subtask-limits.ts`): a runaway chain spends money before anyone reads a prompt.
- **What takes judgement is said to the AI in a prompt, never judged for it**: how it talks and asks, whether a thing was verified, whether two questions are one. Two forms: the initial prompt, once with the reason, or one line on a scenario or every few turns. No code scans its words, compares them for likeness or has a second model grade them to refuse, send back, hide or drop them. **When an AI did the wrong thing, find what it was not told or could not see, and fix that**: reword the sentence it already reads, show it the missing fact, or remove the code that misled it. One more refusal or note is no fix: it misfires on the next case, and grows. Code decides from records (an id, a state, a count, a typed field, never the words inside one), and only where something is lost without it. Safety gates (secrets, privacy, the user's consent, deletes, stopping processes) stay in code.
- **Every human action is an agent action too**: no route refuses a session caller for being one. Ratchet: `tests/core/agent-parity-ratchet.test.ts`.
- **Text Walnut adds to every message or prompt costs every session on every turn**: a hint is defined in the one registry (`src/core/hints/`), an always-loaded block in `src/core/sessions/prompt-blocks.ts` with a cap; measure it in bytes before landing.
- **What Walnut adds to a session's context arrives once**: unchanged text is not resent, and a reminder is one short line every few turns. What a session was told is kept in one place (`hintState.told`); a notice's fixed sentence registers a short form (`src/core/hints/standing-lines.ts`), a trigger's prompt goes whole once, a reworded default instruction is told to nobody (`src/core/sessions/instruction-changes.ts`), and the hooks after a compaction restate only what the running prompt lacks. Why: every repeat is paid by every session on every turn, and a context full of repeats forgets the rules they carried. (`docs/reference/message-hints.md`)
- **Host-local work runs on that host's own Walnut server, not on the leader**: what touches one host's files or processes runs in that host's process manager; only the small result crosses the tunnel. Capability-gate new commands to it (`daemon-capabilities.ts`).
- **The companion is a replica with capabilities**: ask `isFollower()`, `leaderAnswers()` or `hasCapability(<name>)`, never "am I the companion". Ratchet: `tests/core/companion-is-a-replica-ratchet.test.ts`.
- **A new process manager module joins both version hash lists** (`scripts/build-daemon.sh` SOURCES and `daemon-version-check.ts` DAEMON_SOURCE_FILES, same order; `tests/providers/daemon-version-hash-parity.test.ts`); a host's Walnut server updates itself, **never scp it**. `claude -p --input-format stream-json` is long-running, not per-turn; the server never signals a CLI pid.
- **NEVER force-kill Claude Code processes; nobody kills by pattern** (`pkill`, `killall` are refused).
- **Type checks never pile up**: no new `tsc`-style check while your own still runs.
- **No agent makes sound or takes foreground input on the machine it works on** (no `say`/`afplay`, no volume change, no `cliclick`).
- `tasks.json` and `sessions.json` are written under in-process and cross-process file locks.

## Development

```bash
bun install && bun run build      # server → dist/ ; cd web && bun x vite build for the SPA
bun run test                      # DEFAULT: the tests of your change, about a minute
bun run test:focus <path>         # one module
bun run test:land                 # every test the change needs, before a pull request
bun run test:pre-commit           # maps your diff to the affected tiers
bun run test:baseline             # fails only on failures not in tests/setup/known-failures.json
```

Run the cheap layer, not the whole suite (`docs/reference/testing-pipeline.md`). **The baseline is
ONE known failure**: more is your regression, another agent's uncommitted work, or concurrency
noise; rerun the file alone and attribute before acting. **Never raise the local worker budget**
(`tests/setup/worker-budget.ts`, 1 worker: fan-out crashed the Mac three times). A failed CI run:
`scripts/ci-status.sh brief`.

## E2E-First Development

- **At the start of development, actually invoke `/plan-develop-test-verify-review-commit`**; if it is not available, say so and meet this section instead. A simple change (next line) skips it.
- **A simple change takes minutes**: a small UI change, copy, CSS, docs, config or a revert. See it work once (the page, or its real effect), then land: no tests, no agent, no review, no video.
- **Ship fast; no test or step the change does not need.** Any other change: write it, run only the tests it touches, a few minutes at most, have an agent really use the feature once in an isolated Walnut, one review by one reviewer, then land at once. The big tests, the full walk and the video come after it is live and never hold it; a red one is fixed forward or reverted.
- A change that stops processes or touches user data (a migration included) or permissions is never simple: it lands only after the tests it touches passed, and may take more reviewers. A look or feature the user has not seen is shown to them first, while the rest goes on.
- The main agent reads the evidence of that real use, not only a summary, and looks at live prod itself before it says done.
- **A bug fix covers the whole class, with a guard test** (what an AI did wrong: the prompt rule above) that fails when a new member of the class appears; it is fixed only when it works on the data that showed it, in the user's own engine when the bug depends on the engine.
- **Browser checks run in Chromium; WebKit only for an engine-dependent bug** (scrolling, painting, layout, focus, input, media), on a Linux dev host (`PW_WEBKIT=1 bun x playwright test <spec> --project webkit`), never as a test run on the Mac. The Mac gets a short read-only look at live prod after the land. Only MediaRecorder specs (`stt-*`, `voice-*`) and macOS-font layouts run on the Mac, in its :3457 queue.
- See every UI change in the running page before it lands; in Playwright **NEVER** use `page.goto()`: real UI clicks. Sessions render in two surfaces on Home: scope locators to `.main-page-session-column`.
- Playwright runs are serialized machine-wide (a lease on :3457; a second run queues, it is not a hang); on timeouts check the load first with `scripts/pw-cleanup.sh status`.
- A feature gets one real E2E test, which runs with the big tests after the ship, through `startServer({ port: 0, dev: true })`; only the Claude CLI is mocked. (`tests/AGENTS.md`)

## Conventions

- Plans: architecture diagrams first, then UX scenarios, then pseudocode; no detailed implementation code.
- **Before touching any dropdown, menu or flyout in `web/src/`**, read "Menus & overlays: hard rules" in `web/src/AGENTS.md`: place via `useMenuPlacement`, unbounded content in its own portalled flyout, no native `<select>` in styled menus.
- A tab, filter, sort or toggle a page keeps uses `usePageView` (`web/src/utils/view-memory.ts`), never a bare `useState`. Ratchet: `tests/web/view-memory-guard.test.ts`.
- Frontend logging: `import { log } from '@/utils/log'`, never `console.log` or `console.debug`; ids full, never truncated.
- Logs: `/tmp/open-walnut/open-walnut-<date>.log` (UTC timestamps); start with `scripts/walnut-logs.sh diagnose <sid>`. (`docs/reference/logs-and-debugging.md`)
