/**
 * The name of a Request on the lighter card (threads_light_card): its number, its title and its plain line on one row, then one
 * short key for all he is through with in it. Opened, each stands where it was said. No status: each answer says its own.
 */
import { useRef, type ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { draftHolds } from '@/utils/drafts';
import { STAY_LIVE } from '@/utils/stay-live';
import { COLLAPSE, doneOpen, repliesWithin, useStandsDone, useHeld, useInLine, useLine } from './request-folds';
import type { RequestHead } from './request-runs';

/** One thing of a Request in the order it was said: a sentence of his by its id, or an answer, and whether that is put away. */
export interface SaidAt { id: string; his: boolean; /** Nothing answered this sentence of his yet. */ waits?: boolean; away?: boolean }

/** Whether what is right over or under the thing at `i` is in sight and not his: it is what a sentence of his there is about. Pure. */
export const besideOpen = (all: readonly SaidAt[], i: number): boolean => [all[i - 1], all[i + 1]].some((x) => !!x && !x.his && !x.away);

/**
 * Which sentences of his are put away with what he is done with (2026-12-28, the user: "only when what is right over or under it is
 * not acknowledged does it show"): all but the one right by something in sight, which is what that is about. As the card first drew
 * them, so nothing he looks at folds under his eyes; the next drawing makes it anew, as for the answers. Never one that waits for its
 * answer, nor what he just said here. The first of a Request with no title is no other (2026-12-29: it stood alone between two folded lines). Pure but for that record.
 */
export function useSaidAway(all: readonly SaidAt[], holds: boolean): (id: string) => boolean {
  const line = useInLine();
  all.forEach((x, i) => {
    if (!x.his) return;
    const goes = holds && !x.waits && !besideOpen(all, i);
    if (!line.has(x.id)) line.set(x.id, goes && !(line.drawn && i === all.length - 1));
    // What stands beside it changed since: the next drawing is another one.
    if (line.get(x.id) !== goes) line.held.open = true;
  });
  return (id) => line.get(id) && !all.find((x) => x.id === id)?.waits;
}

/**
 * Whether he began words in the Reply of a thing here (`drafts`: its id, and its draft). Once it stood for that it stands while the card
 * is drawn: he may have emptied it with his caret in it.
 */
export function useBegunHere(drafts: ReadonlyMap<string, string>): (id: string) => boolean {
  const held = useHeld(), stood = useRef({ of: held, ids: new Set<string>() });
  if (stood.current.of !== held) stood.current = { of: held, ids: new Set() };
  return (id) => { const at = drafts.get(id); if (at && draftHolds(at)) stood.current.ids.add(id); return stood.current.ids.has(id); };
}

/** The key of what is put away in a Request, and whether it is open. `count`: how many are, folded (`open` false) or opened. `replies`: the answers among them, by their messages. */
export function useEarlier(threadId: string, id: string, count: (open: boolean) => number, replies: () => readonly (string | undefined)[]): { open: boolean; key: ReactNode } {
  const [open, setOpen] = useLine(`request-earlier\n${threadId}\n${id}`, count(true) > 0), n = count(open);
  useStandsDone(open && n > 0);
  return { open: open && n > 0, key: n > 0 && (
    <DisclosureButton expanded={open} inline className="org-request-earlier" data-testid="org-request-earlier" data-within={open ? undefined : repliesWithin(replies())} {...STAY_LIVE} aria-label={`${n} handled in this request`} onClick={() => setOpen(!open)} {...doneOpen(open)}>{n} handled{open && COLLAPSE}</DisclosureButton>
  ) };
}

/** A Request's one row. `fold`: it folds by its own name again, so that name is a key. */
export function LightTitle({ h, name, fold, earlier }: { h: RequestHead; name: ReactNode; fold: ReactNode; earlier: ReactNode }) {
  return <>
    {fold || <h4 className="org-request-head">{name}{h.about && <> <span className="org-request-about" data-testid="org-request-about">{h.about}</span></>}</h4>}
    {fold && h.about && <div className="org-request-about" data-testid="org-request-about">{h.about}</div>}
    {earlier}
  </>;
}
