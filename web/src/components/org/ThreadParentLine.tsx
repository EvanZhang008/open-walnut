/**
 * "Parent: <parent title>" on a card (experiment threads_layers). Every thread is its own card; it may
 * carry its parent thread's title, as a link, and nothing else of the parent. The label is "Parent", not
 * "Part of", so the line names the relation plainly.
 * One quiet line under the card's own title: the parent's title is ALWAYS a button
 * and is never cut, so a long one wraps inside the card. A parent that is a thread the node holds
 * (drawn or folded, closed too): a click asks the node's Threads to bring its card into view and mark
 * it, the folded group or the Done part it sits in opening first (askThreadFocus, as a chat message's
 * thread line does); on the card at the top of a chat whose Threads pane is closed it opens that pane
 * too (the chat's `showOwn`), unless the card is itself on the top. A named parent (a name a session
 * gave sibling threads, no thread behind it), or one that is no thread here: the same click goes to
 * the first OTHER card under that parent, the next one on the next click; with none drawn the button
 * is disabled and says so. The same line says who put the thread there, with the one Undo a grouping
 * has (" · grouped by Walnut · Undo": grouping is the AI's, and can be undone): it goes
 * back under the parent it had before, else out. A thread split out of its parent says "split out by",
 * and its Undo puts its messages back. The line stays where it is after the press (ThreadUndoLine.tsx).
 * The rule of which line a card gets is core/org/thread-layers-view.ts `parentLines`; every surface
 * that draws a thread's card reads it here (the lists, the top of a chat).
 */
import { useContext, useRef } from 'react';
import { parentLines, parentTarget, type ParentLine } from '@open-walnut/thread-groups';
import { PARENT_LABEL } from '../../../../src/core/org/thread-card-words';
import { useExperimental } from '@/hooks/useExperimental';
import type { OrgThread } from '@/api/org-threads';
import { ReplyThreadContext } from '@/components/sessions/reply-thread-line';
import { openThreadHere } from '@/utils/thread-open-here';
import { askThreadFocus, topShows } from './thread-focus';
import { SeenElsewhere } from './thread-origin';
import { ChangeBy, changeWords, splitOfParent, UndoKey, useTakeBack } from './ThreadUndoLine';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-layers.css';

/** The lines of one list of threads, read once per list (every card of a list asks for its own). */
const read = new WeakMap<readonly OrgThread[], Map<string, ParentLine>>();

export function linesOf(all: readonly OrgThread[]): Map<string, ParentLine> {
  let lines = read.get(all);
  if (!lines) read.set(all, lines = parentLines(all));
  return lines;
}

/** The parent line `t` gets among `all`, or none: the switch is off, a task below keeps it, or it hangs under nothing. */
export function useParentLine(t: OrgThread, all: readonly OrgThread[]): ParentLine | undefined {
  const on = useExperimental('threads_layers');
  return on && !t.owner ? linesOf(all).get(t.id) : undefined;
}

/** The way from `t` to the thread it hangs under, as the line and the menu of the lighter card go there. */
export function useToParent(t: OrgThread, all: readonly OrgThread[], node: string | undefined): { line: ParentLine | undefined; aim: ReturnType<typeof parentTarget> | null; go: (at: HTMLElement) => void } {
  const line = useParentLine(t, all), host = useContext(ReplyThreadContext), elsewhere = useContext(SeenElsewhere);
  // How many times it was pressed: a named parent goes to the next other card on each (parentTarget).
  const clicks = useRef(0);
  const go = (at: HTMLElement) => {
    if (!node || !line) return;
    const { to } = parentTarget(line, clicks.current++);
    if (!to) return;
    // Read away from its task: that task's list may not be on screen, so it opens here.
    if (elsewhere && openThreadHere(to, at)) return;
    askThreadFocus(node, to, { open: true });
    // The card on top of a chat: the Threads pane may be closed, and only it can show the card.
    if (host && host.chat === node && !topShows(node, to)) host.showOwn();
  };
  return { line, aim: line ? parentTarget(line, clicks.current) : null, go };
}

/** What the lighter card's menu says of it; none where there is nowhere to go. */
export function useParentTool(t: OrgThread, all: readonly OrgThread[], node: string | undefined): { title: string; go: (at: HTMLElement) => void } | undefined {
  const { line, aim, go } = useToParent(t, all, node);
  return line && node && aim && !('why' in aim) ? { title: line.title, go } : undefined;
}

export function ThreadParentLine({ t, all, state, node, liveLink = false }: {
  t: OrgThread; all: readonly OrgThread[]; state: OrgThreadsState | undefined;
  /** The node's task id: where the link goes. */
  node: string | undefined;
  /** The link stays live on a greyed card (stay-label.tsx [data-stay-live]): it only goes somewhere (a chat's card). */
  liveLink?: boolean;
}) {
  const { line, aim, go } = useToParent(t, all, node);
  const on = useExperimental('threads_layers');
  const { held, press, line: still } = useTakeBack(t, state);
  // Taken back, and it hangs under nothing now: the pressed line says so in its place.
  if (!line || !aim) return on && held?.done ? <p {...still} className="org-thread-parent-line" data-testid="org-thread-parent-line" data-undone="">{changeWords(held.c).undone}</p> : null;
  const c = held?.done ? undefined : held?.c ?? splitOfParent(t) ?? t.undoable?.find((x) => x.kind === 'group');
  return (
    <p {...still} className="org-thread-parent-line" data-testid="org-thread-parent-line" data-parent-id={line.id}>
      {PARENT_LABEL}:{' '}
      <button
        type="button" className="btn btn-sm btn-link btn-link-inline org-thread-parent-title" data-testid="org-thread-parent-link" {...(liveLink ? { 'data-stay-live': '' } : {})} data-goes={'why' in aim ? 'nowhere' : aim.goes}
        disabled={!node || 'why' in aim} {...('why' in aim ? { title: aim.why } : {})} onClick={(e) => go(e.currentTarget)}
      >{line.title}</button>
      {c && state && (
        <span className="org-thread-parent-by">
          {' \u00b7 '}{c.kind === 'split' ? 'split out' : 'grouped'} by <ChangeBy by={c.by} />
          <UndoKey t={t} c={c} state={state} busy={!!held} onPress={(x) => void press(x)} />
        </span>
      )}
    </p>
  );
}
