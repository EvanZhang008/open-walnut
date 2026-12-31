/**
 * How the turn that took a message ended, for the delivery ledger (delivery-ledger.ts).
 *
 * 2026-12-22 audit: every turn of 28 sessions failed for nine hours, and each of the 188 messages they
 * were sent read `read`, because the CLI starts a line before the model sees it. A message whose turn
 * failed is `turn_failed`: it is in the conversation, and the session reads it again in its next clean
 * turn, which makes it `read`.
 *
 * A line per turn that took a message (`turn_ok`, `turn_failed`), naming the CLI lines it took; the
 * state here is only what those lines say, so a restart reads it back from the ledger.
 */
import type { DeliveryLine } from './delivery-ledger.js';

/** On `server_start`: this version records how turns end. A start without it kept no ends, so no read before it is open. */
export const TURN_ENDS_KEPT = 'turn-ends';

export interface TurnFailure { at: string; sessionId: string; why: string }

/** One turn's end, as the runner reports it (session:result, session:error). */
export interface TurnEnd {
  sessionId: string; taskId?: string; at: string; ok: boolean; why?: string;
  /** Stopped by a person or a compaction: it had its own messages, but proves nothing for those of failed turns before it. */
  stopped?: boolean;
  /** Queue rows it took, from an engine that reports no lines of its own (ACP). */
  rows?: readonly string[];
}

/** An ACP turn that ended before the model did: cancelled, or its worker went away. Its result reads as no error. */
export const turnCutShort = (d: { stopReason?: string }): boolean => d.stopReason === 'cancelled' || d.stopReason === 'interrupted';

const SAYS_NO_NEW_PLACE: ReadonlySet<string> = new Set(['sent', 'told', 'untold', 'marked', 'read', 'written']);

/**
 * The `queued` of a message another machine delivered (`via` names it), written when this server hears
 * of it: often after its read and its turn's end. It says when the message was sent, never where it is now.
 */
export const queuedAway = (l: Pick<DeliveryLine, 'step' | 'via'>): boolean => l.step === 'queued' && l.via !== undefined;

/** The CLI lines of one session by uuid, each with the message ids it carried. */
type Lines = Map<string, readonly string[]>;

export class TurnReads {
  /** Read since their session's last turn ended. */
  private readonly open = new Map<string, Lines>();
  /** Read only by turns that failed. */
  private readonly failed = new Map<string, Lines>();
  private readonly failures = new Map<string, TurnFailure>();

  /** Keep what one ledger line says. Every line goes through here, in the ledger's order. */
  note(l: DeliveryLine): void {
    if (l.step === 'server_start') { if (l.via !== TURN_ENDS_KEPT) this.open.clear(); return; }
    if (l.step === 'turn_ok' || l.step === 'turn_failed') { this.noteEnd(l); return; }
    if (l.step === 'read' && l.lineUuid && l.sessionId) {
      linesOf(this.open, l.sessionId).set(l.lineUuid, l.ids ?? []);
      return;
    }
    // Sent again as a row of its own: where that row is says it now. `written` alone is a late report of the line that failed.
    if (l.id && !SAYS_NO_NEW_PLACE.has(l.step) && !queuedAway(l)) this.failures.delete(l.id);
  }

  private noteEnd(l: DeliveryLine): void {
    const sid = l.sessionId;
    if (!sid) return;
    for (const uuid of l.lineUuids ?? []) {
      const ids = this.open.get(sid)?.get(uuid) ?? this.failed.get(sid)?.get(uuid) ?? (l.ids?.includes(uuid) ? [uuid] : []);
      this.open.get(sid)?.delete(uuid);
      if (l.step === 'turn_failed') linesOf(this.failed, sid).set(uuid, ids);
      else this.failed.get(sid)?.delete(uuid);
    }
    for (const id of l.ids ?? []) {
      if (l.step === 'turn_failed') this.failures.set(id, { at: l.at, sessionId: sid, why: l.why ?? '' });
      else this.failures.delete(id);
    }
    for (const m of [this.open, this.failed]) if (!m.get(sid)?.size) m.delete(sid);
  }

  /** The line this end adds to the ledger, or null when the turn took no message and none waited for a clean one. */
  lineOf(end: TurnEnd): DeliveryLine | null {
    const lines = new Map<string, readonly string[]>([
      ...(end.ok && !end.stopped ? this.failed.get(end.sessionId) ?? [] : []), ...(this.open.get(end.sessionId) ?? []),
      ...(end.rows ?? []).map((id) => [id, [id]] as const),
    ]);
    if (!lines.size) return null;
    const ids = [...new Set([...lines.values()].flat())];
    return {
      at: end.at, step: end.ok ? 'turn_ok' : 'turn_failed', sessionId: end.sessionId, ...(end.taskId ? { taskId: end.taskId } : {}),
      lineUuids: [...lines.keys()], ...(ids.length ? { ids } : {}),
      ...(!end.ok ? { why: (end.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'the turn ended with an error' } : {}),
    };
  }

  /** The failed turn this message waits behind, or null. */
  failureOf(id: string): TurnFailure | null { return this.failures.get(id) ?? null; }
}

function linesOf(m: Map<string, Lines>, sid: string): Lines {
  let lines = m.get(sid);
  if (!lines) m.set(sid, lines = new Map());
  return lines;
}
