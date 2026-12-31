/**
 * WebSocket client — singleton, auto-reconnects, dispatches events.
 *
 * Uses the structured `log` helper so every WS log line can be traced
 * across browser ↔ server by grepping a full sessionId / rpcId.
 */

import { log } from '@/utils/log';
import { getDeviceToken, renewalDue, renewSignIn, tokenExpired } from './device-token';
import { getUnpairedState, noteAuthRefusal, subscribeUnpaired } from './unpaired';
import { wsProtocolsFor } from '../../../src/lib/ws-bearer-protocol';
import { LEAN_SIGNATURE, LeanFrameCache } from './ws-lean';
import { mintOpId } from './op-id';
import { AUTOMATED_PARAM, automatedWindow, testRunLabel } from './test-run';
import { SEND_CLIENT_PARAM, sendClientName } from './send-client';
import { runningBundleId } from '../utils/running-bundle';
import { leaderErrorMessage, WS_LEADER_AWAY, WS_LEADER_BACK } from './leader-presence';
import { demoPageGeneration, initDemoGeneration, isDemoOrigin } from '../utils/demo-generation';
import { fitsUtf8Bytes, utf8ByteLength } from '../utils/utf8-bytes';
import { noteWork } from '../utils/frame-work';
import { RPC_METHODS } from './rpc-methods';

/** WebSocket frame types matching the server protocol. */
export interface WsEventFrame {
  type: 'event';
  name: string;
  data: unknown;
  seq: number;
}

export interface WsReqFrame {
  type: 'req';
  id: string;
  method: string;
  payload: unknown;
  /** One per user action (api/op-id.ts): a host replica keeps it on forward and journal. */
  opId?: string;
  /** A test window's label (./test-run.ts), beside the payload so a payload of any shape arrives as sent. */
  testRun?: string;
}

export interface WsResFrame {
  type: 'res';
  id: string;
  ok: boolean;
  payload?: unknown;
  error?: string;
}

type WsFrame = WsEventFrame | WsResFrame;

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';
type EventCallback = (data: unknown) => void;
type AnyEventCallback = (name: string, data: unknown) => void;
type ConnectionCallback = (state: ConnectionState) => void;

let reqCounter = 0;
function nextReqId(): string {
  return `r${++reqCounter}-${Date.now().toString(36)}`;
}

// Suppress noisy high-frequency streaming events from logging
const SUPPRESSED_EVENTS = new Set([
  'session:text-delta',
  'session:thinking-delta',
  'agent:text-delta',
  'agent:thinking',
]);

/**
 * RPC methods whose `→` / `← OK` lines are logged at debug instead of info.
 *
 * `browser:logs` is the load-bearing one: it is the transport the browser logger
 * uses to ship console output to the server. Logging its own send at info made it
 * SELF-FEEDING — one flush logs "RPC → browser:logs", which the console patch
 * captures as a new entry, which the next flush ships, forever. Measured
 * 2026-08-10 on a normal day: 28,640 of 146,461 production log lines (~20%) were
 * the logger reporting on itself, plus a matching `← OK` each. That volume is
 * paid in main-thread JSON work and synchronous server-side appends on every
 * flush — i.e. it degrades the very event loop the logs get used to diagnose.
 *
 * The others are per-keystroke/per-frame terminal traffic: one `terminal:input`
 * RPC per typed character, each previously worth two info lines. Nothing reads
 * these lines (no scripts/walnut-logs.sh query matches them) — failures still
 * surface, since `← ERROR` is logged at warn regardless of this set.
 */
const LOW_VALUE_RPC_METHODS = new Set([
  'browser:logs',
  'terminal:input',
  'terminal:resize',
]);

/** Human-readable labels for WebSocket close codes (RFC 6455). */
const WS_CLOSE_CODES: Record<number, string> = {
  1000: 'normal', 1001: 'going away', 1002: 'protocol error',
  1003: 'unsupported', 1006: 'abnormal (no close frame)',
  1011: 'server error', 1012: 'server restart', 1013: 'try again later',
  4001: 'leader away (host replica)', 4002: 'leader back (host replica)',
  4003: 'server handover (the next version took over)',
  4401: 'signed out (this device was removed)',
  4419: 'sign-in ran out (renew, then connect again)',
};

/** The server closes a removed device's socket with this (src/web/ws/handler.ts WS_SIGNED_OUT). */
const WS_SIGNED_OUT = 4401;
/** And one whose access token ran out with this (WS_RENEW_SIGN_IN): renew if needed, connect again at once. */
const WS_RENEW_SIGN_IN = 4419;
/** The server restarts (src/web/ws/handler.ts WS_SERVER_RESTART): it is back in seconds. */
const WS_SERVER_RESTART = 1012;
/** The server hands over to its next version (src/web/handover/protocol.ts): the new one already holds the port. */
const WS_SERVER_HANDOVER = 4003;
/** After a restart close: connect at once, then every 250 ms (no backoff growth) for up to 20 s. */
const RESTART_RETRY_MS = 250;
const RESTART_WINDOW_MS = 20_000;

/**
 * Largest RPC frame we will put on the wire.
 *
 * The server caps a frame (`attachWss` maxPayload, 32MB) and the `ws` library
 * enforces that by CLOSING the connection with code 1009 — the frame never
 * reaches a handler, so the caller gets no error, just "WebSocket disconnected"
 * for this RPC *and every other one in flight*, followed by a reconnect that
 * re-sends and dies again. Failing the one oversized RPC locally is strictly
 * better: the socket survives and the caller sees a real message.
 *
 * Deliberately MUCH tighter than the server's 32MB: nothing legitimate is this
 * big — images ride HTTP as refs (image-upload.ts) and oversized pastes spill
 * to disk (paste-spill.ts) — so a frame past this size is a bug, and a loud
 * local error beats megabytes of head-of-line blocking on the shared socket.
 */
const MAX_RPC_FRAME_BYTES = 3.5 * 1024 * 1024;

/** Max RPCs buffered while the socket is still opening before we start rejecting. */
const PRE_OPEN_QUEUE_CAP = 50;
/** How long a buffered pre-open RPC waits for the socket before it rejects. */
const PRE_OPEN_RPC_TIMEOUT_MS = 10_000;

interface QueuedRpc {
  method: string;
  payload: unknown;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class WsClient {
  private ws: WebSocket | null = null;
  private eventListeners = new Map<string, Set<EventCallback>>();
  // Wildcard listeners — see subscribeAll(). Deliberately separate from
  // eventListeners so the named path stays a plain Map lookup.
  private anyEventListeners = new Set<AnyEventCallback>();
  private connectionListeners = new Set<ConnectionCallback>();
  /** Told every close code (api/leader-presence.ts reads the replica's 4001/4002). */
  private closeListeners = new Set<(code: number) => void>();
  private pendingRpc = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; lowValue?: boolean; method?: string }>();
  // RPCs issued before the socket reaches OPEN (cold-load race: useChat/session
  // hooks fire RPCs in the first ~200-500ms while the lazy WS handshake is still
  // in flight). Instead of rejecting immediately ("RPC failed — not connected"),
  // buffer them here and flush on open. Bounded + per-item timeout so a socket
  // that never opens can't leak.
  private preOpenQueue: QueuedRpc[] = [];
  private _state: ConnectionState = 'disconnected';
  private reconnectDelay = 1000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Until when a failed reconnect retries at RESTART_RETRY_MS (a server restart); 0 when not. */
  private fastRetryUntil = 0;
  private disposed = false;
  private eventCount = 0;
  /** What this socket was sent, to rebuild lean frames (ws-lean.ts); emptied on every connect. */
  private lean = new LeanFrameCache();
  private leanResyncs: number[] = [];
  private leanOff = false;
  // Distinguishes cold first-connect from subsequent reconnects.
  // `_ws:reconnected` only fires on reconnects, not the initial page load: that one says
  // `_ws:connected`, for what was read over HTTP before the socket was up (events-missed.ts).
  private hasConnectedBefore = false;
  /** When the socket last delivered any frame (resync's "silent for 25 s" test). */
  private lastFrameAt = 0;
  /** One resync at a time: a burst of visible + online + pageshow shares it. */
  private resyncInFlight: Promise<void> | null = null;
  /** Last close event, kept for crash/bug reports (onclose otherwise discards it). */
  lastClose: { code: number; codeDesc: string; reason: string; at: string } | null = null;

  get state() {
    return this._state;
  }

  connect() {
    if (this.ws) return;
    this.disposed = false;
    // Every path in (a reconnect, a resync, an RPC's lazy connect): a signed-out page opens
    // nothing until it is signed in again, since the server would refuse it.
    if (getUnpairedState() !== 'ok') { this.reconnectOnSignIn(); return; }
    this.setState('connecting');

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    // Browsers can't set an Authorization header on a WebSocket, so the device
    // token (when stored) rides a `walnut.bearer.` subprotocol entry, never the
    // URL: a URL lands in the access log of every tunnel and proxy on the way
    // (src/lib/ws-bearer-protocol.ts). On the server's own machine no token is
    // stored → a bare /ws with no subprotocol.
    const deviceToken = getDeviceToken();
    const generation = demoPageGeneration();
    // Negotiate lean frames without losing the demo reset fence.
    const params = new URLSearchParams();
    if (generation) params.set('demo-generation', generation);
    if (!this.leanOff) params.set('lean', LEAN_SIGNATURE);
    // A window automation drives says so: nothing it sends is the person's (./test-run.ts automatedWindow).
    if (automatedWindow()) params.set(AUTOMATED_PARAM, 'webdriver');
    // Which app this page is (the Mac app or a browser): a person's send says it (./send-client.ts).
    params.set(SEND_CLIENT_PARAM, sendClientName());
    // The bundle this window runs: the server's health counts windows still on an older one.
    const bundle = runningBundleId();
    if (bundle) params.set('bundle', bundle);
    const query = params.toString();
    const url = `${proto}://${window.location.host}/ws${query ? '?' + query : ''}`;
    this.lean.reset();
    log.info('ws', 'connecting', { url });
    const ws = deviceToken ? new WebSocket(url, wsProtocolsFor(deviceToken)) : new WebSocket(url);

    ws.onopen = () => {
      const opened = () => {
        if (this.disposed || this.ws !== ws) return;
        const isReconnect = this.hasConnectedBefore;
        this.hasConnectedBefore = true;
        this.reconnectDelay = 1000;
        this.fastRetryUntil = 0;
        this.setState('connected');
        log.info('ws', isReconnect ? 'connected (reconnect)' : 'connected');
        this.flushPreOpenQueue();
        this.dispatchEvent({ type: 'event', name: isReconnect ? '_ws:reconnected' : '_ws:connected', data: {}, seq: -1 });
      };
      if (!isDemoOrigin()) { opened(); return; }
      // A reset must not let an old tab send its previous drafts into the new data home.
      void initDemoGeneration().then(changed => {
        if (this.disposed || this.ws !== ws) return;
        if (changed) { this.disconnect(); window.location.reload(); }
        else opened();
      }).catch(error => {
        log.warn('ws', 'Demo generation check failed', { error: String(error) });
        ws.close();
      });
    };

    ws.onclose = (ev) => {
      this.lastClose = {
        code: ev.code,
        codeDesc: WS_CLOSE_CODES[ev.code] ?? 'unknown',
        reason: ev.reason || 'none',
        at: new Date().toISOString(),
      };
      log.info('ws', 'disconnected', {
        code: ev.code,
        codeDesc: WS_CLOSE_CODES[ev.code] ?? 'unknown',
        reason: ev.reason || 'none',
      });
      this.ws = null;
      this.setState('disconnected');
      this.rejectPending('WebSocket disconnected');
      for (const cb of [...this.closeListeners]) {
        try { cb(ev.code); } catch { /* one listener never stops the reconnect */ }
      }
      // This browser was signed out (removed in Settings, its sign-in used elsewhere): say so now.
      if (ev.code === WS_SIGNED_OUT) noteAuthRefusal({ code: 'device_removed' });
      // A host replica's handover (4001 leader_away, 4002 leader_back): the next
      // socket lands on the side that answers now, so reconnect at once, with
      // the backoff reset. No reload: `_ws:reconnected` refetches every store.
      const handover = ev.code === WS_LEADER_AWAY || ev.code === WS_LEADER_BACK;
      const renew = ev.code === WS_RENEW_SIGN_IN;
      // A server restart: the new server listens within seconds, so retry at once and then
      // every 250 ms until it answers (20 s at most, then the plain backoff resumes).
      const restart = ev.code === WS_SERVER_RESTART || ev.code === WS_SERVER_HANDOVER;
      if (restart) this.fastRetryUntil = Date.now() + RESTART_WINDOW_MS;
      const fastRetry = !restart && this.fastRetryUntil > Date.now();
      if (handover || renew || restart) this.reconnectDelay = 1000;
      if (this.disposed) return;
      if (isDemoOrigin()) {
        void initDemoGeneration().then(changed => {
          if (this.disposed) return;
          if (changed) { this.disconnect(); window.location.reload(); }
          else this.scheduleReconnect();
        }).catch(error => {
          log.warn('ws', 'Demo generation check failed before reconnect', { error: String(error) });
          if (!this.disposed) this.scheduleReconnect();
        });
        return;
      }
      // The token this socket was opened with ran out: the page usually renewed it already.
      if (renew && (tokenExpired() || renewalDue())) {
        void renewSignIn().then((r) => {
          // Signed out meanwhile (its refresh cookie gone, removed in Settings): say so now.
          if (r.kind === 'refused') noteAuthRefusal(r.body);
        }).finally(() => { if (!this.disposed) this.scheduleReconnect(0); });
      }
      else this.scheduleReconnect(handover || renew || restart ? 0 : fastRetry ? RESTART_RETRY_MS : undefined);
    };

    ws.onerror = () => {
      log.warn('ws', 'error', {
        readyState: this.ws?.readyState,
        url: `${proto}://${window.location.host}/ws`,
      });
    };

    ws.onmessage = (ev) => {
      this.lastFrameAt = Date.now();
      const at = performance.now();
      let handled: WsFrame | undefined;
      let method: string | undefined;
      try {
        const frame: WsFrame = JSON.parse(ev.data);
        handled = frame;
        if (frame.type === 'event') {
          if (ws !== this.ws) return; // a frame of a socket already replaced: its cache is gone
          const data = this.lean.rebuild(frame.name, frame.data);
          if (data === null && frame.data !== null) {
            // A lean frame this cache cannot rebuild: start both sides over.
            // Three in five minutes: this page reads whole frames from now on, never a reconnect loop.
            const now = Date.now();
            this.leanResyncs = [...this.leanResyncs.filter((t) => now - t < 5 * 60_000), now];
            if (this.leanResyncs.length >= 3) this.leanOff = true;
            log.warn('ws', 'lean frame could not be rebuilt; reconnecting', { name: frame.name, leanOff: this.leanOff });
            try { ws.close(4000, 'lean_resync'); } catch { /* already closing */ }
            return;
          }
          this.dispatchEvent(data === frame.data ? (frame as WsEventFrame) : { ...(frame as WsEventFrame), data });
        } else if (frame.type === 'res') {
          method = this.pendingRpc.get(frame.id)?.method;
          this.handleResponse(frame);
        } else {
          log.warn('ws', 'unknown frame type', { frame: frame as Record<string, unknown> });
        }
      } catch {
        log.warn('ws', 'malformed frame');
      } finally {
        this.noteFrame(handled, method, at);
      }
    };

    this.ws = ws;
  }

  /**
   * A frame handled from `at` to now, for a slow measure's line (frame-work.ts): an event the page
   * listens for, or an answer to a method it calls (`method`), else `other`. Handling never depends on this.
   */
  private noteFrame(frame: WsFrame | undefined, method: string | undefined, at: number): void {
    try {
      const answer = frame?.type === 'res';
      const name = answer ? method && RPC_METHODS.has(method) && method : frame?.type === 'event' && this.eventListeners.has(frame.name) && frame.name;
      noteWork(answer ? 'rpc' : 'event', name || 'other', at, performance.now());
    } catch { /* the line goes without it */ }
  }

  disconnect() {
    log.info('ws', 'disconnect() called');
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setState('disconnected');
    this.rejectPending('WebSocket disposed');
  }

  onEvent(name: string, cb: EventCallback) {
    let set = this.eventListeners.get(name);
    if (!set) {
      set = new Set();
      this.eventListeners.set(name, set);
    }
    set.add(cb);
    log.debug('ws', `listener added: "${name}"`, { count: set.size });
  }

  offEvent(name: string, cb: EventCallback) {
    const set = this.eventListeners.get(name);
    set?.delete(cb);
    log.debug('ws', `listener removed: "${name}"`, { remaining: set?.size ?? 0 });
  }

  /**
   * Subscribe to EVERY inbound event (name + data). Additive to onEvent, which
   * stays the normal path — a component that knows its event names must use it.
   *
   * This exists for the plugin-app bridge: an app declares interest as name
   * PREFIXES, so the host cannot enumerate the concrete names up front. The
   * callback runs for every frame, so it must stay cheap (the bridge does one
   * `startsWith` per registered prefix and drops non-matches). Returns an
   * unsubscribe.
   */
  subscribeAll(cb: AnyEventCallback): () => void {
    this.anyEventListeners.add(cb);
    log.debug('ws', 'wildcard listener added', { count: this.anyEventListeners.size });
    return () => {
      this.anyEventListeners.delete(cb);
    };
  }

  /** Every close of the socket, with its code. */
  onClose(cb: (code: number) => void): () => void {
    this.closeListeners.add(cb);
    return () => { this.closeListeners.delete(cb); };
  }

  onConnectionChange(cb: ConnectionCallback) {
    this.connectionListeners.add(cb);
  }

  offConnectionChange(cb: ConnectionCallback) {
    this.connectionListeners.delete(cb);
  }

  sendRpc<T = unknown>(method: string, payload: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || isDemoOrigin() && this._state !== 'connected') {
        // Not open yet. Rather than fail (the cold-load race), buffer and flush
        // on open — UNLESS we're disposed or the buffer is full.
        if (this.disposed) {
          reject(new Error('WebSocket disposed'));
          return;
        }
        if (this.preOpenQueue.length >= PRE_OPEN_QUEUE_CAP) {
          log.warn('ws', 'RPC dropped — pre-open queue full', { method, cap: PRE_OPEN_QUEUE_CAP });
          reject(new Error('WebSocket not connected (queue full)'));
          return;
        }
        const timer = setTimeout(() => {
          // Still not sent after the timeout — give up on this one.
          const idx = this.preOpenQueue.findIndex((q) => q.timer === timer);
          if (idx !== -1) this.preOpenQueue.splice(idx, 1);
          log.warn('ws', 'RPC timed out waiting for connection', { method });
          reject(new Error('WebSocket not connected (timeout)'));
        }, PRE_OPEN_RPC_TIMEOUT_MS);
        this.preOpenQueue.push({ method, payload, resolve: resolve as (v: unknown) => void, reject, timer });
        log.info('ws', 'RPC queued (pre-open)', { method, queued: this.preOpenQueue.length });
        // Kick off a connect if nothing is in flight (lazy handshake).
        if (!this.ws && !this.disposed) this.connect();
        return;
      }
      this.dispatchRpc(method, payload, resolve as (v: unknown) => void, reject);
    });
  }

  /**
   * Opt this connection into a delivery mode on the server.
   *
   * - `setInterest('lightweight', [sessionId])` → the server only forwards events
   *   for the listed entity ids (plus entity-less lifecycle events). Used by pop-out
   *   windows so they don't receive the full event firehose.
   * - `setInterest('global')` → restore the default firehose (every broadcast).
   *
   * Goes through `sendRpc`, so it's queued until the socket opens and is re-applied
   * by the caller after reconnect (listen for `_ws:reconnected`).
   */
  setInterest(mode: 'global' | 'lightweight', ids: string[] = []): Promise<{ mode: string; ids: string[] }> {
    return this.sendRpc<{ mode: string; ids: string[] }>('set-interest', { mode, ids });
  }

  /** Send an RPC over the live OPEN socket. Caller guarantees readyState===OPEN. */
  private dispatchRpc(method: string, payload: unknown, resolve: (v: unknown) => void, reject: (e: Error) => void): void {
    const id = nextReqId();
    // A test window's label, on every call: nothing it sends or changes is the person's (./test-run.ts).
    const testRun = testRunLabel();
    const frame: WsReqFrame = { type: 'req', id, method, payload, opId: mintOpId(), ...(testRun ? { testRun } : {}) };
    const body = JSON.stringify(frame);
    // Oversized frame guard — see MAX_RPC_FRAME_BYTES. The limit is in encoded
    // bytes, not string length: non-ASCII text (e.g. Chinese) is up to 3 bytes/char.
    // Every RPC passes here, so nothing is made to measure it (utils/utf8-bytes.ts).
    if (!fitsUtf8Bytes(body, MAX_RPC_FRAME_BYTES)) {
      const frameBytes = utf8ByteLength(body);
      log.error('ws', 'RPC too large — refusing to send', { method, frameBytes, cap: MAX_RPC_FRAME_BYTES });
      reject(new Error(
        `Message too large for the live connection (${Math.round(frameBytes / 1024 / 1024 * 10) / 10}MB). `
        + 'Attachments should be uploaded over HTTP first.',
      ));
      return;
    }
    // Remember whether this id's lines are low-value, so the response side can
    // match the request side without re-deriving it from the method name.
    const lowValue = LOW_VALUE_RPC_METHODS.has(method);
    this.pendingRpc.set(id, { resolve, reject, lowValue, method });
    // Extract IDs from payload for traceability
    const rpcLog: Record<string, unknown> = { rpcId: id, method };
    if (payload && typeof payload === 'object') {
      const p = payload as Record<string, unknown>;
      if (p.sessionId) rpcLog.sessionId = p.sessionId;
      if (p.taskId) rpcLog.taskId = p.taskId;
    }
    // debug (not info) for the high-frequency methods — see LOW_VALUE_RPC_METHODS.
    if (lowValue) log.debug('ws', `RPC:${id} →`, rpcLog);
    else log.info('ws', `RPC:${id} →`, rpcLog);
    this.ws!.send(body);
  }

  /** Flush RPCs buffered while the socket was opening. Called from onopen. */
  private flushPreOpenQueue(): void {
    if (this.preOpenQueue.length === 0) return;
    const queued = this.preOpenQueue;
    this.preOpenQueue = [];
    log.info('ws', 'flushing pre-open RPC queue', { count: queued.length });
    for (const q of queued) {
      clearTimeout(q.timer);
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.dispatchRpc(q.method, q.payload, q.resolve, q.reject);
      } else {
        // Socket went away between open and flush — fail the buffered RPC.
        q.reject(new Error('WebSocket not connected'));
      }
    }
  }

  private setState(state: ConnectionState) {
    if (this._state === state) return;
    const prev = this._state;
    this._state = state;
    log.info('ws', `state ${prev} → ${state}`);
    for (const cb of this.connectionListeners) {
      try { cb(state); } catch (err) {
        log.error('ws', 'connectionChange callback error', { error: String(err) });
      }
    }
  }

  private dispatchEvent(frame: WsEventFrame) {
    this.eventCount++;
    const cbs = this.eventListeners.get(frame.name);
    const listenerCount = cbs?.size ?? 0;

    if (!SUPPRESSED_EVENTS.has(frame.name)) {
      // debug: fires per inbound WS event. tool-use/result/system-event/usage
      // on a large session are a hot path; at info they flood the server log via
      // the browser-logger forwarder. Surface via the frontend debug gate.
      const summary = this.summarizeEventData(frame.name, frame.data);
      log.debug('ws', `event "${frame.name}"`, { seq: frame.seq, listeners: listenerCount, ...summary });
    }

    // Wildcard listeners run regardless of whether a named listener exists.
    for (const cb of this.anyEventListeners) {
      try {
        cb(frame.name, frame.data);
      } catch (err) {
        log.error('ws', `wildcard callback error for "${frame.name}"`, { error: String(err) });
      }
    }

    if (!cbs) return;
    for (const cb of cbs) {
      try {
        cb(frame.data);
      } catch (err) {
        log.error('ws', `event callback error for "${frame.name}"`, { error: String(err) });
      }
    }
  }

  /** Extract key fields for compact logging */
  private summarizeEventData(name: string, data: unknown): Record<string, unknown> {
    if (!data || typeof data !== 'object') return { data };
    const d = data as Record<string, unknown>;
    // For session events, show the most useful fields
    if (name.startsWith('session:')) {
      const summary: Record<string, unknown> = {};
      if (d.sessionId) summary.sessionId = d.sessionId;
      if (d.taskId) summary.taskId = d.taskId;
      if (d.process_status) summary.process_status = d.process_status;
      if (d.phase) summary.phase = d.phase;
      if (d.mode) summary.mode = d.mode;
      if (d.activity) summary.activity = d.activity;
      if (d.planCompleted !== undefined) summary.planCompleted = d.planCompleted;
      if (d.title) summary.title = d.title;
      // DUP-DEBUG: include toolUseId for tool events so duplicates are obvious in
      // the browser-forwarded logs (`grep <toolUseId>` shows every layer that touched it).
      if (d.toolUseId) summary.toolUseId = d.toolUseId;
      if (d.toolName) summary.toolName = d.toolName;
      return Object.keys(summary).length > 0 ? summary : d;
    }
    // For task events, show id + title
    if (name.startsWith('task:') || name.startsWith('subtask:')) {
      const summary: Record<string, unknown> = {};
      if (d.id) summary.id = d.id;
      if (d.title) summary.title = d.title;
      if (d.phase) summary.phase = d.phase;
      return Object.keys(summary).length > 0 ? summary : d;
    }
    return d;
  }

  private handleResponse(frame: WsResFrame) {
    const pending = this.pendingRpc.get(frame.id);
    if (!pending) {
      log.warn('ws', `RPC:${frame.id} ← orphan response`);
      return;
    }
    this.pendingRpc.delete(frame.id);
    if (frame.ok) {
      // Mirror the request side's level so a low-value RPC costs zero log lines
      // on the happy path. Failures below stay at warn regardless.
      if (pending.lowValue) log.debug('ws', `RPC:${frame.id} ← OK`);
      else log.info('ws', `RPC:${frame.id} ← OK`);
      pending.resolve(frame.payload);
    } else {
      log.warn('ws', `RPC:${frame.id} ← ERROR`, { error: frame.error });
      // A host replica refuses a write while the Mac is away as `needs_leader: <why>`: say it in words.
      const away = /^needs_leader: ([\w-]+)$/.exec(frame.error ?? '');
      const words = away ? leaderErrorMessage({ error: { code: 'needs_leader', why: away[1] } }) : null;
      // `code`: a kept send waits for the Mac (api/kept-writes.ts).
      pending.reject(Object.assign(new Error(words ?? frame.error ?? 'RPC error'), away ? { code: 'needs_leader' } : {}));
    }
  }

  private rejectPending(reason: string) {
    if (this.pendingRpc.size > 0) {
      log.warn('ws', 'rejecting pending RPCs', { count: this.pendingRpc.size, reason });
    }
    for (const [, p] of this.pendingRpc) {
      p.reject(new Error(reason));
    }
    this.pendingRpc.clear();
    // On dispose, also drain the pre-open queue (no reconnect will flush it).
    // On a transient disconnect we leave it intact: the scheduled reconnect's
    // onopen will flush it, and each item's own timeout caps the wait.
    if (this.disposed && this.preOpenQueue.length > 0) {
      log.warn('ws', 'rejecting queued pre-open RPCs', { count: this.preOpenQueue.length, reason });
      for (const q of this.preOpenQueue) {
        clearTimeout(q.timer);
        q.reject(new Error(reason));
      }
      this.preOpenQueue = [];
    }
  }

  /** `delayMs` (a handover's 0) leaves the backoff as it is; the plain path grows it. */
  private scheduleReconnect(delayMs?: number) {
    if (this.reconnectTimer) return;
    // A signed-out page asks nothing until it is signed in again: every try would be refused.
    if (getUnpairedState() !== 'ok') { this.reconnectOnSignIn(); return; }
    const delay = delayMs ?? this.reconnectDelay;
    log.info('ws', 'reconnecting', { delayMs: delay });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    if (delayMs === undefined) this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30000);
  }

  private stopWaitingForSignIn: (() => void) | null = null;

  /** Connect again at once when this browser is signed in again (a new link, a refusal undone). */
  private reconnectOnSignIn() {
    if (this.stopWaitingForSignIn) return;
    this.stopWaitingForSignIn = subscribeUnpaired(() => {
      if (getUnpairedState() !== 'ok') return;
      this.stopWaitingForSignIn?.();
      this.stopWaitingForSignIn = null;
      this.reconnectDelay = 1000;
      if (!this.disposed && !this.ws) this.scheduleReconnect(0);
    });
  }

  /**
   * Back in front (spec 4.5 R): a phone that slept may hold a socket that is
   * OPEN on paper and dead in fact, with the reconnect backoff grown to 30 s.
   * Reset the backoff; when the socket is not OPEN or said nothing for 25 s,
   * ping it (3 s deadline) and reconnect at once when it does not answer.
   * `_ws:reconnected` tells every store to refetch: sent at once (before the
   * ping answers), and again by onopen when the socket had to be replaced.
   * Never reloads the page.
   */
  resync(reason: ResyncReason): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.resyncInFlight) return this.resyncInFlight;
    const run = async () => {
      this.reconnectDelay = 1000;
      const open = this.ws?.readyState === WebSocket.OPEN;
      const silentMs = this.lastFrameAt ? Date.now() - this.lastFrameAt : Infinity;
      if (open && silentMs <= RESYNC_SILENT_MS) {
        this.dispatchEvent({ type: 'event', name: '_ws:reconnected', data: { resync: reason }, seq: -1 });
        return;
      }
      // Refetch at once, in parallel with the ping (C62): the stores refetch
      // over HTTP, which does not need this socket, so a prompt answered on
      // the computer reads resolved one round trip after the phone is back,
      // not after the 3 s ping deadline. A reconnect refetches once more when
      // the new socket opens (onopen), which also re-subscribes.
      this.dispatchEvent({ type: 'event', name: '_ws:reconnected', data: { resync: reason, early: true }, seq: -1 });
      const alive = open ? await this.probe(RESYNC_PING_MS) : false;
      log.info('ws', 'resync', { reason, open, silentMs: Number.isFinite(silentMs) ? silentMs : null, alive });
      if (alive) return;
      await this.reconnectNow(RESYNC_OPEN_MS);
    };
    this.resyncInFlight = run().finally(() => { this.resyncInFlight = null; });
    return this.resyncInFlight;
  }

  /** Any answer to a `ping` (the server's "Unknown method" error included) proves the socket alive. */
  private probe(deadlineMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) { resolve(false); return; }
      const id = nextReqId();
      const timer = setTimeout(() => { this.pendingRpc.delete(id); resolve(false); }, deadlineMs);
      const done = (alive: boolean) => { clearTimeout(timer); resolve(alive); };
      this.pendingRpc.set(id, {
        resolve: () => done(true),
        reject: (e) => done(!/^WebSocket/.test(e.message)),
        lowValue: true,
      });
      try { ws.send(JSON.stringify({ type: 'req', id, method: 'ping', payload: {} })); } catch { done(false); }
    });
  }

  /** Drop the current socket without waiting for its close and open a new one. */
  private reconnectNow(deadlineMs: number): Promise<void> {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    const old = this.ws;
    if (old) {
      // Detach first: a half-dead socket's late onclose must not schedule a
      // second reconnect or reject the new socket's RPCs.
      old.onopen = null; old.onclose = null; old.onmessage = null; old.onerror = null;
      try { old.close(); } catch { /* already gone */ }
      this.ws = null;
      this.rejectPending('WebSocket disconnected');
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.offConnectionChange(onState); resolve(); }, deadlineMs);
      const onState = (state: ConnectionState) => {
        if (state !== 'connected') return;
        clearTimeout(timer);
        this.offConnectionChange(onState);
        resolve();
      };
      this.onConnectionChange(onState);
      this.connect();
    });
  }
}

export type ResyncReason = 'visible' | 'online' | 'pageshow' | 'pull' | 'retry';
/** A socket that said nothing for this long is pinged before it is trusted. */
const RESYNC_SILENT_MS = 25_000;
const RESYNC_PING_MS = 3_000;
const RESYNC_OPEN_MS = 6_000;

/** Singleton WS client instance */
export const wsClient = new WsClient();
