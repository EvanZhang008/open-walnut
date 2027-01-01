/**
 * The page's side of a self-move (self-move.ts): what on it a reload would end or lose (`holds`), the
 * reader's places on it (`look`), and whether they stand where they stood (`moved`).
 *
 * What comes back by itself after a reload, and is compared: the page, the full screen, the view open in
 * each session panel, the row each chat is read at and the card each Threads list is read at, both asked
 * of the code that puts them back (reading-place.ts, thread-row-read.ts), so the row judged is the row
 * restored. The Home list and the Org list come back by their own kept scroll. Anything else scrolled (a
 * file, a note, a settings page) is not known to come back, so it holds the page.
 */
import { hasActiveModalOverlay } from '@/hooks/useModalOverlay';
import { fullscreenPlace } from '@/hooks/fullscreen-owner';
import { captureRunning } from './dictation-live';
import { insideAwayHome } from './home-away';
import { pageHeld } from './page-hold';
import { STAND_IN } from '@/components/org/thread-list-read';
import type { PlacedView, ViewPlace } from '@/components/org/thread-cards-tree-model';
import { partStands, partsRead, rowOffset, rowRead } from '@/components/org/thread-row-read';
import { PLACE_BOTTOM_PX, placeDrift, readPlace, type ReadingPlace } from '@/components/sessions/reading-place';
import { scrollBoxOf } from './scroll-box';
import { hasUnsentWords, isTypingBox, listUnsavedWork } from './unsaved-work';
import type { Moved, SelfMovePage } from './self-move';

const PANEL = '.session-panel[data-session-id]';
const CHAT = '.session-history';
const LIST = '[data-testid="org-threads"]';
const FULL = '.open-walnut-fullscreen';
/** The header's tools that open a view in the panel. Not Watch or the lock: those are the task's, or no view. */
const VIEW_TOOLS = ':is([data-header-id="files"], [data-header-id="changed"], [data-header-id="terminal"], [data-header-id="board"], [data-header-id="threads"], [data-header-id="app"])';
/** The keys that say which view a Threads list shows, and which way of the Time view. */
const VIEW_KEYS = ':is([data-testid^="org-threads-view-"], [data-testid^="org-threads-time-"]):is([aria-checked="true"], [aria-pressed="true"], [aria-selected="true"])';
/** A box of what is open for a moment: a dialog, a menu. Not one drawn away from the screen (`aria-modal="false"`: the phone's closed drawer). */
const POPUP = ':is([role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"], dialog[open]):not([aria-modal="false"])';
/** Scrolled boxes whose place comes back by itself: Home's list (MainPage keepTodoScroll), the Org list (org-place.ts), the rail. */
const COMES_BACK = '#home-task-navigation .home-navigation-scroll, .org-list-scroll, .sidebar';
/** Boxes inside a message, a card or a field: small, and no place of his. */
const INSIDE = '[data-message-id], li[data-thread-id], textarea, .chat-input-container';

/** This near is the same place: a row laid out anew may round differently. */
export const SAME_PX = 8;

/** A Threads list's place: its view, and the row he reads as the list itself keeps it (null: it stands at its start), with what he saw inside the cards. */
export interface ListPlace { view: string; row: ViewPlace['row'] | null; parts?: ViewPlace['parts'] }
export interface PageLook {
  path: string;
  full: string | null;
  /** Each session panel on screen, with the view its header's tools have open. */
  panels: Record<string, string>;
  chats: Record<string, ReadingPlace>;
  lists: Record<string, ListPlace>;
}

const onScreen = (el: Element): boolean => el.getClientRects().length > 0 && !insideAwayHome(el);
const all = (root: ParentNode, selector: string): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(onScreen);

const panelsIn = (doc: Document): Map<string, HTMLElement> => new Map(all(doc, PANEL).map((el) => [el.dataset.sessionId!, el]));
const openViews = (panel: HTMLElement): string => all(panel, `${VIEW_TOOLS}[aria-pressed="true"]`).map((el) => el.dataset.headerId).sort().join(' ');
const chatsIn = (doc: Document): Map<string, HTMLElement> => new Map([...panelsIn(doc)].flatMap(([id, panel]) => all(panel, CHAT).map((box, i) => [`${id}#${i}`, box] as const)));
const listsIn = (doc: Document): Map<string, HTMLElement> => new Map(all(doc, LIST).map((el) => [`${el.dataset.threadsNode ?? ''}@${el.closest<HTMLElement>(PANEL)?.dataset.sessionId ?? 'page'}`, el]));
const viewIn = (list: HTMLElement): string => Array.from(list.querySelectorAll(VIEW_KEYS)).map((el) => el.getAttribute('data-testid')).join(' ');
/** What its rows are: conversations, or cards (the List's, the Tree's and Time by thread's are read alike). */
const rowsOf = (list: HTMLElement): PlacedView => (list.querySelector('.thread-time-item[data-group]') ? 'time-conversation' : 'list');

export function lookAt(doc: Document = document, path: string = location.pathname): PageLook {
  const look: PageLook = { path, full: all(doc, FULL).length > 0 ? fullscreenPlace() : null, panels: {}, chats: {}, lists: {} };
  for (const [id, panel] of panelsIn(doc)) look.panels[id] = openViews(panel);
  for (const [key, box] of chatsIn(doc)) { const place = readPlace(box); if (place) look.chats[key] = place; }
  for (const [key, list] of listsIn(doc)) {
    const box = scrollBoxOf(list) ?? list;
    const { top, bottom } = box.getBoundingClientRect();
    const row = box.scrollTop > 0.5 ? rowRead(rowsOf(list), list, top, bottom) : null, parts = row ? partsRead(rowsOf(list), list, top, bottom, row) : [];
    look.lists[key] = { view: viewIn(list), row, ...(parts.length ? { parts } : {}) };
  }
  return look;
}

const lost = (part: string): Moved => ({ part, lost: true });
const unknown = (part: string): Moved => ({ part, lost: false });

/**
 * A row `by` px lower than it stood (negative: higher). It is only not known when the box has no way left
 * to scroll it back: the card he read got a reply and is the list's first now, or what was under it
 * folded and the list ends too soon. Thrown to the start with his row far below (2026-12-24), the box had
 * all the way left.
 */
function shifted(box: HTMLElement, by: number, part: string): Moved | null {
  if (Math.abs(by) <= SAME_PX) return null;
  const left = by > 0 ? box.scrollHeight - box.clientHeight - box.scrollTop : box.scrollTop;
  return { ...(left <= 1 ? unknown(part) : lost(part)), px: Math.round(by) };
}

function chatMoved(was: ReadingPlace, box: HTMLElement): Moved | null {
  // At its end before and now, whatever came meanwhile.
  if (was.atBottom && placeDrift(box, was)! <= PLACE_BOTTOM_PX) return null;
  const row = placeDrift(box, { ...was, atBottom: false });
  return row === null ? unknown('chat row') : shifted(box, row, 'chat row');
}

function listMoved(was: ListPlace, list: HTMLElement): Moved | null {
  // Another device or window can choose the view too.
  if (viewIn(list) !== was.view) return unknown('threads view');
  if (!was.row) return null;
  const box = scrollBoxOf(list) ?? list;
  // Titles that wait for their cards: every row under them still moves.
  if (all(list, STAND_IN).length > 0) return unknown('thread card');
  // As the list itself comes back: at what he read inside a card, whose own top moves as what is over it folds.
  const part = was.parts && partStands(rowsOf(list), list, box.getBoundingClientRect().top, box.clientHeight, was.parts);
  if (part) return shifted(box, part.top - part.offset, 'thread card');
  const at = rowOffset(rowsOf(list), list, box.getBoundingClientRect().top, was.row);
  if (at !== null) return shifted(box, at - was.row.offset, 'thread card');
  // The card is gone, and he is not where he was in the list either: thrown to its start (2026-12-24).
  return box.scrollTop <= 1 && box.scrollHeight - box.clientHeight > SAME_PX ? lost('thread card') : unknown('thread card');
}

/**
 * What of `was` does not stand on the page now as it stood, named for the log: never what it says. Lost
 * is only what he can see and the move did: a place put back wrong. What is gone or changed meanwhile
 * (a session closed, the full screen another window left) is said as not known, and what is no place of
 * his (a card's height, a task watched from his phone) is not compared.
 */
export function movedFrom(was: PageLook, doc: Document = document, path: string = location.pathname): Moved | null {
  if (was.path !== path) return lost('page');
  let not: Moved | null = null;
  const found: Array<() => Moved | null> = [];
  if (was.full !== null && all(doc, FULL).length === 0) found.push(() => (fullscreenPlace() === was.full ? lost('full screen') : unknown('full screen')));
  const panels = panelsIn(doc), chats = chatsIn(doc), lists = listsIn(doc);
  for (const [id, views] of Object.entries(was.panels)) {
    const panel = panels.get(id);
    found.push(() => {
      if (!panel) return unknown('session panel');
      const open = openViews(panel).split(' ');
      const shut = views.split(' ').filter((v) => v && !open.includes(v));
      if (!shut.length) return null;
      // A tool the header had no room for, or a view that is no more, has no key to read.
      return shut.some((v) => all(panel, `[data-header-id="${v}"]`).length > 0) ? lost('panel view') : unknown('panel view');
    });
  }
  for (const [key, place] of Object.entries(was.chats)) found.push(() => { const box = chats.get(key); return box ? chatMoved(place, box) : unknown('chat'); });
  for (const [key, place] of Object.entries(was.lists)) found.push(() => { const list = lists.get(key); return list ? listMoved(place, list) : unknown('threads list'); });
  for (const read of found) {
    const one = read();
    if (one?.lost) return one;
    not ??= one;
  }
  return not;
}

/** A box he scrolled whose place a reload would not bring back. */
function strayScroll(doc: Document): boolean {
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>('body *'))) {
    if (el.scrollTop <= 1 || !onScreen(el)) continue;
    if (el.matches(CHAT) || el.closest(COMES_BACK) || el.closest(INSIDE)) continue;
    if (all(el, LIST).some((list) => scrollBoxOf(list) === el)) continue;
    return true;
  }
  return false;
}

/** Its video stands in a window of its own, over whatever he does now: the browser's small one, or WebKit's. */
const inItsOwnWindow = (doc: Document): boolean => !!doc.pictureInPictureElement
  || !!(doc.defaultView as unknown as { documentPictureInPicture?: { window?: unknown } } | null)?.documentPictureInPicture?.window
  || Array.from(doc.querySelectorAll<HTMLVideoElement & { webkitPresentationMode?: string }>('video')).some((v) => v.webkitPresentationMode === 'picture-in-picture');
/**
 * What he hears or watches: sound that plays anywhere, and on screen whatever he started, muted or
 * stopped half way too, since a load puts it back to its first picture. One nobody started is no one's.
 */
const playing = (doc: Document): boolean => inItsOwnWindow(doc)
  || Array.from(doc.querySelectorAll<HTMLMediaElement>('audio, video')).some((m) => (!m.paused && !m.ended && !m.muted) || ((!m.paused || m.currentTime > 0) && onScreen(m)));

/** What a reload would end or lose, the one that fetches a lost file as the page starts included (stale-assets.ts). */
export function losesAt(doc: Document = document): string | null {
  // Stricter than the reload the reader asks for: a draft kept in storage comes back after that one,
  // but words on their way are his hand on the page, and it is not taken from under it.
  if (hasUnsentWords(doc) || listUnsavedWork(doc, doc.activeElement, 'reload').length > 0) return 'words not sent or not saved';
  if (captureRunning()) return 'voice or a recording';
  if (playing(doc)) return 'something is playing';
  if (pageHeld()) return 'a plugin records or plays';
  if (hasActiveModalOverlay() || all(doc, POPUP).length > 0) return 'a dialog or a menu is open';
  // What was typed, plays or is scrolled inside a frame cannot be asked from here, shown now or kept behind another view.
  if (doc.querySelector('iframe')) return 'a page inside this one';
  // Full screen with no place kept for it (the dock, a workflow card) is not full screen after a reload.
  if (fullscreenPlace() === null && all(doc, FULL).length > 0) return 'a full screen that does not come back';
  if (strayScroll(doc)) return 'a scrolled place that does not come back';
  return null;
}

/**
 * What keeps the page from moving itself: what it would lose, and the cursor in a box, empty or not. Back at
 * the window he types on where it stood, and after a load it stands nowhere.
 */
export const holdsAt = (doc: Document = document): string | null => losesAt(doc) ?? (isTypingBox(doc.activeElement) ? 'the cursor is in a box' : null);

export const selfMovePage: SelfMovePage<PageLook> & { loses: () => string | null } = { loses: () => losesAt(), holds: () => holdsAt(), look: () => lookAt(), moved: (was) => movedFrom(was) };
