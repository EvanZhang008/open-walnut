/**
 * The one way a card leaves on the new Threads screen (experiment threads_request_view; the user,
 * 2026-12-08: every action the same, it stays a few minutes, "no other way"; 2026-12-09: after a
 * choice the card must not animate away, it greys out under an overlay where it is). Whatever he
 * presses (Acknowledge, a choice, Reply) greys that card in place. The page holds ONE stay: ACK_STAY_MS
 * from his last press, started again at every press, so the list never moves under his hand while he
 * goes down it. While it runs, every request keeps the group it was drawn in at his first press and the
 * cards he acted on stay drawn, greyed, saying what he did. When it ends, the list is drawn as the
 * server has it, with no motion. A press the server refused takes its grey off again. His Snooze is
 * one more press: the thread keeps its place, its card greyed "Snoozed", and moves to Snoozed when
 * the stay ends (request-view-model.ts drawnHere).
 *
 * Every greyed card that can be taken back keeps the record its Undo needs, per press (`file`): the
 * server's record of that Acknowledge, the page's own of one the server read nothing of, or his
 * Snooze. Never another press's record of the same boxes (main's 11502480fb, 57f0e56b20).
 */
import { useEffect, useMemo, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useExperimental } from '@/hooks/useExperimental';
import type { RequestStatus } from '../../../../src/core/org/thread-requests';
import { ACK_STAY_MS } from './ack-stay';
import { armDeadline } from './stay-clock';
import type { StayClear } from './ack-stay-release';
import { REQUEST_GROUPS, rowOrder, type PagePress, type RequestGroups } from './request-view-model';

/** What the Undo of one press the server has answered takes back: his Acknowledge (the server's record or the page's own), or his Snooze. */
export type FiledRecord = PagePress | { snooze: true; take: () => Promise<boolean> };
/**
 * What the Undo of one greyed press takes back: a filed record, or, from his press until the server
 * answers, the promise of it (`waiting`: the Undo shows at once and runs on the answer; QA walk
 * 2026-12-09: it came only after about 1.5 s). Resolves to none when the press did not go.
 */
export type StayRecord = FiledRecord | { waiting: Promise<FiledRecord | undefined> };

const recordKey = (key: string, names: readonly string[]) => `${key}\u0000${[...names].sort().join(',')}`;

interface StayState {
  /** Each request's group as drawn at his first press. */
  placed: Map<string, RequestStatus>;
  /** Each thread row's place in its group as drawn at his first press (request-view-model.ts rowOrder). */
  order: Map<string, number>;
  /** Per request key: the reply names he acted on, with the words the grey says. */
  kept: Map<string, Map<string, string>>;
  /** Per press (request key and the names it greyed): what its Undo takes back. */
  records: Map<string, StayRecord>;
  deadline: number;
  /** The clock the folds read while it stays (a card never folds under his hand). */
  at: number;
}

export interface RequestStay {
  placed: ReadonlyMap<string, RequestStatus> | undefined;
  order: ReadonlyMap<string, number> | undefined;
  /** The reply names kept drawn for this request. */
  kept: (key: string) => ReadonlySet<string>;
  /** What a greyed card says, by one of its reply names; undefined when it is not greyed. */
  word: (key: string, names: readonly string[]) => string | undefined;
  /** When the stay ends (Date.now() ms), or null. */
  until: number | null;
  /** The clock the cards' folds read: held still while it stays. */
  clock: (now: number) => number;
  /**
   * He acted on these replies of this request: greyed now; the returned undo takes it off (a write that
   * failed, his Undo). `drawnAt`: the clock the page drew with, frozen for the folds (never the press's
   * own time: a fold due inside that minute would happen under his hand).
   */
  press: (groups: RequestGroups, key: string, names: readonly string[], word: string, drawnAt: number) => () => void;
  /** His Undo went: these replies of this request are no longer greyed, whatever they said (the stay itself runs on). */
  release: (key: string, names: readonly string[]) => void;
  /** What his press on these replies' Undo takes back: the promise of it at the press, the record once the server answered (none: no Undo). */
  file: (key: string, names: readonly string[], record: StayRecord | undefined) => void;
  /** What the Undo of his press on these replies takes back, while it stays greyed. */
  record: (key: string, names: readonly string[]) => StayRecord | undefined;
  /** His Clear all (threads_ack_clear): the stay ends now, as at its end, how many cards it lets go; none with nothing greyed or the switch off. */
  clear: StayClear | null;
}

const NONE: ReadonlySet<string> = new Set();

export function useRequestStay(): RequestStay {
  const [s, setS] = useState<StayState | null>(null);
  // One timeout to the stay's end, read again when the page is shown again (stay-clock.ts).
  useEffect(() => (s ? armDeadline(s.deadline, () => setS(null)) : undefined), [s?.deadline]);
  // His Clear all ends it the same way, at once: nothing is written (each press was), nothing moves.
  const clearOn = useExperimental('threads_ack_clear');
  const end = useLeanCallback(() => setS(null), []);
  const press = useLeanCallback((groups: RequestGroups, key: string, names: readonly string[], word: string, drawnAt: number) => {
    const now = Date.now();
    setS((cur) => {
      const placed = cur?.placed ?? new Map(REQUEST_GROUPS.flatMap((g) => groups[g].flatMap((row) => row.requests.map((e) => [e.key, g] as const))));
      const order = cur?.order ?? rowOrder(groups);
      const kept = new Map(cur?.kept ?? []);
      const mine = new Map(kept.get(key) ?? []);
      for (const n of names) mine.set(n, word);
      kept.set(key, mine);
      const records = new Map(cur?.records ?? []);
      records.delete(recordKey(key, names));
      return { placed, order, kept, records, deadline: now + ACK_STAY_MS, at: cur?.at ?? drawnAt };
    });
    return () => setS((cur) => {
      if (!cur) return cur;
      const kept = new Map(cur.kept);
      const mine = new Map(kept.get(key) ?? []);
      for (const n of names) if (mine.get(n) === word) mine.delete(n);
      if (mine.size) kept.set(key, mine); else kept.delete(key);
      const records = new Map(cur.records);
      records.delete(recordKey(key, names));
      return { ...cur, kept, records };
    });
  }, []);
  const release = useLeanCallback((key: string, names: readonly string[]) => setS((cur) => {
    if (!cur) return cur;
    const kept = new Map(cur.kept);
    const mine = new Map(kept.get(key) ?? []);
    for (const n of names) mine.delete(n);
    if (mine.size) kept.set(key, mine); else kept.delete(key);
    const records = new Map(cur.records);
    records.delete(recordKey(key, names));
    return { ...cur, kept, records };
  }), []);
  const file = useLeanCallback((key: string, names: readonly string[], record: StayRecord | undefined) => setS((cur) => {
    // Filed only while its card still stays greyed (an Undo or a refusal since takes it off).
    if (!cur || !names.some((n) => cur.kept.get(key)?.has(n))) return cur;
    const records = new Map(cur.records);
    if (record) records.set(recordKey(key, names), record); else records.delete(recordKey(key, names));
    return { ...cur, records };
  }), []);
  return useMemo<RequestStay>(() => stayOf(s, press, release, file, clearOn ? end : null), [s, press, release, file, clearOn, end]);
}

/** The stay as the page reads it: built here, at module level, so its readers keep no render alive (useLeanCallback.ts). */
function stayOf(s: StayState | null, press: RequestStay['press'], release: RequestStay['release'], file: RequestStay['file'], end: (() => void) | null): RequestStay {
  const n = s ? [...s.kept.values()].reduce((sum, names) => sum + names.size, 0) : 0;
  return {
    clear: end && n > 0 ? { n, run: end } : null,
    placed: s?.placed,
    order: s?.order,
    kept: (key) => { const m = s?.kept.get(key); return m ? new Set(m.keys()) : NONE; },
    word: (key, names) => { const m = s?.kept.get(key); if (!m) return undefined; for (const n of names) { const w = m.get(n); if (w) return w; } return undefined; },
    until: s?.deadline ?? null,
    clock: (now) => s?.at ?? now,
    press,
    release,
    file,
    record: (key, names) => s?.records.get(recordKey(key, names)),
  };
}
