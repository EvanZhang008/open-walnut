/**
 * Who a send to a session came from, read from its source: a person's own words
 * or an agent's (another task, Walnut's notices, triggers, routines, hooks).
 * Free of the queue and the stores, so callers that mock the queue still get the rule.
 */
import { SENDER_LABEL_HEADER, senderLabel } from '../../lib/cli-sender.js';
import { callerMarkedNotPerson, noSessionIsPerson } from '../../web/routes/person-caller.js';
import { ambientAutomatedClient, automatedClientLabel } from './automated-client.js';
import { rpcCallerIsPerson } from '../../web/ws/rpc-caller.js';

/**
 * Send sources a person typed into the session (phase.ts REOPENING_SEND_SOURCES
 * minus the peer and letter paths). Their rows answer a pending permission
 * prompt (QueuedMessage.closesPrompt); every other row waits behind it.
 */
export const PERSON_SEND_SOURCES: ReadonlySet<string> = new Set(['ui', 'mobile', 'cli', 'web-api', 'api-v1', 'chat']);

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
  return (PERSON_SEND_SOURCES.has(source) || PERSON_ONLY_SOURCES.has(source)) && !ambientAutomatedClient() ? 'person' : 'agent';
}

/**
 * The send's words are a person's own: what a row's sentBy of 'person' means (a browser under
 * automation is an agent acting). The one test of who leads a line (sessions/person-words-first.ts),
 * whose turn the agent-ack brake judges (ack-on-person.ts) and, with a person's start sources, a
 * task's first message (isPersonSource).
 */
export function sentByPerson(source: string | undefined): boolean {
  return queueSentBy(source) === 'person';
}

/** The source a person's send takes when a browser under automation made it (automated-client.ts). */
export const AUTOMATED_SEND_SOURCE = 'browser-automation';

/**
 * The source a send or start goes on with: a person's source sent by a browser under automation
 * becomes AUTOMATED_SEND_SOURCE, an agent's, so every event and record it makes later (the phase's
 * reopen, the "a person wrote in it" stamp, a background Recent touch) reads it as one, after the
 * request's scope ended too. Any other source is kept.
 */
export function sendSourceOf<S extends string | undefined>(source: S): S | typeof AUTOMATED_SEND_SOURCE {
  if (!source || !ambientAutomatedClient()) return source;
  return PERSON_SEND_SOURCES.has(source) || PERSON_ONLY_SOURCES.has(source) || PERSON_START_SOURCES.has(source)
    ? AUTOMATED_SEND_SOURCE : source;
}

/**
 * True when `source` is one a person types into a session (PERSON_SEND_SOURCES) and the request is
 * not a browser under automation's (automated-client.ts). Read this, never the set, to decide.
 */
export function isPersonSendSource(source: string | undefined): boolean {
  return PERSON_SEND_SOURCES.has(source ?? '') && !ambientAutomatedClient();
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
  return sentByPerson(source) || (PERSON_START_SOURCES.has(source ?? '') && !ambientAutomatedClient());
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
 * a browser under automation is one too (automated-client.ts). Any of them reaching a person's
 * route is not a person.
 */
export function routeSource(personSource: string, req: RouteRequest): string {
  if (callerMarkedNotPerson(req)) return 'api-agent';
  if (ambientAutomatedClient()) return AUTOMATED_SEND_SOURCE;
  return noSessionIsPerson(req) ? personSource : 'api-agent';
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
 * and no browser under automation.
 */
export function socketIsPerson(): boolean {
  return rpcCallerIsPerson() && !ambientAutomatedClient();
}

/** A first message needs the automation's name as well as its sender class. */
export function startRouteSource(personSource: string, req: RouteRequest): string {
  if (headerOf(req, 'x-walnut-caller-sid')) return 'api-agent';
  const automated = ambientAutomatedClient();
  if (automated) return `automation:${automatedClientLabel(automated)}`;
  if (callerMarkedNotPerson(req)) return `automation:${senderLabel(headerOf(req, SENDER_LABEL_HEADER))}`;
  return noSessionIsPerson(req) ? personSource : `automation:${senderLabel(headerOf(req, SENDER_LABEL_HEADER))}`;
}
