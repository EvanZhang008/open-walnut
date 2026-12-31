/**
 * One host outage, told once per kind of line.
 *
 * While a remote host's link is down, every session on it that tries to start,
 * resume or attach fails with the same host fact (the pool's cached "Connection
 * to <host> failed 0s ago: ..."). Each of those sessions logged it again at warn
 * or error: on 2026-11-14 an expired SSH proxy login on one host gave 280
 * "session: transport start failed" errors in four hours from 27 sessions, every
 * one the same replay of one cause, and the health monitor's log-spike alarm
 * rang for it. The outage itself is told once already: the notification bridge
 * folds such lines into one host card (log-error-bridge.ts, keyed by the same
 * causeKeyForError), the host's status and its sign-in alert say it.
 *
 * So the first line of each (host, level, subsystem, message) inside a window
 * keeps its level; a repeat of it within the window is written at info, carrying
 * `outageRepeat: 'host:<alias>'` so a reader of the log sees why. Only lines
 * whose text names the link being down (the same test the bridge's host card
 * uses) and a non-local host are touched; an error only when the bridge would
 * fold it into that card anyway (inHostCard), so no card is lost. Every other
 * line is unchanged.
 *
 * The dial of a host's link says so itself: a line that carries `linkFailure` (the
 * one-line summary of why the link would not come up) and `host` is the producer of
 * that outage, whatever its words. A host whose SSH login expired is dialled again
 * every minute by whoever needs it (the pool caches a failure for 60s), and on
 * 2026-11-14 each of those dials wrote "DaemonConnection: connect failed" at warn
 * again, 50 an hour for one expired certificate, and the log-spike alarm rang. Its
 * repeats are folded the same way, keyed by the summary too, so a NEW cause (the
 * login renewed, now the network is down) is told at once.
 *
 * A name this machine cannot look up is one outage too, whoever asks for it. When
 * the Mac lost its DNS for six hours (2026-11-19), git-sync's fetch, its bundle
 * push, a task plugin's HTTP client and the host probes each warned on every
 * retry ("Could not resolve host: <name>", "getaddrinfo ENOTFOUND <name>"), ~110
 * an hour per kind, and six log-spike alarms rang for one cause. A warn whose
 * text names a failed lookup of a name is folded the same way, keyed `dns:<name>`
 * (errors keep their level: they raise cards of their own).
 *
 * A warn that says what it hit was a host link failing (`linkDown`, the kind link-failure.ts tags
 * the error with, written by linkFailureFields) repeats that host's outage too, whatever its
 * words: the daemon pushes (triggers, the routine template, the host's copy, hooks, the bridge
 * config) are tried again on every change, and while a link is down or stalls each try fails
 * with a timeout, "lost" or "not connected". On 2026-12-09 a 15 minute network drop on the Mac
 * logged 36 "routine spawn template push failed" warns across five hosts and the log-spike alarm
 * rang; only the "not connected" ones were folded, the timeouts named no link by their words.
 * Its repeats are folded by host and message: the kinds alternate inside one outage.
 *
 * A dial that fails in the seconds after this machine's own wake or network change says
 * nothing about the host: a Mac asleep with its lid shut dark-wakes every 10 to 20 minutes,
 * each wake redials every host while its network is still down, and on 2026-11-28 the two
 * causes that alternated ("the daemon did not answer", "not online") were each told again per
 * window, 30 warns an hour. Such a warn goes at info marked `own-wake` and is not recorded as
 * told (ownWakeExplains, daemon-reconnect-cause.ts).
 *
 * The remote history storage failing to get its credentials is one outage too. On 2026-12-20
 * its credential command's own sign-in had expired, and a sweep that read 130 sessions only
 * the storage held logged two warns per session, the server's and the reader's, and the
 * log-spike alarm rang. Every such failure's words start with one marker
 * (history-remote/credential-failure.ts), so a warn carrying it is folded, keyed
 * `storage:remote-history`.
 *
 * Many hosts' links lost at once are one outage of what they share (core/hosts/links-lost-together.ts).
 * On 2026-12-31 a starved Mac lost 66 links in one minute, and each kind of line about it ("reconnect
 * failed, will retry", "task dir sweep failed") was news once per host. While such a cut lasts, a warn
 * about the link of a host it took is keyed `links-together:<when it began>` in place of its host.
 *
 * The memory lives on globalThis, as the logger's sink and tap do (subsystem.ts):
 * a plugin bundle has its own copy of this module and must share one outage.
 * The error-cause helpers it reads are pure.
 */
import { causeKeyForError, hostOfCauseKey, linkCauseKey, namesLinkDown } from '../core/notifications/error-cause.js';
import { ownWakeExplains } from '../providers/daemon-reconnect-cause.js';
import { isLinkFailureKind } from '../providers/link-failure.js';
import { cutOfHost } from '../core/hosts/links-lost-together.js';
import { REMOTE_CREDENTIALS_FAILED } from '../core/history-remote/credential-failure.js';

/** What a repeat of the remote history storage's credential failure is marked with (`outageRepeat`). */
export const REMOTE_STORAGE_CAUSE = 'storage:remote-history';

/** What a link failure that this machine's own wake explains is marked with (`outageRepeat`). */
export const OWN_WAKE = 'own-wake';

/** What a warn about one of many links lost at once is marked with (`outageRepeat`). */
export const LINKS_TOGETHER = 'links-together';

/** How long one told line covers its repeats. Past it the outage is told again (twice an hour at most per kind). */
export const OUTAGE_REPEAT_WINDOW_MS = 30 * 60_000;
/** Bound on remembered kinds: a runaway set of messages must not grow this map without end. */
const MAX_REMEMBERED = 2_000;
/** Bound on the text read per string field: the test needs only the head of an error. */
const MAX_FIELD_CHARS = 2_000;

const TOLD_KEY = Symbol.for('open-walnut.outageRepeats');
type GlobalWithTold = { [TOLD_KEY]?: Map<string, number> };
function toldMap(): Map<string, number> {
  const g = globalThis as GlobalWithTold;
  return (g[TOLD_KEY] ??= new Map());
}

/** The meta fields the bridge reads a cause from (log-error-bridge.ts causeText), the same here. */
const CAUSE_FIELDS = ['error', 'err', 'reason', 'cause', 'detail', 'message'] as const;

function outageText(message: string, meta?: Record<string, unknown>): string {
  const parts = [message];
  for (const k of CAUSE_FIELDS) {
    const v = meta?.[k];
    if (typeof v === 'string' && v) parts.push(v.length > MAX_FIELD_CHARS ? v.slice(0, MAX_FIELD_CHARS) : v);
  }
  return parts.join('\n');
}

/**
 * The text two tellings of one link failure share. Every word with a digit in it differs
 * between them: a port, a timeout, "42s ago", and the per-call ids (a daemon command's
 * `[traceId=9a847df7]`, a uuid; an id by name is folded whole, digits or not). Only digits were folded until 2026-11-22, so the hex trace
 * id made each "reconnect failed, will retry" news: 34 warns an hour for one outage, and the
 * log-spike alarm rang. The host is in the key already, so a name with a digit loses nothing.
 */
export function sameCauseText(linkFailure: string): string {
  return linkFailure.slice(0, MAX_FIELD_CHARS)
    // An id by name (`traceId=…`), even one that happens to have no digit (`abcdefab`).
    .replace(/\b(\w*id)=[^\s\]),;"']+/gi, '$1=#')
    .replace(/[\w.-]*\d[\w.-]*/g, '#')
}

/**
 * A failed name lookup and the name it was for: node's resolver (getaddrinfo, also
 * inside a DNSException), curl's (git over https: "Could not resolve host: <name>")
 * and ssh's ("Could not resolve hostname <name>: ...").
 */
const DNS_FAILURE_RES: RegExp[] = [
  /getaddrinfo E(?:NOTFOUND|AI_AGAIN) ([\w.-]+)/i,
  /could not resolve host(?:name)?:? ([\w.-]+)/i,
];

/** The name a failed lookup in `text` was for, or null when the text names none. */
export function failedLookupName(text: string): string | null {
  for (const re of DNS_FAILURE_RES) {
    const name = re.exec(text)?.[1]?.replace(/\.+$/, '').toLowerCase();
    if (name && name !== 'localhost') return name;
  }
  return null;
}

/**
 * An error line the bridge folds into the host's one outage card: a session-family
 * condition (its recoveryKeyOf: no explicit key or plugin of its own, a `session`/`obs`
 * line naming its session or task). Any other error keeps a card of its own, so it is
 * never folded here; a warn makes no card, so any warn may be.
 */
function inHostCard(subsystem: string, meta?: Record<string, unknown>): boolean {
  const explicit = meta?.recoveryKey;
  if (typeof explicit === 'string' && explicit.trim()) return /^(session|task):/.test(explicit.trim());
  if (typeof meta?.pluginId === 'string' && meta.pluginId.trim()) return false;
  const root = subsystem.split('/')[0]?.trim();
  if (root !== 'session' && root !== 'obs') return false;
  const id = (v: unknown) => typeof v === 'string' && !!v.trim();
  return id(meta?.sessionId) || id(meta?.taskId);
}

/**
 * The cause this warn/error line only repeats (`host:<alias>`, or `dns:<name>` for a
 * warn about a name that will not resolve), or null when it is news: about neither, the first of its kind in the window, or the
 * window ran out. Records the line as told when it is news about a link.
 */
export function outageRepeatOf(
  level: 'warn' | 'error',
  subsystem: string,
  message: string,
  meta: Record<string, unknown> | undefined,
  now: number = Date.now(),
): string | null {
  if (level === 'error' && !inHostCard(subsystem, meta)) return null;
  const hostHint = typeof meta?.host === 'string' ? meta.host : undefined;
  const linkFailure = meta?.linkFailure;
  /** The outage a warn about this host's link belongs to: the host's own, or the cut that took many. An error keeps its host's card. */
  const outageOf = (cause: string | undefined): string | undefined => {
    const lost = cause && level === 'warn' ? hostOfCauseKey(cause) : null;
    const cutAt = lost ? cutOfHost(lost, now) : null;
    return cutAt === null ? cause : `${LINKS_TOGETHER}:${cutAt}`;
  };
  if (typeof linkFailure === 'string') {
    const cause = outageOf(linkCauseKey(hostHint));
    // A dial that failed in the seconds after this machine's own wake or network change is the
    // machine waking (its network still down), not news about the host: at info, and NOT
    // recorded as told, so the first failure past the grace is still told at warn. The host's
    // status still says the cause (daemon-reconnect-cause.ts). Errors keep their level (cards).
    if (cause && level === 'warn' && ownWakeExplains(now)) return OWN_WAKE;
    // One telling for every host of a cut: its own name in the text is no new cause.
    const sameCause = sameCauseText(cause?.startsWith(LINKS_TOGETHER) && hostHint ? linkFailure.replaceAll(hostHint, '#') : linkFailure);
    return cause ? toldRepeat(`${cause}\u0000${level}\u0000${subsystem}\u0000${message}\u0000${sameCause}`, cause, now) : null;
  }
  // A warn about work a host link failed (linkFailureFields): one outage per host, whatever the kind.
  // The Mac's own daemon dialled by URL (`direct:<ws url>`) is local: its failure is no host outage.
  if (level === 'warn' && isLinkFailureKind(meta?.linkDown) && !hostHint?.startsWith('direct:')) {
    const cause = outageOf(linkCauseKey(hostHint));
    if (cause && ownWakeExplains(now)) return OWN_WAKE;
    if (cause) return toldRepeat(`${cause}\u0000${level}\u0000${subsystem}\u0000${message}`, cause, now);
  }
  const text = outageText(message, meta);
  // The bridge's own test for a host card (log-error-bridge.ts): the text says the link is
  // down, not just an errno one command can hit on a connected host (that stays its session's).
  if (namesLinkDown(text)) {
    const cause = outageOf(causeKeyForError({ text, ...(hostHint ? { host: hostHint } : {}) }));
    // By level too: a quiet warn told first must not quiet the error that raises the card.
    if (cause) return toldRepeat(`${cause}\u0000${level}\u0000${subsystem}\u0000${message}`, cause, now);
  }
  // The remote history storage cannot get its credentials: one outage for every warn of a read
  // that hit it, whichever reader and process wrote it (history-remote/credential-failure.ts).
  if (level === 'warn' && text.includes(REMOTE_CREDENTIALS_FAILED)) {
    return toldRepeat(`${REMOTE_STORAGE_CAUSE}\u0000${level}\u0000${subsystem}\u0000${message}`, REMOTE_STORAGE_CAUSE, now);
  }
  // A name that will not resolve: one outage for every warn that retries it.
  const name = level === 'warn' ? failedLookupName(text) : null;
  return name ? toldRepeat(`dns:${name}\u0000${level}\u0000${subsystem}\u0000${message}`, `dns:${name}`, now) : null;
}

/** `cause` when `key` (which starts with it) was told inside the window; else records it as told now. */
function toldRepeat(key: string, cause: string, now: number): string | null {
  const told = toldMap();
  const last = told.get(key);
  if (last !== undefined && now - last < OUTAGE_REPEAT_WINDOW_MS) return cause;
  if (told.size >= MAX_REMEMBERED) {
    for (const [k, at] of told) if (now - at >= OUTAGE_REPEAT_WINDOW_MS) told.delete(k);
    if (told.size >= MAX_REMEMBERED) told.clear();
  }
  told.set(key, now);
  return null;
}

/**
 * The causes recovered (`host:<alias>` keys, from the recovery that retires the host's
 * card, log-error-bridge.ts releaseAbsorbedKeys): a link that drops again right after
 * is a new outage, and its first line is told again (the card must not sit green).
 */
export function releaseOutageRepeats(causeKeys: string[]): void {
  if (causeKeys.length === 0) return;
  const told = toldMap();
  for (const key of told.keys()) {
    const cause = key.slice(0, key.indexOf('\u0000'));
    if (causeKeys.includes(cause)) told.delete(key);
  }
}

/** Tests only: forget every told line (tests/setup/outage-repeat-reset.ts does it before each test). */
export function resetOutageRepeatsForTests(): void {
  toldMap().clear();
}
