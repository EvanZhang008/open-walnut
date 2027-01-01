/**
 * Every clock in the server either has a heartbeat (src/core/watch-guard/loops.ts watchLoop), so it is
 * found when it hangs, stops or fails every time, or is listed here with what it does instead of
 * telling someone. A new clock that is neither fails: 2026-12-22 the health monitor hung for 23
 * minutes inside one tick and nothing said so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WATCH_LOOPS } from '../../../src/core/watch-guard/loops.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const DIRS = ['src/core', 'src/web', 'src/integrations'];

/** Clocks that tell nobody anything later, by what they do. */
const NOT_A_WATCH: Record<string, readonly string[]> = {
  'cleans up: deletes, closes or forgets what is over; late cleaning loses nothing': [
    'src/core/audio-capture.ts', 'src/core/browser-control/replay-store.ts', 'src/core/browser-sign-in.ts', 'src/core/history-cache-idle.ts', 'src/core/org/thread-answers.ts',
    'src/core/peers/gateway-answer.ts', 'src/core/plugins/plugin-bundle-files.ts', 'src/core/plugins/plugin-file-area.ts', 'src/core/recording-reaper.ts', 'src/core/session-hooks/dispatcher.ts',
    'src/core/session-reaper.ts', 'src/core/sessions/side-thread-manager.ts', 'src/core/stt/live-transcript.ts', 'src/core/stt/pressure-release.ts', 'src/core/stt/take-ahead.ts',
    'src/core/stt/voice-retention.ts', 'src/core/subagents/registry.ts', 'src/core/task-dir-sweep.ts', 'src/core/terminal-reaper.ts', 'src/core/test-run-sweep.ts', 'src/core/topics/topic-replies.ts',
    'src/core/transcript-archive-sweep.ts', 'src/core/sqlite-wal-checkpoint.ts', 'src/web/routes/browser-tab-tidy.ts', 'src/web/session-stream-buffer.ts', 'src/web/sse-channels.ts', 'src/web/ws/feature-node-runtime.ts',
  ],
  'pays a start the companion still owes, each second: a look that is missed is the next one\'s, and what is late is said on its task': ['src/core/leader/starts-owed-pay.ts'],
  'copies data to another machine or a cache; the round after it carries what this one missed, and an outage has an alarm (replica.disk_full, host.down)': [
    'src/core/cloud-chat-outbox.ts', 'src/core/companion-journal.ts', 'src/core/control-queue.ts', 'src/core/devices/revoke-queue.ts', 'src/core/host-replica-sync.ts', 'src/core/human-inbox/replica-state.ts',
    'src/core/notifications/companion-cards.ts', 'src/core/projection-cache.ts', 'src/core/replication/device-replica.ts', 'src/core/replication/kinds/copy-kind.ts', 'src/core/replication/search-replica-store.ts',
    'src/core/replication/search-replica.ts', 'src/core/replication/task-replica.ts', 'src/core/search/wiring.ts', 'src/core/send-queue-drain.ts', 'src/core/session-changes-prewarm.ts', 'src/core/stt/voice-archive-replication.ts',
    'src/core/task-queue.ts', 'src/core/leader/starts-owed-pay.ts', 'src/core/push/work-card.ts', 'src/core/user-status-sync.ts', 'src/core/sessions/history-held-before-click.ts', 'src/integrations/calendar/service.ts',
  ],
  'keeps a link, a lock or a lease alive, or sees it drop; the other end notices when it stops': [
    'src/core/components/lock.ts', 'src/core/host-server/manager.ts', 'src/core/hosts/cloud-box-probe.ts', 'src/core/hosts/host-session-use.ts', 'src/core/hosts/host-warmup.ts', 'src/core/instance-lock.ts',
    'src/core/leader/backup-leader.ts', 'src/core/leader/permit/instance-lock.ts', 'src/core/leader/primary-leader.ts', 'src/core/leader/switch/handed-over.ts', 'src/core/leader/switch/promotion-wait.ts',
    'src/core/leader/switch/standby-page.ts', 'src/core/leader/switch/witness-relay.ts', 'src/core/link/daemon-connection-link.ts', 'src/core/net/net-mac.ts', 'src/core/session-channel/companion-host-ops.ts',
    'src/core/session-channel/host-dialer.ts', 'src/core/session-channel/host-door.ts', 'src/core/session-channel/host-emitter.ts', 'src/core/session-channel/host-resend.ts', 'src/core/session-channel/host-stale-repair.ts',
    'src/core/session-channel/leader-issue.ts', 'src/core/session-channel/listener-door.ts', 'src/core/session-channel/old-leader-watch.ts', 'src/core/session-queue-spool.ts', 'src/core/sessions/stranded-own-rows.ts',
    'src/integrations/git-sync-apply-journal.ts', 'src/web/routes/chat-turn-relay.ts', 'src/web/v1-forward/proxy.ts', 'src/web/ws/bridge-registry.ts', 'src/web/ws/bridge-session-stream.ts', 'src/web/ws/daemon-tunnel.ts', 'src/web/ws/handler.ts',
  ],
  'measures or records; the health monitor judges the numbers and its own heartbeat is watched': [
    'src/core/blocking-calls.ts', 'src/core/disk-watermark.ts', 'src/core/event-loop-monitor.ts', 'src/core/file-pool-watch.ts', 'src/core/login-session.ts', 'src/core/machine-load-log.ts', 'src/core/memory-pressure.ts',
    'src/core/observability/memory-ledger.ts', 'src/core/observability/metrics.ts', 'src/core/session-db.ts', 'src/core/sessions/host-lost.ts', 'src/core/slow-call-sampler.ts', 'src/core/stall-recorder-checkpoints.ts',
    'src/core/stall-recorder.ts', 'src/core/usage-watch/record.ts', 'src/core/org/thread-benchmark.ts',
  ],
  'sees a setting, a file or the power state change and applies it here': [
    'src/core/config-file-watch.ts', 'src/core/config-memory.ts', 'src/core/hosts/host-credential-signal.ts', 'src/core/hosts/host-wake-signal.ts', 'src/core/keep-awake.ts', 'src/core/plugins/backend-runner.ts', 'src/web/server.ts',
  ],
  'lives inside one call or one page someone is waiting on, and ends with it': [
    'src/core/backup/restore-drill.ts', 'src/core/browser-control/sign-in-ring.ts', 'src/core/cloud-setup/providers/fake.ts', 'src/core/jsonl-tailer.ts', 'src/core/net/net-invites.ts', 'src/core/push/push-test.ts',
    'src/core/self-update/background-install.ts', 'src/core/self-update/startup-relaunch.ts', 'src/core/self-update/startup-update.ts', 'src/core/sessions/lane-turn-gate.ts', 'src/core/sessions/lane-turn.ts',
    'src/core/pods/patience.ts', 'src/core/standby/apply-status.ts', 'src/core/standby/runner.ts', 'src/core/stt/setup-stream.ts', 'src/core/subagents/on-host.ts', 'src/integrations/git-sync.ts', 'src/web/routes/session-chat.ts',
  ],
  'a second look at what an event already started: a wake waiting for its reply window is on the thread itself (thread-recheck has the heartbeat)': ['src/core/org/thread-reply.ts'],
};

/** Files whose one-shot timers tell someone, and what finds one that never rang. */
const ONE_SHOT: Record<string, readonly string[]> = {
  'the wait is kept on the session or task it is about, read again at every start, and its task shows it': [
    'src/core/pods/closing.ts', 'src/core/sessions/usage-limit-wait.ts', 'src/core/sessions/endpoint-wait.ts', 'src/core/sessions/context-full-recovery.ts', 'src/core/session-auto-continue.ts',
    'src/core/session-auto-recover.ts', 'src/core/sessions/auto-recover-env.ts', 'src/core/sessions/safeguard-switch.ts', 'src/core/sessions/idle-compaction.ts',
  ],
  'a wait clock: watch-guard/sources.ts clock-late names one that passed and woke nobody': ['src/core/task-wait-until.ts'],
  'follows an event within seconds or minutes; what it says is also on the task, the letter or the alarm it is about': [
    'src/core/approvals/tell-asker.ts', 'src/core/browser-control/sign-in-ring.ts', 'src/core/hosts/host-auth-alert.ts', 'src/core/hosts/local-network-alert.ts', 'src/core/org/thread-reply.ts',
    'src/core/push/work-card.ts', 'src/core/task-news.ts', 'src/core/sessions/engine-switch.ts',
  ],
  'a pause or a time limit inside one call': [
    'src/core/human-inbox/letter-ops.ts', 'src/core/org/organize/ask.ts', 'src/core/router/wake.ts', 'src/core/routines/executors/session.ts', 'src/core/routines/run-start-deps.ts', 'src/core/session-message-queue.ts', 'src/core/sessions/lane-turn.ts',
    'src/core/sessions/machine-wake.ts', 'src/core/sessions/session-extras.ts', 'src/core/sessions/session-lifecycle.ts', 'src/core/sessions/session-send-core.ts', 'src/core/sessions/side-thread-manager.ts',
    'src/core/sessions/voice-aside.ts', 'src/core/workspaces/manager.ts', 'src/web/routes/session-stream-v1.ts', 'src/web/server.ts',
  ],
};

const TELLS = /\b(?:sendMessageToSession|addNotification|sendLetter|createLetter|deliverToTask|tellTask|sendPush|deps\.send)\(/;

function files(): Array<{ file: string; text: string }> {
  return DIRS.flatMap((dir) => (fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => { const file = path.posix.join(dir, f.split(path.sep).join('/')); return { file, text: code(fs.readFileSync(path.join(ROOT, file), 'utf8')) }; }));
}
/** The text without comment lines. */
const code = (text: string): string => text.split('\n').filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l)).join('\n');

const all = files();
const joins = (text: string): boolean => /\bwatchLoop\(/.test(text);
const listed = (lists: Record<string, readonly string[]>): string[] => Object.values(lists).flat();

describe('every clock has a heartbeat or a reason', () => {
  it('a repeating clock joins watchLoop or is listed as telling nobody', () => {
    const known = new Set(listed(NOT_A_WATCH));
    const missing = all.filter(({ file, text }) => /\bsetInterval\(/.test(text) && !joins(text) && !known.has(file)).map((f) => f.file);
    expect(missing, 'a new clock: join it (watch-guard/loops.ts: one watchLoop, one tick, one stop), or list it here with what it does').toEqual([]);
  });

  it('a one-shot timer in a file that tells someone joins or says what finds it when it never rings', () => {
    const known = new Set([...listed(NOT_A_WATCH), ...listed(ONE_SHOT)]);
    const missing = all.filter(({ file, text }) => /\b(?:setTimeout|setTimer)\(/.test(text) && TELLS.test(text) && !joins(text) && !known.has(file)).map((f) => f.file);
    expect(missing).toEqual([]);
  });

  it('a timer that is moved while it waits never carries the heartbeat', () => {
    // Moved by every run, it may never ring while the runs go on (2026-12-23, the SSH sign-in check).
    const moved = /clearTime(?:r|out)\([^\n]*\n(?:[^\n]*\n){0,3}?[^\n]*\b(?:setTimeout|setTimer)\((?:(?!\n\s*\}\n)[\s\S]){0,300}?[bB]eat\b[?!]?\.(?:tick|pass)\(/;
    const old = 'if (timer) clearTimer(timer)\nconst t = setTimer(() => { timer = null; if (beat) beat.tick(check); else void check() }, ms)\n';
    expect(moved.test(old)).toBe(true);
    const wrong = all.filter(({ text }) => joins(text) && moved.test(text)).map((f) => f.file);
    expect(wrong, 'beat inside the check itself (beat.pass), so a run started by something else counts').toEqual([]);
  });

  it('the lists name only files that still have a clock and did not join', () => {
    const by = new Map(all.map((f) => [f.file, f.text]));
    const stale = (lists: Record<string, readonly string[]>, re: RegExp): string[] => listed(lists).filter((f) => !by.has(f) || !re.test(by.get(f)!) || joins(by.get(f)!));
    expect(stale(NOT_A_WATCH, /\bsetInterval\(/)).toEqual([]);
    expect(stale(ONE_SHOT, /\b(?:setTimeout|setTimer)\(/)).toEqual([]);
    expect(new Set(listed(NOT_A_WATCH)).size).toBe(listed(NOT_A_WATCH).length);
  });

  it('every loop id is used by one file, which also stops it', () => {
    for (const id of Object.keys(WATCH_LOOPS)) {
      const users = all.filter(({ text }) => text.includes(`watchLoop('${id}'`));
      expect(users.map((f) => f.file), id).toHaveLength(1);
      expect(/[bB]eat\b[?!]?\.stop\b/.test(users[0]!.text), `${users[0]!.file} never stops its heartbeat: a server that stops it on purpose would read as broken`).toBe(true);
    }
  });
});
