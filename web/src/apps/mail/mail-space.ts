/**
 * Mail in a focus space (focus-spaces/app-space.ts): where it starts fresh, the space has a view of
 * its own (the folder, the open mail, a search, a mail being written, the questions asked about a
 * mail), and the one left behind comes back as it was. The mail itself, the accounts, the drafts
 * and the marks on it are one copy everywhere, as are the pane widths and the grouping.
 *
 * The store lives outside React and one page shows it, so the view is taken off the store when the
 * person moves and put back when they return.
 */
import { prefixedStorage } from '@/focus-spaces/app-space';
import {
  EMPTY_SEARCH, clearMailPaneNote, clearMailRowNote, onMailStoreReset, patch, store, type MailComposer, type MailSnapshot,
} from './mail-store';

export type MailView = Pick<MailSnapshot, 'selected' | 'messages' | 'nextBefore' | 'listError' | 'search' | 'open' | 'ask' | 'composer'>;

const FRESH: MailView = {
  selected: null, messages: [], nextBefore: null, listError: null, search: EMPTY_SEARCH, open: null, ask: null, composer: null,
};

/** The space whose view the store holds, by its key prefix ('' : Main). */
let at = '';
const left = new Map<string, MailView & { link: string }>();
/** The link this view has followed to its end (`mailLinkKey`). */
let link = '';
const listeners = new Set<() => void>();

onMailStoreReset(() => { at = ''; link = ''; left.clear(); });

export function mailSpace(): string {
  return at;
}

export function subscribeMailSpace(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function mailLinkKey(accountId: string, messageId: string, markRead: boolean): string {
  return JSON.stringify([accountId, messageId, markRead]);
}

/** The link the view on screen is done with: coming back to it, that link is not followed again. */
export function mailLinkFollowed(): string {
  return link;
}

/** `key` was followed for `space`'s view; cut off by a move to another space, it is still to follow. */
export function noteMailLinkFollowed(space: string, key: string): void {
  if (space === at) link = key;
}

/** Where Mail keeps how this space has it arranged. */
export const mailStorage = prefixedStorage(() => at, () => window.localStorage);

function viewNow(): MailView {
  const { selected, messages, nextBefore, listError, search, open, ask, composer } = store.state;
  return {
    selected, messages, nextBefore, listError, open, ask, composer,
    // An answer still on its way is dropped (below): asked for again by whoever searches again.
    search: search.loading ? EMPTY_SEARCH : search,
  };
}

/** The view `prefix`'s space was left at; null for one Mail was not open in yet. */
export function mailViewLeft(prefix: string): MailView | null {
  return left.get(prefix) ?? null;
}

/**
 * Show the view of `prefix`'s space, with `composer` for the mail being written there. Nothing of the
 * one left behind may still be on its way to a write: mail-actions.ts `goToMailSpace` sees to it.
 */
export function showMailSpace(prefix: string, composer: MailComposer | null): void {
  if (prefix === at) return;
  left.set(at, { ...viewNow(), link });
  at = prefix;
  // A mail still being read for the space left behind is not opened in this one.
  store.openSeq += 1;
  clearMailRowNote();
  clearMailPaneNote();
  const { link: followed = '', ...view } = left.get(prefix) ?? {};
  link = followed;
  patch({ ...FRESH, ...view, composer, listLoading: false, olderLoading: false });
  left.delete(prefix);
  for (const fn of listeners) fn();
}
