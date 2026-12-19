/**
 * No new place for a person's content under a temp dir (2026-12-17: a reboot emptied /tmp and every
 * picture a person had sent was gone, though the messages that carry them were kept).
 *
 * Every code line of src/ that names a temp place (`os.tmpdir()`, `tmpdir()`, `LOG_DIR`,
 * `SHARED_DAEMON_DIR`, or a `'/tmp` literal; comments and imports are not code) is counted per
 * file and must be in the table below with a reason it may be lost. A new line, or a new file, fails
 * until someone states why what it stores may be lost at a reboot, or keeps it in the kept dirs
 * (src/core/kept-sent-files.ts for what a person sent, src/lib/kept-log-dir.ts for logs).
 *
 * The table is keyed by file with counts, not by line: it has about 190 lines, past what a list
 * of lines can stay readable at, and a line moves with every edit while a file's count does not.
 * A count that went DOWN also fails, so the table never holds a reason for code that is gone.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')

const SCRATCH_PLACES = 'chooses or names the places themselves (the dir choice, the constants, the logger, the isolation guards); nothing a person sent'
const LOGS = 'logs and diagnostics of the server; the logs that matter are kept in the state dir (kept-logs.ts), this is the scratch side'
const THROWAWAY = 'a throwaway dir made for one job and removed after it (a build, a probe, a smoke test, an index)'
const CACHE = 'a cache or an argument spill that is made again when it is missing'
const LIVE_ONLY = 'a socket, a lock or a marker that only lives while its process does'
const RECOGNISES = 'recognises or excludes a temp path (a guard, a hook, a filter) or lists the dirs it protects; it stores nothing'
const WORKING_DIR = 'a working directory for a child process that needs any directory; what it writes there is its own scratch'
const REMOTE_COPY = 'names the remote host\'s copy of a file that was sent; the original stays in the kept dir on this machine'
const KNOWN_GAP = 'KNOWN GAP, found by this ratchet and not fixed with it: a Quick Start message past the inline limit is spilled to /tmp and the session is pointed at the file, so a reboot loses the full text; it belongs in the kept sent files (core/kept-sent-files.ts)'

/** File -> [code lines that name a temp place, why every one of them may be lost]. */
const ALLOWED: Record<string, [number, string]> = {
  'src/binary/runtime-tree.ts': [2, THROWAWAY],
  'src/binary/selftest.ts': [1, THROWAWAY],
  'src/commands/ephemeral-exit-record.ts': [1, LOGS],
  'src/commands/ephemeral-registry.ts': [3, LOGS],
  'src/commands/web-ephemeral.ts': [1, LOGS],
  'src/commands/web.ts': [2, SCRATCH_PLACES],
  'src/constants.ts': [10, SCRATCH_PLACES],
  'src/core/ai/ai-run.ts': [1, WORKING_DIR],
  'src/core/backup/restore-drill-runtime.ts': [1, THROWAWAY],
  'src/core/backup/restore-drill.ts': [1, THROWAWAY],
  'src/core/cloud-setup/providers/aws.ts': [1, THROWAWAY],
  'src/core/cloud-setup/providers/cli-exec.ts': [1, THROWAWAY],
  'src/core/companion-build/box-smoke.ts': [1, THROWAWAY],
  'src/core/expose/install-cli.ts': [1, WORKING_DIR],
  'src/core/health-monitor/fix-task.ts': [1, LOGS],
  'src/core/helper-build.ts': [1, RECOGNISES],
  'src/core/history-remote/store.ts': [1, THROWAWAY],
  'src/core/home-manifest/doc-table.ts': [2, SCRATCH_PLACES],
  'src/core/host-server/host-file-build.ts': [1, THROWAWAY],
  'src/core/host-server/host-file.ts': [2, THROWAWAY],
  'src/core/hosts/host-status.ts': [1, SCRATCH_PLACES],
  'src/core/hosts/local-readiness.ts': [1, SCRATCH_PLACES],
  'src/core/human-inbox/walnut-letters/offline-conflict.ts': [1, RECOGNISES],
  'src/core/login-session.ts': [1, RECOGNISES],
  'src/core/observability/bug-report.ts': [1, LOGS],
  'src/core/observability/bundle.ts': [4, LOGS],
  'src/core/observability/kept-logs.ts': [4, SCRATCH_PLACES],
  'src/core/observability/memory-ledger.ts': [1, LOGS],
  'src/core/remote-sync-isolation.ts': [2, SCRATCH_PLACES],
  'src/core/search/semantic-default.ts': [1, RECOGNISES],
  'src/core/self-update/startup-relaunch.ts': [1, THROWAWAY],
  'src/core/session-changes.ts': [1, RECOGNISES],
  'src/core/session-history.ts': [1, RECOGNISES],
  'src/core/session-prompt-gate.ts': [1, RECOGNISES],
  'src/core/session-reconcile.ts': [2, SCRATCH_PLACES],
  'src/core/sessions/quick-start-spill.ts': [1, KNOWN_GAP],
  'src/core/slow-call-sampler.ts': [1, LOGS],
  'src/core/stall-recorder.ts': [1, LOGS],
  'src/core/store-format-probe.ts': [1, THROWAWAY],
  'src/core/stt/audio-convert.ts': [1, CACHE],
  'src/core/stt/engine-whisper-server.ts': [1, CACHE],
  'src/core/stt/mic-record.ts': [1, THROWAWAY],
  'src/core/test-claude-guard.ts': [2, RECOGNISES],
  'src/core/time-tracking/screentime-reader.ts': [2, THROWAWAY],
  'src/integrations/git-bundle-client.ts': [1, THROWAWAY],
  'src/integrations/git-maintenance.ts': [1, THROWAWAY],
  'src/integrations/git-sync.ts': [1, THROWAWAY],
  'src/lib/cli-private-tmp.ts': [1, CACHE],
  'src/lib/daemon-dir.ts': [12, SCRATCH_PLACES],
  'src/lib/demo-terminal-dir.ts': [1, SCRATCH_PLACES],
  'src/lib/github-commit-check.ts': [1, CACHE],
  'src/lib/tmp-draft-path.ts': [2, RECOGNISES],
  'src/lib/tool-answer-fit.ts': [2, CACHE],
  'src/logging/logger.ts': [10, SCRATCH_PLACES],
  'src/logging/terminal-sink.ts': [1, THROWAWAY],
  'src/providers/acp-session-history.ts': [1, SCRATCH_PLACES],
  'src/providers/acp-transcript-guard.ts': [1, RECOGNISES],
  'src/providers/claude-install-core.ts': [1, THROWAWAY],
  'src/providers/codex-app-server/launch.ts': [1, CACHE],
  'src/providers/daemon-boot-proof.ts': [2, THROWAWAY],
  'src/providers/daemon-changes.ts': [1, CACHE],
  'src/providers/daemon-connection.ts': [1, SCRATCH_PLACES],
  'src/providers/daemon-fs-write.ts': [1, RECOGNISES],
  'src/providers/daemon-ownership.ts': [1, SCRATCH_PLACES],
  'src/providers/daemon-service-launchd.ts': [4, THROWAWAY],
  'src/providers/daemon-service-update.ts': [1, THROWAWAY],
  'src/providers/daemon-standalone.ts': [5, SCRATCH_PLACES],
  'src/providers/daemon-start-cmd.ts': [2, SCRATCH_PLACES],
  'src/providers/daemon-trial-cmd.ts': [1, THROWAWAY],
  'src/providers/daemon-update-probation.ts': [1, LIVE_ONLY],
  'src/providers/daemon-update-shell.ts': [1, LIVE_ONLY],
  'src/providers/daemon-update-staging.ts': [1, THROWAWAY],
  'src/providers/dtach-build-core.ts': [1, THROWAWAY],
  'src/providers/ephemeral-session-gate.ts': [1, RECOGNISES],
  'src/providers/gateway-core.ts': [2, SCRATCH_PLACES],
  'src/providers/git-command-awk.ts': [1, RECOGNISES],
  'src/providers/git-commit-core.ts': [1, THROWAWAY],
  'src/providers/inline-subagent.ts': [1, WORKING_DIR],
  'src/providers/local-daemon-service.ts': [1, LIVE_ONLY],
  'src/providers/micro-claude-warm.ts': [2, WORKING_DIR],
  'src/providers/net-control.ts': [1, LIVE_ONLY],
  'src/providers/org-work-guard-hook.ts': [1, RECOGNISES],
  'src/providers/outbound-attachments.ts': [1, REMOTE_COPY],
  'src/providers/pw-noactivate-core.ts': [1, THROWAWAY],
  'src/providers/remote-daemon-dir.ts': [2, SCRATCH_PLACES],
  'src/providers/remote-isolation.ts': [2, SCRATCH_PLACES],
  'src/providers/screen-gate.ts': [1, LIVE_ONLY],
  'src/providers/service-set.ts': [2, SCRATCH_PLACES],
  'src/providers/ssh-control-master.ts': [3, LIVE_ONLY],
  'src/providers/stream-lane.ts': [1, SCRATCH_PLACES],
  'src/providers/stream-relay-core.ts': [1, SCRATCH_PLACES],
  'src/providers/task-dir-inspect.ts': [1, RECOGNISES],
  'src/providers/tmp-path-awk.ts': [1, RECOGNISES],
  'src/providers/tmp-write-note-hook.ts': [3, RECOGNISES],
  'src/providers/turn-snapshot-core.ts': [1, THROWAWAY],
  'src/providers/vscode-server-core.ts': [1, THROWAWAY],
  'src/providers/walnut-mcp-stdio.ts': [1, CACHE],
  'src/providers/wn-cli.ts': [1, CACHE],
  'src/providers/workspace-core.ts': [1, RECOGNISES],
  'src/replica/boot-guard.ts': [2, SCRATCH_PLACES],
  'src/utils/compact-inject.ts': [1, WORKING_DIR],
  'src/utils/user-file-lock.ts': [1, LOGS],
  'src/web/connect-door.ts': [1, LIVE_ONLY],
  'src/web/handover/protocol.ts': [1, LIVE_ONLY],
  'src/web/routes/file-content.ts': [4, RECOGNISES],
  'src/web/routes/file-ops.ts': [4, RECOGNISES],
  'src/web/routes/notifications.ts': [1, LOGS],
  'src/web/routes/sessions.ts': [1, LOGS],
  'src/web/routes/stt-compare.ts': [1, RECOGNISES],
  'src/web/server.ts': [4, LOGS],
  'src/web/terminal/dtach-provision.ts': [1, THROWAWAY],
  'src/web/terminal/host-shell.ts': [1, THROWAWAY],
  'src/web/terminal/spawn.ts': [1, LIVE_ONLY],
  'src/web/terminal/terminal-route.ts': [1, LIVE_ONLY],
}

const TOKEN = /\bos\.tmpdir\(\)|\btmpdir\(\)|(?<![A-Za-z_])LOG_DIR\b|\bSHARED_DAEMON_DIR\b|['"`]\/tmp\b/
const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')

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
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n').filter((l) => (
      TOKEN.test(l) && !/^\s*import\b/.test(l) && !/^\s*[A-Za-z_]+,?\s*$/.test(l) // not an import, nor one name of a multi-line one
    ))
    if (lines.length > 0) hits.set(path.relative(ROOT, file), lines.map((l) => l.trim()))
  }
  return hits
}

describe('a place for a person\'s content under a temp dir is stated, not slipped in', () => {
  const hits = tempHits()

  it('every file that names a temp place is in the table, with the number of lines it has', () => {
    const counts = Object.fromEntries([...hits].map(([file, lines]) => [file, lines.length]))
    const table = Object.fromEntries(Object.entries(ALLOWED).map(([file, [n]]) => [file, n]))
    const unlisted = Object.keys(counts).filter((f) => !(f in table))
    expect(unlisted, `a new place under a temp dir: say in ALLOWED why what it stores may be lost at a reboot, or keep it (core/kept-sent-files.ts). Lines: ${JSON.stringify(unlisted.map((f) => hits.get(f)))}`).toEqual([])
    const changed = Object.keys(counts).filter((f) => counts[f] !== table[f]).map((f) => `${f}: ${counts[f]} lines, the table says ${table[f]}`)
    expect(changed, 'the lines that name a temp place changed: look at each one, then fix the count').toEqual([])
    expect(Object.keys(table).filter((f) => !(f in counts)), 'a file in the table that names no temp place any more').toEqual([])
  })

  it('every reason is a sentence of its own, and the known gap says so', () => {
    for (const [file, [, why]] of Object.entries(ALLOWED)) expect(why.length, file).toBeGreaterThan(30)
    expect(Object.entries(ALLOWED).filter(([, [, why]]) => why === KNOWN_GAP).map(([f]) => f)).toEqual(['src/core/sessions/quick-start-spill.ts'])
  })

  it('what a person sent, the pictures and the pastes, is never named from a temp place in the files that save it', () => {
    for (const file of ['src/web/routes/images.ts', 'src/web/routes/pastes.ts', 'src/core/answer-pictures.ts', 'src/core/kept-sent-files.ts']) {
      expect(hits.get(file) ?? [], file).toEqual([])
    }
  })
})
