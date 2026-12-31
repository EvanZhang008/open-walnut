/**
 * Peer-send throttle — hub-side rate limiting for the agent gateway's
 * `peers.send` capability (all enforcement happens here, single point).
 *
 * Two independent suppressions, both rolling windows (modeled on
 * SessionAutoContinue.firesInWindow — timestamps array, filter on read):
 *  1. per-sender send cap: max PEER_SEND_MAX_PER_WINDOW sends per
 *     PEER_SEND_WINDOW_MS, regardless of target.
 *  2. one send tried twice (send-retry.ts): the same message id and bytes again within PEER_DUP_WINDOW_MS,
 *     or, where neither send has an id, the same bytes within seconds. The same words under a new id are
 *     a new message: a loop of them is held by the cap of 1 and by PEER_PENDING_CAP, never by its words.
 *     Other words under an id already used are a new message too (`idTaken`): the id is the agent's own choice.
 *
 * `now` is injectable so L1 tests can drive the clock.
 */
import { createHash } from 'node:crypto';
import { isRetryOf, RETRY_WINDOW_MS, type Sent } from '../send-retry.js';

export const PEER_SEND_WINDOW_MS = 60_000; // per-sender rolling window
export const PEER_SEND_MAX_PER_WINDOW = 10;
export const PEER_DUP_WINDOW_MS = 300_000; // how long an admitted message id is remembered
export const PEER_PENDING_CAP = 50; // target queue depth via getQueue()
/**
 * Gateway `tools.call` writes (task_update, task_complete, folder_*, board_*):
 * their own, wider budget. These are bookkeeping, not messages: a leader
 * renaming or completing its 25 workers is one write per worker, and at the
 * send cap of 10 that took minutes of backoff (2026-10-02). A send op riding
 * the gateway is still braked at the send cap by session-send-core's own
 * throttle, so widening this one does not widen message fan-out.
 */
export const GATEWAY_WRITE_WINDOW_MS = 60_000;
export const GATEWAY_WRITE_MAX_PER_WINDOW = 60;

/**
 * The words of a refusal of the very message that was admitted moments ago: the same sender and target
 * under the same message id (a second copy of one send, as a host holds when a session sends twice
 * while the leader is away). An admitted send that throws is forgotten; one whose delivery could not
 * be confirmed keeps its mark.
 */
export const PEER_SAME_MESSAGE_REFUSAL = 'this very message (the same id and words) was already sent to this session';

/** The words of a refusal of a retry that carries no message id: the same bytes, seconds apart. */
export const PEER_REPEAT_REFUSAL = 'the same words were just sent to this session';

/** Whether a send's refusal, as the op executor words it, says it was the very message already sent (offline-handover.ts drops such a held copy). */
export function isSameMessageRefusal(message: string): boolean {
  return /^Walnut API error \(throttled\): /.test(message) && message.includes(PEER_SAME_MESSAGE_REFUSAL);
}

export type ThrottleDecision =
  /**
   * `undo` takes back a send that was never delivered (its delivery threw): its slot in the window and
   * its mark go, so the sender's retry is admitted, not refused as a repeat of a message that never
   * arrived (2026-11-23: a failed delivery must stay retryable, or it is lost).
   * `idTaken`: its id named another message lately. It goes under a new one: what is keyed by the id
   * (the queue's row, a held note) would take it for that message and drop it.
   */
  | { allowed: true; undo: () => void; idTaken?: true }
  /**
   * `repeat`: refused as a send this target has already, not for the sender's rate.
   * `duplicate` (with it): known by its message id.
   */
  | { allowed: false; retryAfterMs: number; repeat?: true; duplicate?: true };

export class PeerThrottle {
  /** Per-sender timestamps of admitted sends (pruned lazily on read). */
  private sends = new Map<string, number[]>();
  /** Per-sender timestamps of admitted gateway writes (its own budget). */
  private writes = new Map<string, number[]>();
  /** Sender and target → the sends admitted lately, their words by a hash (pruned on read). */
  private admitted = new Map<string, Sent[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Check the window + dup suppression and, when allowed, record the send in
   * one step (check-then-record as a single call — no gap for a concurrent
   * admit to overrun the cap).
   */
  admit(senderSid: string, targetSid: string, text: string, messageId?: string, max: number = PEER_SEND_MAX_PER_WINDOW): ThrottleDecision {
    const t = this.now();
    const cutoff = t - PEER_SEND_WINDOW_MS;
    const live = (this.sends.get(senderSid) ?? []).filter((ts) => ts >= cutoff);

    // 1. A retry, before the window: it takes no slot, and its refusal says what it is whatever the
    // sender's rate (a held journal's replay reads it, offline-handover.ts).
    const sent: Sent = { ...(messageId ? { id: messageId } : {}), text: createHash('sha1').update(text).digest('hex'), at: t };
    const lately = this.lately(senderSid, targetSid, t);
    const tries = lately.filter((s) => isRetryOf(sent, s));
    const first = tries.find((s) => s.text === sent.text);
    if (first) {
      this.sends.set(senderSid, live);
      const until = first.at + (first.id ? PEER_DUP_WINDOW_MS : RETRY_WINDOW_MS);
      return { allowed: false, retryAfterMs: Math.max(1, until - t), repeat: true, ...(first.id ? { duplicate: true as const } : {}) };
    }

    // 2. Per-sender rolling window.
    // `max`: a sender with its own budget (a verified program owner, core/program-owner.ts).
    if (live.length >= max) {
      this.sends.set(senderSid, live);
      // The oldest in-window send that frees a slot when it falls out of the window.
      const retryAfterMs = Math.max(1, live[live.length - max] + PEER_SEND_WINDOW_MS - t);
      return { allowed: false, retryAfterMs };
    }

    live.push(t);
    this.sends.set(senderSid, live);
    const pair = pairKey(senderSid, targetSid);
    this.admitted.set(pair, [...lately, sent]);
    this.prune(t);
    const undo = (): void => {
      const list = this.admitted.get(pair) ?? [];
      if (!list.includes(sent)) return;
      this.admitted.set(pair, list.filter((s) => s !== sent));
      const slots = this.sends.get(senderSid);
      const slot = slots?.lastIndexOf(t) ?? -1;
      if (slots && slot >= 0) slots.splice(slot, 1);
    };
    return { allowed: true, undo, ...(tries.length ? { idTaken: true as const } : {}) };
  }

  /**
   * Window-cap-only admission (no duplicate suppression) — used by gateway
   * `tools.call` writes, where an identical retry after a transient failure
   * is legitimate and must not be swallowed as a "duplicate". Its own
   * per-sender window (GATEWAY_WRITE_MAX_PER_WINDOW), apart from peer sends.
   */
  admitWrite(senderSid: string): { allowed: true } | Extract<ThrottleDecision, { allowed: false }> {
    const t = this.now();
    const cutoff = t - GATEWAY_WRITE_WINDOW_MS;
    const live = (this.writes.get(senderSid) ?? []).filter((ts) => ts >= cutoff);
    if (live.length >= GATEWAY_WRITE_MAX_PER_WINDOW) {
      this.writes.set(senderSid, live);
      return { allowed: false, retryAfterMs: Math.max(1, live[0] + GATEWAY_WRITE_WINDOW_MS - t) };
    }
    live.push(t);
    this.writes.set(senderSid, live);
    return { allowed: true };
  }

  private lately(senderSid: string, targetSid: string, t: number): Sent[] {
    return (this.admitted.get(pairKey(senderSid, targetSid)) ?? []).filter((s) => s.at > t - PEER_DUP_WINDOW_MS);
  }

  /** Keep the map from holding one entry per pair that ever spoke. */
  private prune(t: number): void {
    if (this.admitted.size < 256) return;
    for (const [key, list] of this.admitted) if (list.every((s) => s.at <= t - PEER_DUP_WINDOW_MS)) this.admitted.delete(key);
  }
}

const pairKey = (senderSid: string, targetSid: string): string => `${senderSid}\u0000${targetSid}`;
