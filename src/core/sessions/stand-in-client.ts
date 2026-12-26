/**
 * The one question "does this request say itself that it is not the user's?", for every reader that
 * decides whose words these are. Two kinds of request say so, and neither ever writes as the user on
 * the user's own install:
 *
 *   - a browser under automation (automated-client.ts);
 *   - a test run (core/test-run.ts): a check's script, a window opened with a test-run label, the CLI
 *     with a label in its env, the phone's Simulator.
 *
 * 2026-12-25: each such reader asked only about the first kind, so a check's script that named its
 * test run on the user's own Walnut asked 27 questions that went into their sessions as the user's
 * own typing, the one thing every agent takes as his go-ahead. A reader of "his words" asks here and
 * never `ambientAutomatedClient` (ratchet: tests/core/sessions/stand-in-client.test.ts), so a third
 * kind added here reaches all of them.
 *
 * Whose words, not what a caller may reach: a test run still sees and reaches what the user does
 * where a route lets it (web/routes/person-caller.ts isPersonCaller), and each such route has its
 * own test-run handling.
 *
 * On a throwaway server (an ephemeral Walnut, the test fixtures) both stand in for the user on
 * purpose: neither scope is ever set there, unless `WALNUT_AUTOMATED_CLIENT_AGENT=1` or
 * `WALNUT_TEST_RUN_MARK=1` turns it on for that rule's own tests.
 *
 * Dependency-free at import, as its two parts are.
 */
import { ambientTestRun, withTestRun } from '../test-run.js';
import { ambientAutomatedClient, automatedClientLabel, withAutomatedClient } from './automated-client.js';

/** The source a person's send takes when a browser under automation made it. */
export const AUTOMATED_SEND_SOURCE = 'browser-automation';
/** The source a person's send takes when a test run made it. */
export const TEST_RUN_SEND_SOURCE = 'test-run';

export interface StandIn {
  /** The send source its words go on with: an agent's, so what reads it after the request agrees. */
  source: typeof AUTOMATED_SEND_SOURCE | typeof TEST_RUN_SEND_SOURCE;
  /** The sender its framed text names (send-frame.ts). */
  label: string;
}

/** A stand-in's send source, the only two there are. */
export type StandInSource = StandIn['source'];

/**
 * `source` when it is a stand-in's own, else undefined: the one test of that, so a third kind added
 * here reaches every reader. What a queued row keeps of its sender (session-queue-store.ts
 * QueuedMessage.standIn) and what its release reads (send-sent-by.ts releasedRowSource), long after
 * the request that sent it ended.
 */
export function standInSourceOf(source: string | undefined): StandInSource | undefined {
  return source === AUTOMATED_SEND_SOURCE || source === TEST_RUN_SEND_SOURCE ? source : undefined;
}

/** Who stands in for the user on the request running now, while it is open; undefined for any other request. */
export function ambientStandIn(): StandIn | undefined {
  const automated = ambientAutomatedClient();
  if (automated) return { source: AUTOMATED_SEND_SOURCE, label: automatedClientLabel(automated) };
  const run = ambientTestRun();
  return run === undefined ? undefined : { source: TEST_RUN_SEND_SOURCE, label: `test run ${run}` };
}

/**
 * Run `fn` as no stand-in's work, whatever request is open around it: for work whose author was
 * judged elsewhere and that only happens to run while such a request is open (the user's own turn
 * replayed from a replica's journal, offline-merge/apply-inbox-reply.ts). Each scope is covered by
 * one that is not live, which every reader takes as none: nothing in `fn` is refused as a stand-in's,
 * and no send in it takes a stand-in's source.
 */
export function outsideStandIn<T>(fn: () => T): T {
  return withAutomatedClient('webdriver', () => withTestRun('none', fn, () => false), () => false);
}
