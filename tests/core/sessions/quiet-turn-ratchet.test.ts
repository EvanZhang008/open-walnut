/**
 * Every reader of a turn's end decides about quiet turns (src/core/sessions/quiet-turn.ts: Walnut's
 * idle compaction). A file in src/ that names a turn-end event (result, error, settle) either asks `isQuietTurn`
 * or is listed here with why a quiet turn's end is fine for it. A new reader fails this test until
 * it says which: a summary, a notice, a push or a phase written for Walnut's own upkeep is the
 * noise the quiet turn exists to avoid.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');
const SRC = path.join(ROOT, 'src');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

/** Readers a quiet turn's end may reach, and why. */
const SEES_QUIET_TURNS: Record<string, string> = {
  'src/core/event-bus.ts': 'defines the event name',
  'src/core/event-types.ts': 'defines the payload',
  'src/core/observability/bus-handler-memory.ts': 'measures the process footprint around each handler of a turn event; sends nothing and writes no phase',
  'src/core/phase.ts': 'applySessionPhase itself refuses a quiet turn\'s session edges, and handBackTaskOnSessionEnd its clean end',
  'src/core/session-hooks/dispatcher.ts': 'hands the event to derive/session.ts, which skips a quiet turn',
  'src/core/session-hooks/builtins.ts': 'its onTurnComplete hooks (the status question, the card lines of threads_reply_tag) only compare the payload\'s event name; derive/session.ts never fires them for a quiet turn (tests/e2e/reply-card-line.test.ts)',
  'src/core/session-channel/host-resend.ts': 'stamps the turn end it keeps with the retrier that took it; each retrier decides about quiet turns itself',
  'src/core/sessions/folder-wait.ts': 'hands a task back (applySessionPhase \'session:error\') when the folder its lines waited for could not be made; it reads no turn end, and applySessionPhase refuses a quiet turn\'s edges',
  'src/providers/host-judged-send.ts': 'hands a task back (applySessionPhase \'session:error\') when its host kept refusing a send and the lines parked; it reads no turn end, and applySessionPhase refuses a quiet turn\'s edges',
  'src/core/sessions/turn-end-edge.ts': 'names the phase edge a host turn end says; the boot reconcile applies it through applySessionPhase, which refuses a quiet turn\'s edges',
  'src/core/session-channel/fact-log.ts': 'notes on the told line whether its facts held a turn end, so a replay after a restart owes that turn end\'s idle; it sends nothing and decides nothing about the turn',
  'src/core/org/host-held-lines.ts': 'copies the rows a host still holds at each of its turn ends for that turn\'s card lines to read; it sends nothing and writes no phase, and a quiet turn\'s end fires no card lines (derive/session.ts)',
  'src/core/session-channel/turn-ends.ts': 'marks host turn ends for the boot reconcile (applySessionPhase gates them) and clears a mark after the leader\'s handler; it sends nothing into the session',
  'src/core/session-channel/stand-down-held.ts': 'keeps a host turn end skipped while standing down for the resend family\'s replay; each member decides about quiet turns itself',
  'src/core/session-channel/leader-retry-over.ts': 'names the phase trigger of a host\'s give-up; applySessionPhase gates it',
  'src/core/session-health-monitor.ts': 'only names the phase trigger; applySessionPhase gates it',
  'src/providers/claude-code-session.ts': 'the runner: drains the queue and settles the turn, quiet or not',
  'src/providers/acp-session.ts': 'an ACP engine: never compacted while idle',
  'src/providers/acp-stream-normalizer.ts': 'an ACP engine: never compacted while idle',
  'src/session-server/sdk-session.ts': 'the session server\'s own runner',
  'src/session-server/types.ts': 'types',
  'src/providers/session-server-client.ts': 'forwards the session server\'s events',
  'src/web/routes/events-v1.ts': 'forwards turn edges to clients: the panel must see the compaction end',
  'src/web/session-event-sse.ts': 'the phone stream\'s mapping of a turn edge to its frames: the panel must see the compaction end',
  'src/core/session-channel/companion-listener.ts': 'the companion forwards a host session\'s turn edge to the phone\'s stream and forgets the open turn; it sends nothing into the session',
  'src/core/session-projection.ts': 'refreshes the session\'s projection: its status really changed',
  'src/core/sessions/machine-stop.ts': 'notes that a model ran on a machine, which a quiet turn proves as well; it sends nothing and writes no phase',
  'src/core/search.ts': 'reindexes the transcript, which really changed',
  'src/core/search/wiring.ts': 'reindexes the transcript, which really changed',
  'src/core/session-changes-prewarm.ts': 'warms the Changed tab cache: harmless',
  'src/core/usage/session-cost.ts': 'refreshes a session cost someone already read, in the background: harmless',
  'src/core/sessions/host-history-inflight.ts': 'counts a turn end as a change of the transcript so no history read begun before it is joined; sends nothing and writes no phase',
  'src/core/history-ready-refresh.ts': 'refreshes a read-only first-paint view after a compaction changed the transcript; sends no user message or phase update',
  'src/core/sessions/tool-running.ts': 'forgets the tools of a turn that ended, a quiet one\'s too; it sends nothing and writes no phase',
  'src/core/sessions/queue-after-turn.ts': 'releases the messages held for the turn\'s end: a quiet turn ends too, and what waited for it goes',
  'src/core/session-git-status.ts': 'recounts the session\'s git changes (debounced; a tree a quiet turn left unchanged changes no count)',
  'src/core/sessions/launch-prompts.ts': 'forgets a launch prompt once the transcript has it',
  'src/core/sessions/lane-turn.ts': 'chat lanes are never compacted while idle',
  'src/core/sessions/lane-turn-gate.ts': 'chat lanes are never compacted while idle',
  'src/core/ai/ai-agent.ts': 'sums an ai.run lane\'s cost; lanes are never compacted while idle',
  'src/core/boards/board-kanban-watch.ts': 'moves a card only when the task itself changed in the turn',
  'src/replica/ask-launch.ts': 'a replica\'s own broadcast',
  'src/core/routines/run-start-deps.ts': 'waits for a routine run\'s own session to start; never compacted while idle',
  'src/core/sessions/auto-recover-env.ts': 'waits for the delivery of the one message it resent',
  'src/session-server/server.ts': 'the session server\'s own broadcast',
  'src/web/routes/sessions.ts': 'waits for a session it just launched to start',
  'src/core/session-reconcile.ts': 'emits the settle edge of a turn whose result was missed; its readers are gated',
  'src/core/session-snapshot-apply.ts': 'emits the settle edge from a daemon snapshot; its readers are gated',
  'src/core/sessions/report-phase.ts': 'emits the settle edge after a restart; its readers are gated',
  'src/providers/host-judged-runner.ts': 'the leader\'s runner gate of a session its host runs: it leaves the result and error to the host\'s runner (which settles the turn, quiet or not) and reads no turn end itself',
  'src/core/session-channel/event-classes.ts': 'classes each session event for the host-to-leader channel; reads no turn end',
  'src/core/sessions/turn-end-announcers.ts': 'names each announcer of a turn end and where its words come from; reads no turn end',
  'src/core/sessions/prompt-refresh-respawn.ts': 'moves a compacted session onto its current prompt with no turn and no message; the end of an idle compaction is its cheapest moment (nothing read the context yet), so it waits only while a quiet turn still runs (quietTurnRunning)',
};

/** The events a turn ends with: its result, its error, its settle edge. */
const TURN_END_EVENTS = /EventNames\.(SESSION_RESULT|SESSION_ERROR|SESSION_TURN_SETTLED)\b|['"]session:(result|error|turn-settled)['"]/;

describe('every reader of a turn end decides about quiet turns', () => {
  it('asks isQuietTurn, or is listed with its reason', () => {
    const readers = walk(SRC)
      .filter((f) => TURN_END_EVENTS.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    const undecided = readers.filter((f) => !(f in SEES_QUIET_TURNS) && !/\bisQuietTurn\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(undecided, 'a new turn-end reader: gate it with isQuietTurn(sessionId) or list it with a reason').toEqual([]);
    // A listed file that stopped reading the event leaves the list.
    expect(Object.keys(SEES_QUIET_TURNS).filter((f) => !readers.includes(f))).toEqual([]);
  });

  it('the paths that would make noise are gated', () => {
    for (const f of [
      'src/web/server.ts', 'src/core/session-hooks/derive/session.ts', 'src/core/push-notification.ts',
      'src/core/session-auto-continue.ts', 'src/core/sessions/endpoint-wait.ts', 'src/core/org/thread-answers.ts',
      'src/core/sessions/thread-title.ts', 'src/core/sessions/thread-takeaway.ts',
      'src/core/time-tracking/agent-time.ts', 'src/core/triage/runs.ts', 'src/web/routes/quick-main-follow.ts',
      'src/core/user-status-sync.ts', 'src/core/phase.ts',
    ]) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/\bisQuietTurn\(/);
    }
  });
});
