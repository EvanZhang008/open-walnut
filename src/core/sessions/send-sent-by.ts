/**
 * Who a send to a session came from, read from its source: a person's own words
 * or an agent's (another task, Walnut's notices, triggers, routines, hooks).
 * Free of the queue and the stores, so callers that mock the queue still get the rule.
 */
import { SENDER_LABEL_HEADER, senderLabel } from '../../lib/cli-sender.js';
import { callerMarkedNotPerson, noSessionIsPerson } from '../../web/routes/person-caller.js';
import { ambientStandIn, standInSourceOf, type StandIn } from './stand-in-client.js';
import { rpcCallerIsPerson } from '../../web/ws/rpc-caller.js';

/**
 * Send sources a person typed into the session (phase.ts REOPENING_SEND_SOURCES
 * minus the peer and letter paths). Their rows answer a pending permission
 * prompt (QueuedMessage.closesPrompt); every other row waits behind it.
 */
export const PERSON_SEND_SOURCES: ReadonlySet<string> = new Set(['ui', 'mobile', 'cli', 'web-api', 'api-v1', 'chat']);

/** The sources a stand-in's sends go on with (stand-in-client.ts). */
export { AUTOMATED_SEND_SOURCE, TEST_RUN_SEND_SOURCE } from './stand-in-client.js';

/** Sources beyond PERSON_SEND_SOURCES that carry a person's own words. */
export const PERSON_ONLY_SOURCES: ReadonlySet<string> = new Set([
  'human-inbox',    // a letter the person answered (human-inbox/letter-ops.ts)
  'side-thread',    // a side-thread question the person asked (sessions/side-thread-manager.ts)
  'cloud-fallback', // the person's chat on the companion (web/routes/cloud-chat-fallback.ts)
]);

/**
 * Who a send came from, by its source (QueuedMessage.sentBy): a person's words
 * (PERSON_SEND_SOURCES, a letter they answered, a side-thread question they
 * asked) or an agent's (another task, Walnut's notices, triggers, routines,
 * hooks). No source says nothing, so nothing is folded for it.
 */
export function queueSentBy(source: string | undefined): 'person' | 'agent' | undefined {
  if (!source) return undefined;
  return (PERSON_SEND_SOURCES.has(source) || PERSON_ONLY_SOURCES.has(source)) && !ambientStandIn() ? 'person' : 'agent';
}

/**
 * The send's words are a person's own: what a row's sentBy of 'person' means (a browser under
 * automation or a test run is an agent acting: stand-in-client.ts). The one test of who leads a line (sessions/person-words-first.ts),
 * whose turn the agent-ack brake judges (ack-on-person.ts) and, with a person's start sources, a
 * task's first message (isPersonSource).
 */
export function sentByPerson(source: string | undefined): boolean {
  return queueSentBy(source) === 'person';
}

/**
 * The source a send or start goes on with: a person's source sent by a stand-in (a browser under
 * automation, a test run: stand-in-client.ts) becomes that stand-in's own, an agent's, so every event and record it makes later (the phase's
 * reopen, the "a person wrote in it" stamp, a background Recent touch) reads it as one, after the
 * request's scope ended too. Any other source is kept.
 */
export function sendSourceOf<S extends string | undefined>(source: S): S | StandIn['source'] {
  const standIn = ambientStandIn();
  if (!source || !standIn) return source;
  return PERSON_SEND_SOURCES.has(source) || PERSON_ONLY_SOURCES.has(source) || PERSON_START_SOURCES.has(source)
    ? standIn.source : source;
}

/**
 * True when `source` is one a person types into a session (PERSON_SEND_SOURCES) and the request is
 * no stand-in's (stand-in-client.ts). Read this, never the set, to decide.
 */
export function isPersonSendSource(source: string | undefined): boolean {
  return PERSON_SEND_SOURCES.has(source ?? '') && !ambientStandIn();
}

/**
 * Sources of a task's FIRST message that a person typed (the quick-start composer, the phone's
 * launch). A start also counts as a person's whenever its source is a send source above; the
 * first line of anything else is framed (send-frame.ts).
 */
export const PERSON_START_SOURCES: ReadonlySet<string> = new Set([
  'quick-start', 'quick-input', 'mobile-launch', 'mobile-launch-bridge', 'cloud-exec-launch',
]);

/** True when `source` names a person typing: a send source, a letter answer, or a person's start. */
export function isPersonSource(source: string | undefined): boolean {
  return sentByPerson(source) || (PERSON_START_SOURCES.has(source ?? '') && !ambientStandIn());
}

/** What a route's source reads of its request: its headers and socket (person-caller.ts). */
type RouteRequest = Parameters<typeof noSessionIsPerson>[0];
const headerOf = (req: RouteRequest, name: string): string => {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? '';
};

/**
 * The source a route reports for a request: its person source, only for the person's own request
 * (web/routes/person-caller.ts isPersonCaller). An agent's request names its session
 * (`x-walnut-caller-sid`, put on every request made through the `walnut` CLI, the `api` op or MCP),
 * a script's names itself an automation (`x-walnut-caller-kind`, cli-sender.ts), a local process
 * with no proof of the person's client and a call through a host's link are no person either, and
 * a browser under automation and a test run say it themselves (stand-in-client.ts). Any of them
 * reaching a person's route is not a person.
 */
export function routeSource(personSource: string, req: RouteRequest): string {
  if (headerOf(req, 'x-walnut-caller-sid')) return 'api-agent';
  const standIn = ambientStandIn();
  if (standIn) return standIn.source;
  return !callerMarkedNotPerson(req) && noSessionIsPerson(req) ? personSource : 'api-agent';
}

/**
 * A request's send is the person's own words (routeSource with a person's source): the one judgment
 * of the leader's send route and of every away path that later files the words as his (the
 * companion's direct and host-judged deliveries, a host replica's send), so an agent's or an
 * automation's send is delivered and never filed as his.
 */
export function routeIsPerson(req: RouteRequest): boolean {
  return routeSource('mobile', req) === 'mobile';
}

/**
 * The same for a socket call (`session:send` over `/ws`): the person's own socket (web/ws/rpc-caller.ts)
 * and no stand-in.
 */
export function socketIsPerson(): boolean {
  return rpcCallerIsPerson();
}

/**
 * Who presses Stop through a route (SessionInterruptEvent.stoppedBy, person-stop.ts): the same reading
 * as a send's, so whoever's words end a Stop is whoever's Stop keeps the session stopped.
 */
export function routeStopper(req: RouteRequest): 'person' | 'stand-in' | 'agent' {
  if (headerOf(req, 'x-walnut-caller-sid')) return 'agent';
  if (ambientStandIn()) return 'stand-in';
  return routeIsPerson(req) ? 'person' : 'agent';
}

/** routeStopper for a socket call. */
export function socketStopper(): 'person' | 'stand-in' | 'agent' {
  if (ambientStandIn()) return 'stand-in';
  return socketIsPerson() ? 'person' : 'agent';
}

/**
 * routeSource for a socket call: the person's own socket sends as `personSource`, a stand-in (a browser
 * under automation, a test run) as its own source, as its HTTP send does, and any other socket as an
 * agent. A stand-in's send is never `api-agent`: that one is a task's send, which reopens a finished
 * task (phase.ts REOPENING_SEND_SOURCES), and a check's window must not.
 */
export function socketSource(personSource: string): string {
  const standIn = ambientStandIn();
  if (standIn) return standIn.source;
  return rpcCallerIsPerson() ? personSource : 'api-agent';
}

/**
 * The source of a queued row sent again (a Retry, a Send now): the person's own puts it back in line
 * (`web-ui-retry`), a session's (`session`) is a peer's nudge, and a caller that is neither sends as the
 * stand-in it says it is (a browser under automation, a test run), else as a peer too. A stand-in's resend is
 * never `peer`: that one is a task's send, which reopens a finished task (phase.ts
 * REOPENING_SEND_SOURCES), as `api-agent` does for its first send (socketSource).
 */
export function resendSource(person: boolean, session = false): string {
  if (person) return 'web-ui-retry';
  return (session ? undefined : ambientStandIn()?.source) ?? 'peer';
}

/**
 * The source a row held for later goes out with when Walnut itself releases it (a message lined up
 * for after the running turn, queue-after-turn.ts), read from the row because its request ended long
 * ago: a stand-in's row (QueuedMessage.standIn) as that stand-in's own source, the person's own row
 * as the phone's send, any other row as the source it was sent with (QueuedMessage.sentAs), so a
 * hold changes nothing about it: a notice of Walnut's own reopens no finished task held or not. A row
 * of an older version names none and goes as a task's. A stand-in's row is never `api-agent`: that one is
 * a task's send, which reopens a finished task (phase.ts REOPENING_SEND_SOURCES), and a check's
 * script or window must not (2026-12-25: its held row was released as `api-agent`). A row that names
 * a stand-in is never the person's, whatever else it says.
 */
export function releasedRowSource(row: { sentBy?: 'person' | 'agent'; standIn?: string; sentAs?: { source: string } }): string {
  const standIn = standInSourceOf(row.standIn);
  if (standIn) return standIn;
  if (row.sentBy === 'person') return 'mobile';
  return row.sentAs?.source ?? 'api-agent';
}

/** The name a request that is not the person's goes by: its stand-in's, else what the CLI says of itself. */
export function routeSenderLabel(req: RouteRequest): string {
  return ambientStandIn()?.label ?? senderLabel(headerOf(req, SENDER_LABEL_HEADER));
}

/** A first message needs the automation's name as well as its sender class. */
export function startRouteSource(personSource: string, req: RouteRequest): string {
  if (headerOf(req, 'x-walnut-caller-sid')) return 'api-agent';
  return !ambientStandIn() && !callerMarkedNotPerson(req) && noSessionIsPerson(req) ? personSource : `automation:${routeSenderLabel(req)}`;
}
