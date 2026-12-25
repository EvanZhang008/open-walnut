/**
 * What an agent or Walnut did to a thread, on its card, with who did it and one Undo (2026-12-24, the
 * user, paraphrased: merging and moving is done by the AI only, and can be undone). One quiet line
 * under the title in the parent line's look: "Fence" merged in by Garden VP · Undo. The newest change
 * alone is named; taken back, the next one follows on the same line with its own Undo. What there is to take
 * back is the server's word (`undoable`, core/org/thread-undoable.ts), and the press is the one write a
 * person has on where threads and their messages are (useOrgThreads.ts takeBack;
 * tests/web/thread-organise-by-ai-guard.test.ts).
 *
 * On a card that draws its whole time line, a merge that left nothing open has a line of its own there
 * with this Undo (thread-merged-in.tsx), and this line is left to the other changes.
 *
 * Where a thread hangs is said by the parent line, with this same Undo (ThreadParentLine.tsx), and a
 * merged thread's own row says it on its one line (MergedThreadRow.tsx).
 *
 * The page stays still: the line he pressed stays where it is and says what the thread is now, until
 * the card is drawn anew, in the height it had at his press, so nothing under it moves. A split taken back leaves no thread of its own, so its card goes and its
 * words are on the card they came from. A refusal is one sentence on the same line.
 */
import { useRef, useState, useSyncExternalStore } from 'react';
import type { UndoableChange } from '../../../../src/core/org/thread-undoable';
import type { OrgThread } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useTaskLabel } from '@/hooks/useEntityLabels';
import { whoDid } from './closed-reason';
import type { OrgThreadsState } from './org-threads-state';
import { useKeysBelow } from './keys-below';
import { mergeIds } from './drawn-open';
import { CardWriteFailure, UNDO_LINE } from './thread-write-failure';
import '@/styles/thread-layers.css';

/** The split that also put the thread under the one it left: the parent line says it. Pure. */
export const splitOfParent = (t: Pick<OrgThread, 'undoable' | 'branchOf'>): UndoableChange | undefined =>
  t.branchOf?.via === 'split' ? t.undoable?.find((c) => c.kind === 'split' && c.at === t.branchOf!.at) : undefined;

/** The change this line names: the newest that neither the parent line (`parent`: the card has one) nor a merge's own line (`merges`, thread-merged-in.tsx) says. Pure. */
export function changeOnLine(t: Pick<OrgThread, 'undoable' | 'branchOf'>, parent: boolean, merges?: ReadonlySet<string>): UndoableChange | undefined {
  const said = parent ? splitOfParent(t) : undefined;
  return t.undoable?.find((c) => c.kind !== 'group' && c !== said && !(c.kind === 'merge' && !!c.thread && merges?.has(c.thread)));
}

/** The line's words before "by <who>", and once it is taken back. English UI text. Pure. */
export function changeWords(c: UndoableChange): { did: string; undone: string } {
  const name = c.title.trim() ? `\u201c${c.title.trim()}\u201d` : c.kind === 'out' || c.kind === 'group' ? 'a parent' : 'another thread';
  const many = (c.count ?? 1) > 1;
  switch (c.kind) {
    case 'merge': return { did: `${name} merged in`, undone: `${name} is its own thread again` };
    case 'split': return { did: `Split out of ${name}`, undone: `Back in ${name}` };
    case 'take': return { did: `${many ? `${c.count} messages` : '1 message'} moved here from ${name}`, undone: `${many ? 'Those messages are' : 'That message is'} back in ${name}` };
    case 'move': return { did: `Moved here from ${c.title}`, undone: `Back on ${c.title}` };
    case 'group': return { did: 'grouped', undone: `No longer under ${name}` }; // empty-state-ok: what his Undo did
    case 'out': return { did: `Taken out from under ${name}`, undone: `Back under ${name}` };
  }
}

/** His press on one change's Undo: the change as pressed, held until the card is drawn anew once it went. */
export function useTakeBack(t: Pick<OrgThread, 'id' | 'owner'>, state: OrgThreadsState | undefined) {
  const [held, setHeld] = useState<{ c: UndoableChange; done: boolean; height?: number } | null>(null);
  const [tried, setTried] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  const press = useLeanCallback(async (c: UndoableChange) => {
    if (!state || (held && !held.done)) return;
    const height = line.current?.getBoundingClientRect().height;
    setHeld({ c, done: false, height });
    setTried(true);
    const ok = await state.takeBack(t.id, c, t.owner?.task_id);
    setHeld(ok ? { c, done: true, height } : null);
  }, [state, held, t.id, t.owner?.task_id]);
  return { held, press, tried, line: { ref: line, style: held?.height ? { minHeight: held.height } : undefined } };
}

const NEVER = () => () => {};

/** " · Undo", with its refusal beside it. */
export function UndoKey({ t, c, state, busy, onPress, mine = true }: { /** This key was pressed: of several on a card, only that one says why it was refused. */ mine?: boolean; t: Pick<OrgThread, 'id'>; c: UndoableChange; state: OrgThreadsState; busy: boolean; onPress: (c: UndoableChange) => void }) {
  const failure = useSyncExternalStore(state.subscribeLeft ?? NEVER, () => state.failureOf?.(t.id) ?? null);
  return (
    <>
      {' \u00b7 '}
      <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-undo-change" data-kind={c.kind} aria-label={`Undo: ${changeWords(c).did}`} disabled={busy} onClick={() => onPress(c)}>Undo</button>
      {mine && failure?.box === UNDO_LINE && <>{' '}<CardWriteFailure failure={failure} box={UNDO_LINE} /></>}
    </>
  );
}

/** Who made a change, by name: you, Walnut, or the task whose session did. */
export function ChangeBy({ by }: { by: string }) {
  const id = by.startsWith('task:') ? by.slice('task:'.length) : undefined;
  const label = useTaskLabel(id);
  return <>{whoDid(by, { name: 'its agent', tasks: id && label ? [{ id, title: label.title }] : [] })}</>;
}

export function ThreadUndoLine({ t, state, parent = false, boxes = false }: { t: OrgThread; state: OrgThreadsState | undefined; /** The card has a parent line (ThreadParentLine.tsx). */ parent?: boolean; /** The card draws its whole time line, a merge's own line in it. */ boxes?: boolean }) {
  const below = useKeysBelow();
  const merges = mergeIds(t, below && boxes);
  const { held, press, tried, line } = useTakeBack(t, state);
  const undone = held?.done ? held.c : undefined;
  // The one he took back is on the list still until its read is in: never offered twice.
  const left = undone ? { ...t, undoable: t.undoable?.filter((x) => x.kind !== undone.kind || x.at !== undone.at || x.thread !== undone.thread) } : t;
  const c = held && !held.done ? held.c : t.closed ? undefined : changeOnLine(left, parent, merges);
  if (!state || (!c && !undone)) return null;
  return (
    <p {...line} className="org-thread-parent-line org-thread-undo-line" data-testid="org-thread-undo-line" data-kind={(c ?? undone)!.kind} {...(undone ? { 'data-undone': '' } : {})}>
      {undone && changeWords(undone).undone}
      {undone && c && ' \u00b7 '}
      {c && <>{changeWords(c).did} by <ChangeBy by={c.by} /><UndoKey t={t} c={c} state={state} busy={!!held && !held.done} mine={tried || !merges?.size} onPress={(x) => void press(x)} /></>}
    </p>
  );
}
