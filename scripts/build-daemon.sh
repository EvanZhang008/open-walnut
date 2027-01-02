#!/bin/bash
# Build cross-compiled daemon binaries for remote Linux hosts and local macOS.
# Requires Bun (https://bun.sh).
#
# Usage:
#   bash scripts/build-daemon.sh
#   bun run build:daemon
#
# Output:
#   dist/daemon-binaries/daemon-linux-x64
#   dist/daemon-binaries/daemon-linux-arm64
#   dist/daemon-binaries/daemon-darwin-arm64
#   dist/daemon-binaries/dtach-<platform>-<arch>  (when a C compiler exists; see build-dtach.sh)
#
# Version strategy: hash of daemon source files. Immune to git dirty state,
# forgotten commits, or branch switches — if any byte of the sources changes
# the version string changes, which forces the remote host to redeploy on
# next connect (see DaemonConnection.shouldUpgradeDaemon).
set -e

cd "$(dirname "$0")/.."

# Resolve bun even under a thin PATH (launchd/cron/systemd give jobs
# /usr/bin:/bin:... without user install prefixes). Same problem class as
# src/core/stt/spawn-env.ts — never assume the caller's shell PATH.
# A bun of the version package.json pins or newer (scripts/lib/find-bun.sh): the
# daemon binaries carry the runtime of the bun that compiles them, and the first
# bun on PATH can be an older one than the bun running the build.
# shellcheck source=lib/find-bun.sh
. scripts/lib/find-bun.sh
# shellcheck source=lib/bun-compile.sh
. scripts/lib/bun-compile.sh
BUN=""
if walnut_find_bun "$PWD"; then BUN="$BUN_BIN"; fi
if [ -z "$BUN" ]; then
  # Bun only cross-compiles the daemon binaries. A checkout without them still runs its
  # local daemon from source (local-daemon.ts), and hosts get the walnut file instead
  # (daemon-connection.ts deployDaemon). Failing here used to stop the first build dead
  # on any machine that had never installed Bun, which is every new user's machine.
  # Release flows set WALNUT_REQUIRE_BUN=1 so a published tarball can never miss them.
  echo "build-daemon.sh: $(walnut_bun_missing)" >&2
  if [ "${WALNUT_REQUIRE_BUN:-0}" = 1 ]; then
    echo "build-daemon.sh: WALNUT_REQUIRE_BUN=1 is set, so this is fatal. Install Bun: https://bun.sh" >&2
    exit 1
  fi
  echo "build-daemon.sh: skipping the daemon binaries. Walnut still runs its local daemon from source; remote hosts need the compiled daemon, which needs Bun." >&2
  echo "build-daemon.sh: install Bun (https://bun.sh) and re-run \`bun run build:daemon\` to get the faster prebuilt path." >&2
  exit 0
fi

"$BUN" scripts/build-pi-acp.mjs

SOURCES=(
  src/providers/daemon-standalone.ts
  src/providers/daemon-module-deps.ts
  src/providers/daemon-git.ts
  src/providers/daemon-skills.ts
  src/providers/daemon-fs-read.ts
  src/providers/daemon-fs-write.ts
  src/providers/daemon-changes.ts
  src/providers/daemon-transcripts.ts
  src/providers/daemon-hooks.ts
  src/providers/daemon-trigger-store.ts
  src/providers/daemon-trigger-runs.ts
  src/providers/daemon-trigger-set.ts
  src/providers/daemon-trigger-commands.ts
  src/providers/daemon-host-transfer.ts
  src/providers/daemon-host-services.ts
  src/providers/daemon-session-types.ts
  src/providers/daemon-session-owner.ts
  src/providers/daemon-memory.ts
  src/core/observability/memory-shape.ts
  src/providers/daemon-usage-budget.ts
  src/providers/daemon-session-resume.ts
  src/providers/daemon-acp-sessions.ts
  src/providers/daemon-session-shell.ts
  src/providers/daemon-session-start.ts
  src/providers/daemon-session-commands.ts
  src/providers/daemon-session-stop.ts
  src/providers/daemon-session-state.ts
  src/providers/daemon-agent-subs.ts
  src/providers/daemon-line-checks.ts
  src/providers/daemon-session-tailer.ts
  src/providers/daemon-cron-replay.ts
  src/providers/daemon-session-replay.ts
  src/providers/daemon-idle-scan.ts
  src/providers/daemon-pod-quiet.ts
  src/providers/pod-what-runs.ts
  src/pods/quiet.ts
  src/providers/daemon-cloud-bridge.ts
  src/providers/daemon-bridge-relays.ts
  src/providers/daemon-spawn-journal.ts
  src/providers/daemon-session-snapshot.ts
  src/providers/daemon-session-fold.ts
  src/providers/daemon-stream-compaction.ts
  src/providers/daemon-cloud-bridge-dial.ts
  src/providers/daemon-process-groups.ts
  src/providers/daemon-leftover-group.ts
  src/providers/daemon-core.ts
  src/providers/daemon-fold.ts
  src/providers/fold-checkpoint-core.ts
  src/providers/stream-epoch-core.ts
  src/providers/daemon-capabilities.ts
  src/providers/gateway-core.ts
  src/providers/relay-link-core.ts
  src/providers/daemon-relay-hold.ts
  src/providers/daemon-swap-gap.ts
  src/providers/wn-cli.ts
  src/lib/practice-run.ts
  src/lib/test-run-label.ts
  src/providers/screen-gate.ts
  src/providers/search-web.ts
  src/providers/gateway-request.ts
  src/providers/tool-args-source.ts
  src/ops/op-help.ts
  src/providers/mcp-cli-args.ts
  src/providers/walnut-mcp-stdio.ts
  src/lib/tool-list-name.ts
  src/mcp/instructions.ts
  src/lib/tool-answer-fit.ts
  src/lib/tool-answer-size.ts
  src/lib/op-call-id.ts
  src/lib/memory-live-limit.ts
  src/lib/time-ordered-id.ts
  src/lib/no-answer-report.ts
  src/lib/awake-deadline.ts
  src/utils/in-flight.ts
  src/utils/remove-tree.ts
  src/lib/sleep-ledger.ts
  src/providers/machine-record.ts
  src/core/machine-starved-ledger.ts
  src/providers/host-starved.ts
  src/lib/nothing-listens.ts
  src/lib/cli-sender.ts
  src/providers/lost-call-follow.ts
  src/ops/wait-args.ts
  src/providers/acp-daemon.ts
  src/providers/acp-survive.ts
  src/providers/acp-thread-restore.ts
  src/providers/codex-thread-provider.ts
  src/providers/acp-host-artifacts.ts
  src/providers/acp-engine-sign-in.ts
  src/providers/acp-engine-install.ts
  src/lib/cli-private-tmp.ts
  src/lib/single-file.ts
  node_modules/@agentclientprotocol/codex-acp/package.json
  node_modules/@agentclientprotocol/codex-acp/dist/index.js
  src/providers/codex-model-probe.ts
  src/providers/agent-command-map.ts
  src/providers/acp-worker/worker.ts
  src/providers/acp-worker/worker-main.ts
  src/providers/acp-worker/journal.ts
  src/providers/acp-worker/protocol.ts
  src/providers/acp-worker/executor-error.ts
  src/providers/acp-worker/adapter-env.ts
  src/providers/codex-app-server/rpc.ts
  src/providers/codex-app-server/launch.ts
  src/providers/codex-app-server/controls.ts
  src/providers/codex-app-server/connection.ts
  src/providers/codex-app-server/events.ts
  src/providers/codex-app-server/approvals.ts
  src/providers/codex-app-server/errors.ts
  src/providers/engine-turn-watch.ts
  src/core/service-url.ts
  src/providers/acp-worker/adapter-turn-watch.ts
  src/providers/acp-worker/adapter-pulse.ts
  src/providers/acp-worker/own-group.ts
  src/providers/child-end.ts
  src/providers/codex-app-server/transport.ts
  src/providers/codex-app-server/turn.ts
  src/providers/codex-app-server/background.ts
  src/providers/codex-app-server/commands.ts
  src/providers/codex-app-server/goal.ts
  src/providers/codex-endpoint-models.ts
  src/core/agents/codex-slash-commands.ts
  src/providers/codex-app-server/thread-config.ts
  src/providers/codex-engine-config.ts
  src/core/sessions/request-tag.ts
  src/providers/usage-limit-text.ts
  src/logging/redact.ts
  src/providers/session-changes-core.ts
  src/providers/session-ledger-core.ts
  src/providers/changes-checkpoint.ts
  src/providers/usage-host-core.ts
  src/providers/usage-scan-core.ts
  src/providers/usage-scan-index.ts
  src/providers/session-cost-core.ts
  src/providers/usage-reconcile-core.ts
  src/providers/usage-budget-persistence.ts
  src/providers/usage-budget-runtime.ts
  src/providers/usage-budget-store.ts
  src/providers/usage-budget-control.ts
  src/core/usage/pricing.ts
  src/core/usage/price-data.ts
  src/core/usage/price-resolve.ts
  src/core/usage/session-cost-pricing.ts
  src/providers/external-session-scan-core.ts
  src/providers/external-scan-verdicts.ts
  src/providers/path-resolve-core.ts
  src/providers/port-scan-core.ts
  src/providers/task-dir-core.ts
  src/providers/task-dir-sizes.ts
  src/providers/task-dir-sweep-gate.ts
  src/providers/task-dir-borrow-index.ts
  src/providers/task-dir-markers.ts
  src/providers/task-dir-inspect.ts
  src/providers/task-dir-builds.ts
  src/providers/task-dir-paths.ts
  src/providers/task-dir-park.ts
  src/providers/task-dir-pack.ts
  src/providers/transcript-archive.ts
  src/providers/transcript-archive-worker.ts
  src/providers/transcript-remote-retry.ts
  src/core/history-remote/credential-failure.ts
  src/providers/transcript-seek-store.ts
  src/providers/transcript-read-through.ts
  src/providers/transcript-archive-names.ts
  src/providers/host-cache-prune.ts
  src/lib/task-dir.ts
  src/providers/pw-silence-core.ts
  src/providers/kill-guard-core.ts
  src/providers/pw-noactivate-core.ts
  src/lib/machine-hold.ts
  src/providers/host-exec-core.ts
  src/providers/host-guards-core.ts
  src/providers/host-exec-line.ts
  src/providers/own-walnut-first.ts
  src/providers/host-exec-guards.ts
  src/providers/host-exec-clt.ts
  src/providers/host-exec-watch.ts
  src/providers/host-exec-wait.ts
  src/providers/host-exec-probe.ts
  src/providers/host-exec-pattern.ts
  src/providers/host-exec-matcher.ts
  src/providers/host-exec-group.ts
  src/providers/host-exec-job.ts
  src/providers/host-script-core.ts
  src/providers/host-exec-script.ts
  src/providers/host-exec-recall.ts
  src/providers/host-exec-limits.ts
  src/lib/folder-limit.ts
  src/providers/host-exec-adopt.ts
  src/providers/detached-run.ts
  src/providers/detached-registry.ts
  src/providers/host-script-detached.ts
  src/providers/host-exec-run-id.ts
  src/providers/net-core.ts
  src/providers/net-binary.ts
  src/providers/net-config-core.ts
  src/providers/net-control.ts
  src/providers/net-adopt.ts
  src/providers/net-takeover.ts
  src/providers/net-end.ts
  src/providers/net-core-commands.ts
  src/providers/net-fetch.ts
  src/providers/machine-id-core.ts
  src/providers/host-mcp-core.ts
  src/providers/host-http-core.ts
  src/providers/host-reach-core.ts
  src/providers/secrets-core.ts
  src/providers/search-grep-core.ts
  src/providers/vscode-server-core.ts
  src/providers/transcript-rewind-core.ts
  src/providers/appended-lines-cache.ts
  src/providers/trigger-check-core.ts
  src/providers/check-call-report.ts
  src/providers/trigger-unreadable-core.ts
  src/providers/trigger-due-core.ts
  src/providers/trigger-sign-in-core.ts
  src/providers/cli-export-brake.ts
  src/providers/trigger-envelope-core.ts
  src/providers/trigger-clock-core.ts
  src/providers/trigger-state-snapshot-core.ts
  src/providers/trigger-state-seed-core.ts
  src/providers/clock-schedule-core.ts
  src/core/cron/trigger-timing.ts
  src/core/outside-content.ts
  src/core/transcript-chain.ts
  src/core/transcript-chain-leaf.ts
  src/providers/history-ready-core.ts
  src/providers/history-ready-worker.ts
  src/core/history-parse.ts
  src/core/history-parser-version.ts
  src/core/drained-sends.ts
  src/core/sessions/legacy-hint-lines.ts
  src/core/sessions/user-text-projection.ts
  src/core/hints/hint-format.ts
  src/core/org/message-about.ts
  src/core/org/box-ref.ts
  src/core/pressed-button.ts
  src/core/org/decision-ack.ts
  src/core/card-answer.ts
  src/core/org/card-note.ts
  src/core/sessions/cli-error-reply.ts
  src/core/sessions/prompt-cache.ts
  src/core/sessions/side-thread-digest.ts
  src/core/sessions/side-thread-warmup.ts
  src/core/sessions/walnut-commands.ts
  src/core/stream/compaction-notice.ts
  src/core/stream/hook-notice.ts
  src/core/text-cut.ts
  src/core/session-effort.ts
  src/lib/ai-only-envelope.ts
  src/lib/bounded-cache.ts
  src/lib/history-injected-banner.ts
  src/lib/history-session-envelope.ts
  src/lib/history-turn-window.ts
  src/lib/internal-lines.ts
  src/lib/reply-parts.ts
  src/lib/answer-tag.ts
  src/lib/card-tag.ts
  src/lib/card-react.ts
  src/core/history-reactions.ts
  src/core/sessions/transcript-sent-by.ts
  src/lib/card-only-reply.ts
  src/lib/card-tag-types.ts
  src/lib/card-merge-line.ts
  src/lib/card-question.ts
  src/lib/card-said-places.ts
  src/lib/card-pairs.ts
  src/lib/card-turn-join.ts
  src/lib/card-open-inline.ts
  src/lib/card-line-words.ts
  src/lib/raw-reply.ts
  src/lib/history-walnut-riders.ts
  src/lib/turn-end-marker.ts
  src/lib/walnut-added.ts
  src/lib/hidden-from-chat.ts
  src/lib/composed-framing.ts
  src/lib/attachment-headers.ts
  src/core/transcript-chain-prefilter.ts
  src/core/bash-file-ops.ts
  src/providers/daemon-instance-lock.ts
  src/providers/daemon-lost-files.ts
  src/providers/daemon-door-keeper.ts
  src/providers/daemon-older-release-door.ts
  src/providers/session-registry-path.ts
  src/providers/daemon-shared-places.ts
  src/providers/daemon-dir-owner.ts
  src/providers/daemon-command-drain.ts
  src/providers/daemon-repeatable-commands.ts
  src/providers/demo-daemon-quiesce-core.ts
  src/providers/daemon-restart-mark.ts
  src/providers/daemon-self-restart.ts
  src/providers/daemon-cron-supervision.ts
  src/providers/daemon-cron-store.ts
  src/providers/daemon-cron-controller.ts
  src/providers/daemon-cron-schedule.ts
  src/providers/daemon-cron-transcript.ts
  src/providers/daemon-cron-observer.ts
  src/providers/daemon-cron-host.ts
  src/providers/daemon-cron-runtime.ts
  src/providers/daemon-cron-metadata.ts
  src/providers/daemon-spawn-barrier.ts
  src/providers/daemon-child-spawn.ts
  src/providers/session-tailer.ts
  src/providers/daemon-runtime-timers.ts
  src/providers/daemon-in-process-client.ts
  src/providers/daemon-runtime-types.ts
  src/providers/loop-budget.ts
  src/providers/spawn-pool.ts
  src/providers/spawn-pool-worker.ts
  src/providers/session-spawn-files.ts
  src/providers/agent-file-chunk.ts
  src/providers/daemon-door.ts
  src/providers/daemon-service-config.ts
  src/providers/daemon-service-manager.ts
  src/providers/daemon-service-launchd.ts
  src/providers/daemon-service-systemd.ts
  src/providers/daemon-service-artifact.ts
  src/providers/daemon-busy-words.ts
  src/providers/daemon-service-cli.ts
  src/providers/daemon-over-busy.ts
  src/providers/daemon-service-ready.ts
  src/providers/daemon-boot-proof.ts
  src/binary/runtime-tree.ts
  src/binary/asset-archive.ts
  src/providers/daemon-cli-path.ts
  src/providers/daemon-service-handback.ts
  src/providers/daemon-update-standin.ts
  src/providers/daemon-update-shell.ts
  src/providers/daemon-live-sh.ts
  src/providers/daemon-service-boot-script.ts
  src/providers/daemon-service-cron.ts
  src/providers/daemon-service-cron-host.ts
  src/providers/daemon-service-scope.ts
  src/providers/daemon-service-state-move.ts
  src/providers/service-set.ts
  src/providers/service-set-choice.ts
  src/providers/service-set-remove.ts
  src/providers/daemon-service-uninstall-tail.ts
  src/providers/service-set-net.ts
  src/providers/daemon-serves.ts
  src/providers/daemon-leave.ts
  src/lib/account.ts
  src/lib/account-env.ts
  src/lib/daemon-dir.ts
  src/providers/daemon-service-files.ts
  src/providers/daemon-service-dir-move.ts
  src/utils/file-lock.ts
  src/utils/write-gate.ts
  src/utils/ps-program.ts
  src/utils/lsof-program.ts
  src/utils/rehearsal-offline.ts
  src/providers/daemon-service-system.ts
  src/providers/daemon-service-handover.ts
  src/providers/service-launcher-script.ts
  src/providers/service-launcher-control.ts
  src/providers/service-launcher-beat.ts
  src/providers/launcher-leaving.ts
  src/providers/host-runtime-core.ts
  src/providers/session-shell.ts
  src/providers/session-env.ts
  src/providers/host-fix-core.ts
  src/providers/claude-install-core.ts
  src/providers/claude-download-core.ts
  src/providers/dtach-build-core.ts
  src/providers/claude-check-core.ts
  src/providers/fs-ls-core.ts
  src/providers/fs-find-core.ts
  src/providers/credential-files-core.ts
  src/providers/replica-sync-gz.ts
  src/providers/trigger-unsent-checks.ts
  src/providers/trigger-kept-slot.ts
  src/providers/claude-session-argv.ts
  src/providers/turn-snapshot-core.ts
  src/lib/leader-home-gate.ts
  src/providers/turn-guard-core.ts
  src/providers/git-attribution-core.ts
  src/providers/git-commit-core.ts
  src/providers/offline-host-core.ts
  src/core/sessions/notice-of-said.ts
  src/core/sessions/stream-kept-replies.ts
  src/providers/host-slice-delta-core.ts
  src/providers/opened-requests-core.ts
  src/providers/leader-had-core.ts
  src/core/task-create-key.ts
  src/replica/away-create-fields.ts
  src/providers/one-start-core.ts
  src/ops/close-call.ts
  src/ops/arg-hints.ts
  src/ops/arg-renames.ts
  src/providers/offline-journal-core.ts
  src/providers/host-journal-core.ts
  src/core/peers/envelope-kit.ts
  src/core/sessions/send-rules.ts
  src/providers/leader-core.ts
  src/providers/walnut-scope-core.ts
  src/providers/served-walnuts-core.ts
  src/providers/gateway-identity-core.ts
  src/providers/held-catalogs-core.ts
  src/providers/live-settings-core.ts
  src/providers/session-act-core.ts
  src/providers/session-control-core.ts
  src/providers/session-stop-facts.ts
  src/providers/turn-moves-core.ts
  src/providers/offline-search-core.ts
  src/providers/offline-board-core.ts
  src/lib/memory-doc-name.ts
  src/providers/host-replica-core.ts
  src/providers/attachment-copy-core.ts
  src/providers/follower-reads-core.ts
  src/providers/follower-gateway-core.ts
  src/core/leader/not-taken-why.ts
  src/providers/away-host-answers-core.ts
  src/providers/wait-hand-core.ts
  src/providers/host-call-token-core.ts
  src/providers/host-call-client-core.ts
  src/providers/follower-trigger-delivery-core.ts
  src/providers/host-server-core.ts
  src/providers/daemon-standby-watch.ts
  src/providers/standby-watch-files.ts
  src/providers/daemon-handed-over-sweep.ts
  src/providers/plugin-jobs-core.ts
  src/providers/plugin-job-harness.ts
  src/providers/plugin-job-door.ts
  src/providers/stream-relay-core.ts
  src/providers/hub-forward-core.ts
  src/providers/pty-stream-core.ts
  src/lib/link-window.ts
  src/providers/feature-relay-core.ts
  src/providers/host-resume-core.ts
  src/providers/cli-owner-core.ts
  src/providers/cli-argv-files-core.ts
  src/providers/host-start-core.ts
  src/providers/start-places.ts
  src/providers/follower-entry-core.ts
  src/providers/leader-start-core.ts
  src/providers/start-given-core.ts
  src/providers/unled-calls-core.ts
  src/providers/held-sends-core.ts
  src/providers/file-pool-deadline.ts
  src/providers/registry-writer-core.ts
  src/providers/log-appender-core.ts
  src/providers/state-file-writer-core.ts
  src/binary/service-entry.ts
  src/providers/stop-followers.ts
  src/binary/service-mode.ts
  src/binary/service-mode-lock.ts
  src/binary/service-mode-update.ts
  src/binary/service-start-hooks.ts
  src/binary/service-lead-ready.ts
  src/providers/service-roles.ts
  src/providers/clock-host-start-core.ts
  src/core/sessions/open-items-text.ts
  src/core/human-inbox/letter-check.ts
  src/core/sessions/agent-memory-room.ts
  src/core/routines/trigger-label.ts
  src/core/routines/trigger-watches.ts
  src/core/routines/host-trigger-target.ts
  src/providers/git-diff-core.ts
  src/providers/caller-proof-core.ts
  src/providers/socket-peer-pid.ts
  src/providers/proc-start-time.ts
  src/providers/bridge-uplink-core.ts
  src/providers/workspace-core.ts
  src/providers/workspace-fresh-base.ts
  src/providers/checkout-share.ts
  src/providers/checkout-share-run.ts
  src/providers/line-fate-core.ts
  src/providers/waiting-lines-core.ts
  src/providers/stream-lean-tail-core.ts
  src/providers/engine-direct.ts
  src/providers/engine-direct-capability.ts
  src/providers/acp-permission-option.ts
  src/providers/marker-find-core.ts
  src/providers/replica-logs-core.ts
  src/providers/transfer-core.ts
  src/providers/write-part-frame.ts
  src/providers/frame-chunks.ts
  src/providers/transfer-pack-core.ts
  src/providers/transfer-stays-core.ts
  src/providers/transfer-refs-core.ts
  src/lib/secret-names.ts
  src/providers/host-facts-core.ts
  src/providers/host-vitals-core.ts
  src/lib/tunnel-daemon-dir.ts
  src/providers/old-programs-core.ts
  src/providers/desktop-update-core.ts
  src/providers/stream-compact-core.ts
  src/providers/stream-copies-core.ts
  src/providers/transcript-retention.ts
  src/providers/stream-fold-core.ts
  src/providers/oneshot-core.ts
  src/providers/user-line-images-core.ts
  src/providers/network-cause-core.ts
  src/providers/daemon-signal-audit.ts
  src/core/types.ts
  src/core/experimental.ts
  src/core/inbox-project.ts
  src/lib/git-env.ts
  src/providers/path-ref-parse.ts
  src/providers/host-runtime-types.ts
  src/providers/codex-outside-core.ts
  src/providers/claude-outside-core.ts
  # The mark of a locked or hidden note, which the host replica and offline host copies read, and the text
  # helpers a daemon bundle imports.
  src/core/notes/locked-note.ts
  src/core/notes/locked-note-format.ts
  src/utils/format.ts
  # The rule that keeps a code or a password out of a snippet, a title or a summary the daemon makes.
  src/core/credential-text.ts
  src/core/approvals/cli-core.ts
  src/core/approvals/cli-ask-again.ts
  src/core/approvals/cli-token.ts
  src/core/approvals/digest.ts
  src/core/approvals/types.ts
  src/core/browser-control/browser-cli.ts
  src/core/browser-control/gone-words.ts
  src/core/browser-control/page-frame.ts
  src/core/browser-control/sign-in-end-words.ts
  src/core/op-cards.ts
  src/core/vault/pass-cli.ts
  src/lib/tool-use-id.ts
  src/lib/wait-through-restart.ts
  src/lib/worker-census.ts
  src/providers/replica-sync-gz.ts
  src/providers/tool-call-output.ts
  src/providers/trigger-unsent-checks.ts
  src/providers/trigger-kept-slot.ts
  src/core/hosts/mac-places.ts
  src/providers/leader-restart-hold.ts
  src/providers/service-log-trim.ts
  # The transcript read guard the ACP worker gives Codex and pi (acp-transcript-guard.ts).
  src/providers/acp-transcript-guard.ts
  src/providers/transcript-read-guard-hook.ts
  src/providers/transcript-read-guard-awk.ts
  src/providers/conversation-stores.ts
  src/providers/tmp-path-awk.ts
  src/providers/hook-files.ts
  src/data/pi/transcript-guard-extension.ts
)

# sha256 of daemon source files, per-file path + NUL + content + NUL, then
# truncated to 12 hex chars (48 bits) — enough uniqueness for this small file
# set, short in logs. The NUL separators prevent boundary collisions between
# files (shifting bytes between file A and B should yield a different hash).
#
# Keep in sync with daemon-version-check.ts:computeExpectedDaemonVersion().
# Both must hash the SAME bytes in the SAME order.
#
# One process reads them all: a `cat` for each of the 470 files took 10 to 70 s on a busy Mac,
# twice in every deploy (2026-12-24).
HASH=$(printf '%s\n' "${SOURCES[@]}" | "$BUN" -e '
  const fs = require("node:fs")
  const hash = require("node:crypto").createHash("sha256")
  for (const f of fs.readFileSync(0, "utf8").split("\n").filter(Boolean)) {
    // Fail loudly if a source file is missing.
    if (!fs.existsSync(f)) { console.error(`build-daemon.sh: missing source file: ${f}`); process.exit(1) }
    hash.update(`${f}\0`).update(fs.readFileSync(f)).update("\0")
  }
  console.log(hash.digest("hex").slice(0, 12))
')
VERSION="walnut-daemon-${HASH}"
# WALNUT_DAEMON_SIDECARS_ONLY=1 builds only the JS artifacts below (ACP worker and
# adapters) into WALNUT_DAEMON_OUTDIR, without the three compiled daemons or
# dtach: the compiled Walnut file runs its own daemon (scripts/build-binary.mjs).
OUTDIR="${WALNUT_DAEMON_OUTDIR:-dist/daemon-binaries}"
SIDECARS_ONLY="${WALNUT_DAEMON_SIDECARS_ONLY:-0}"
mkdir -p "$OUTDIR"

if [ "$SIDECARS_ONLY" != 1 ]; then
# An ACP-files-only build's marker describes no binary: a full build leaves none
# behind (daemon-version-check.ts read a stale one as drift on every boot).
rm -f "$OUTDIR/daemon.version" "$OUTDIR/.version-guard-gave-up"
echo "Building daemon binaries (version: $VERSION)..."

bun_compile --target=bun-linux-x64 --minify \
  --define "process.env.DAEMON_VERSION='$VERSION'" \
  --outfile "$OUTDIR/daemon-linux-x64" \
  src/providers/daemon-standalone.ts src/providers/history-ready-worker.ts
echo "$VERSION" > "$OUTDIR/daemon-linux-x64.version"

bun_compile --target=bun-linux-arm64 --minify \
  --define "process.env.DAEMON_VERSION='$VERSION'" \
  --outfile "$OUTDIR/daemon-linux-arm64" \
  src/providers/daemon-standalone.ts src/providers/history-ready-worker.ts
echo "$VERSION" > "$OUTDIR/daemon-linux-arm64.version"

bun_compile --target=bun-darwin-arm64 --minify \
  --define "process.env.DAEMON_VERSION='$VERSION'" \
  --outfile "$OUTDIR/daemon-darwin-arm64" \
  src/providers/daemon-standalone.ts src/providers/history-ready-worker.ts
# Walnut's own fixed Mach-O UUID and identifier, so a Mac's Local Network choice
# for the daemon survives its updates (scripts/lib/macho-identity.mjs).
"$BUN" scripts/lib/macho-identity.mjs stamp "$OUTDIR/daemon-darwin-arm64" daemon-darwin-arm64 --where-signable
echo "$VERSION" > "$OUTDIR/daemon-darwin-arm64.version"

# The same daemon as a module a built server loads to run it in its own process (experiment
# in_process_daemon, src/providers/in-process-daemon.ts): plain ESM for Bun, not compiled, with
# its history-ready worker beside it. The compiled Walnut file carries its own and needs none.
rm -rf "$OUTDIR/daemon-runtime"
"$BUN" build --target=bun --format=esm --minify \
  --define "process.env.DAEMON_VERSION='$VERSION'" \
  --outdir "$OUTDIR/daemon-runtime" \
  src/providers/daemon-standalone.ts src/providers/history-ready-worker.ts
echo "$VERSION" > "$OUTDIR/daemon-runtime/daemon-standalone.js.version"
fi

# ACP worker artifact — a plain JS bundle (NOT bun-compiled): the daemon spawns
# it with the system `node`, and one bundle serves every platform.
"$BUN" build --minify --target=node \
  --outfile "$OUTDIR/acp-worker.js" \
  src/providers/acp-worker/worker-main.ts
echo "$VERSION" > "$OUTDIR/acp-worker.js.version"

# What the compiled walnut file carries so a host runs ACP engines itself
# (src/providers/acp-host-artifacts.ts ACP_HOST_FILES). The worker gets its own
# name: the compiled walnut file keeps a placeholder at acp-worker.js
# (src/binary/bundled-modules.ts). codex-acp is one self-contained ESM file; with
# CODEX_PATH set it needs nothing else.
cp "$OUTDIR/acp-worker.js" "$OUTDIR/acp-worker.mjs"
cp node_modules/@agentclientprotocol/codex-acp/dist/index.js "$OUTDIR/codex-acp.mjs"
cp node_modules/@agentclientprotocol/codex-acp/LICENSE "$OUTDIR/codex-acp.LICENSE"

if [ "$SIDECARS_ONLY" = 1 ]; then
  echo "$VERSION" > "$OUTDIR/daemon.version"
  echo "Done. Daemon ACP files (version: $VERSION) in $OUTDIR"
  exit 0
fi

# Prebuilt dtach for the session terminal, so a Mac without the Command Line Tools
# still gets a persistent shell (the tarball ships it; the big daemon binaries it
# sits next to do not). No compiler means one info line and no prebuilt, never a
# failed build: the terminal still compiles dtach on demand.
bash scripts/build-dtach.sh "$OUTDIR" \
  || echo "build-daemon.sh: the prebuilt dtach step failed; continuing (the terminal compiles dtach on demand)." >&2

# walnut-net, the host network connector the daemon runs (net-core.ts), for this
# machine, only on request (WALNUT_BUILD_NET=1, needs cargo): a daemon without one
# downloads the pinned release build the first time it is asked (net-binary.ts).
if [ "${WALNUT_BUILD_NET:-0}" = 1 ]; then
  bash scripts/build-walnut-net.sh \
    || echo "build-daemon.sh: the walnut-net step failed; continuing (the daemon downloads its release build)." >&2
fi

# The budget E2Es (tests/e2e/session-budget*.test.ts) run these artifacts only as this
# build made them: the manifest names their hashes and the sources' version. An ACP-files-only
# build, a machine whose daemon binary this build does not make, or a tree without the
# tests (a published package), writes none.
HOST_DAEMON="daemon-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed -e 's/aarch64/arm64/' -e 's/x86_64/x64/')"
if [ "$SIDECARS_ONLY" != 1 ] && [ -f "$OUTDIR/$HOST_DAEMON.version" ] && [ -f tests/e2e/fixtures/budget-artifacts.ts ]; then
  # It reads no data folder; code given with -e names one all the same (src/lib/unnamed-home.ts).
  OPEN_WALNUT_HOME="$OUTDIR/no-home" BUDGET_MANIFEST_DIR="$OUTDIR" "$BUN" -e "const m = await import('./tests/e2e/fixtures/budget-artifacts.ts'); m.writeBudgetManifest(process.env.BUDGET_MANIFEST_DIR)" \
    || echo "build-daemon.sh: the budget E2E manifest was not written; those tests will say so." >&2
fi

# Invalidate stale .gz caches — DaemonConnection.deployBinary reuses them
# if present, which would ship an old binary under a new version label.
rm -f "$OUTDIR"/daemon-linux-*.gz

echo "Done. Binaries:"
ls -lh "$OUTDIR"/daemon-*
ls -lh "$OUTDIR"/dtach-* 2>/dev/null || true
ls -lh "$OUTDIR"/walnut-net-* 2>/dev/null || true
