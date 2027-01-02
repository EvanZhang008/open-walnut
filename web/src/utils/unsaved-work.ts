/**
 * What a reload or an app restart would throw away, and where it is.
 *
 * Every caller asks the same question (the update notice's Restart and Reload,
 * the silent stale-build reload, the Mac app shell's page recycle and window
 * close), so the rule lives here once:
 *
 *  - A composer draft that is already in storage is NOT lost: ChatInput (or any
 *    box on useDraft, hooks/useDraft.ts) restores it on the next mount. Before looking, every composer is asked to save its
 *    text now (DRAFT_FLUSH_EVENT), and only one that confirms the save is let
 *    through. 2026-10-24: the old rule counted every non-empty `<textarea>`, so
 *    one persisted draft in any mounted composer blocked the restart, and the
 *    user only got "Could not restart" with an OK button.
 *  - Text in any other box, an image attached to a message that is not sent, a
 *    file with unsaved edits, a note still saving or failing to save, and the
 *    text of the field being edited right now ARE lost, and each one is reported
 *    with the place it sits in, so the notice can take the user there.
 *  - A box that saves itself and shows exactly what it saved says so with
 *    `data-walnut-saved` (SAVED_BOX), and its words are not counted: they are
 *    where they belong. 2026-12-19: the phone task detail's title box holds the
 *    task's title from the moment it opens, so every restart with a task open on
 *    a phone listed "Unsent text" nobody typed (installed-app-update.spec.ts).
 *  - A voice take still recording or still being heard is lost too: its audio is
 *    only in this page (dictation-live.ts).
 *  - Work only a module's memory holds, which no element marks (a quick bar message
 *    waiting to go out: quickbar/useQuickReceipts.ts), is reported by its holder
 *    through holdUnsavedWork, for the scopes that lose it.
 */
import { log } from '@/utils/log';
import { liveTakeCount } from '@/utils/dictation-live';
import { insideAwayHome } from './home-away';
import { MODEL_MARKUP_HOSTS } from './model-names';

export const DRAFT_FLUSH_EVENT = 'walnut:flush-drafts';

/**
 * `reload`: this page loads again in place, so every draft key it reads comes back.
 * `leave`: the page goes away (an app restart, a popout window closing). A popout
 * is not reopened, so its own drafts (`…:popout` keys) are not read again.
 */
export type UnsavedScope = 'reload' | 'leave';

/** Each composer that saved its text claims it here: which box, under which key, what text. */
export interface DraftFlushDetail {
  scope: UnsavedScope;
  claims: Array<{ element: Element; key: string; text: string }>;
}

let lastWriteAt = 0;

/** A composer wrote a draft to storage (the browser commits it to disk a moment later). */
export function noteDraftWrite(): void {
  lastWriteAt = Date.now();
}

/**
 * Wait until a draft written by the last check has had time to reach disk. The
 * Mac app's restart ends the page process soon after; WebKit commits storage
 * writes on a short timer, so a restart right after a write could lose it.
 */
export function draftsSettled(ms = 1_500, always = false): Promise<void> {
  const left = always ? ms : lastWriteAt + ms - Date.now();
  return left > 0 ? new Promise((resolve) => { window.setTimeout(resolve, left); }) : Promise.resolve();
}

export type UnsavedKind = 'message' | 'attachment' | 'file' | 'note' | 'field' | 'recording';

export interface UnsavedItem {
  kind: UnsavedKind;
  /** What would be lost, in a few words ("Unsent text"). */
  what: string;
  /** Where it is ("session “Fix the login”", "Scratchpad"); '' when nothing names it. */
  where: string;
  /** The session whose panel holds it, so a hidden column can be opened. */
  sessionId?: string;
  element: Element | null;
}

/** What a holder of unsaved work in memory reports, and which scope loses it (`leave`: kept over a reload). */
export interface HeldWork { what: string; where: string; lostOn: UnsavedScope | 'both' }

const heldWork = new Map<symbol, () => HeldWork | null>();

/** Report work this page holds only in memory; `read` answers what it is now (null: nothing). Returns the release. */
export function holdUnsavedWork(read: () => HeldWork | null): () => void {
  const id = Symbol('held');
  heldWork.set(id, read);
  return () => { heldWork.delete(id); };
}

/** Text-bearing input types only: a checked checkbox is not unsaved typing. */
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number', '']);
/**
 * Single-line boxes whose words are a search: quick to type again. The load that fetches a lost file does not wait
 * for them (hasUnsentWords `searches`), or a query left in a box would keep a broken page broken. Not a picker's:
 * some hold a name or an address he typed (MemberPicker.tsx).
 */
const QUERY_BOX = '[type="search"], [data-no-draft="search"]';
/**
 * Editors whose contenteditable holds a DOCUMENT, not unsaved typing: the
 * CodeMirror source editor and the TipTap surfaces. Scanning them for text
 * reports "unsaved" for as long as any file is open; their real dirty state is
 * `.fv-dirty-dot` and the notes save status.
 */
const DOCUMENT_EDITOR_SELECTOR = '.cm-editor, .ProseMirror, .tiptap';
const EDITABLE_ATTR_VALUES = new Set(['', 'true', 'plaintext-only']);
/**
 * A box that saves its own words (data-no-draft="autosave") marks itself while what it shows is
 * what it saved; a box with words not saved yet drops the mark and counts as any other.
 */
export const SAVED_BOX = '[data-walnut-saved]';
/** A message composer's root (ChatInput.tsx). */
const COMPOSER = '.chat-input-container';

/** Ask every mounted composer to write its draft now; returns the ones that did. */
function flushDrafts(doc: Document, scope: UnsavedScope): Set<Element> {
  const detail: DraftFlushDetail = { scope, claims: [] };
  const saved = new Set<Element>();
  try {
    const view = doc.defaultView;
    if (view && typeof view.CustomEvent === 'function') {
      view.dispatchEvent(new view.CustomEvent<DraftFlushDetail>(DRAFT_FLUSH_EVENT, { detail }));
    }
    // Checked after every composer wrote: two boxes on one key (a dock and a column on the
    // same session) leave only the last text in storage, and only that box is saved.
    for (const claim of detail.claims) {
      if (view?.localStorage.getItem(claim.key) === claim.text) saved.add(claim.element);
    }
  } catch { /* nothing confirmed: every draft counts */ }
  return saved;
}

function quoted(text: string | null | undefined, max = 60): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return `“${t.length > max ? `${t.slice(0, max - 1)}…` : t}”`;
}

/** The place an element sits in, named the way the user sees it. */
function placeOf(el: Element): { where: string; sessionId?: string } {
  const panel = el.closest('.session-panel[data-session-id]');
  if (panel) {
    const sessionId = panel.getAttribute('data-session-id') ?? undefined;
    const title = quoted(panel.querySelector('.session-panel-title')?.textContent);
    return { where: title ? `session ${title}` : 'a session', sessionId };
  }
  if (el.closest('.draft-session-panel')) return { where: 'the new session draft' };
  if (el.closest('.global-notes-section')) return { where: 'Scratchpad' };
  const label = quoted(el.getAttribute('aria-label') ?? el.getAttribute('placeholder'), 40);
  return { where: label ? `the ${label} box` : '' };
}

function item(kind: UnsavedKind, what: string, element: Element, where?: string): UnsavedItem {
  const place = placeOf(element);
  return { kind, what, element, where: where ?? place.where, ...(place.sessionId ? { sessionId: place.sessionId } : {}) };
}

/**
 * Everything in this document a reload would lose. `active` is a parameter (not
 * read straight off the document) so the rule can be tested against a headless
 * DOM that has no focus model.
 */
export function listUnsavedWork(doc: Document = document, active: Element | null = doc.activeElement, scope: UnsavedScope = 'leave'): UnsavedItem[] {
  const saved = flushDrafts(doc, scope);
  const items: UnsavedItem[] = [];
  const takes = liveTakeCount();
  if (takes > 0) items.push({ kind: 'recording', what: takes === 1 ? 'A voice recording in progress' : `${takes} voice recordings in progress`, where: '', element: null });
  for (const read of heldWork.values()) {
    let held: HeldWork | null;
    // A holder that cannot say counts as holding something: a wrong yes costs a minute, a wrong no the work.
    try { held = read(); } catch { held = { what: 'Unsaved work', where: '', lostOn: 'both' }; }
    if (held && (held.lostOn === 'both' || held.lostOn === scope)) items.push({ kind: 'message', what: held.what, where: held.where, element: null });
  }
  for (const el of Array.from(doc.querySelectorAll('textarea'))) {
    // A text box in a rendered reply holds the model's words, not the user's draft.
    if (el.closest(MODEL_MARKUP_HOSTS) || el.matches(SAVED_BOX)) continue;
    const value = (el as HTMLTextAreaElement).value ?? '';
    if (value.trim() && !saved.has(el)) items.push(item('message', 'Unsent text', el));
  }
  // An image pasted into a composer lives only in React state: one entry per composer.
  // Only a composer's own previews count. The conversation draws an image it already
  // sent with the same classes (SessionChatHistory's OptimisticImagePreviews), and
  // counting those held a reload over images marked "Delivered" (2026-10-25).
  for (const group of Array.from(doc.querySelectorAll(`${COMPOSER} .chat-image-previews`))) {
    // A box that keeps its uploaded attachments with the draft loses only an unfinished one.
    const kept = group.getAttribute('data-kept') === 'true';
    if (kept ? group.querySelector('.chat-image-preview.is-uploading, .chat-image-preview.is-failed') : group.querySelector('.chat-image-preview')) {
      items.push(item('attachment', 'An attached image that is not sent', group));
    }
    // An uploaded file stays with the draft over a reload; one still uploading or failed does not.
    else if (group.querySelector('.file-card .file-card-progress, .file-card.is-failed')) items.push(item('attachment', 'An attached file that has not finished uploading', group));
  }
  for (const el of Array.from(doc.querySelectorAll(`${COMPOSER} .chat-image-preview`))) {
    if (!el.closest('.chat-image-previews')) items.push(item('attachment', 'An attached image that is not sent', el));
  }
  for (const el of Array.from(doc.querySelectorAll('.fv-dirty-dot'))) items.push(item('file', 'Unsaved file changes', el));
  // A plugin's own editor says so itself: an element marked `data-walnut-unsaved` (its value
  // names what) holds work a reload would lose, such as a buffer whose save is in flight, failed
  // or in conflict. The document editors above are skipped by design, so without the mark a
  // plugin's dirty buffer read as nothing to lose (2026-11-08, the memory swap's review).
  for (const el of Array.from(doc.querySelectorAll('[data-walnut-unsaved]'))) {
    items.push(item('file', el.getAttribute('data-walnut-unsaved')?.trim() || 'Unsaved changes', el));
  }
  for (const el of Array.from(doc.querySelectorAll('.notes-save-status.saving, .global-notes-saving'))) {
    items.push(item('note', 'A note that is still saving', el, el.matches('.global-notes-saving') ? 'Scratchpad' : undefined));
  }
  for (const el of Array.from(doc.querySelectorAll('.notes-save-status.error, .global-notes-error'))) {
    items.push(item('note', 'A note that could not be saved', el, el.matches('.global-notes-error') ? 'Scratchpad' : undefined));
  }
  const tag = active?.tagName?.toUpperCase();
  // A box kept in the draft store (useDraft) comes back with its words; a field marked as showing
  // what it saved (SAVED_BOX) holds nothing to lose.
  if (active && (saved.has(active) || active.matches?.(SAVED_BOX))) return items;
  if (tag === 'INPUT') {
    const type = (active!.getAttribute('type') ?? '').toLowerCase();
    // Focus-gated on purpose: most single-line inputs are search and filter boxes.
    if (TEXT_INPUT_TYPES.has(type) && ((active as HTMLInputElement).value ?? '').trim()) items.push(item('field', 'Text being edited', active!));
  } else if (active && EDITABLE_ATTR_VALUES.has((active.getAttribute('contenteditable') ?? 'off').toLowerCase())) {
    // An inline title being edited counts; a document editor's body does not.
    if (!active.closest?.(DOCUMENT_EDITOR_SELECTOR) && (active.textContent ?? '').trim()) items.push(item('field', 'Text being edited', active));
  }
  return items;
}

/** A box he types in, whether it has words or not: for the page that would move itself (self-move-page.ts). */
export const isTypingBox = (el: Element | null): boolean => !!el && (el.matches('textarea')
  || (el.matches('input') && TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase()))
  || EDITABLE_ATTR_VALUES.has((el.getAttribute('contenteditable') ?? 'off').toLowerCase()));

/**
 * Words, pictures or files in a box that were not sent, a draft kept in storage included.
 * listUnsavedWork leaves such a draft out, since it comes back after the reload the reader asks for; a
 * page that would move itself does not touch it at all (self-move-page.ts). So it is stricter too where
 * that one asks only the field he is in: a login half filled in holds its words in the fields he left
 * (ItemEditor.tsx keeps no draft of them by design), a picture pasted into any reply box is in the page's
 * memory alone, and so are the words of most searches and of a block edited in place, with the cursor in
 * them or not. A document editor says itself what is not saved (listUnsavedWork). A wrong yes costs a wait, a wrong no his work.
 * `searches: false` leaves the words of a search out (QUERY_BOX).
 */
export function hasUnsentWords(doc: Document = document, { searches = true }: { searches?: boolean } = {}): boolean {
  const typed = (el: HTMLInputElement | HTMLTextAreaElement) => !!(el.value ?? '').trim() && !el.closest(MODEL_MARKUP_HOSTS) && !el.matches(SAVED_BOX);
  return Array.from(doc.querySelectorAll('textarea')).some(typed)
    || Array.from(doc.querySelectorAll('input')).some((el) => TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase())
      && !el.hasAttribute('readonly') && !el.hasAttribute('disabled') && (searches || !el.matches(QUERY_BOX)) && typed(el))
    || Array.from(doc.querySelectorAll('[contenteditable]')).some((el) => isTypingBox(el) && !!(el.textContent ?? '').trim()
      && !el.closest(DOCUMENT_EDITOR_SELECTOR) && !el.closest(MODEL_MARKUP_HOSTS) && !el.matches(SAVED_BOX))
    // Only a picture not sent yet has the key that takes it out; the conversation's own have none.
    || !!doc.querySelector(`${COMPOSER} .chat-image-preview, ${COMPOSER} .file-card, .chat-image-remove`);
}

/** One line for the server log, so a blocked restart says what blocked it. */
export function describeUnsavedWork(items: UnsavedItem[]): Array<{ kind: UnsavedKind; where: string; sessionId?: string }> {
  return items.map(({ kind, where, sessionId }) => ({ kind, where, ...(sessionId ? { sessionId } : {}) }));
}


/**
 * On screen for the user. Laid out is not enough: Home behind an app page keeps
 * its boxes (drawn at no size, utils/home-away.ts), so a composer there has client rects
 * and "Go there" used to scroll it inside the hidden page and stay put (2026-10-25).
 */
function visible(el: Element | null): el is HTMLElement {
  if (!el || !el.isConnected || typeof (el as HTMLElement).focus !== 'function') return false;
  if (el.getClientRects().length === 0 || insideAwayHome(el)) return false;
  const view = el.ownerDocument?.defaultView;
  return !view?.getComputedStyle || view.getComputedStyle(el).visibility !== 'hidden';
}

function show(el: HTMLElement): void {
  el.scrollIntoView?.({ block: 'center' });
  // An attachment is not a field: put the cursor in the composer it belongs to.
  const field = el.matches('textarea, input, [contenteditable]') ? el : el.closest(COMPOSER)?.querySelector<HTMLElement>('textarea') ?? el;
  field.focus?.({ preventScroll: true });
}

/** Opens Home, on a session's column when given one. Every window registers its router's. */
export type HomeOpener = (sessionId?: string) => void;
let homeOpener: HomeOpener | undefined;
export function setUnsavedWorkHomeOpener(open: HomeOpener | undefined): void { homeOpener = open; }

/** Opens the window's one Scratchpad where the user is: Home's column, or the page's side bar (ScratchpadHost). */
let scratchpadOpener: (() => void) | undefined;
export function setUnsavedWorkScratchpadOpener(open: (() => void) | undefined): void { scratchpadOpener = open; }

/** The same item after its column re-rendered: the box of that kind in that session. */
function relocate(target: UnsavedItem): Element | null {
  if (visible(target.element) || !target.sessionId) return target.element;
  const panels = Array.from((target.element?.ownerDocument ?? document).querySelectorAll('.session-panel[data-session-id]'))
    .filter((p) => p.getAttribute('data-session-id') === target.sessionId);
  const selector = target.kind === 'attachment' ? `${COMPOSER} .chat-image-previews` : target.kind === 'message' ? `${COMPOSER} textarea` : '';
  for (const panel of panels) {
    const found = selector ? panel.querySelector(selector) : null;
    if (visible(found)) return found;
  }
  return target.element;
}

/**
 * Take the user to an item, from any page. One on Home (a session column, the
 * Scratchpad) while another page shows is reached by opening Home first, on its
 * session's column when it has one, then revealed once it has rendered.
 */
export function revealUnsavedWork(target: UnsavedItem, openHome: HomeOpener | undefined = homeOpener): void {
  log.info('update', 'revealing unsaved work', describeUnsavedWork([target])[0]);
  if (visible(target.element)) { show(target.element); return; }
  // The Scratchpad is one editor that shows on Home or beside any page: open it where the user is.
  const scratchpad = !target.sessionId && !!target.element?.closest('.scratchpad-host');
  const onHome = !!target.element?.closest('.main-page-wrapper');
  if (scratchpad && scratchpadOpener) scratchpadOpener();
  else if (!openHome || (!target.sessionId && !onHome)) return;
  else openHome(target.sessionId);
  let tries = 0;
  const retry = () => {
    const el = relocate(target);
    if (visible(el)) { show(el); return; }
    if (++tries < 30) window.setTimeout(retry, 100);
  };
  window.setTimeout(retry, 50);
}
