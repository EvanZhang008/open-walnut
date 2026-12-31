/**
 * Who asked, across the bridge to the leader. The companion judges a request where it sees it (its
 * headers, its socket: send-sent-by.ts), and the leader acts on the relay of it with no request of its
 * own, so what is not carried reads as the user's.
 *
 * 2026-12-31: a check's messages to a session on another host, sent through the companion as a test run,
 * were stored on the leader as the user's own words, reopened the "last thing he wrote" of his lead every
 * 90 minutes, and its task stood in his Focus: the companion had judged them right and the relay dropped it.
 *
 * What crosses, none of it needing the daemon in the middle or the leader to be new:
 *   - `person`, the companion's verdict, true or false. The leader infers only where none came;
 *   - the words of anyone but the user in an envelope the companion puts on them (routes/relay-framing.ts):
 *     what a transcript is read by later, and what the leader infers from. An older companion framed none;
 *   - a stand-in (stand-in-client.ts: a test run, a browser under automation), named in `standIn`: the
 *     leader does the work inside the same scope, so every reader of it answers as for a direct request: its
 *     task is a test object, its send reopens nothing.
 *
 * Guard: tests/core/sessions/relayed-asker-guard.test.ts (every relay to the leader carries them).
 */
import { ambientAutomatedClient, automatedClientIsAgent, withAutomatedClient, type AutomatedClientKind } from './automated-client.js';
import { ambientTestRun, parseTestRunLabel, testRunMarkingEnabled, withTestRun } from '../test-run.js';
import { AUTOMATED_SEND_SOURCE, TEST_RUN_SEND_SOURCE, ambientStandIn, type StandInSource } from './stand-in-client.js';
import { wordsReadAsPerson } from './send-frame.js';

export interface RelayedStandIn { testRun?: string; automated?: AutomatedClientKind }

/** The stand-in behind the request running now, as a relay's frame, params or banked row carries it; {} for anyone else. */
export function standInWire(): { standIn?: RelayedStandIn } {
  const testRun = ambientTestRun();
  const automated = ambientAutomatedClient();
  return testRun === undefined && !automated ? {} : { standIn: { ...(testRun !== undefined ? { testRun } : {}), ...(automated ? { automated } : {}) } };
}

/** The same, read back from a frame or a row; {} when it names none. */
export function standInOfWire(o: { standIn?: unknown } | null | undefined): { standIn?: RelayedStandIn } {
  const raw = o?.standIn as { testRun?: unknown; automated?: unknown } | null | undefined;
  if (!raw || typeof raw !== 'object') return {};
  const testRun = parseTestRunLabel(raw.testRun);
  const automated = raw.automated === 'webdriver' || raw.automated === 'headless' ? raw.automated : undefined;
  return testRun === undefined && !automated ? {} : { standIn: { ...(testRun !== undefined ? { testRun } : {}), ...(automated ? { automated } : {}) } };
}

/** Run `fn` as the stand-in a relay names, until it settles, by the leader's own switches for the two kinds. */
export async function asRelayedStandIn<T>(o: { standIn?: unknown } | null | undefined, fn: () => Promise<T>): Promise<T> {
  const { standIn } = standInOfWire(o);
  if (!standIn) return fn();
  const testRun = standIn.testRun !== undefined && await testRunMarkingEnabled() ? standIn.testRun : undefined;
  const automated = standIn.automated && await automatedClientIsAgent() ? standIn.automated : undefined;
  let open = true;
  try {
    return await withAutomatedClient(automated, () => withTestRun(testRun, fn, () => open), () => open);
  } finally {
    open = false;
  }
}

/** The send source of a named stand-in, for a queue its scope does not reach (another host's). */
export function standInSourceOfWire(o: { standIn?: unknown } | null | undefined): StandInSource | undefined {
  const { standIn } = standInOfWire(o);
  return standIn ? standIn.automated ? AUTOMATED_SEND_SOURCE : TEST_RUN_SEND_SOURCE : undefined;
}

/** Whether relayed words are the user's own: by the companion's verdict, else (none came) by how they read. */
export function relayedByPerson(text: string, person: unknown): boolean {
  if (ambientStandIn()) return false;
  return typeof person === 'boolean' ? person : !text.trim() || wordsReadAsPerson(text);
}

/**
 * The source relayed words go on with. A stand-in keeps the person's one, which its scope turns into its
 * own at the queue (send-sent-by.ts sendSourceOf); anyone else who is not the user is a caller of the API.
 */
export function relayedSourceOf<S extends string>(personSource: S, text: string, person: unknown): S | 'api-agent' {
  return ambientStandIn() || relayedByPerson(text, person) ? personSource : 'api-agent';
}
