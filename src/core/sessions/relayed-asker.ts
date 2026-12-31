/**
 * Who asked, across the bridge to the leader. The companion judges a request where it sees it (its
 * headers, its socket: send-sent-by.ts), and the leader acts on the relay of it with no request of its
 * own, so what is not carried reads as the user's.
 *
 * 2026-12-31: a check's messages to a session on another host, sent through the companion as a test run,
 * were stored on the leader as the user's own words, reopened the "last thing he wrote" of his lead every
 * 90 minutes, and its task stood in his Focus: the companion had judged them right and the relay dropped it.
 *
 * Two signs cross, and neither needs the daemon in the middle or the leader to be new:
 *   - the words of anyone but the user go in an envelope the companion puts on them (routes/relay-framing.ts),
 *     so text that would read as his is his (`relayedByPerson`). An older companion framed none;
 *   - a stand-in (stand-in-client.ts: a test run, a browser under automation) is named in `standIn`, and the
 *     leader does the work inside the same scope, so every reader of it answers as for a direct request: its
 *     task is a test object, its send reopens nothing.
 *
 * Guard: tests/core/sessions/relayed-asker-guard.test.ts (every relay to the leader carries them).
 */
import { ambientAutomatedClient, automatedClientIsAgent, withAutomatedClient, type AutomatedClientKind } from './automated-client.js';
import { ambientTestRun, parseTestRunLabel, testRunMarkingEnabled, withTestRun } from '../test-run.js';
import { ambientStandIn } from './stand-in-client.js';
import { readsAsPerson } from './send-frame.js';
import { hintBlocksIn } from '../hints/hint-format.js';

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

/** Whether relayed words are the user's own: marked so, or (an older companion marks none) reading as typed. */
export function relayedByPerson(text: string, person: unknown): boolean {
  if (ambientStandIn()) return false;
  // Walnut's own hint blocks (voice mode's) stand outside the words, framed or not.
  return person === true || readsAsPerson(hintBlocksIn(text).reduce((rest, b) => rest.replace(b, ''), text));
}

/**
 * The source relayed words go on with. A stand-in keeps the person's one, which its scope turns into its
 * own at the queue (send-sent-by.ts sendSourceOf); anyone else who is not the user is a caller of the API.
 */
export function relayedSourceOf<S extends string>(personSource: S, text: string, person: unknown): S | 'api-agent' {
  return ambientStandIn() || relayedByPerson(text, person) ? personSource : 'api-agent';
}
