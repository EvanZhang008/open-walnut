/**
 * What this page found to be no more as it came to show it: a session the server has no record of
 * (api/sessions.ts fetchSession), a card that no longer needs him as the Card view opened at it
 * (components/org/OneCardView.tsx). For the check after a load of the page's own (self-move-page.ts): such a
 * panel or card is missing because it is over, not because the load lost it.
 */
const gone = new Set<string>();

export function foundGone(id: string): void { gone.add(id); }
/** It is there after all: a record not written yet reads as none. */
export function foundThere(id: string): void { gone.delete(id); }
export const isGone = (id: string): boolean => gone.has(id);
