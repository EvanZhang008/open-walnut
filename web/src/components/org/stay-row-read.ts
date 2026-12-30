/**
 * The rows of a list's held cards that the list no longer holds (useAckStay.tsx): a thread of a task
 * below leaves a lead's list once his reply on it reached its task (thread-view.ts listedAbove: it no
 * longer waits on him, his reply is no longer on its way, the answers before it read), and nothing
 * lists it again while the task works on his reply. The stay drew it as at his press all the same, so
 * the answer to his reply never reached the card: settleStays saw no row to read news on
 * (2026-12-11: the answer came two minutes later and the card stayed grey "Replied" without it; his
 * Acknowledge of an answer above it was judged on no row and greyed nothing).
 *
 * Each such row is read on its own, as the node lists it (GET /api/v1/tasks/:id/threads/:thread), when
 * it goes missing and again at a change of the node's Threads that may be of it (mayTouch; a change of a
 * task below is one: core/org/thread-reply.ts noteOwnerChanged), one read of a card at a time, and joins
 * the list's rows for the stay alone (at a change of its task's own that the row says, taskSays, and after
 * a reconnect too: no change of the node's Threads tells of either): news on it
 * ends the grey, his presses are judged on it, and it leaves with the stay at the timer. A read
 * answered with another thread (merged) or none drops what was read of it and names it `away`: a card
 * held only for its place then leaves (ack-stay-draw.ts placeLost). A read with no answer says nothing of
 * it: the card stays as last read, and any change reads it again.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchOrgThread, type OrgThread } from '@/api/org-threads';
import { useEvent } from '@/hooks/useWebSocket';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { asLeftHere } from './gone-stay';
import { keepEqual } from '@/utils/keep-equal';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { storedLater } from '../../../../src/core/org/thread-order';
import { deletedTaskId } from '../../../../src/core/task-deleted-id';
import type { Task } from '../../../../src/core/types';
import { marksOnly } from '../../../../src/lib/threads-change';
import { rowOf, type AckStays } from './ack-stay';

/** The held cards of `m` that `live` no longer holds and that are read on their own: a thread of a task below. Pure. */
export function missingStays(m: AckStays, live: readonly OrgThread[] | null): string[] {
  if (!live || !m.stays.size) return [];
  return [...m.stays].filter(([, s]) => !!s.row.owner && !rowOf(live, s.row)).map(([id]) => id);
}

/**
 * `live` with each row read for a held card it no longer holds (`read`, by id), only while the card is
 * held. `live` itself with none. A read answered with another thread (a merged id is answered with the
 * thread it went into: org-threads-v1.ts threadNowOf) is no row of that card: it is left out, so the
 * card stays drawn as last read and the thread it went into is drawn once, where the list holds it
 * (2026-12-11 review M2: a duplicate row and key). Pure.
 */
export function withHeldRows(live: OrgThread[] | null, read: ReadonlyMap<string, OrgThread>, m: AckStays): OrgThread[] | null {
  if (!live || !read.size) return live;
  const extra = [...read].filter(([id, t]) => { const s = m.stays.get(id); return t.id === id && !!s && !rowOf(live, s.row); }).map(([id, t]) => { const s = m.stays.get(id)!; return s.gone ? asLeftHere(s.row, t) : t; });
  return extra.length ? [...live, ...extra] : live;
}

/** What the list has read on its own: `rows`, each held card's row by id; `away`, the held cards whose read answered with another thread or none. */
export interface StayReads { readonly rows: ReadonlyMap<string, OrgThread>; readonly away: ReadonlySet<string> }

/**
 * `was` with the reads `got` folded in, later reads winning: a read that answers its own thread is its
 * row; one answered with another thread (a merged id: org-threads-v1.ts threadNowOf) or none drops the
 * row read of it before and names it away (2026-12-12 review 2 finding 1: a stale row kept a merged
 * card drawn with live keys beside the thread it went into). A row that did not change keeps its object,
 * and reads that bring nothing new give `was` itself: nothing draws for them. Pure.
 */
export function foldReads(was: StayReads, got: ReadonlyArray<readonly [string, OrgThread | null]>): StayReads {
  const rows = new Map(was.rows);
  const away = new Set(was.away);
  let news = false;
  for (const [id, t] of got) {
    if (t?.id === id) {
      const had = rows.get(id);
      const row = had ? keepEqual(had, t) : t;
      if (row !== had) { rows.set(id, row); news = true; }
      if (away.delete(id)) news = true;
    } else {
      if (rows.delete(id)) news = true;
      if (!away.has(id)) { away.add(id); news = true; }
    }
  }
  return news ? { rows, away } : was;
}

/**
 * `was` as the card `id`, held anew as `held`, may be drawn while no read of it is answered. What is left of a hold
 * before says nothing where he pressed on newer words since (they are the stay's), and a card he pressed is not gone. Pure.
 */
export function leftOfBefore(was: StayReads, id: string, held: OrgThread | undefined): StayReads {
  const row = was.rows.get(id);
  const older = !!row && !!held && storedLater(held, row);
  if (!older && !was.away.has(id)) return was;
  const rows = new Map(was.rows), away = new Set(was.away);
  if (older) rows.delete(id);
  away.delete(id);
  return { rows, away };
}

/**
 * Whether a change of the node's Threads (`org-threads:changed`) may be of a held card of a task below, `owner`
 * the task its last read found it on (undefined: not read yet, being read, read away or not answered: any change may be of it).
 * A change below names the one task it is on, a move telling both; a turn's count of written lines
 * (`cards-read`) and a turn's marks change no card; any other may (what the node carries of it, a merge).
 * 2026-12-28, his page: 124 of these reads in 85 minutes, each held card at each change of any task below. Pure.
 */
export function mayTouch(change: unknown, owner: string | undefined): boolean {
  const d = change as { kind?: string; owner?: string } | null;
  if (marksOnly(d) || d?.kind === 'cards-read') return false;
  return d?.kind !== 'below' || !d.owner || !owner || d.owner === owner;
}

/**
 * What a row of a task below says of its task (core/org/thread-popup.ts rowOf): its title, and whether it takes a reply now
 * (canAnswerNow: a session, and not waiting on its machine; the card's "is not running now" line), and whether it is done. `task:updated` alone tells
 * of these, and comes far more often for what no row says. Pure.
 */
export function taskSays(task: Task): string {
  const s = task.user_status;
  // Whether it is done too: a write of the completed task comes before it is opened again (a plugin's sync writes it back), and with
  // nothing here to tell the two apart the card of the task opened again was not read (review r3).
  return JSON.stringify([task.id, orgDisplayTitle(task), task.session_id, s?.state === 'waiting' && s.kind === 'machine', task.phase === 'COMPLETE']);
}

/** The list's rows with its held cards' rows read on their own (above), and the held cards read away; `node`: the node the list shows. */
export function useStayRows(node: string, live: OrgThread[] | null, m: AckStays): { rows: OrgThread[] | null; away: ReadonlySet<string> } {
  const [read, setRead] = useState<{ node: string; reads: StayReads }>({ node, reads: NO_READS });
  /** `read` as last set, ahead of its draw. */
  const last = useRef(read);
  const lastReads = (): StayReads => (last.current.node === node ? last.current.reads : NO_READS);
  const missing = missingStays(m, live);
  const want = missing.join('\n');
  // The cards whose read is out, by the node they are read for: `true` once one is asked for again meanwhile.
  const out = useRef<{ node: string; asked: Map<string, boolean> }>({ node, asked: new Map() });
  /** What each card's task said when it was last heard of (taskSays), by the card's id. */
  const said = useRef(new Map<string, string>());
  /** The cards whose last read got no answer, and those held anew with no read answered since (leftOfBefore). */
  const unsure = useRef(new Set<string>()), before = useRef(new Set<string>());
  const readNow = useLeanCallback((ids: readonly string[]): void => {
    if (out.current.node !== node) out.current = { node, asked: new Map() };
    const { asked } = out.current;
    // Every ask while a card's read is out is one read after it, which sees them all.
    const now = ids.filter((id) => { const free = !asked.has(id); asked.set(id, !free); return free; });
    if (!now.length) return;
    // Each as it comes, so none waits for a slower one.
    for (const id of now) void fetchOrgThread(node, id).then((t) => {
      // Another node is read for since.
      if (out.current.asked !== asked) return;
      const again = asked.get(id);
      asked.delete(id);
      const was = lastReads();
      let reads = was;
      if (t === undefined) {
        // Nor was what its task said then read.
        unsure.current.add(id); said.current.delete(id);
        if (before.current.has(id)) reads = leftOfBefore(was, id, m.stays.get(id)?.row);
      } else if (t || !again) {
        // None is not taken once a newer change was heard: the next read says.
        unsure.current.delete(id); before.current.delete(id);
        reads = foldReads(was, [[id, t]]);
      }
      // Judged before the set: React runs the component once even for a set that gives the same state back.
      if (reads !== was) setRead(last.current = { node, reads });
      if (again) readNow([id]);
    });
  }, [node]);
  /** Read whatever their task said: said the same again after it (done, then opened again), it is read again. */
  const readAfresh = (ids: readonly string[]): void => { for (const id of ids) said.current.delete(id); readNow(ids); };
  // Read once when a held card's row goes missing: that card alone, the others missing before it were read.
  const had = useRef<{ node: string; ids: readonly string[] }>({ node, ids: [] });
  useEffect(() => {
    const ids = want ? want.split('\n') : [];
    const were = had.current.node === node ? had.current.ids : [];
    had.current = { node, ids };
    const fresh = ids.filter((id) => !were.includes(id));
    // What its task said before it went missing (or on the node shown before) may have moved unheard.
    for (const id of fresh) { said.current.delete(id); before.current.add(id); }
    readNow(fresh);
  }, [want, node, readNow]);
  const reads = read.node === node ? read.reads : NO_READS;
  useEvent('org-threads:changed', (data) => {
    if (!want || (data as { taskId?: string } | null)?.taskId !== node) return;
    const { rows } = lastReads(), beingRead = (id: string) => out.current.node === node && out.current.asked.has(id);
    readNow(want.split('\n').filter((id) => mayTouch(data, beingRead(id) || unsure.current.has(id) ? undefined : rows.get(id)?.owner?.task_id)));
  });
  /** The held cards of task `task`, as last read or as at his press. */
  const cardsOf = (task: string | undefined): string[] => (!want || !task ? [] : want.split('\n')
    .filter((id) => [lastReads().rows.get(id), m.stays.get(id)?.row].some((t) => t?.owner?.task_id === task)));
  useEvent('task:updated', (data) => {
    const d = data as { task?: Task | null; taskIds?: string[] } | null;
    if (!want || !d) return;
    // Many tasks at once: those it names, or any.
    if (!d.task) { readAfresh(d.taskIds ? [...new Set(d.taskIds.flatMap(cardsOf))] : want.split('\n')); return; }
    const now = cardsOf(d.task.id), says = now.length ? taskSays(d.task) : '';
    readNow(now.filter((id) => said.current.get(id) !== says && said.current.set(id, says)));
  });
  useEvent('task:completed', (data) => readAfresh(cardsOf((data as { task?: Task } | null)?.task?.id)));
  useEvent('task:deleted', (data) => readAfresh(cardsOf(deletedTaskId(data))));
  // What was told while the page was off the server is never told again, of a card or of its task.
  useEvent('_ws:reconnected', () => {
    said.current.clear();
    if (want) readNow(want.split('\n'));
  });
  const rows = useMemo(() => withHeldRows(live, reads.rows, m), [live, reads, m]);
  return useMemo(() => ({ rows, away: reads.away }), [rows, reads]);
}

const NO_READS: StayReads = { rows: new Map(), away: new Set() };
