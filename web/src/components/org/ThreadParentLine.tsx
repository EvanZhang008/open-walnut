/**
 * "Parent: <parent title>" on a card (experiment threads_layers; 2026-12-03, the user: show every
 * thread as its own card; it may carry its parent thread's title, a link, and nothing else of the
 * parent; 2026-12-08, the user, paraphrased: a title that cannot be clicked, and "Part of", read wrong:
 * call it the parent). One quiet line under the card's own title: the parent's title is ALWAYS a button
 * and is never cut, so a long one wraps inside the card. A parent that is a thread the node holds
 * (drawn or folded, closed too): a click asks the node's Threads to bring its card into view and mark
 * it, the folded group or the Done part it sits in opening first (askThreadFocus, as a chat message's
 * thread line does); on the card at the top of a chat whose Threads pane is closed it opens that pane
 * too (the chat's `showOwn`), unless the card is itself on the top. A named parent (a name a session
 * gave sibling threads, no thread behind it), or one that is no thread here: the same click goes to
 * the first OTHER card under that parent, the next one on the next click; with none drawn the button
 * is disabled and says so. A thread Walnut put there by itself (threads_layers_auto) adds
 * " · grouped by Walnut · Ungroup" on the same line, the one-click undo (mod+z takes it back too).
 * The rule of which line a card gets is core/org/thread-layers-view.ts `parentLines`; every surface
 * that draws a thread's card reads it here (the lists, the top of a chat).
 */
import { useContext, useRef, type MouseEvent } from 'react';
import { parentLines, parentTarget, type ParentLine } from '@open-walnut/thread-groups';
import { PARENT_LABEL } from '../../../../src/core/org/thread-card-words';
import { useExperimental } from '@/hooks/useExperimental';
import type { OrgThread } from '@/api/org-threads';
import { ReplyThreadContext } from '@/components/sessions/reply-thread-line';
import { openThreadHere } from '@/utils/thread-open-here';
import { askThreadFocus, topShows } from './thread-focus';
import { SeenElsewhere } from './thread-origin';
import { useThreadLayerMove } from './useThreadLayerMove';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-layers.css';

/** The lines of one list of threads, read once per list and switch (every card of a list asks for its own). */
const read = new WeakMap<readonly OrgThread[], [Map<string, ParentLine> | undefined, Map<string, ParentLine> | undefined]>();

export function linesOf(all: readonly OrgThread[], walnutOn: boolean): Map<string, ParentLine> {
  const slot = read.get(all) ?? [undefined, undefined];
  const at = walnutOn ? 1 : 0;
  slot[at] ??= parentLines(all, walnutOn);
  read.set(all, slot);
  return slot[at]!;
}

export function ThreadParentLine({ t, all, state, node, liveLink = false }: {
  t: OrgThread; all: readonly OrgThread[]; state: OrgThreadsState | undefined;
  /** The node's task id: where the link goes. */
  node: string | undefined;
  /** The link stays live on a greyed card (stay-label.tsx [data-stay-live]): it only goes somewhere (a chat's card). */
  liveLink?: boolean;
}) {
  const on = useExperimental('threads_layers');
  const walnutOn = useExperimental('threads_layers_auto');
  const move = useThreadLayerMove(state);
  const host = useContext(ReplyThreadContext);
  const elsewhere = useContext(SeenElsewhere);
  const line = on && !t.owner ? linesOf(all, walnutOn).get(t.id) : undefined;
  // How many times the title was clicked: a named parent goes to the next other card on each (parentTarget).
  const clicks = useRef(0);
  if (!line) return null;
  const aim = parentTarget(line, clicks.current);
  const show = (e: MouseEvent<HTMLElement>) => {
    if (!node) return;
    const { to } = parentTarget(line, clicks.current++);
    if (!to) return;
    // Read away from its task: that task's list may not be on screen, so it opens here.
    if (elsewhere && openThreadHere(to, e.currentTarget)) return;
    askThreadFocus(node, to, { open: true });
    // The card on top of a chat: the Threads pane may be closed, and only it can show the card.
    if (host && host.chat === node && !topShows(node, to)) host.showOwn();
  };
  return (
    <p className="org-thread-parent-line" data-testid="org-thread-parent-line" data-parent-id={line.id}>
      {PARENT_LABEL}:{' '}
      <button
        type="button" className="btn btn-sm btn-link btn-link-inline org-thread-parent-title" data-testid="org-thread-parent-link" {...(liveLink ? { 'data-stay-live': '' } : {})} data-goes={'why' in aim ? 'nowhere' : aim.goes}
        disabled={!node || 'why' in aim} {...('why' in aim ? { title: aim.why } : {})} onClick={show}
      >{line.title}</button>
      {line.walnut && (
        <span className="org-thread-parent-by">
          {' \u00b7 grouped by Walnut \u00b7 '}
          <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-parent-takeout" title="Walnut read it as part of this matter: take it out from under it" onClick={() => { void move(t, null); }}>Ungroup</button>
        </span>
      )}
    </p>
  );
}
