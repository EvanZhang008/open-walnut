/**
 * Everything a thread or a task holds, by kind, each with how far it got and who made it, and one
 * field that adds a link or a file. Drawn in the head's flyout (ArtifactHead.tsx) and in the session
 * header's tags list (TaskArtifacts below). While it is open its rows stay where they are: one that
 * reaches the place meanwhile is there when the list is opened again. What he is typing is never
 * touched, and is still in the field after any close (artifacts-store.ts addDrafts).
 */
import { createContext, useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Task } from '@open-walnut/core';
import type { ArtifactPlace, ArtifactRow, ArtifactThread } from '@/api/artifacts';
import { EmptyState } from '@/components/common/EmptyState';
import { ICON_CLOSE } from '@/components/common/Icons';
import { ChangePill } from '@/components/tasks/ChangePill';
import { changeOfTag } from '@/components/tasks/change-status';
import { LinkKindIcon } from '@/components/tasks/LinkKindIcon';
import { useExperimental } from '@/hooks/useExperimental';
import { useOpenFile } from '@/hooks/useOpenFile';
import { log } from '@/utils/log';
import { ArtifactByLine, ArtifactMade } from './ArtifactMade';
import { addDrafts, askPlace, changePlace, placeKey } from './artifacts-store';
import { useTaskArtifacts, type Artifacts } from './useArtifacts';
import '@/styles/artifacts.css';

const GROUPS: ReadonlyArray<{ title: string; holds: ReadonlyArray<ArtifactRow['group']> }> = [
  { title: 'Reviews', holds: ['review'] }, { title: 'Tickets', holds: ['ticket'] }, { title: 'Documents', holds: ['doc'] }, { title: 'Links', holds: ['link', 'thread'] },
];

/** Opens a file of one of its tasks: on the machine that task's session runs on, asked first. */
export function useOpenArtifactFile(tasks: readonly Task[]): (row: ArtifactRow) => void {
  const openFile = useOpenFile();
  return (row) => {
    const task = tasks.find((t) => t.id === (row.task ?? row.by?.id)) ?? tasks[0];
    openFile({ path: row.target, anywhere: true, ...(task ? { taskId: task.id } : {}) });
  };
}

function Status({ status }: { status: { tone: string; text: string } }) {
  return <span className="artifact-status" data-tone={status.tone} data-testid="artifact-status"><i className="artifact-dot" aria-hidden="true" />{status.text}</span>;
}

/** What tells a row apart where its name alone does not: two links of one name, or one whose name was cut short. */
function whereOf(row: ArtifactRow, twins: boolean): string | undefined {
  const address = row.target.replace(/^https?:\/\//, '');
  if (twins) return address;
  const last = address.split(/[?#]/)[0]!.split('/').pop()!.replace(/\.\w+$/, '');
  const cut = last.length > row.name.length + 2 && last.replace(/[-_]+/g, ' ').toLowerCase().startsWith(row.name.toLowerCase());
  return cut ? (row.target.startsWith('http') ? address : last) : undefined;
}

function Row({ row, where, known, tasks, threads, onRemove }: { row: ArtifactRow; where: string | undefined; known: boolean; tasks: readonly Task[]; threads: readonly ArtifactThread[]; onRemove: (row: ArtifactRow) => void }) {
  const changesOn = useExperimental('change_status');
  const openFile = useOpenArtifactFile(tasks);
  const holder = row.task ? tasks.find((t) => t.id === row.task) : undefined;
  const snap = changesOn && holder ? changeOfTag(holder, row.tag) : undefined;
  const words = <span>{row.name}{row.title && <span className="artifact-title">{` ${row.title}`}</span>}{where && <small className="artifact-where">{where}</small>}</span>;
  const name = row.target.startsWith('http')
    ? <a className="btn btn-link btn-link-title artifact-name" data-testid="artifact-name" title={row.target} href={row.target} target="_blank" rel="noopener noreferrer">{words}</a>
    : <button type="button" className="btn btn-link btn-link-title artifact-name" data-testid="artifact-name" title={row.target} onClick={() => openFile(row)}>{words}</button>;
  return (
    <div className="artifact-item" data-testid="artifact-item" data-target={row.target}>
      <LinkKindIcon group={row.group} />
      {snap && holder
        ? (
          <ChangePill tag={row.tag} snap={snap} taskId={holder.id} linkName={row.name} made={<ArtifactMade row={row} threads={threads} known={known} />}>
            {(key) => <>
              <span className="artifact-words"><button ref={(el) => { key.ref.current = el; }} type="button" className="btn btn-link btn-link-title artifact-name" data-testid="artifact-name" aria-haspopup="dialog" aria-expanded={key.open} onClick={key.toggle}>{words}</button></span>
              <Status status={key.status} />
            </>}
          </ChangePill>
        )
        : <><span className="artifact-words">{name}</span>{row.status ? <Status status={row.status} /> : <span />}</>}
      {row.off
        ? <span className="artifact-off"><button type="button" className="btn btn-icon btn-sm" data-testid="artifact-remove" aria-label={`Take ${row.name} off`} title="Take it off" onClick={() => onRemove(row)}>{ICON_CLOSE}</button></span>
        : <span />}
      <ArtifactByLine row={row} known={known} />
    </div>
  );
}

/** Is the list in sight? The session header keeps its own drawn while closed (SessionHeaderLabels.tsx). */
export const ArtifactListOpen = createContext(true);

export function ArtifactRows({ place, artifacts, threads, onChanged }: {
  place: ArtifactPlace; artifacts: Artifacts; threads: readonly ArtifactThread[];
  /** He put `target` here or took it off: the surface behind the list may follow at once. */
  onChanged?: (target: string, on: boolean) => void;
}) {
  const { rows, tasks } = artifacts;
  const known = !!artifacts.served, open = useContext(ArtifactListOpen), key = placeKey(place);
  const last = useRef(new Map<string, ArtifactRow>());
  for (const r of rows) last.current.set(r.target, r);
  // What the open list shows, in the order it opened with. Out of sight it follows; the first answer adds
  // what the page could not know; his own Add and Take off go in at once.
  const held = useRef({ open: false, known: false, targets: [] as readonly string[] });
  const now = rows.map((r) => r.target);
  if (!open || !held.current.open) held.current = { open, known, targets: now };
  else if (known && !held.current.known) held.current = { open, known, targets: [...held.current.targets, ...now.filter((x) => !held.current.targets.includes(x))] };
  const [, draw] = useState(0);
  const hold = (targets: readonly string[]) => { held.current = { ...held.current, targets }; draw((n) => n + 1); };
  // Asked again as it opens: a link that is on the record alone changes no tag the page could see.
  useEffect(() => { if (open) askPlace(place); }, [open, key]); // eslint-disable-line react-hooks/exhaustive-deps -- the place, by its key
  const drawn = held.current.targets.flatMap((x) => last.current.get(x) ?? []);
  const [text, setText] = useState(() => addDrafts.get(key) ?? '');
  const type = (words: string) => { setText(words); if (words) addDrafts.set(key, words); else addDrafts.delete(key); };
  const typed = useRef(text);
  typed.current = text;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const change = async (what: { add: string } | { remove: string }) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const after = await changePlace(place, what);
      for (const r of after) last.current.set(r.target, r);
      const there = new Set(after.map((r) => r.target)), shown = held.current.targets;
      if ('add' in what) {
        const put = [...there].filter((x) => !shown.includes(x));
        hold([...shown, ...put]);
        // Words he typed while it was on its way are his next one.
        if (typed.current.trim() === what.add) type('');
        for (const x of put) onChanged?.(x, true);
      } else if (!there.has(what.remove)) {
        hold(shown.filter((x) => x !== what.remove));
        onChanged?.(what.remove, false);
      } else hold(shown);
    } catch (err) {
      log.warn('artifacts', 'artifact change failed', { what: Object.keys(what)[0], error: String(err) });
      setFailed(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const add = (e: FormEvent) => { e.preventDefault(); if (text.trim()) void change({ add: text.trim() }); };
  return (
    <>
      <div className="artifact-rows" data-testid="artifact-rows">
        {!drawn.length && <EmptyState size="row" title="Nothing attached yet" />}
        {GROUPS.map(({ title, holds }) => {
          const own = drawn.filter((r) => holds.includes(r.group));
          return own.length > 0 && (
            <section key={title} aria-label={title}>
              <h5>{title}</h5>
              {own.map((r) => <Row key={r.target} row={r} where={whereOf(r, drawn.some((x) => x !== r && x.name === r.name))} known={known} tasks={tasks} threads={threads} onRemove={(x) => void change({ remove: x.target })} />)}
            </section>
          );
        })}
      </div>
      <form className="artifact-add" onSubmit={add}>
        <input className="wn-input" data-testid="artifact-add-input" aria-label="Add a link or a file path" placeholder="Add a link or a file path" value={text} onChange={(e) => { type(e.target.value); setFailed(null); }} />
        <button type="submit" className="btn btn-sm" data-testid="artifact-add" disabled={busy || !text.trim()}>Add</button>
      </form>
      {failed && <p className="artifact-failed" role="alert" data-testid="artifact-failed">{failed}</p>}
    </>
  );
}

const NO_THREADS: readonly ArtifactThread[] = [];

/** A task's own list, inside the session header's tags list. */
export function TaskArtifacts({ task }: { task: Task }) {
  const artifacts = useTaskArtifacts(task);
  return (
    <div className="artifact-list is-inline" data-label-count={artifacts.rows.length} data-label-text={artifacts.rows.map((r) => r.name).join(' \u00b7 ')}>
      <ArtifactRows key={task.id} place={{ task: task.id }} artifacts={artifacts} threads={artifacts.served?.threads ?? NO_THREADS} />
    </div>
  );
}
