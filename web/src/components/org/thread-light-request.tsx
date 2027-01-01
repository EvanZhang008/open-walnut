/**
 * The name of a Request on the lighter card (threads_light_card): its number, its title and its plain line on one row. No
 * status: each answer says its own.
 */
import type { ReactNode } from 'react';
import type { RequestHead } from './request-runs';

/** A Request's one row. `fold`: it folds by its own name again, so that name is a key. */
export function LightTitle({ h, name, fold, wip }: { h: RequestHead; name: ReactNode; fold: ReactNode; /** Its result is still to come: said here, once, and by no message in it. */ wip: string | null }) {
  return <>
    {fold || !name ? fold : <h4 className="org-request-head">{name}{h.about && <> <span className="org-request-about" data-testid="org-request-about">{h.about}</span></>}</h4>}
    {!fold && wip && <span className="org-request-state" data-testid="org-request-state">{wip}</span>}
    {fold && h.about && <div className="org-request-about" data-testid="org-request-about">{h.about}</div>}
  </>;
}
