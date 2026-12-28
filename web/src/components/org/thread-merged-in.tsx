/**
 * Which threads were merged into a card, each said on it where the merge was made (2026-12-25, the user's
 * pick: the old title itself, no count to open): `Merged in: <title>`, the title a link that shows what
 * came from it on this card (thread-merged-show.ts). One quiet line of the card's time line, no message:
 * nothing of it is unread and it has no Acknowledge. Its Undo stands on it, so the line under the card's title (ThreadUndoLine.tsx) names only
 * what no line here does.
 *
 * A merge that left something open has no line here: the words that say what is left name the thread
 * themselves (core/org/thread-merge-left.ts), in the box he answers.
 *
 * The page stays still: a merge made while he looks at the card is on it the next time the card is drawn
 * anew (drawn-open.ts), and a line whose Undo he pressed stays and says so.
 */
import { useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { useTaskLabel } from '@/hooks/useEntityLabels';
import { fullTime } from '@/utils/time';
import { openThreadLink } from '@/utils/thread-link-open';
import { STAY_LIVE } from '@/utils/stay-live';
import { whoDid } from './closed-reason';
import type { OrgThreadsState } from './org-threads-state';
import { clock } from './thread-card-text';
import { UndoKey, useTakeBack } from './ThreadUndoLine';
import type { MergedIn } from './thread-merged-in-model';
import { showMergedHere } from './thread-merged-show';

interface LineProps { t: OrgThread; state: OrgThreadsState | undefined; now: number }

/**
 * Merges that stand side by side. On a narrow lighter card two or more are one line, "3 merged in", which opens them under it: three
 * old titles took ten rows of a phone (2026-12-28). A wider card has them all, and no such line: the card's own width says which (thread-light-card.css).
 */
export function MergedInLines({ list, light, ...p }: LineProps & { list: readonly MergedIn[]; light: boolean }) {
  const [open, setOpen] = useState(false), many = light && list.length > 1;
  return <>
    {many && <li className="light-merged"><DisclosureButton expanded={open} className="light-merged-key" data-testid="org-thread-merged-in-many" {...STAY_LIVE} onClick={() => setOpen(!open)}>{list.length} merged in</DisclosureButton></li>}
    {list.map((m) => <MergedInLine key={m.id} m={m} behind={many && !open} {...p} />)}
  </>;
}

function MergedInLine({ t, m, state, now, behind }: LineProps & { m: MergedIn; /** The one line is shut: a narrow card does not draw it. */ behind: boolean }) {
  const { held, press, tried, line } = useTakeBack(t, state);
  const id = m.by.startsWith('task:') ? m.by.slice('task:'.length) : undefined;
  const label = useTaskLabel(id);
  const by = whoDid(m.by, { name: 'its agent', tasks: id && label ? [{ id, title: label.title }] : [] });
  const change = held?.c ?? t.undoable?.find((c) => c.kind === 'merge' && c.thread === m.id);
  // Its Undo takes what came with the merge off the card, over this line: the line stays where he pressed it, the card's top gives way.
  const holdLine = () => { const at = line.ref.current, box = at && scrollerOf(at); if (at && box) holdInBox(box, { el: at }); };
  const open = useLeanCallback((e: { currentTarget: HTMLElement }) => { if (!showMergedHere(m.id, e.currentTarget)) openThreadLink(m.id, e.currentTarget); }, [m.id]);
  // Nothing on this card came from it (it held no message of his, or came inside another merged thread): its title is words, no link to nowhere.
  const here = t.messages.some((x) => x.mergedFrom === m.id);
  return (
    <li className="org-thread-merged-in" data-testid="org-thread-merged-in" data-from={m.id} {...(behind ? { 'data-behind': '' } : {})} {...(held?.done ? { 'data-undone': '' } : {})}>
      <p {...line} className="org-thread-parent-line">
        {held?.done
          ? <>{`\u201c${m.title}\u201d is its own thread again`}</>
          : <>Merged in: {!here ? m.title : <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-merged-in-open" {...STAY_LIVE} onClick={open}>{m.title}</button>}
            {state && change && <UndoKey t={t} c={change} state={state} busy={!!held} mine={tried} onPress={(c) => { holdLine(); void press(c); }} />}</>}
      </p>
      <span className="org-thread-entry-by" title={`Merged in by ${by}, ${fullTime(m.at)}`}>{clock(m.at, now)}</span>
    </li>
  );
}
