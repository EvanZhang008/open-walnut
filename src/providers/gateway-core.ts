/**
 * Agent gateway — shared pure protocol logic for the daemon twins.
 *
 * daemon-standalone.ts imports this directly (bundled into the bun binary).
 *
 * Zero I/O by design so the bun daemon build can bundle it and L1 unit tests can exercise
 * every branch. Its one import, host-exec-run-id.ts, is pure too and bundled in the daemon.
 */
import { idempotentByRunId } from './host-exec-run-id.js';

// ── Constants ──

export const GATEWAY_SOCKET_FILENAME = 'agent-gateway.sock';

/**
 * Well-known daemon dir. Duplicated from local-daemon.ts on purpose: the daemon
 * twins are standalone deploy artifacts and cannot import server code.
 */
export const PROD_DAEMON_DIR = '/tmp/open-walnut';

/**
 * Well-known gateway socket path — what `walnut` falls back to when no
 * WALNUT_AGENT_SOCKET was injected (a hand-started agent, or the user's own
 * terminal, on a host that runs a daemon). WALNUT_DAEMON_DIR override honoured
 * so tests and ephemeral daemons stay isolated.
 */
export function wellKnownGatewaySocketPath(env?: Record<string, string | undefined>): string {
  return wellKnownGatewaySocketPaths(env)[0];
}

/**
 * Every well-known socket, in the order to try: the WALNUT_DAEMON_DIR one alone
 * when it is set; otherwise /tmp/open-walnut, then $HOME/.cache/open-walnut
 * (where a connect moves the daemon when /tmp is read-only, noexec or full).
 */
export function wellKnownGatewaySocketPaths(env?: Record<string, string | undefined>): string[] {
  const e: Record<string, string | undefined> = env ?? (typeof process !== 'undefined' ? process.env : {});
  if (e.WALNUT_DAEMON_DIR) return [`${e.WALNUT_DAEMON_DIR.replace(/\/+$/, '')}/${GATEWAY_SOCKET_FILENAME}`];
  const home = (e.HOME || '').replace(/\/+$/, '');
  return [
    `${PROD_DAEMON_DIR}/${GATEWAY_SOCKET_FILENAME}`,
    ...(home ? [`${home}/.cache/open-walnut/${GATEWAY_SOCKET_FILENAME}`] : []),
  ];
}

/** A Demo daemon's socket in its short private terminal dir (lib/demo-terminal-dir.ts, past macOS's 103-byte limit otherwise), or null unless that dir is this account's 0700 dir claimed for this generation; self-contained with explicit deps because the source twin inlines it. */
export function demoGatewaySocketPath(
  root: string, generation: string, uid: number | null,
  fs: typeof import('node:fs'), path: typeof import('node:path'), crypto: typeof import('node:crypto'),
): string | null {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) !== root || path.basename(root) !== 'open-walnut-demo') return null;
  if (typeof generation !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(generation)) return null;
  if (uid !== null && (typeof uid !== 'number' || !Number.isInteger(uid) || uid < 0)) return null;
  var hash = crypto.createHash('sha256').update(root + String.fromCharCode(0) + generation).digest('hex').slice(0, 16);
  var dir = '/tmp/walnut-demo-' + (uid === null ? 'user' : String(uid)) + '-' + hash;
  var sock = dir + '/agent-gateway.sock';
  if (sock.length > 103) return null;
  try {
    var st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory() || (uid !== null && st.uid !== uid) || (st.mode & 0o777) !== 0o700) return null;
    var fd = fs.openSync(dir + '/.owner', fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      var marker = fs.fstatSync(fd);
      if (!marker.isFile() || (uid !== null && marker.uid !== uid)) return null;
      if (String(fs.readFileSync(fd, 'utf8')).trim() !== path.join(root, 'data', generation)) return null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  return sock;
}

/**
 * Caller sid a `walnut` invocation sends when it has no WALNUT_SESSION_ID.
 *
 * PROVENANCE LABEL, NEVER AUTHORIZATION. The gateway socket is owner-only 0600
 * and that mode is the entire credential, so whoever sends this sid is already
 * the user who owns the daemon; the label only tells the hub "this did not come
 * from a tracked session" so a letter's sender is stamped honestly. The hub
 * must never grant 'external' anything a tracked session cannot do.
 */
export const EXTERNAL_CALLER_SID = 'external';

/** True for the env-less caller label. Session ids are UUIDs, so no collision. */
export function isExternalCallerSid(sid: string): boolean {
  return sid === EXTERNAL_CALLER_SID;
}

/**
 * caller-proof-v1: a daemon that reads the process on its gateway socket (socket-peer-pid.ts)
 * tells the server whether that process runs inside the session it names, as `callerProof` on the
 * relayed payload. Only the daemon writes it: whatever a caller put there is dropped first, in
 * both twins, and the server reads it only from a daemon that advertises this capability.
 */
export const CALLER_PROOF_CAPABILITY = 'caller-proof-v1';
/** A daemon that relays a trigger check's calls with `triggerCaller` and drops a forged one (trigger-check-core.ts, same value). */
export const TRIGGER_CALLER_CAPABILITY = 'trigger-caller-v1';

/**
 * A relayed payload as the server may read it: callerProof and triggerCaller are a daemon's own
 * word, and a daemon too old to drop one a caller wrote passes it on, so each is kept only from a
 * daemon that says its capability. Undefined for a payload that is not an object.
 */
export function vouchedGatewayPayload(payload: unknown, has: (capability: string) => boolean): Record<string, unknown> | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  let body = payload as Record<string, unknown>;
  if ('callerProof' in body && !has(CALLER_PROOF_CAPABILITY)) {
    const { callerProof: _dropped, ...rest } = body;
    body = rest;
  }
  if ('triggerCaller' in body && !has(TRIGGER_CALLER_CAPABILITY)) {
    const { triggerCaller: _dropped, ...rest } = body;
    body = rest;
  }
  return body;
}
/** The ops whose server side reads the proof: the rest relay as before, with no process lookup. */
export const CALLER_PROOF_OPS: readonly string[] = ['approval_request', 'approval_consume'];

export interface CallerProof {
  v: 1
  /** The asking process descends from the session's own process (its CLI or ACP worker). */
  verified: boolean
  pid?: number
  /** Not verified because the daemon could not tell (no live process recorded for the session, a
   *  peer it could not read), as against one it saw outside the session. */
  unchecked?: boolean
  /** The name of the process that started the asker, and its command line. */
  process?: string
  ranBy?: string
}

/** The payload with no `callerProof` of the caller's own. Pure. */
export function withoutCallerProof<T extends Record<string, unknown>>(payload: T): T {
  if (!payload || typeof payload !== 'object' || !('callerProof' in payload)) return payload;
  const { callerProof: _dropped, ...rest } = payload;
  return rest as T;
}

/** Whether this relayed payload is one the daemon checks the asking process for. Pure. */
export function wantsCallerProof(capability: string, payload: Record<string, unknown> | undefined): boolean {
  return capability === 'tools.call' && typeof payload?.name === 'string' && CALLER_PROOF_OPS.includes(payload.name);
}

/**
 * Hard cap on a single NDJSON request line (bytes). Oversized → reject + close.
 *
 * 28MB, not the original 256KB: one `walnut tools call human_inbox_send` is ONE
 * line, so this bound WAS the letter body cap (200KB), and a daily digest that
 * embeds its podcast as base64 audio or video is megabytes.
 *
 * It bounds the INLINE lane ONLY, and is no longer the ceiling on what an agent
 * can send. A payload over GATEWAY_INLINE_ARGS_MAX_BYTES (1MB) travels as a PATH
 * (`argsFile`): the hub range-reads the file off the calling host's daemon in 2MB
 * chunks, so a 100MB letter body never touches this line at all. See
 * core/peers/gateway-args-file.ts.
 *
 * It must still sit BELOW the 32MB WS frame maxPayload that an inline request
 * crosses on a remote host — raising it past the frame would trade a clean 413
 * for a socket the peer closes with 1009. Ratchets:
 * tests/unit/peers/gateway-core.test.ts and tests/core/human-inbox-caps.test.ts.
 *
 * Safe to be this big: the socket is 0600 owner-only, that mode IS the
 * credential, and the daemon reads one request per connection. The twins count
 * bytes and scan for the newline INCREMENTALLY (never re-measuring the whole
 * buffer per chunk), so a 28MB line is one linear pass, not a quadratic one.
 */
export const GATEWAY_MAX_LINE_BYTES = 28 * 1024 * 1024;

/** Default wait for the Mac hub to answer a relayed gateway request. */
export const GATEWAY_HUB_TIMEOUT_MS = 20_000;

/** The longest `waitMs` a CLI may ask for. */
export const GATEWAY_WAIT_MAX_MS = 180_000;
/** Waiting for a server to come back stops this long before the call's end: a relay gets at least this. */
export const GATEWAY_MIN_RELAY_MS = 8_000;

/**
 * A line's `waitMs` as the daemon grants it, clamped to [GATEWAY_MIN_RELAY_MS, GATEWAY_WAIT_MAX_MS];
 * undefined when the line names no wait (anything but a positive number). The one clamp of the
 * daemon's plan, the client's builder (gateway-request.ts) and the host call entry's answer time.
 */
export function gatewayWaitMs(waitMs: unknown): number | undefined {
  if (typeof waitMs !== 'number' || !Number.isFinite(waitMs) || waitMs <= 0) return undefined;
  return Math.min(GATEWAY_WAIT_MAX_MS, Math.max(GATEWAY_MIN_RELAY_MS, Math.floor(waitMs)));
}

/**
 * A call's plan. `never`: its client chose not to wait for a server (`waitMs: 0`); `identifyBy`:
 * a call that named no wait waits for a server socket naming its Walnut until then (gatewayIdentifyPlan).
 */
export interface GatewayCallPlan { deadline: number; waits: boolean; never?: true; identifyBy?: number }

/**
 * When a call ends, and whether it may wait for a server to come back. A CLI
 * that names its `waitMs` (a newer `walnut`) gets that time (clamped), waits
 * while no server is there, and is sent again within it. A caller that names
 * none (an older `walnut`) is answered as before: no server is hub_unreachable at
 * once, and one relay has the hub timeout (a socket that closes inside it still
 * sends it again); it only waits a moment for a server that is starting
 * (gatewayIdentifyPlan). `waitMs: 0` is a caller that chose not to wait at all
 * (the Mac's own CLI, which falls back to HTTP; a display record): never held.
 */
export function gatewayCallPlan(waitMs: number | undefined, hubTimeoutMs: number, now: number): GatewayCallPlan {
  const wait = gatewayWaitMs(waitMs);
  if (wait !== undefined) return { deadline: now + wait, waits: true };
  return waitMs === 0 ? { deadline: now + hubTimeoutMs, waits: false, never: true } : { deadline: now + hubTimeoutMs, waits: false };
}

/**
 * How long a call that names no wait (an older client) may wait for a server socket that is here
 * and has not said whose Walnut it is yet (a server starting). 2026-11-23: a session's task_create
 * failed with hub_unreachable 13 s after a deploy restarted the server, whose socket was connected
 * and not bound yet. Counted from the call's arrival; a relay after it still has the whole hub
 * timeout, so the answer comes within this and the hub timeout (26 s by default), inside an older
 * client's 30 s socket time and the host call entry's answer time.
 */
export const GATEWAY_IDENTIFY_WAIT_MS = 6_000;

/**
 * The plan of a call that named no wait, to wait for a server that is identifying: until
 * `identifyBy` (its arrival and `windowMs`, kept across its resends), its deadline moved so a
 * relay after the wait keeps the whole hub timeout. Null for a call that may wait anyway, one
 * whose client chose not to (`never`), and once the window has passed.
 */
export function gatewayIdentifyPlan<P extends GatewayCallPlan>(plan: P, hubTimeoutMs: number, windowMs: number, now: number): { plan: P; atMostMs: number } | null {
  if (plan.waits || plan.never) return null;
  const identifyBy = plan.identifyBy ?? plan.deadline - hubTimeoutMs + windowMs;
  if (identifyBy <= now) return null;
  return { plan: { ...plan, identifyBy, deadline: Math.max(plan.deadline, identifyBy + Math.max(hubTimeoutMs, GATEWAY_MIN_RELAY_MS)) }, atMostMs: identifyBy - now };
}

/**
 * May a relay that went to a server of run `sentRun` be sent again to a socket of
 * run `targetRun`? A server dedupes a relay it sees twice (by daemon instance and
 * relay id) within its own run only, so a call that may change something goes
 * again only to the run it first went to; one this host could answer from its
 * copy (a read) may go anywhere, and so may one the target server itself names
 * read-only in its hello (`targetReadsIt`, helloReadOps): running a read again
 * changes nothing. So may a write its caller made idempotent by its own run id
 * (`idempotent`, host-exec-run-id.ts idempotentByRunId: a host_exec under its `job_id`) to a server
 * that says in its hello it keeps run ids (`resendIds`, `targetKeepsRunIds`, serverHello): the next
 * run answers a repeated id with the run it has or reads it from the target daemon, never
 * starts a second one; an older server, which keeps no sent ids, is sent it only in its own run (2026-12-05: three host_exec calls came back hub_timeout because their
 * server run stopped under them and nothing was sent to the next). An older server names no run
 * and no reads: nothing else is sent to it twice.
 */
export function relayMayResendTo(relay: { run?: string; readable: boolean; idempotent?: boolean }, targetRun: string | undefined, targetReadsIt = false, targetKeepsRunIds = false): boolean {
  if (relay.readable || targetReadsIt || (relay.idempotent === true && targetKeepsRunIds)) return true;
  return typeof relay.run === 'string' && relay.run.length > 0 && relay.run === targetRun;
}

/**
 * A relay of a tools.call whose op the caller made idempotent by its own run id (host_exec under its
 * `job_id`, host-exec-run-id.ts idempotentByRunId): relayMayResendTo lets it go to any server run.
 * A call whose arguments went as a file (`argsFile`) shows no id here and is never one.
 */
export function relayIsIdempotent(capability: string, payload: { name?: unknown; args?: unknown }): boolean {
  if (capability !== 'tools.call' || typeof payload.name !== 'string') return false;
  const args = payload.args;
  return idempotentByRunId(payload.name, args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : undefined);
}

/**
 * The server answered a relay that it is stopping (`server_restarting`, src/core/hosts/host-exec-target.ts
 * hostAwayError: a deploy cut the call short, and the host it reached is fine): the relay waits for
 * the next server and goes to it instead of passing that answer on, when that server may run it again
 * (relayMayResendTo: a call readable from a copy, one its server names read-only, or a write its
 * caller made idempotent by its own run id) and time is left for it. A call that may change
 * something is answered as it was: the next run would run it a second time. 2026-11-30: 34 reads of clouddev jobs came back "Walnut lost clouddev" at the
 * morning's 7 deploys, each read the moment its deploy began.
 */
export function relayWaitsOutServerStop(o: { apiCode?: string; errorCode?: string; readable: boolean; readOnly: boolean; idempotent?: boolean; leftMs: number; minMs: number }): boolean {
  if (o.apiCode !== 'server_restarting' && o.errorCode !== 'server_restarting') return false;
  return (o.readable || o.readOnly || !!o.idempotent) && o.leftMs >= o.minMs;
}

/** A relay is judged late only past its caller's wait by this much: the two machines' clocks differ a little. */
export const RELAY_LATE_MARGIN_MS = 5_000;

/**
 * A relay reached its server after the caller on the host had stopped waiting for it: how late it
 * is (ms past the caller's wait), or null when it is taken as before. The server does not run such
 * a call: the host told its caller "timed out" long ago, and a write run now is one nobody knows of.
 * 2026-12-07: a host sent `task_pin_set` at 18:07:07Z to a Mac that had just closed its lid, told
 * its caller `hub_timeout` at 18:07:27Z, and the Mac ran it in a dark wake at 18:09:11Z; a
 * `task_send` sent at 18:07:18Z was sent again by its session, and both copies were delivered.
 *
 * Judged only when the host said when it sent the relay (`sentAtMs`, moved onto the server's clock by
 * its caller: core/peers/relay-late.ts) and how long its caller waits, and only when this machine
 * slept after that (`sleptMs`, the sleep ledger): the sleep is what holds a frame back for minutes,
 * and on a machine that did not sleep two clocks that differ are never read as lateness. A host
 * that slept as well (a laptop host) still holds the relay with the time it had awake: it gets the
 * refusal with `late`, and sends the relay once more (relayGoesAgainWhenLate), which is then in time.
 */
export function relayCameLateMs(o: { sentAtMs?: number; callerWaitsMs?: number; receivedAt: number; sleptMs: number }): number | null {
  if (o.sentAtMs === undefined || o.callerWaitsMs === undefined || !(o.sleptMs > 0)) return null;
  const late = o.receivedAt - o.sentAtMs - o.callerWaitsMs;
  return late > RELAY_LATE_MARGIN_MS ? late : null;
}

/**
 * The refusal a server gives a relay that came late (relayCameLateMs): nothing ran. `late` names the
 * attempt it judged by its send time, so the host tells it from a later attempt of the same relay.
 */
export function lateRelayRefusal(relayId: number, sentAtMs: number): { relayId: number; error: string; errorCode: 'hub_unreachable'; detail: { late: true; sentAtMs: number } } {
  return {
    relayId,
    error: 'This call reached the Walnut server too late (its machine was asleep), so nothing ran. Run it again.',
    errorCode: 'hub_unreachable',
    detail: { late: true, sentAtMs },
  };
}

/** A relay's answer says the server did not run it because it came late (lateRelayRefusal). */
export function isLateRelayRefusal(detail: unknown): boolean {
  return !!detail && typeof detail === 'object' && (detail as { late?: unknown }).late === true;
}

/**
 * A late refusal is about an attempt that went out before the relay's last one (the server read two
 * attempts after its sleep, or the host sent again meanwhile): the host drops it and keeps waiting
 * for the answer to the last attempt, which that server may be running.
 */
export function lateRefusalOfEarlierAttempt(detail: unknown, lastSentAt: number | undefined): boolean {
  const at = (detail as { sentAtMs?: unknown } | null)?.sentAtMs;
  return isLateRelayRefusal(detail) && typeof at === 'number' && lastSentAt !== undefined && at < lastSentAt;
}

/**
 * The host still holds a relay its server refused as late: it goes to that server once more when the
 * caller has time left (this host slept too, so its caller waits still), never a second time (two
 * clocks far apart would send it in a loop).
 */
export function relayGoesAgainWhenLate(o: { late: boolean; wentAgain: boolean; leftMs: number; minMs: number }): boolean {
  return o.late && !o.wentAgain && o.leftMs >= o.minMs;
}

/**
 * A read relayed to the leader got no answer: does it fall to this host's own service (a service
 * without a copy, which answers it from its slice or with `no_copy`) instead of waiting for that
 * leader? Only a read the leader named read-only (running it again changes nothing), only when the
 * leader is not heard: its socket closed under the relay (a closed link, or one the keepalive closed
 * for its missed beats), or nothing came on it since the attempt went out (a silent link: a closed
 * lid keeps its socket open and says nothing, while a busy leader still answers its beats), and only
 * with time left for the service to answer. The replica's dispatcher answers a read away on its
 * first failed stream the same way (replica/dispatch.ts). 2026-11-25 (tests/e2e/copyless-away-cut-e2e.test.ts
 * R3): such a read held the session's `walnut` call for the CLI's whole wait (90 s), long after the
 * leader's quiet window had ended and the service could answer it at once.
 */
export function readFallsToService(o: { readOnly: boolean; withoutCopy: boolean; leaderHeardSinceSent: boolean; leftMs: number; minRelayMs: number }): boolean {
  return o.readOnly && o.withoutCopy && !o.leaderHeardSinceSent && o.leftMs >= o.minRelayMs;
}

/**
 * A link said something after `since` (any frame or pong: `lastHeardAt`). The one reading of "heard
 * since it was sent" for a read that falls to the service, a call that passes a silent leader by, and
 * a relay that leaves a silent link (relay-link-core.ts).
 */
export function heardSince(lastHeardAt: number | undefined, since: number): boolean {
  return (lastHeardAt ?? 0) > since;
}

/** A call that fell to the service (readFallsToService) passes its leader by while that leader stays silent since `silentSince`. */
export function passesSilentLeader(silentSince: number | undefined, lastHeardAt: number | undefined): boolean {
  return silentSince !== undefined && !heardSince(lastHeardAt, silentSince);
}

/** Most op names one hello may list as read-only (the registry has about 60). */
export const HELLO_READ_OPS_MAX = 500;
const READ_OP_NAME = /^[A-Za-z0-9_.:-]{1,80}$/;

/**
 * The ops a server's hello names read-only (`readOps`, its op registry's
 * `readonly` tag). 2026-11-03: a `host_list` relayed 0.3 s before a deploy
 * stopped the server was never sent to the next run, which said hello 11 s
 * later, and the call ended hub_timeout after 90 s. A relay of an op the target
 * names here may go to it whatever run it first went to (relayMayResendTo).
 * Bounded; a list that is not an array of names is no list.
 */
export function helloReadOps(raw: unknown): Set<string> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = new Set<string>();
  for (const name of raw.slice(0, HELLO_READ_OPS_MAX)) if (typeof name === 'string' && READ_OP_NAME.test(name)) out.add(name);
  return out.size > 0 ? out : undefined;
}

/** One attempt's wait: the hub timeout, or what is left of the call when that is less. */
export function relayAttemptMs(deadline: number, now: number, hubTimeoutMs: number): number {
  return Math.max(0, Math.min(hubTimeoutMs, deadline - now));
}

/** Between a busy refusal and asking again. */
export const GATEWAY_BUSY_AGAIN_MS = 1_000;

/**
 * Ops whose `busy` refusal comes before anything starts and after the server
 * already waited for a slot (host-exec.ts takeSlot): asking again runs nothing
 * twice. host_copy, host_http and host_mcp_* refuse before anything starts too,
 * but at once: asking again there would poll the server every second.
 */
const BUSY_AGAIN_OPS: ReadonlySet<string> = new Set(['host_exec']);

/** The op executor's words for a 429 `busy` (src/ops/executor.ts). */
const BUSY_REFUSAL_PREFIX = 'Walnut API error (busy):';

/** An op whose busy refusal a host's gateway asks again (BUSY_AGAIN_OPS). */
export function isBusyAgainOp(opName: unknown): boolean {
  return typeof opName === 'string' && BUSY_AGAIN_OPS.has(opName);
}

/** A server's "no slot free, nothing ran" answer to one of BUSY_AGAIN_OPS. */
export function isBusyRefusal(opName: unknown, errorText: unknown): boolean {
  return isBusyAgainOp(opName) && typeof errorText === 'string' && errorText.startsWith(BUSY_REFUSAL_PREFIX);
}

/**
 * How long to wait before a relayed call the server refused as busy goes again
 * as a NEW relay (the server answers a relay id it saw with the same refusal),
 * or null to hand the refusal back. 2026-11-04: 12 host_exec at once from
 * clouddev, 4 refused after a 4 s wait though each run took 2 s. The resend
 * must still have a whole hub timeout: the server times its holds as if the
 * relay had that (daemon-connection.ts answerGatewayRequest), so a run it
 * starts gets its answer back in time.
 */
export function busyRelayAgainMs(opName: unknown, errorText: unknown, deadline: number, now: number, hubTimeoutMs: number): number | null {
  if (!isBusyRefusal(opName, errorText)) return null;
  const left = deadline - (now + GATEWAY_BUSY_AGAIN_MS);
  return left >= busyRelayMinLeftMs(hubTimeoutMs) ? GATEWAY_BUSY_AGAIN_MS : null;
}

/**
 * How long to wait before a relayed call the server answered `hostUpdating` goes again as a NEW
 * relay, or null to hand the answer back. The server waits for the host within one relay's answer
 * time (about 12 s of 20); a caller on a host mostly waits longer (the CLI 90 s), and the host's
 * new Walnut server is up within that. 2026-12-27 14:46Z: ten calls to a dev host ended 503 in the
 * 11 s it took to come back from its own update, seven of them after exactly 12 s.
 */
export function hostUpdateAgainMs(capability: string, api: GatewayApiAnswer | undefined, deadline: number, now: number, hubTimeoutMs: number): number | null {
  if (capability !== 'tools.call' || api?.hostUpdating !== true) return null;
  const left = deadline - (now + GATEWAY_BUSY_AGAIN_MS);
  return left >= busyRelayMinLeftMs(hubTimeoutMs) ? GATEWAY_BUSY_AGAIN_MS : null;
}

/** What a busy call asked again must still have of its time when it goes. */
export function busyRelayMinLeftMs(hubTimeoutMs: number): number {
  return Math.max(GATEWAY_MIN_RELAY_MS, hubTimeoutMs);
}

/** Effective hub timeout — WALNUT_GATEWAY_TIMEOUT_MS overrides (tests only). */
export function gatewayHubTimeoutMs(): number {
  const raw = typeof process !== 'undefined' ? process.env?.WALNUT_GATEWAY_TIMEOUT_MS : undefined;
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return GATEWAY_HUB_TIMEOUT_MS;
}

// ── Protocol types ──

// peers.* are tombstones: still ACCEPTED on the wire so the capability router
// can answer with a pointer to the replacement op instead of a bare
// unknown-op error (old daemons / stale session guidance still say "peers").
export const GATEWAY_OPS = ['peers.list', 'peers.send', 'tools.list', 'tools.call'] as const;
export type GatewayOp = (typeof GATEWAY_OPS)[number];

/** Full error-code table (plan §2d) — shared by the walnut CLI and the socket protocol. */
export type GatewayErrorCode =
  | 'unknown_peer'
  | 'ambiguous_peer'
  | 'self_send'
  | 'throttled'
  | 'queue_full'
  | 'target_awaiting_permission'
  | 'target_archived'
  | 'unknown_caller'
  | 'hub_unreachable'
  | 'hub_timeout'
  | 'bad_request'
  | 'unsupported_version'
  | 'unsupported_replica'
  /** A host's own Walnut server answered while its leader is away: this call needs the leader. */
  | 'needs_leader'
  /** The calling host is revoked on this leader (session-channel/revoked-hosts.ts): nothing it relays runs. */
  | 'host_revoked'
  | 'internal';

export interface GatewayError {
  code: GatewayErrorCode;
  message: string;
  /** Present on `throttled` — when the sender's window frees up. */
  retryAfterMs?: number;
  /** Extra structured context (e.g. `ambiguous_peer` candidates, `queue_full` depth). */
  detail?: unknown;
  /**
   * The op ran and Walnut's API answered it with this HTTP status and error code (a server that
   * sends it: the relay's `api`). What a trigger check's run reads to tell a fault of the machine
   * from its script's (trigger-check-core.ts machineFaultOf); older clients ignore it.
   */
  api?: GatewayApiAnswer;
  /**
   * The answer was lost (`hub_timeout`) and the op only reads, as the server names it (its op
   * registry's `readonly`, or the readOps of its hello): the client sends it again under its call id
   * without asking op_result first (lost-call-follow.ts). Older servers and daemons leave it out.
   */
  readOnly?: true;
}

/** A relay reply's `readOnly`: only the literal `true` counts (gatewayErrorReplyFields writes it). */
export function gatewayReadOnlyOf(raw: unknown): { readOnly: true } | Record<string, never> {
  return raw === true ? { readOnly: true } : {};
}

/** The HTTP answer of Walnut's API to a relayed op that failed. */
export interface GatewayApiAnswer {
  status: number; code?: string;
  /**
   * The host the call needs is being updated right now and is back within seconds, and the server
   * says the call may go again as it is: nothing of it ran, or running it again changes nothing
   * (core/hosts/host-exec-target.ts). Older servers and gateways leave it out.
   */
  hostUpdating?: true;
}

/**
 * The error fields of a server's `gateway-result` for a relayed call that failed, built in one place
 * for every server that answers a host (daemon-connection.ts for the Mac's relay, backup-gateway.ts
 * for the companion's): the message, the code older daemons read, the API's answer, and whether the
 * op only reads (a lost read's client sends it again).
 */
export function gatewayErrorReplyFields(e: { code: string; message: string; api?: GatewayApiAnswer; readOnly?: true }): { error: string; errorCode: string; api?: GatewayApiAnswer; readOnly?: true } {
  return { error: e.message, errorCode: e.code, ...(e.api ? { api: e.api } : {}), ...gatewayReadOnlyOf(e.readOnly) };
}

/** A relay reply's `api`, or undefined when it is missing or malformed (never trusted as more). */
export function gatewayApiAnswerOf(raw: unknown): GatewayApiAnswer | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as { status?: unknown; code?: unknown };
  if (typeof r.status !== 'number' || !Number.isInteger(r.status) || r.status < 100 || r.status > 599) return undefined;
  const code = typeof r.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(r.code) ? r.code : undefined;
  return { status: r.status, ...(code ? { code } : {}), ...((r as { hostUpdating?: unknown }).hostUpdating === true ? { hostUpdating: true } : {}) };
}

/** One request line on the unix socket (walnut CLI → daemon). */
export interface GatewayRequest {
  v: 1;
  op: GatewayOp;
  /** The caller's $WALNUT_SESSION_ID — a lookup key only; daemon resolves the real sid. */
  sid: string;
  args: Record<string, unknown>;
  /**
   * How long the CLI waits for this answer in all (a newer `walnut`); the daemon queues and resends
   * within it. 0: the caller chose not to wait for a server (gatewayCallPlan `never`).
   */
  waitMs?: number;
}

/** One response line on the unix socket (daemon → walnut CLI). */
export type GatewayResponse =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; error: GatewayError };

export type ParseGatewayResult =
  | { ok: true; request: GatewayRequest }
  | { ok: false; error: GatewayError };

// ── Pure functions ──

function err(code: GatewayErrorCode, message: string): ParseGatewayResult {
  return { ok: false, error: { code, message } };
}

/**
 * Parse + validate a single NDJSON request line from the agent socket.
 * Never throws; every failure maps to a typed GatewayError.
 */
export function parseGatewayLine(line: string): ParseGatewayResult {
  if (new TextEncoder().encode(line).length > GATEWAY_MAX_LINE_BYTES) {
    return err('bad_request', `request line exceeds ${GATEWAY_MAX_LINE_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return err('bad_request', 'request is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return err('bad_request', 'request must be a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) {
    return err('unsupported_version', `unsupported protocol version: ${JSON.stringify(obj.v)}`);
  }
  if (typeof obj.op !== 'string' || !(GATEWAY_OPS as readonly string[]).includes(obj.op)) {
    return err('bad_request', `unsupported op: ${JSON.stringify(obj.op)}`);
  }
  if (typeof obj.sid !== 'string' || obj.sid.length === 0) {
    return err('bad_request', 'missing sid');
  }
  let args: Record<string, unknown> = {};
  if (obj.args !== undefined) {
    if (typeof obj.args !== 'object' || obj.args === null || Array.isArray(obj.args)) {
      return err('bad_request', 'args must be an object');
    }
    args = obj.args as Record<string, unknown>;
  }
  // A positive wait, or 0 (no wait, on purpose); anything else names none.
  const waitMs = typeof obj.waitMs === 'number' && Number.isFinite(obj.waitMs) && obj.waitMs >= 0 ? obj.waitMs : undefined;
  return { ok: true, request: { v: 1, op: obj.op as GatewayOp, sid: obj.sid, args, ...(waitMs !== undefined ? { waitMs } : {}) } };
}

const MAX_ALIAS_HOPS = 5;

/**
 * Resolve the env-reported sid to the CURRENT sid the daemon tracks.
 * Fresh sessions spawn with a tmp id that cmdRename later replaces, so the
 * alias map may chain (tmp → renamed → renamed again). Capped at 5 hops to
 * make a cyclic/corrupt alias table terminate. Returns null when the sid is
 * unknown (→ unknown_caller, request never leaves the host).
 */
export function resolveCallerSid(
  sid: string,
  sessions: { has(sid: string): boolean },
  aliases: Map<string, string>,
): string | null {
  let cur = sid;
  for (let hop = 0; hop <= MAX_ALIAS_HOPS; hop++) {
    if (sessions.has(cur)) return cur;
    const next = aliases.get(cur);
    if (next === undefined || next === cur) return null;
    cur = next;
  }
  return null;
}

/**
 * Caller identity for one gateway request (what handleGatewayLine uses in both
 * twins). 'external' passes through untouched — it is not a tracked session and
 * never will be, and the owner-only socket already vouched for the caller.
 * Every OTHER sid must still resolve to a session this daemon tracks; null →
 * unknown_caller and the request never leaves the host.
 */
export function resolveGatewayCallerSid(
  sid: string,
  sessions: { has(sid: string): boolean },
  aliases: Map<string, string>,
): string | null {
  if (isExternalCallerSid(sid)) return EXTERNAL_CALLER_SID;
  return resolveCallerSid(sid, sessions, aliases);
}

// ── On-PATH `walnut` shim (pure helpers; both twins use these rules) ──

/**
 * Canonical argv keyword that makes the daemon artifact run as the on-host
 * walnut CLI instead of starting a daemon: `<artifact> walnut tools list`.
 */
export const DAEMON_CLI_KEYWORD = 'walnut';

/**
 * Deprecated keyword the dispatch must KEEP accepting. Every shim written by a
 * daemon deployed before 2026-08-30 says `wn`, and those files live on hosts we
 * do not redeploy synchronously (a shim is rewritten only when its daemon next
 * boots). Dropping the alias would break `walnut` inside every already-running
 * session on such a host until then.
 */
export const DAEMON_CLI_KEYWORD_LEGACY = 'wn';

/** True for either dispatch keyword — canonical `walnut` or legacy `wn`. */
export function isDaemonCliKeyword(action: string | undefined | null): boolean {
  return action === DAEMON_CLI_KEYWORD || action === DAEMON_CLI_KEYWORD_LEGACY;
}

/** POSIX single-quoting for a path embedded in the /bin/sh shim. */
export function shimQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

/**
 * The whole `/bin/sh` shim body. `argv` is the command that runs the daemon
 * artifact (a compiled binary alone, or an interpreter + script), and the
 * canonical keyword is appended so new shims never write the legacy `wn`.
 *
 * `daemonDir`: the dir of the daemon that wrote the shim (its gateway socket's dir). The shim
 * names it in WALNUT_DAEMON_DIR when the caller named none, so a call with no socket in its env
 * reaches THAT daemon (a caller's own WALNUT_DAEMON_DIR still picks another daemon), never
 * the first well-known one (wellKnownGatewaySocketPaths). On a host where another Walnut keeps
 * the default places (service-set.ts), /tmp/open-walnut is that Walnut's daemon: a check or a
 * host_exec run of this Walnut that found this shim on PATH went there (2026-11-28).
 */
export function gatewayShimScript(argv: string[], daemonDir?: string): string {
  const pin = daemonDir ? 'if [ -z "${WALNUT_DAEMON_DIR:-}" ]; then WALNUT_DAEMON_DIR=' + shimQuote(daemonDir) + '; export WALNUT_DAEMON_DIR; fi\n' : '';
  return '#!/bin/sh\n' + pin + 'exec ' + argv.map(shimQuote).join(' ') + ' ' + DAEMON_CLI_KEYWORD + ' "$@"\n';
}

/** Filename of the stable in-daemon-dir copy of the artifact the shim execs. */
export const SHIM_CORE_BASENAME = 'walnut-core';

/**
 * Does the stable copy at `<daemon dir>/bin/walnut-core` need to be (re)written?
 *
 * Why a copy exists at all: on the hub the daemon binary is booted from a STAGE
 * TEMP dir (dev-prod clones dist/ into /var/folders/... before launching), and
 * the next deploy deletes that clone. A shim that exec'd `process.execPath`
 * directly then pointed at a path that no longer exists, so every `walnut` call
 * inside a live session died with exit 126 — the shim outlived its target.
 *
 * Why the check is this cheap: the artifact is ~60MB, the daemon boots often,
 * and /tmp is not fast. Size + a version stamp written next to the copy is
 * enough — the daemon version is a content hash of the daemon sources, so a
 * changed artifact always changes either the stamp or the size.
 */
export function shimCoreNeedsCopy(input: {
  /** Size of the running artifact, or null when it can't be stat'd. */
  srcSize: number | null;
  /** Size of the existing stable copy, or null when absent. */
  dstSize: number | null;
  /** Contents of the `<copy>.version` stamp, or null when absent. */
  stampedVersion: string | null;
  /** This daemon's version. */
  version: string;
}): boolean {
  const { srcSize, dstSize, stampedVersion, version } = input;
  if (srcSize === null || srcSize <= 0) return false; // nothing trustworthy to copy
  if (dstSize === null) return true;                  // no copy yet
  if (dstSize !== srcSize) return true;               // different artifact
  if (!stampedVersion || stampedVersion !== version) return true;
  return false;
}
