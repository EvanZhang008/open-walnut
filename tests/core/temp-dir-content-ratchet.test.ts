/**
 * No new place for a person's content under a temp dir (2026-12-17: a reboot emptied /tmp and every
 * picture a person had sent was gone, though the messages that carry them were kept).
 *
 * Every code line of src/ that names a temp place (`os.tmpdir()`, `tmpdir()`, `LOG_DIR`,
 * `SHARED_DAEMON_DIR`, `TMPDIR`, or a `'/tmp`, `/var/tmp`, `/private/tmp` or `/dev/shm` literal;
 * comments and the import and re-export statements are not code, but a line that is only an
 * identifier such as `LOG_DIR,` inside a call or an object is) is counted per
 * file and must be in the table below with a reason it may be lost. A new line, or a new file, fails
 * until someone states why what it stores may be lost at a reboot, or keeps it in the kept dirs
 * (src/core/kept-sent-files.ts for what a person sent, src/lib/kept-log-dir.ts for logs).
 *
 * The table is keyed by file, not by line: it has over 200 lines, past what a list of lines can
 * stay readable at, and a line moves with every edit. A NEW FILE that names a temp place fails
 * until it has a row. The count is held only for the files that choose or name the places
 * themselves (WHY.PLACES: the constants, the dir choice): a new place for content is a new line
 * there, so one more or one fewer line in them fails until someone looked at it. In every other
 * file the count is what it was when its row was written: another line in a file whose use of a
 * temp place is already stated (one more throwaway dir, one more probe) lands without a stop.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** The reasons a place under a temp dir may lose what it stores at a reboot. */
const WHY = {
  PLACES: "chooses or names the places themselves (the dir choice, the constants, the logger, a replica's claim, the docs of them); nothing a person sent",
  ISOLATION: "a guard that keeps a test or an isolated server out of the real places, or names the production dirs it must not touch; it stores nothing",
  READS: "only reads or reports a temp place (a probe, a lookup of stream files, a disk check, a log dir named in a prompt); it stores nothing",
  DIAG: "diagnostics of the server written to the scratch log dir (heap snapshots, stall profiles, a test's exit log); made again, never what a person sent",
  THROWAWAY: "a throwaway dir or file made for one job and removed after it (a build, a probe, a smoke test, an index, a sweep of its own leftovers)",
  CACHE: "a cache or a copy of data that is read again from its source when it is missing (the models list, commit lookups, a runtime tree, a tool's own over-long answer removed after 24 h, spilled argument files)",
  LIVE: "a socket, a lock or a marker that only lives while its process does",
  RECOGNISES: "recognises or lists temp paths (a guard, a hook, a filter, an allowed-roots list); it stores nothing",
  CWD: "a working directory for a child process that needs any directory; what it writes there is its own scratch",
  CHILDHOME: "a home dir handed to a short child process whose environment has none (a probe that only needs one to exist); what it writes there is its own scratch",
  ENV: "passes the TMPDIR variable through to a child's environment or reads it; it stores nothing",
  HOOKFILES: "a hook script's own small working files in the temp dir (a program copy, a marker or a throwaway log), made again when missing",
  REMOTE: "names the remote host's copy of a file that was sent; the original stays in the kept dir on this machine",
  STAGING: "a staging copy for a session on another host: it is uploaded to the same path there and the host's copy is the one its session reads; a launch on this machine spills into the kept pastes dir",
} as const

/** File -> [code lines that name a temp place, why every one of them may be lost]. */
const ALLOWED: Record<string, [number, string]> = {
  'src/binary/runtime-tree.ts': [2, WHY.CACHE],
  'src/binary/selftest.ts': [1, WHY.THROWAWAY],
  'src/commands/ephemeral-disk.ts': [1, "probes whether the temp dir clones, as the copy does, to size a test server's disk reservation; the probe file goes at once"],
  'src/commands/ephemeral-exit-record.ts': [1, WHY.DIAG],
  'src/commands/ephemeral-registry.ts': [3, "looks up the registry of ephemeral servers in the candidate temp dirs; it stores nothing"],
  'src/commands/web-ephemeral.ts': [1, WHY.THROWAWAY],
  'src/commands/web.ts': [2, WHY.PLACES],
  'src/constants.ts': [10, WHY.PLACES],
  'src/core/ai/ai-run.ts': [1, WHY.CWD],
  'src/core/backup/restore-drill-boot.ts': [1, WHY.THROWAWAY],
  'src/core/backup/restore-drill-runtime.ts': [1, WHY.THROWAWAY],
  'src/core/backup/restore-drill.ts': [2, WHY.THROWAWAY],
  'src/core/cloud-setup/providers/aws.ts': [1, WHY.THROWAWAY],
  'src/core/cloud-setup/providers/cli-exec.ts': [1, "a throwaway dir for one CLI run, removed after it"],
  'src/core/companion-build/box-smoke.ts': [1, WHY.THROWAWAY],
  'src/core/companion-build/box.ts': [1, WHY.ENV],
  'src/core/expose/install-cli.ts': [1, WHY.CWD],
  'src/core/file-pool-watch.ts': [1, WHY.CHILDHOME],
  'src/core/health-monitor/fix-task.ts': [1, WHY.READS],
  'src/core/helper-build.ts': [1, WHY.RECOGNISES],
  'src/core/history-remote/store.ts': [1, WHY.THROWAWAY],
  'src/core/home-manifest/doc-table.ts': [2, WHY.PLACES],
  'src/core/host-server/host-file-build.ts': [1, WHY.CWD],
  'src/core/host-server/host-file.ts': [2, WHY.THROWAWAY],
  'src/core/hosts/host-status.ts': [1, WHY.READS],
  'src/core/hosts/local-readiness.ts': [1, WHY.READS],
  'src/core/human-inbox/walnut-letters/offline-conflict.ts': [1, WHY.RECOGNISES],
  'src/core/leader/switch/side.ts': [1, WHY.ENV],
  'src/core/login-session.ts': [1, WHY.CWD],
  'src/core/mcp-servers/env.ts': [1, WHY.ENV],
  'src/core/net/net-join-script.ts': [2, "a join script's throwaway install and update logs (mktemp), for the one run"],
  'src/core/observability/bug-report.ts': [1, WHY.READS],
  'src/core/observability/bundle.ts': [4, WHY.READS],
  'src/core/observability/kept-logs.ts': [4, "the keeper of the kept logs: it moves what the scratch log dir holds into the kept log dir and leaves links behind"],
  'src/core/observability/memory-ledger.ts': [1, WHY.DIAG],
  'src/core/remote-sync-isolation.ts': [2, WHY.ISOLATION],
  'src/core/search/semantic-default.ts': [1, WHY.READS],
  'src/core/self-update/startup-relaunch.ts': [1, "a ready marker file a relaunch waits for, gone when the process is"],
  'src/core/session-changes.ts': [1, WHY.RECOGNISES],
  'src/core/session-history.ts': [1, WHY.RECOGNISES],
  'src/core/session-prompt-gate.ts': [1, "reads a last-known-good build marker file from the temp dir to decide a start; it stores nothing"],
  'src/core/session-reconcile.ts': [2, WHY.READS],
  'src/core/sessions/quick-start-spill.ts': [1, WHY.STAGING],
  'src/core/slow-call-sampler.ts': [1, WHY.DIAG],
  'src/core/stall-recorder.ts': [1, WHY.DIAG],
  'src/core/store-format-probe.ts': [2, WHY.THROWAWAY],
  'src/core/stt/audio-convert.ts': [1, "a throwaway conversion file for one transcription, removed after it"],
  'src/core/stt/engine-whisper-server.ts': [1, WHY.THROWAWAY],
  'src/core/stt/mic-record.ts': [1, "the wav of one dictation, transcribed and then removed; the text is what is kept"],
  'src/core/test-claude-guard.ts': [2, WHY.ISOLATION],
  'src/core/time-tracking/screentime-reader.ts': [2, "a throwaway copy of a system database read once, and a lookup of the system's user cache dir"],
  'src/integrations/git-bundle-client.ts': [1, WHY.THROWAWAY],
  'src/integrations/git-maintenance.ts': [1, WHY.THROWAWAY],
  'src/integrations/git-sync.ts': [1, WHY.THROWAWAY],
  'src/lib/cli-private-tmp.ts': [2, "a private temp dir for one CLI run, with TMPDIR pointed at it, removed after it"],
  'src/lib/daemon-dir.ts': [19, WHY.PLACES],
  'src/lib/demo-terminal-dir.ts': [1, WHY.PLACES],
  'src/lib/github-commit-check.ts': [1, WHY.CACHE],
  'src/lib/tool-answer-fit.ts': [2, WHY.CACHE],
  'src/pods/agent-sandbox.ts': [1, "mounts the pod's own /tmp read only into its second container, which looks there for the marker src/pods/quiet.ts names; it stores nothing"],
  'src/pods/quiet.ts': [1, "names the marker a pod's Walnut server writes every few seconds while nothing runs in the pod; missing, it reads as at work, and it is made again"],
  'src/logging/logger.ts': [10, "the server's own logger: today's day log and the links to the kept day logs are in the scratch log dir, and older days are moved into the kept log dir (kept-logs.ts)"],
  'src/logging/terminal-sink.ts': [1, WHY.THROWAWAY],
  'src/ops/executor.ts': [1, WHY.ENV],
  'src/ops/work.ts': [1, WHY.ENV],
  'src/providers/acp-session-history.ts': [1, WHY.READS],
  'src/providers/acp-transcript-guard.ts': [1, WHY.RECOGNISES],
  'src/providers/claude-install-core.ts': [1, WHY.THROWAWAY],
  'src/providers/cli-export-brake.ts': [1, WHY.RECOGNISES],
  'src/providers/codex-app-server/launch.ts': [1, WHY.CACHE],
  'src/providers/daemon-boot-proof.ts': [3, WHY.THROWAWAY],
  'src/providers/daemon-changes.ts': [1, WHY.THROWAWAY],
  'src/providers/daemon-connection.ts': [1, WHY.PLACES],
  'src/providers/daemon-fs-write.ts': [1, WHY.RECOGNISES],
  'src/providers/daemon-ownership.ts': [1, WHY.PLACES],
  'src/providers/daemon-service-config.ts': [1, "compares the dir a boot service's config names with the shared one, to tell which service runs there; it stores nothing"],
  'src/providers/daemon-service-dir-move.ts': [2, "finds a boot service's config that still names the shared dir and makes it name the home one; it stores nothing in the shared dir"],
  'src/providers/daemon-service-launchd.ts': [4, WHY.THROWAWAY],
  'src/providers/daemon-service-update.ts': [1, WHY.THROWAWAY],
  // One of them only finds the account's compiler cache folder, beside the temp dir macOS gives it (xcodeCacheDirs).
  'src/providers/daemon-standalone.ts': [6, WHY.PLACES],
  'src/providers/daemon-start-cmd.ts': [2, WHY.PLACES],
  'src/providers/daemon-trial-cmd.ts': [2, WHY.THROWAWAY],
  'src/providers/daemon-update-probation.ts': [1, WHY.LIVE],
  'src/providers/daemon-update-shell.ts': [1, WHY.LIVE],
  'src/providers/daemon-update-tail.ts': [1, WHY.READS],
  'src/providers/daemon-update-staging.ts': [1, WHY.THROWAWAY],
  'src/providers/daemon-update-standin.ts': [1, WHY.ENV],
  'src/providers/dtach-build-core.ts': [1, WHY.THROWAWAY],
  'src/providers/ephemeral-session-gate.ts': [1, WHY.RECOGNISES],
  'src/providers/gateway-core.ts': [2, WHY.PLACES],
  'src/providers/git-command-awk.ts': [2, WHY.RECOGNISES],
  'src/providers/git-commit-core.ts': [1, WHY.THROWAWAY],
  'src/providers/host-exec-matcher.ts': [1, WHY.ENV],
  'src/providers/host-runtime-core.ts': [1, WHY.ENV],
  'src/providers/inline-subagent.ts': [1, WHY.CWD],
  'src/providers/local-daemon-service.ts': [1, WHY.LIVE],
  'src/providers/micro-claude-warm.ts': [2, WHY.CWD],
  'src/providers/net-control.ts': [1, WHY.LIVE],
  'src/providers/old-programs-core.ts': [1, WHY.READS],
  'src/providers/outbound-attachments.ts': [1, WHY.REMOTE],
  'src/providers/pty-stream-core.ts': [1, WHY.ENV],
  'src/providers/pw-noactivate-core.ts': [1, "the base dir of a small playwright wrapper, made again when missing"],
  'src/providers/remote-daemon-dir.ts': [2, WHY.PLACES],
  'src/providers/remote-isolation.ts': [2, WHY.ISOLATION],
  'src/providers/screen-gate.ts': [1, WHY.LIVE],
  'src/providers/secrets-core.ts': [1, WHY.ENV],
  'src/providers/service-launcher-script.ts': [1, "the service's heartbeat in memory, beside the one on the disk: it only says the running server is alive, and a new start makes its own"],
  'src/providers/service-set.ts': [2, WHY.PLACES],
  'src/providers/shell-split-awk.ts': [1, WHY.RECOGNISES],
  'src/providers/ssh-control-master.ts': [3, WHY.LIVE],
  'src/providers/stop-unanswered-hook.ts': [1, WHY.HOOKFILES],
  'src/providers/stream-lane.ts': [1, WHY.READS],
  'src/providers/stream-relay-core.ts': [1, WHY.READS],
  'src/providers/subagent-wait-hook.ts': [1, WHY.HOOKFILES],
  'src/providers/task-dir-inspect.ts': [1, WHY.RECOGNISES],
  'src/providers/tmp-path-awk.ts': [1, WHY.RECOGNISES],
  'src/providers/turn-snapshot-core.ts': [1, WHY.THROWAWAY],
  'src/providers/vscode-server-core.ts': [1, WHY.THROWAWAY],
  'src/providers/walnut-mcp-stdio.ts': [1, WHY.CACHE],
  'src/providers/wn-cli.ts': [1, WHY.CACHE],
  'src/providers/workspace-core.ts': [1, WHY.RECOGNISES],
  'src/providers/user-data-export-guard-hook.ts': [1, WHY.RECOGNISES],
  'src/providers/user-data-export-rules.ts': [1, WHY.RECOGNISES],
  'src/replica/boot-guard.ts': [2, WHY.ISOLATION],
  'src/utils/compact-inject.ts': [1, WHY.CWD],
  'src/utils/rehearsal-offline.ts': [1, "compares a path's two spellings on a Mac with a rehearsal's root, by name; it stores nothing"],
  'src/utils/user-file-lock.ts': [1, "decides where a lock file for a user-edited file goes: a file inside the data home, the log dir or the daemon dir keeps its own lock beside it, any other path gets a lock under the data home; it recognises the roots and stores nothing"],
  'src/web/connect-door.ts': [1, WHY.LIVE],
  'src/web/handover/protocol.ts': [1, WHY.LIVE],
  'src/web/routes/file-content.ts': [4, WHY.RECOGNISES],
  'src/web/routes/file-ops.ts': [4, WHY.RECOGNISES],
  'src/web/routes/notifications.ts': [1, WHY.READS],
  'src/web/routes/sessions.ts': [1, WHY.READS],
  'src/web/routes/stt-compare.ts': [1, WHY.RECOGNISES],
  'src/web/server.ts': [4, "the exit trace's scratch path (the kept trace is in the state dir, kept-logs.ts) and a check whether the data home is a test home; it stores nothing a person sent"],
  'src/web/terminal/dtach-provision.ts': [1, WHY.THROWAWAY],
  'src/web/terminal/host-shell.ts': [1, WHY.THROWAWAY],
  'src/web/terminal/spawn.ts': [1, WHY.LIVE],
  'src/web/terminal/terminal-route.ts': [1, WHY.LIVE],
}

const TOKEN = /\bos\.tmpdir\(\)|\btmpdir\(\)|(?<![A-Za-z_])LOG_DIR\b|\bSHARED_DAEMON_DIR\b|\bTMPDIR\b|['"`]\/(?:tmp|var\/tmp|private\/tmp|dev\/shm)\b/
const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
/** An import or re-export statement, however many lines long, made empty (its line breaks stay). */
const stripImports = (t: string): string => t.replace(
  /^[ \t]*(?:import|export)\s+(?:type\s+)?[\w\s{},*$]*?\bfrom\s+['"][^'"]+['"]/gm,
  (m) => m.replace(/[^\n]/g, ''),
)

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.(?:ts|tsx|mts|cts)$/.test(name)) out.push(full)
  }
  return out
}

/** The lines of src/ that name a temp place, per file. */
function tempHits(): Map<string, string[]> {
  const hits = new Map<string, string[]>()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const lines = stripImports(stripComments(readFileSync(file, 'utf8'))).split('\n').filter((l) => TOKEN.test(l))
    if (lines.length > 0) hits.set(path.relative(ROOT, file), lines.map((l) => l.trim()))
  }
  return hits
}

describe('a place for a person\'s content under a temp dir is stated, not slipped in', () => {
  const hits = tempHits()

  it('every file that names a temp place is in the table, and the files that choose the places have the number of lines the table says', () => {
    const counts = Object.fromEntries([...hits].map(([file, lines]) => [file, lines.length]))
    const table = Object.fromEntries(Object.entries(ALLOWED).map(([file, [n]]) => [file, n]))
    const unlisted = Object.keys(counts).filter((f) => !(f in table))
    expect(unlisted, `a new place under a temp dir: say in ALLOWED why what it stores may be lost at a reboot, or keep it (core/kept-sent-files.ts). Lines: ${JSON.stringify(unlisted.map((f) => hits.get(f)))}`).toEqual([])
    // The files that choose or name the places are held to their count; a row of theirs for code that is gone fails too.
    const places = (f: string) => ALLOWED[f]?.[1] === WHY.PLACES
    const changed = Object.keys(table).filter((f) => places(f) && (counts[f] ?? 0) !== table[f]).map((f) => `${f}: ${counts[f] ?? 0} lines, the table says ${table[f]}`)
    expect(changed, 'the lines that name a temp place changed in a file that chooses the places: look at each one (a new place for what a person sent belongs in the kept dirs), then fix the count').toEqual([])
  })

  it('every reason is a sentence of its own', () => {
    for (const [file, [, why]] of Object.entries(ALLOWED)) expect(why.length, file).toBeGreaterThan(30)
  })

  it('what a person sent, the pictures and the pastes, is never named from a temp place in the files that save it', () => {
    for (const file of ['src/web/routes/images.ts', 'src/web/routes/pastes.ts', 'src/core/answer-pictures.ts', 'src/core/kept-sent-files.ts']) {
      expect(hits.get(file) ?? [], file).toEqual([])
    }
  })
})
