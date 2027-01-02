/**
 * The page's side of a self-move (self-move.ts): what on it a reload would end or lose (`holds`), the
 * reader's places on it (`look`), and whether they stand where they stood (`moved`).
 *
 * What comes back by itself after a load, and is compared: the page, the full screen, which session panels
 * stand and in what order, the view open in each, the row each chat is read at, the card each Threads list
 * is read at and the one card of its Card view, and the row of Home's and the Org list. Each is asked of the
 * code that puts it back (reading-place.ts, thread-row-read.ts, self-move-back.ts), so the row judged is the
 * row restored. What every window shares in storage comes back as this window showed it (window-own.ts).
 * Anything else scrolled (a file, a note, the rail, a settings page) is not known to come back, so it holds.
 */
import { hasActiveModalOverlay } from '@/hooks/useModalOverlay';
import { fullscreenPlace } from '@/hooks/fullscreen-owner';
import { captureRunning } from './dictation-live';
import { isGone } from './found-gone';
import { insideAwayHome } from './home-away';
import { pageHeld } from './page-hold';
import { STAND_IN } from '@/components/org/thread-list-read';
import type { PlacedView, ViewPlace } from '@/components/org/thread-cards-tree-model';
import { keepPlacesNow } from '@/components/org/thread-place-store';
import { partStands, partsRead, rowOffset, rowRead } from '@/components/org/thread-row-read';
import { PLACE_BOTTOM_PX, placeDrift, readPlace, type ReadingPlace } from '@/components/sessions/reading-place';
import { scrollBoxOf } from './scroll-box';
import { ROW_LISTS, emptyComposer, rowBox, rowOff, rowPlace, type RowList, type RowPlace } from './self-move-back';
import { placedByPick } from './strip-edges';
import { hasUnsentWords, isTypingBox, listUnsavedWork } from './unsaved-work';
import { shownViews } from './view-memory';
import { cameAsItWas, leaveWindowOwn } from './window-own';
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
/** A column with a new session nobody wrote a word in: a load leaves it out (draft-column-persist.ts). The chat slot's own is no column. */
const NEW_COLUMN = '.main-page-session-column .draft-session-panel';
/** The one card of a Threads list's Card view. */
const ONE_CARD = '[data-testid="one-card-list"][data-thing]';
/** Boxes inside a message, a card or a field: small, and no place of his. */
const INSIDE = '[data-message-id], li[data-thread-id], textarea, .chat-input-container';

/** This near is the same place: a row laid out anew may round differently. */
export const SAME_PX = 8;

/** A Threads list's place: its view, and the row he reads as the list itself keeps it (null: it stands at its start), with what he saw inside the cards. */
export interface ListPlace { view: string; row: ViewPlace['row'] | null; parts?: ViewPlace['parts']; /** The card shown, in the Card view. */ card?: string }
export interface PageLook {
  path: string;
  full: string | null;
  /** How wide it is, in a window this wide: a column beside its text that did not come back leaves it narrower. */
  fullWidth?: { px: number; window: number };
  /** Each session panel on screen, with the view its header's tools have open. */
  panels: Record<string, string>;
  chats: Record<string, ReadingPlace>;
  lists: Record<string, ListPlace>;
  /** Home's list and the Org list, where they are scrolled: the row read. */
  rows: Partial<Record<RowList, RowPlace>>;
  /** The empty message box the cursor is in. */
  cursor?: string;
}

const onScreen = (el: Element): boolean => el.getClientRects().length > 0 && !insideAwayHome(el);
const all = (root: ParentNode, selector: string): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(onScreen);

const panelsIn = (doc: Document): Map<string, HTMLElement> => new Map(all(doc, PANEL).map((el) => [el.dataset.sessionId!, el]));
const openViews = (panel: HTMLElement): string => all(panel, `${VIEW_TOOLS}[aria-pressed="true"]`).map((el) => el.dataset.headerId).sort().join(' ');
const chatsIn = (doc: Document): Map<string, HTMLElement> => new Map([...panelsIn(doc)].flatMap(([id, panel]) => all(panel, CHAT).map((box, i) => [`${id}#${i}`, box] as const)));
const listsIn = (doc: Document): Map<string, HTMLElement> => new Map(all(doc, LIST).map((el) => [`${el.dataset.threadsNode ?? ''}@${el.closest<HTMLElement>(PANEL)?.dataset.sessionId ?? 'page'}`, el]));
const viewIn = (list: HTMLElement): string => Array.from(list.querySelectorAll(VIEW_KEYS)).map((el) => el.getAttribute('data-testid')).join(' ');
const cardIn = (list: HTMLElement): string | undefined => all(list, ONE_CARD)[0]?.dataset.thing;
/** What its rows are: conversations, or cards (the List's, the Tree's and Time by thread's are read alike). */
const rowsOf = (list: HTMLElement): PlacedView => (list.querySelector('.thread-time-item[data-group]') ? 'time-conversation' : 'list');

/** The sheet that fills the page, as it is laid out (a motion of it says nothing); null: none. */
function widthOfFull(doc: Document): { px: number; window: number } | null {
  const sheet = all(doc, FULL)[0] as HTMLElement | undefined;
  return sheet?.offsetWidth ? { px: sheet.offsetWidth, window: doc.documentElement.clientWidth } : null;
}
/** A chat is judged as it is put back (reading-place.ts): by the line he read, at its height on the screen, in the same box. */
const CHAT_BOX = 'self-move';

export function lookAt(doc: Document = document, path: string = location.pathname): PageLook {
  const look: PageLook = { path, full: all(doc, FULL).length > 0 ? fullscreenPlace() : null, panels: {}, chats: {}, lists: {}, rows: {} };
  const wide = widthOfFull(doc);
  if (wide) look.fullWidth = wide;
  for (const [id, panel] of panelsIn(doc)) look.panels[id] = openViews(panel);
  for (const [key, box] of chatsIn(doc)) { const place = readPlace(box, CHAT_BOX, true); if (place) look.chats[key] = place; }
  for (const [key, list] of listsIn(doc)) {
    const box = scrollBoxOf(list) ?? list;
    const { top, bottom } = box.getBoundingClientRect();
    const row = box.scrollTop > 0.5 ? rowRead(rowsOf(list), list, top, bottom) : null, parts = row ? partsRead(rowsOf(list), list, top, bottom, row) : [];
    const card = cardIn(list);
    look.lists[key] = { view: viewIn(list), row, ...(parts.length ? { parts } : {}), ...(card !== undefined ? { card } : {}) };
  }
  for (const name of ROW_LISTS) { const box = rowBox(name, doc), place = box && onScreen(box) ? rowPlace(name, box) : null; if (place) look.rows[name] = place; }
  const cursor = emptyComposer(doc.activeElement);
  if (cursor !== null) look.cursor = cursor;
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
  const place = { ...was, atBottom: false }, row = placeDrift(box, place, CHAT_BOX);
  if (row === null) return unknown('chat row');
  // A notice that came over the chat meanwhile begins its box lower: the chat in it did not move.
  return Math.abs(placeDrift(box, place) ?? row) <= SAME_PX ? null : shifted(box, row, 'chat row');
}

function listMoved(was: ListPlace, list: HTMLElement): Moved | null {
  // Another window's choice is its own (window-own.ts), so another view here is one this page put there.
  if (viewIn(list) !== was.view) return lost('threads view');
  if (was.card !== undefined && cardIn(list) !== was.card) return (isGone(was.card) ? unknown : lost)('current card');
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

function rowMoved(name: RowList, was: RowPlace, doc: Document): Moved | null {
  const part = `${name} list`, box = rowBox(name, doc);
  if (!box || !onScreen(box)) return lost(part);
  const off = rowOff(name, box, was);
  if (off !== null) return shifted(box, off, part);
  return box.scrollTop <= 1 && box.scrollHeight - box.clientHeight > SAME_PX ? lost(part) : unknown(part);
}

/**
 * What of `was` does not stand on the page now as it stood, named for the log: never what it says. Lost
 * is what he can see: a place put back wrong, a panel or a list that is not there. What is over is not known: a
 * panel whose session the server has no more, a card of the Card view that needs him no more (found-gone.ts), a row
 * that is gone from its list or that the list ends too soon to reach. He may have dealt with it from his phone, hours
 * after the move. What is no place of his (a card's height, a task watched from his phone) is not compared.
 */
export function movedFrom(was: PageLook, doc: Document = document, path: string = location.pathname): Moved | null {
  if (was.path !== path) return lost('page');
  let not: Moved | null = null;
  const found: Array<() => Moved | null> = [];
  // With a session that is gone goes all that stood in its panel: its chat, its list, a full screen of it, the cursor.
  const over = Object.keys(was.panels).filter(isGone), ofGone = (key: string): boolean => over.some((id) => key.includes(id));
  if (over.length > 0) found.push(() => unknown('session panel'));
  if (was.full !== null && !ofGone(was.full) && all(doc, FULL).length === 0) found.push(() => lost('full screen'));
  // Wider is no loss: a question asked from his phone meanwhile brings the column that was not there.
  const wide = was.fullWidth && widthOfFull(doc), by = wide && wide.window === was.fullWidth!.window ? wide.px - was.fullWidth!.px : 0;
  if (Math.abs(by) > SAME_PX) found.push(() => ({ ...(by < 0 ? lost : unknown)('full screen width'), px: by }));
  // Its review column is kept open for cards still to come (useReviewSidebar.ts), and goes when none does.
  const sheet = all(doc, FULL)[0];
  if (wide && sheet?.querySelector('[data-review-sidebar="open"]') && !sheet.querySelector('.thread-review-card')) found.push(() => unknown('review column'));
  const panels = panelsIn(doc), chats = chatsIn(doc), lists = listsIn(doc);
  const stood = Object.keys(was.panels).filter((id) => !over.includes(id)), stand = [...panels.keys()].filter((id) => !over.includes(id));
  if (stood.join(' ') !== stand.join(' ')) found.push(() => lost(stood.every((id) => panels.has(id)) ? 'session panels' : 'session panel'));
  for (const [id, views] of Object.entries(was.panels)) {
    if (over.includes(id)) continue;
    const panel = panels.get(id);
    found.push(() => {
      if (!panel) return lost('session panel');
      const open = openViews(panel).split(' ');
      const shut = views.split(' ').filter((v) => v && !open.includes(v));
      if (!shut.length) return null;
      // A tool the header had no room for, or a view that is no more, has no key to read.
      return shut.some((v) => all(panel, `[data-header-id="${v}"]`).length > 0) ? lost('panel view') : unknown('panel view');
    });
  }
  for (const [key, place] of Object.entries(was.chats)) if (!ofGone(key)) found.push(() => { const box = chats.get(key); return box ? chatMoved(place, box) : lost('chat'); });
  for (const [key, place] of Object.entries(was.lists)) if (!ofGone(key)) found.push(() => { const list = lists.get(key); return list ? listMoved(place, list) : lost('threads list'); });
  for (const [name, place] of Object.entries(was.rows ?? {})) found.push(() => rowMoved(name as RowList, place, doc));
  if (was.cursor !== undefined && !ofGone(was.cursor)) found.push(() => (emptyComposer(doc.activeElement) === was.cursor ? null : lost('cursor')));
  for (const read of found) {
    const one = read();
    if (one?.lost) return one;
    not ??= one;
  }
  return not;
}

/** A box he scrolled whose place a reload would not bring back. Sideways none comes back: a board's lanes, the strip of panels beside the Org page. A strip of tabs or choices is put at its pick again. */
function strayScroll(doc: Document): boolean {
  const comeBack = ROW_LISTS.map((name) => rowBox(name, doc));
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>('body *'))) {
    const sideways = Math.abs(el.scrollLeft) > 1 && !placedByPick(el);
    if ((el.scrollTop <= 1 && !sideways) || !onScreen(el) || el.closest(INSIDE)) continue;
    if (sideways) return true;
    if (el.matches(CHAT) || comeBack.includes(el)) continue;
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

/**
 * What a reload would end or lose. `searches: false` is for the load that fetches a lost file (stale-assets.ts): it
 * waits for all of this but the words of a search, which are typed again sooner than a broken page is borne.
 */
export function losesAt(doc: Document = document, { searches = true }: { searches?: boolean } = {}): string | null {
  // Stricter than the reload the reader asks for: a draft kept in storage comes back after that one,
  // but words on their way are his hand on the page, and it is not taken from under it.
  if (hasUnsentWords(doc, { searches }) || listUnsavedWork(doc, doc.activeElement, 'reload').length > 0) return 'words not sent or not saved';
  if (captureRunning()) return 'voice or a recording';
  if (playing(doc)) return 'something is playing';
  if (pageHeld()) return 'a plugin records or plays';
  if (hasActiveModalOverlay() || all(doc, POPUP).length > 0) return 'a dialog or a menu is open';
  // What was typed, plays or is scrolled inside a frame cannot be asked from here, shown now or kept behind another view.
  if (doc.querySelector('iframe')) return 'a page inside this one';
  // Full screen with no place kept for it (the dock, a workflow card) is not full screen after a reload.
  if (fullscreenPlace() === null && all(doc, FULL).length > 0) return 'a full screen that does not come back';
  if (all(doc, NEW_COLUMN).length > 0) return 'a new session nobody started yet';
  if (strayScroll(doc)) return 'a scrolled place that does not come back';
  return null;
}

/**
 * What keeps the page from moving itself: what it would lose, and the cursor in a box. Back at the window he
 * types on where it stood, and after a load it stands nowhere. The one that comes back is in a session's empty
 * message box (self-move-back.ts): it is left there by every message sent, so it would hold most windows.
 */
export const holdsAt = (doc: Document = document): string | null => losesAt(doc)
  ?? (isTypingBox(doc.activeElement) && !(emptyComposer(doc.activeElement) !== null && onScreen(doc.activeElement!)) ? 'the cursor is in a box' : null);

export const selfMovePage: SelfMovePage<PageLook> & { loses: () => string | null } = { loses: () => losesAt(document, { searches: false }), holds: () => holdsAt(), leave: () => { keepPlacesNow(); return leaveWindowOwn(shownViews()); }, came: cameAsItWas, look: () => lookAt(), moved: (was) => movedFrom(was) };
