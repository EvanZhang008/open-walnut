/**
 * A node's Threads filtered by where each came from (thread-origin.ts), so that a VP or a leader can
 * tell apart the threads of different tasks in one list; the default is All. One row of chips, the
 * standard filter over a list (standard.md, "Choice controls"): All, This task, then each task below
 * with a thread here, each with how many of its threads still need him (the Threads tab's number
 * under All). It is
 * there only while a task below has a thread in the list; a node with its own threads alone shows no
 * row. The row is one line that scrolls sideways (ChipGroup `strip`): a chip per task, each with a
 * long name, stood one chip to a line (the list is 388 px wide in a wide window too) and pushed the
 * first card half a screen down. The pick is kept per node (usePageViewOf); one no longer offered (that task's threads left)
 * reads All until it is offered again.
 */
import { useMemo } from 'react';
import { Chip, ChipGroup } from '@/components/controls';
import { usePageViewOf } from '@/utils/view-memory';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadGroup } from '@open-walnut/thread-groups';
import { ORIGIN_ALL, fromOrigin, originChoices, shownOrigin, type OriginChoice } from './thread-origin';

const isPick = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

export interface ThreadOriginPick {
  /** The chips; null when every thread is the node's own (no row). */
  choices: OriginChoice[] | null;
  /** The pick on show (ORIGIN_ALL, ORIGIN_OWN or a task's id). */
  pick: string;
  setPick: (pick: string) => void;
  /** Whether the pick shows `t`. */
  shows: (t: OrgThread) => boolean;
  /** A jump to `t`, which the pick leaves out: it shows. */
  showOne: (t: OrgThread) => void;
  /** The threads of `xs` the pick shows; `xs` itself under All. */
  only: <T extends OrgThread>(xs: T[]) => T[];
  /** The same over every group of the grouped view. */
  onlyGroups: <T extends OrgThread>(groups: Record<ThreadGroup, T[]>) => Record<ThreadGroup, T[]>;
}

/** The lists narrowed to what `shows` leaves; as they are when it leaves `all`. Made here, not in a render, so it keeps none alive (useLeanCallback.ts). */
export function onlyShown(shows: (t: OrgThread) => boolean, all: boolean): Pick<ThreadOriginPick, 'only' | 'onlyGroups'> {
  const only = <T extends OrgThread>(xs: T[]): T[] => (all ? xs : xs.filter(shows));
  return { only, onlyGroups: (groups) => (all ? groups : Object.fromEntries(Object.entries(groups).map(([g, xs]) => [g, only(xs)])) as typeof groups) };
}

function originPick(choices: OriginChoice[] | null, pick: string, setPick: (pick: string) => void): ThreadOriginPick {
  const shows = (t: OrgThread): boolean => fromOrigin(t, pick);
  return { choices, pick, setPick, shows, showOne: () => setPick(ORIGIN_ALL), ...onlyShown(shows, pick === ORIGIN_ALL) };
}

/** The filter of `node`'s Threads over `threads`, counting the ones that still need him (`listed`: thread-needs-him.ts; the sweep off, the ones the view draws for him). */
export function useThreadOrigin(node: string, threads: readonly OrgThread[] | null, listed: ReadonlySet<string>): ThreadOriginPick {
  const [kept, setPick] = usePageViewOf('org', 'threads.origin', node, ORIGIN_ALL, isPick);
  const choices = useMemo(() => originChoices(threads ?? [], listed), [threads, listed]);
  const pick = shownOrigin(kept, choices);
  return useMemo(() => originPick(choices, pick, setPick), [choices, pick, setPick]);
}

/** `counts`: each says how many threads of it need him; not over a list of conversations, whose number is another (time-needs.ts). */
export function ThreadOriginFilter({ choices, pick, counts = true, onPick }: { choices: readonly OriginChoice[]; pick: string; counts?: boolean; onPick: (pick: string) => void }) {
  return (
    <ChipGroup strip className="org-threads-origin" role="group" aria-label="Show the threads from" data-testid="org-threads-origin">
      {choices.map((c) => (
        <Chip key={c.id} pressed={pick === c.id} count={counts && c.count > 0 ? c.count : undefined} title={c.hover}
          data-testid="org-threads-origin-chip" data-origin={c.id} onClick={() => onPick(c.id)}>
          {c.label}
        </Chip>
      ))}
    </ChipGroup>
  );
}
