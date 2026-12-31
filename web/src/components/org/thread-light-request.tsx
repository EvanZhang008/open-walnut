/**
 * The name of a Request on the lighter card (threads_light_card): its number, its title and its plain line on one row. No
 * status: each answer says its own.
 */
import { useRef, type ReactNode } from 'react';
import { draftHolds } from '@/utils/drafts';
import { useHeld } from './request-folds';
import type { RequestHead } from './request-runs';

/**
 * Whether the user began words in the Reply of a thing here (`drafts`: its id, and its draft). Once it stood for that it stands while
 * the card is drawn: the field may have been emptied with the caret still in it.
 */
export function useBegunHere(drafts: ReadonlyMap<string, string>): (id: string) => boolean {
  const held = useHeld(), stood = useRef({ of: held, ids: new Set<string>() });
  if (stood.current.of !== held) stood.current = { of: held, ids: new Set() };
  return (id) => { const at = drafts.get(id); if (at && draftHolds(at)) stood.current.ids.add(id); return stood.current.ids.has(id); };
}

/** A Request's one row. `fold`: it folds by its own name again, so that name is a key. */
export function LightTitle({ h, name, fold, wip }: { h: RequestHead; name: ReactNode; fold: ReactNode; /** Its result is still to come: said here, once, and by no message in it. */ wip: string | null }) {
  return <>
    {fold || !name ? fold : <h4 className="org-request-head">{name}{h.about && <> <span className="org-request-about" data-testid="org-request-about">{h.about}</span></>}</h4>}
    {!fold && wip && <span className="org-request-state" data-testid="org-request-state">{wip}</span>}
    {fold && h.about && <div className="org-request-about" data-testid="org-request-about">{h.about}</div>}
  </>;
}
