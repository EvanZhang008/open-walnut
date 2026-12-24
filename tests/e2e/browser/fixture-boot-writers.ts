/**
 * The server's delayed startup steps, for the shared browser fixture (test-server.ts).
 *
 * startServer() arms some of its startup work on a timer, seconds after it answers. A step that
 * writes tasks or projects then changes the task list under whatever spec is running: 2026-12-19
 * on a dev host, the chat-to-ask pass (20 s after start) made the "Ask Walnut" project and three
 * tasks while corner-stack-room's rail walk was judging Home, and the walk read the list's new row
 * as a move the notice caused (tests/e2e/browser/corner-stack-room.spec.ts, 1280x800).
 *
 * Every one-shot timer of startServer() is listed here by the marker above it in src/web/server.ts
 * (the nearest `bootPolicy('<job>')` or `// -- <section> --` line), with how many timers sit under
 * it. A step that writes tasks or projects names what the fixture runs once before it opens its
 * readiness gate, so its writes land before any spec; the server's own pass later finds nothing to
 * do. tests/web/fixture-ready-gate.test.ts reads server.ts against this table: a new timer, or one
 * moved, fails there until it is listed.
 *
 * Periodic jobs (setInterval, runPeriodic) are not in it: they write on every tick, so one run before
 * the gate settles nothing; a fixture that needs one still turns it off.
 */

export type DelayedStep =
  /** Writes no task or project row. */
  | { timers: number; writes: 'none'; why: string }
  /** Writes tasks or projects; never on the fixture (its boot policy row is off for a leader). */
  | { timers: number; writes: 'off-on-fixture'; job: string; why: string }
  /** Writes tasks; never on an ephemeral server (its timer is behind `!IS_EPHEMERAL`), which the fixture is. */
  | { timers: number; writes: 'off-on-ephemeral'; why: string }
  /** Writes tasks or projects: the fixture runs it before its gate opens. */
  | { timers: number; writes: 'tasks'; why: string; run: () => Promise<unknown> }
  /** Armed by a session's event, not by the start. */
  | { timers: number; writes: 'not-startup'; why: string }

export const DELAYED_STARTUP_STEPS: Record<string, DelayedStep> = {
  'section:STT prewarm (opt-in): load dictation models when the person is here, not on first use': {
    timers: 1, writes: 'none', why: 'a wait for the first memory readings before the dictation models load',
  },
  'bootPolicy:git-compaction': {
    timers: 4, writes: 'none', why: 'the startup deadline, the first compaction and its retries rewrite the home\'s git history; no row changes',
  },
  'bootPolicy:credential-mask-regeneration': {
    timers: 1, writes: 'none', why: 'redoes the masked text of the credential stores',
  },
  'bootPolicy:one-session-per-task': {
    timers: 1, writes: 'off-on-ephemeral',
    why: 'resumes the engine switches a restart cut (and arms the stop deadlines, team-stop waits and org follow); never on an ephemeral server, and the fixture is one: its seeded pending move (pw-task-pending-move-*) must stay pending',
  },
  'bootPolicy:companion-queues': {
    timers: 1, writes: 'off-on-fixture', job: 'companion-queues', why: 'the companion seeds its task rows from the synced projection',
  },
  'bootPolicy:lane-orphan-passes': {
    timers: 1, writes: 'none', why: 'adopts an answer a server death stranded into its chat\'s conversation file',
  },
  'bootPolicy:lane-ask-sync': {
    timers: 1, writes: 'tasks', why: 'files every chat with a session as an ask: the "Ask Walnut" project and a task per chat',
    run: async () => (await import('../../../src/core/sessions/lane-ask-link.js')).linkLaneAsks(),
  },
  'bootPolicy:pin-retirement': {
    timers: 1, writes: 'tasks', why: 'unpins the completed tasks finished more than the retirement days ago',
    run: async () => (await import('../../../src/core/task-pin-retirement.js')).sweepPinRetirement(),
  },
  'section:Static files (production only)': {
    timers: 1, writes: 'none', why: 'the web-asset mirror\'s first eviction pass, five minutes after the start: deletes old builds under cache/web-static, no row',
  },
  'section:Init SubagentRunner + SessionRunner': {
    timers: 1, writes: 'none', why: 'a test-only wait (WALNUT_TEST_RUNNER_INIT_DELAY_MS) before the runners start',
  },
  'section:Session stream fan-out (subscriber name \'main-ai\' is a LEGACY label)': {
    timers: 2, writes: 'not-startup', why: 'a deferred stream end of a session, armed when its stream reports one',
  },
}

/** Runs each delayed step that writes tasks or projects, once, in table order. */
export async function runDelayedTaskWriters(): Promise<void> {
  for (const step of Object.values(DELAYED_STARTUP_STEPS)) {
    if (step.writes === 'tasks') await step.run()
  }
}
