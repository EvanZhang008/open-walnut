/**
 * A card stays in the group it was drawn in while its answer is on its way (threads_card_stream with
 * threads_fold_by_state; 2026-12-11, the user's rule: a card open in his list when the writing starts
 * stays open in place, and the list never jumps). His follow-up filed turns the stored card Working
 * (threads-model.ts fileMessage), so while its words were written (inTurn) the groups
 * (thread-groups.ts groupThreads) moved a card he was reading in For your information into Working,
 * a folded group: it left his sight for the whole write
 * (card-stream-stays-open.spec.ts, 392 frames) and came back at its end. The card's own fold asks
 * the same question (thread-fold.tsx useThreadFold, thread-fold-default.ts inTurn).
 *
 *   each commit: every card not in a turn --> where it is drawn (group, index), kept
 *   a card in a turn whose group moved   --> back in the group it was drawn in, at its index
 *   the turn ends (its stored card took   --> still where it was drawn, until his next input in a
 *   over, useLiveForKey as the fold reads)     Threads list (useLetGoOnInput): a stored group that
 *                                             differs (a reply that ends Working) moves at his action,
 *                                             never by itself (2026-12-12 review)
 */
import { useEffect, useMemo, useState } from 'react';
import { THREAD_GROUPS, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useCardStreamSession, useLiveForKey } from './card-stream';
import { inTurn } from './thread-fold-default';
import { useLetGoOnInput, useSessionRunning } from './thread-fold';

const NO_IDS: ReadonlySet<string> = new Set();

/** Where a card was drawn: its group and its index there. */
export interface DrawnAt { group: ThreadGroup; index: number }
type Groups<T> = Record<ThreadGroup, T[]>;

/** Each card's place in `groups`. Pure. */
export function drawnAt<T extends { id: string }>(groups: Groups<T>): Map<string, DrawnAt> {
  const out = new Map<string, DrawnAt>();
  for (const group of THREAD_GROUPS) groups[group].forEach((t, index) => out.set(t.id, { group, index }));
  return out;
}

/**
 * `groups` with every card in a turn (`turn`) whose group moved since it was drawn (`was`) put back in
 * the group it was drawn in, at its index there (or last). `groups` itself when none moved. Pure.
 */
export function keepTurnGroups<T extends { id: string }>(groups: Groups<T>, was: ReadonlyMap<string, DrawnAt>, turn: ReadonlySet<string>): Groups<T> {
  const now = drawnAt(groups);
  const moved = [...turn].filter((id) => { const a = was.get(id), b = now.get(id); return !!a && !!b && a.group !== b.group; });
  if (!moved.length) return groups;
  const out = { ...groups } as Groups<T>;
  for (const id of moved) {
    const from = now.get(id)!.group, to = was.get(id)!;
    const t = out[from].find((x) => x.id === id)!;
    out[from] = out[from].filter((x) => x.id !== id);
    const list = [...out[to.group]];
    list.splice(Math.min(to.index, list.length), 0, t);
    out[to.group] = list;
  }
  return out;
}

/** The node's groups as the list draws them, each card in a turn kept in the group it was drawn in (keepTurnGroups). */
export function useTurnGroups(groups: Groups<OrgThread> | null, all: readonly OrgThread[] | null): Groups<OrgThread> | null {
  const liveKey = useLiveForKey(all);
  const running = useSessionRunning(useCardStreamSession());
  const now = useMemo(() => {
    const live = new Set(liveKey ? liveKey.split(' ') : []);
    return new Set((all ?? []).filter((t) => inTurn(t, live.has(t.id), running)).map((t) => t.id));
  }, [all, liveKey, running]);
  // Every card in a turn since his last input in a list: one whose turn ended stays held until then.
  const [past, setPast] = useState<ReadonlySet<string>>(NO_IDS);
  useEffect(() => { if ([...now].some((id) => !past.has(id))) setPast(new Set([...past, ...now])); }, [now, past]);
  useLetGoOnInput(past.size > 0, () => setPast(NO_IDS));
  const turn = useMemo(() => (past.size ? new Set([...now, ...past]) : now), [now, past]);
  const [was, setWas] = useState<ReadonlyMap<string, DrawnAt>>(() => new Map());
  const kept = useMemo(() => (groups ? keepTurnGroups(groups, was, turn) : null), [groups, was, turn]);
  // After each commit: where every card not in a turn is drawn; a card in a turn keeps where it was.
  useEffect(() => {
    if (!kept) return;
    const next = new Map([...drawnAt(kept)].filter(([id]) => !turn.has(id)));
    for (const id of turn) { const at = was.get(id); if (at) next.set(id, at); }
    if (!sameDrawn(next, was)) setWas(next);
  }, [kept, turn, was]);
  return kept;
}

function sameDrawn(a: ReadonlyMap<string, DrawnAt>, b: ReadonlyMap<string, DrawnAt>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, x] of a) { const y = b.get(id); if (!y || y.group !== x.group || y.index !== x.index) return false; }
  return true;
}
