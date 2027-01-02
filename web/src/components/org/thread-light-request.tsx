/**
 * The name of a Request on the lighter card (threads_light_card): its title in bold, with no number and no
 * status: each answer says its own.
 */
import type { ReactNode } from 'react';

/** A Request's one row: its name. `fold`: it folds by its own name again, so that name is a key. */
export function LightTitle({ name, fold, wip }: { name: ReactNode; fold: ReactNode; /** Its result is still to come, and nothing of it can be read yet: said here, once, and by no message in it. */ wip: string | null }) {
  return <>
    {fold || !name ? fold : <h4 className="org-request-head"><span className="org-request-asks" data-testid="org-request-asks">{name}</span></h4>}
    {!fold && wip && <span className="org-request-state" data-testid="org-request-state">{wip}</span>}
  </>;
}
