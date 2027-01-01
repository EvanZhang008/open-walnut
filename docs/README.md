# Open Walnut Documentation

Documentation is organized first by purpose, then by subject. New documents
must live under one of these top-level categories instead of directly under
`docs/`.

| Category | Purpose |
|---|---|
| [Plan](plan/) | Proposed implementation and rollout plans |
| [Investigation](investigation/) | Reproducible studies, benchmarks, and root-cause analysis |
| [Decision](decision/) | Accepted decisions, evidence, and anti-regression guardrails |
| [Design](design/) | Product, UX, and technical design specifications |
| [Reference](reference/) | Stable contracts, examples, maps, and operational reference |
| [Assets](assets/) | Images and other media referenced by project documentation |

## Investigation

- [Search performance](investigation/qmd-search-performance/README.md) -
  multilingual embedding quality, reranker latency, search races, and index
  maintenance. Historical: it studies the third-party engine Walnut used before
  the in-house hybrid index
  ([`src/lib/hybrid-search/README.md`](../src/lib/hybrid-search/README.md)), and
  it is the reasoning behind that replacement.
- [Duplicate task rows](investigation/duplicate-task-rows/README.md) - one remote
  item owning several task rows, and the orphaned sessions left when a twin is
  deleted.

## Decisions

- [Task/session status](decision/task-session-status.md): task phase versus unread and process state, migration data loss, cache timing, and regression entry points.

- [ACP agent lifecycle](decision/acp-agent-lifecycle.md) - one daemon-owned ACP
  worker per session, with lazy `session/load` recovery.
- [No session-end gist](decision/no-session-end-gist.md) - `session:ended` is a
  per-turn event and must not drive process-death hooks.
- [Permission bypass capability](decision/permission-bypass-capability.md) -
  preauthorize runtime Bypass changes and persist only confirmed modes.
- [Summarizer self-report](decision/summarizer-self-report.md) - the session
  writes its own task note while code decides phase and notification behavior.

## Designs

- [Mail base and Chat base](design/mail-chat-base.md) - two core domains with
  plugin providers, approval-gated sends, and the provider contract.
- [Notes redesign](design/notes-redesign/) - product, UX, editor, search, and
  implementation contracts for notes.
- [Session changed view](design/session-changed-view.md) - changed-files review
  experience.

## References

- [Backups](reference/backups.md): encrypted, deduplicated backups to Cloudflare R2, Google
  Drive or S3; the format and why, what each service costs, the recovery key (where it is
  kept, how a new computer uses it), history kept, restore, and the older S3 copy.
- [Where Walnut keeps its data](reference/data-locations.md): every place the server keeps
  state, in the data home and outside it, and whether it moves with the leader, stays on its
  machine, or is rebuilt; written from the manifest in `src/core/home-manifest/`.
- [Standby copy of the data folder](reference/standby-copy.md): whole-folder batches of one
  moment to a standby folder (experiment `switchable_leader`), complete batches only, and how
  a direct edit of the copy is found, saved and repaired.
- [The leader's write permission](reference/leader-write-permission.md): one numbered record kept
  by a fixed majority of witnesses, leases counted on each machine's own clock, handover and
  cancel that cannot both stand (core only, not wired yet).
- [The manual leader switch](reference/leader-switch.md): moving the leader to another machine
  by hand with nothing lost or sent twice, the standby the old home becomes, and the way back.
- [The main Walnut in Remote Hosts](reference/leader-switch-hosts.md): which machine leads, its standby copy
  and the witnesses on Settings > Remote Hosts, and the readiness check from a host's row.
- [The old leader's console](reference/leader-switch-console.md): after a switch the old
  machine's console at its old address, served by its replica of the new leader; what works
  there, what does not, and the Mac app at each moment.
- [Releasing](reference/releasing.md): the stable and nightly channels, `bun run release`,
  the GitHub Actions publish through npm trusted publishing, and how installs learn about and
  apply updates.
- [A host's daemon after a reboot](reference/daemon-boot-start.md): how Walnut makes a
  remote host's daemon start at boot without root (a systemd user service with linger, or
  the account's crontab), what it does by itself, and what Settings shows.
- [One daemon, several Walnuts](reference/shared-daemon.md): what each Walnut keeps to
  itself on a shared host daemon, when a Walnut replaces the daemon with its own build,
  and what the OS account shares (files by path, the engines' stores).
- [Keyboard and undo](reference/keyboard-and-undo.md): moving between session columns
  from the keyboard, completing a task and going on to the next one that needs you, and the
  5 second Undo (with mod+z) on complete, snooze, pin and delete.
- [Production server](reference/production-server.md): how a deploy reaches :3456 (queue, smoke
  boot, plugin check, compiled file, rollback, asset mirror, priority), ephemeral servers, test
  runs, and the onboarding sandbox.
- [Tasks, subtasks and teams](reference/tasks-and-teams.md): where work created from a task
  lands, subtask brakes, leaders and Boards, subtask notices, and the phase lifecycle with WAITING.
- [The user status](reference/user-status.md): Needs you, Working, Waiting and Done as one value
  on every surface, how a change is pushed, and how one decision shows once.
- [Org, Brief, Threads, team charter and inbox](reference/org-and-inbox.md): how Main and the
  leads work for the user, whose word counts, agent parity, and what goes to the inbox.
- [Threads tracking](reference/threads.md): every thread rule the agents are told and where it
  lives, what the code enforces, the experiments, and each problem the user hit with its state.
- [The artifacts folder](reference/artifacts-folder.md): where the skills, memory folders, MEMORY.md
  copies and team guidance agents read are kept, how they moved there, and how to go back.
- [Session lifecycle rules](reference/session-lifecycle.md): restart recovery, full contexts,
  compaction readback, lost op answers, unreachable hosts, task directories and notices.
- [Machine guards](reference/agent-guards.md): no pattern kills, no content on command lines,
  no sound and no foreground input from agent sessions.
- [host_exec: the full rules](reference/host-exec.md): every rule of running a command on another
  host (strict, keep, dialogs, waits, patterns), and how much output an agent reads back.
- [The session daemon](reference/session-daemon.md): host-local work in the daemon, the
  resilience model, CLI ownership, daemon updates, and directory-scoped CLI crons.
- [Logs and debugging](reference/logs-and-debugging.md): where logs land, the log toolkit, the
  stall recorder, send latency, and debugging the Claude Code CLI.
- [Testing pipeline](reference/testing-pipeline.md) - the four layers, which one
  to run when, the known-failure baseline, and the free CI setup.
- [ACP seam map](reference/acp-seam-map.md)
- [Frozen API v1 contract](reference/api-v1.md)
- [Passwords](reference/passwords.md): Walnut's own password vault, its keys and recovery code, the Walnut browser extension for Chrome and Firefox, and how agents ask for a credential.
- [Locked notes](reference/locked-notes.md): a note locked with the Passwords master password: encrypted on disk, hidden until Show, and read by an agent only with the person's approval.
- [Agents in your browser](reference/browser-control.md): the extension lets Walnut agents open, read and act in tabs of their own in your signed-in browser, on sites you approve; Walnut in the side panel, asking about the page you are on and acting in a tab you hand it; `walnut browser` and the `browser` op.
- [Approvals](reference/approvals.md): `walnut approve "<what>"` in any script stops it until you say yes with one tap on any device you are signed in on; exit codes, the rules and the API.
- [Walnut tools: groups and what each session lists](reference/walnut-tools.md): every op in one group (`walnut tools list --group`, `tool_help`), and the per-role tool listing of the experiment `mcp_tools_by_role`.
- [Message hints](reference/message-hints.md): the one registry for Walnut text sent with messages to a session's model (question number, rich output, voice reply, the org notes, custom hints), its `<system-reminder>` format, triggers, audience, and how people and agents change it.
- [Plugin development](reference/plugin-development.md): the authoritative plugin guide. One-command authoring, the full-trust model and its real security boundaries, the manifest, server and native web entries, the `walnut.ui.app` atom with its host-derived route, deep links and badge, the shared App Registry, storage and secrets, lifecycle, publish-check, and troubleshooting. The runnable companion is [examples/plugins/walnut-demo](../examples/plugins/walnut-demo), the Walnut Plugin Demo.
- [Running a plugin on another machine](reference/plugin-on-another-machine.md): the steps a machine needs first (installing a plugin there), what signs in on that machine alone, and when a machine is too old.
- [Workspace providers](reference/workspace-providers.md): per-task isolated workspaces. The built-in git worktree provider, how cleanup decides, and the stdin/stdout protocol a plugin provider speaks (a monorepo tool whose workspace holds several repositories, for example).
- [Cloud sync](reference/cloud-sync.md) - one-click cloud-companion setup, the
  git-over-HTTPS data plane, the live-session bridge, and what the box installs
  to run sessions itself.
- [Host network](reference/host-network.md): reach a Walnut machine with no SSH door. One invite link joins it; the Mac then reaches its daemon directly or through the relay on the user's own cloud companion, and only listed machines get in.
- [Kubernetes hosts](reference/kubernetes-hosts.md): a Walnut host as a pod. It joins the host network with one invite, keeps everything (Claude Code's history, its network key, Walnut itself) in a persistent volume at its home, so a deleted or moved pod comes back as the same host; image and manifests in `infra/kubernetes/`.
- [Phone connection routes](reference/phone-connection-routes.md): the ways the
  iOS app reaches a Walnut (Wi-Fi, Tailscale, Walnut Connect, cloud companion), how one
  pairing works on every box, and how the app picks and switches routes.
- [Walnut Connect](reference/walnut-connect.md): the phone reaches the user's own Mac from
  anywhere with no companion: an encrypted iroh stream from a small Rust library in the app
  to the Mac's walnut-net, which lets in only paired phones; every request still needs the
  phone's token.
- [Claude plan limits](reference/claude-plan-limits.md): why a Claude plan's 5-hour limit may run
  out faster in Walnut than in a terminal, what is measured and what is not confirmed.
- [Claude model configuration](reference/claude-model-configuration.md)
- [Jev decisions](reference/jev-decisions.md) - optional System One backend for
  background classifications (session→project placement, quick-parse fields):
  config, confidence floors, and the rules for adding a new decision
- [Engine settings](reference/engine-settings.md) - a session's Engine settings: editing
  Claude Code's `/config` rows and Codex's `config.toml` from Walnut, where each
  key is stored, and the atomic conditional write that keeps the engine's file
  intact
- [The pi engine](reference/pi-engine.md) - running tasks on pi, and "Import from Claude
  Code": what carries over (credentials, model, MCP servers, skills, instructions), what
  cannot and the nearest alternative
- [The engine split: share new tasks between coding engines](reference/engine-split.md) - spread
  new work between engines by weight, and compare them on Usage & Costs.
- [The Codex engine: your own endpoint, default model](reference/codex-engine.md) - route every
  Codex session (this machine and other hosts) through your own OpenAI-compatible endpoint, and
  give new Codex sessions a default model and reasoning effort
- [macOS session identity](reference/macos-session-identity.md) - why sessions are
  attributed to Walnut instead of to `node`, what to grant, and what the separation
  does not cover
- [Watches that stop](reference/watch-guard.md) - triggers, routines, clocks and queues that stopped
  or stayed quiet: who hears of it, and what a new one has to join.
- [Real use: watching what ships](reference/real-use-watch.md) - every tool call, request and page
  error counted (no content), alarms sent to the task that shipped the change, and the record of a task
  closed with nothing watching
- [Who sees a notice](reference/notice-audience.md) - one rule: only what needs the person pops up; every other error goes to Walnut Health; every source classified
- [Notification lifecycle](reference/notification-lifecycle.md) - the condition
  system: every error/permission notification declares how it ends (recover,
  expire, one-shot), enforced by a ratchet test

## Plans

- [Coding-agent ACP provider](plan/coding-agent-acp-provider.md)
- [Codex ACP UI test plan](plan/codex-acp-ui-test-plan.md)
- [Daemon source-of-truth events](plan/daemon-source-of-truth-versioned-events.md)
- [A search worker](plan/search-worker.md): every read of a search off the event loop (built
  2026-12-15), with read-your-write, a deadline and what a late or failed worker does
- [Daemon-first hosts](plan/daemon-first-hosts.md): a host keeps working while its
  Walnut is away (a read copy, same-host messages and queued writes in the daemon,
  handed back when the server returns), and why this is one owner per record
  instead of consensus
- [Inbox Triage](plan/inbox-triage.md) - a batch of new mail and Slack read by a
  NEW session every run, with notes as the memory that carries across runs
- [Leaving a mailing list](plan/mail-unsubscribe.md) - the unsubscribe ladder,
  its SSRF guard and its ledger
- [The grouped inbox](plan/mail-grouping.md) - who decides where mail goes, the
  line under each group, and Keep out of Inbox (Walnut moves the mail, no server rule)
- [Memory v2 plan](plan/validated-snacking-ocean.md)
