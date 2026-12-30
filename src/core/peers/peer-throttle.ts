/**
 * Peer-send throttle — hub-side rate limiting for the agent gateway's
 * `peers.send` capability (all enforcement happens here, single point).
 *
 * Two independent suppressions, both rolling windows (modeled on
 * SessionAutoContinue.firesInWindow — timestamps array, filter on read):
 *  1. per-sender send cap: max PEER_SEND_MAX_PER_WINDOW sends per
 *     PEER_SEND_WINDOW_MS, regardless of target.
 *  2. duplicate suppression: the same (sender, target, sha1(text)) triple is
 *     refused for PEER_DUP_WINDOW_MS after a successful send.
 *
 * `now` is injectable so L1 tests can drive the clock.
 */
import { createHash } from 'node:crypto';

export const PEER_SEND_WINDOW_MS = 60_000; // per-sender rolling window
export const PEER_SEND_MAX_PER_WINDOW = 10;
export const PEER_DUP_WINDOW_MS = 300_000; // same (sender, target, sha1(text)) suppressed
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
 * The words of a refusal of the very message that was admitted moments ago: the same sender, target
 * and words under the same message id (a second copy of one send, as a host holds when a session
 * sends twice while the leader is away). Words alone are not that: two sends of the same text under
 * different ids are two messages, refused as any repeat is. An admitted send that throws is
 * forgotten; one whose delivery could not be confirmed keeps its mark.
 */
export const PEER_SAME_MESSAGE_REFUSAL = 'this very message (the same id and words) was already sent to this session';

/** The words of a refusal of a repeat under another message id (or none): the same words, a different message. */
export const PEER_REPEAT_REFUSAL = 'the same words were just sent to this session';

/** Whether a send's refusal, as the op executor words it, says it was the very message already sent (offline-handover.ts drops such a held copy). */
export function isSameMessageRefusal(message: string): boolean {
  return /^Walnut API error \(throttled\): /.test(message) && message.includes(PEER_SAME_MESSAGE_REFUSAL);
}

/** Whether it says the words repeat a message just sent: the server's answer for the whole repeat window, so a replay never tries it again. */
export function isRepeatRefusal(message: string): boolean {
  return /^Walnut API error \(throttled\): /.test(message) && message.includes(PEER_REPEAT_REFUSAL);
}

export type ThrottleDecision =
  | { allowed: true }
  /**
   * `repeat`: refused because the same words went to this target moments ago, not for the sender's rate.
   * `duplicate` (with it): the very message admitted before, by its id.
   */
  | { allowed: false; retryAfterMs: number; repeat?: true; duplicate?: true };

export class PeerThrottle {
  /** Per-sender timestamps of admitted sends (pruned lazily on read). */
  private sends = new Map<string, number[]>();
  /** Per-sender timestamps of admitted gateway writes (its own budget). */
  private writes = new Map<string, number[]>();
  /** dupKey → timestamp of the last admitted identical send. */
  private dups = new Map<string, number>();
  /** dupKey → the message id that send carried, when it had one. */
  private dupIds = new Map<string, string>();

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

    // 1. Duplicate suppression, before the window: a repeat takes no slot, and its refusal says what it
    // is whatever the sender's rate (a held journal's replay reads it, offline-handover.ts).
    const dupKey = this.dupKey(senderSid, targetSid, text);
    const lastDup = this.dups.get(dupKey);
    if (lastDup !== undefined && lastDup > t - PEER_DUP_WINDOW_MS) {
      this.sends.set(senderSid, live);
      const same = messageId !== undefined && this.dupIds.get(dupKey) === messageId;
      return { allowed: false, retryAfterMs: Math.max(1, lastDup + PEER_DUP_WINDOW_MS - t), repeat: true, ...(same ? { duplicate: true as const } : {}) };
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
    this.dups.set(dupKey, t);
    if (messageId !== undefined) this.dupIds.set(dupKey, messageId); else this.dupIds.delete(dupKey);
    this.pruneDups(t);
    return { allowed: true };
  }

  /**
   * Take back an admitted send that was never delivered (its delivery threw): its slot in the
   * window and its duplicate mark go, so the sender's retry of the same words is admitted, not
   * refused as a repeat of a message that never arrived (2026-11-23: a failed delivery must stay
   * retryable, or the message is lost).
   */
  forget(senderSid: string, targetSid: string, text: string, admittedAt?: number): void {
    const key = this.dupKey(senderSid, targetSid, text);
    const at = this.dups.get(key);
    if (at === undefined || (admittedAt !== undefined && at !== admittedAt)) return;
    this.dups.delete(key);
    this.dupIds.delete(key);
    const live = this.sends.get(senderSid);
    const i = live?.lastIndexOf(at) ?? -1;
    if (live && i >= 0) live.splice(i, 1);
  }

  /** When the last admitted identical send was recorded (forget's guard against a newer one). */
  admittedAt(senderSid: string, targetSid: string, text: string): number | undefined {
    return this.dups.get(this.dupKey(senderSid, targetSid, text));
  }

  /**
   * Window-cap-only admission (no duplicate suppression) — used by gateway
   * `tools.call` writes, where an identical retry after a transient failure
   * is legitimate and must not be swallowed as a "duplicate". Its own
   * per-sender window (GATEWAY_WRITE_MAX_PER_WINDOW), apart from peer sends.
   */
  admitWrite(senderSid: string): ThrottleDecision {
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

  private dupKey(senderSid: string, targetSid: string, text: string): string {
    const hash = createHash('sha1').update(text).digest('hex');
    return `${senderSid}\u0000${targetSid}\u0000${hash}`;
  }

  /** Keep the dup map from accumulating one entry per message ever sent. */
  private pruneDups(t: number): void {
    if (this.dups.size < 256) return;
    const cutoff = t - PEER_DUP_WINDOW_MS;
    for (const [key, ts] of this.dups) {
      if (ts <= cutoff) { this.dups.delete(key); this.dupIds.delete(key); }
    }
  }
}
