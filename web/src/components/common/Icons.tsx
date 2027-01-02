/**
 * Shared SVG icon library. All icons are 14×14, monochrome, use currentColor.
 * Replaces emoji with clean, consistent, platform-independent icons.
 */
import type { ReactNode } from 'react';

// ── Phase icons (task lifecycle) ──
/** hollow circle: To Do */
export const ICON_PHASE_TODO = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="8" cy="8" r="6"/></svg>;
/** Hourglass: Waiting (set aside until something happens, or until its wait_until). */
export const ICON_PHASE_WAITING = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 2h8M4 14h8"/><path d="M5 2c0 3 3 4 3 6s-3 3-3 6M11 2c0 3-3 4-3 6s3 3 3 6"/></svg>;
/** Not started: the open ring drawn dashed, a task nobody has begun (never the wait hourglass). */
export const ICON_NOT_STARTED = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="2.4 2.3"><circle cx="8" cy="8" r="6"/></svg>;
/** half-filled: In Progress */
export const ICON_PHASE_IN_PROGRESS = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 010 12z" fill="currentColor"/></svg>;
/** single check: Need Action */
export const ICON_PHASE_NEED_ACTION = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.5 3.5 6.5-8"/></svg>;
/** double check: Complete */
export const ICON_PHASE_COMPLETE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M1 8l3 3.5L10.5 4"/><path d="M5.5 8l3 3.5L15 4"/></svg>;

/** Exclamation in a circle: Needs you (the task waits on the user). */
export const ICON_ATTENTION = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.7"/><circle cx="8" cy="11" r=".5" fill="currentColor"/></svg>;
/** Eye: Watch (keep this task on top of the task panel, whatever its state). */
export const ICON_EYE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>;
/** Filled eye: Watching (the task is watched). Its shape tells the state in any palette, the
 *  accent colour alone does not (a grey accent, 2026-11-20). */
export const ICON_EYE_FILLED = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" data-eye="filled"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" fill="currentColor" fillOpacity=".28"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/></svg>;
/** Two stacked layers: Background, the task list's group for long-running work. */
export const ICON_BACKGROUND = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2 1.5 5.5 8 9l6.5-3.5L8 2z"/><path d="M1.5 9 8 12.5 14.5 9"/></svg>;
/** Crossed eye: Stop watching. */
export const ICON_EYE_OFF = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 13.5l11-11"/></svg>;

// ── Action / UI icons ──
/** folder outline: FOLDER rows (a project's local sub-folders) */
export const ICON_FOLDER = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 4a1 1 0 011-1h3.6l1.6 1.8h5.8a1 1 0 011 1V12a1 1 0 01-1 1h-11a1 1 0 01-1-1z"/></svg>;
/**
 * folder OUTLINE, folder-ROW flavour: the glyph every folder row draws: the
 * pinned tier's chip, the main list's folder header row, the empty-folder row,
 * and the project "+" menu's "New folder" item. Those four inlined the same
 * `<svg>` (drifting corner geometry was one edit away). Rows draw it at 12px and
 * menu items at 14px, hence the factory plus a 12px constant.
 */
export function folderOutlineIcon(size: number = 12): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-10.5a1 1 0 0 1-1-1z" /></svg>
  );
}
export const ICON_FOLDER_OUTLINE = folderOutlineIcon();
/** folder FILLED: PROJECT labels. Solid vs outline is the at-a-glance
 *  project/folder distinction: project = solid, folder = hollow. */
export const ICON_FOLDER_SOLID = <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 4a1 1 0 011-1h3.6l1.6 1.8h5.8a1 1 0 011 1V12a1 1 0 01-1 1h-11a1 1 0 01-1-1z"/></svg>;
export const ICON_INFO = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 7.5v4"/><circle cx="8" cy="5.2" r=".8" fill="currentColor" stroke="none"/></svg>;
/** Calendar outline: the Start / Due rows in the task kebab menu. */
export const ICON_CALENDAR = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/></svg>;
export const ICON_STAR_EMPTY = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M8 1.5l2 4.1 4.5.6-3.2 3.2.8 4.5L8 11.7l-4.1 2.2.8-4.5L1.5 6.2l4.5-.6z"/></svg>;
export const ICON_STAR_FILLED = <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="0.5" strokeLinejoin="round"><path d="M8 1.5l2 4.1 4.5.6-3.2 3.2.8 4.5L8 11.7l-4.1 2.2.8-4.5L1.5 6.2l4.5-.6z"/></svg>;
export const ICON_BOOKMARK = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true"><path d="M4 2h8v12l-4-3-4 3z"/></svg>;
export const ICON_PIN = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="5.5" r="3.5"/><path d="M8 9v5"/></svg>;
export const ICON_PIN_FILLED = <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="0.5" strokeLinecap="round"><circle cx="8" cy="5.5" r="3.5"/><path d="M8 9v5" stroke="currentColor" strokeWidth="1.5"/></svg>;
export const ICON_CLOSE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><line x1="4" y1="4" x2="12" y2="12"/><line x1="12" y1="4" x2="4" y2="12"/></svg>;
/** The cross of a close or remove key that has no box of the family's: it stands where a typed × stood, so it
 *  takes the key's own text size and colour (0.6em wide, the character's advance; on the baseline its centre is
 *  where the character's ink was) and no host's box changes. A typed cross had three shapes by character and
 *  font (×, ✕, &times;); this is the one. A family key draws ICON_CLOSE. Guard: tests/web/typed-symbol-guard.test.ts. */
export const ICON_CROSS = <svg className="wn-cross" width="0.6em" height="0.6em" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M2.25 2.25l7.5 7.5M9.75 2.25l-7.5 7.5" /></svg>;
/** The send key's arrow, in every input box (styles/input-box.css `wn-input-send`). */
export const ICON_SEND = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>;
/** Add (a task, a lane): the close glyph's stroke, upright. */
export const ICON_PLUS = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg>;
export const ICON_EXPAND = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="10 2 14 2 14 6"/><polyline points="6 14 2 14 2 10"/><line x1="14" y1="2" x2="9" y2="7"/><line x1="2" y1="14" x2="7" y2="9"/></svg>;
// Minimize / "collapse back": two arrows pointing INWARD toward the centre
// (lucide minimize-2). The old version put the brackets at odd offsets and
// rendered as a lightning-zigzag; this is the standard exit-fullscreen glyph.
/** A dash: minimize to the taskbar. Drawn on the box's middle line (y 8), so its ink sits
 *  on the header row's center like its neighbours (2026-11-06: at y 12 it sat low). */
export const ICON_MINIMIZE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><line x1="3.5" y1="8" x2="12.5" y2="8"/></svg>;
export const ICON_COLLAPSE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="13 7 9 7 9 3"/><polyline points="3 9 7 9 7 13"/><line x1="9" y1="7" x2="14" y2="2"/><line x1="2" y1="14" x2="7" y2="9"/></svg>;
export const ICON_REFRESH = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M1.5 8a6.5 6.5 0 0111.3-4.4"/><polyline points="13 1 13 4.5 9.5 4.5"/><path d="M14.5 8a6.5 6.5 0 01-11.3 4.4"/><polyline points="3 15 3 11.5 6.5 11.5"/></svg>;
// Thin chevrons for the pane collapse rails (SVG, not a text glyph: ⟨ read as
// a code angle-bracket and font fallback made it inconsistent).
export const ICON_CHEVRON_LEFT = <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="10 3 5.5 8 10 13"/></svg>;
export const ICON_CHEVRON_RIGHT = <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 3 10.5 8 6 13"/></svg>;
/** Small down chevron (filter chips, menus); same box and stroke as ICON_CHEVRON_RIGHT. */
export const ICON_CHEVRON_DOWN = <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 8 10.5 13 6"/></svg>;
/** A worker leaves its leader's folded tree for a row of its own (WorkerFoldTree.tsx). */
export const ICON_FOLD_TAKE_OUT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M8 12.5V3.5"/><polyline points="4.5 7 8 3.5 11.5 7"/><path d="M3 13.5h10"/></svg>;
/** Its pair: the row goes back into the leader's tree. */
export const ICON_FOLD_PUT_BACK = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3.5v9"/><polyline points="4.5 9 8 12.5 11.5 9"/><path d="M3 2.5h10"/></svg>;
/** Plain tick for a selected value. Deliberately one stroke, no circle: it must never read as ICON_PHASE_COMPLETE. */
export const ICON_CHECK = <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 8.5 6.5 12 13 4.5"/></svg>;
// VS Code-style layout toggles: a window outline whose side compartment is
// FILLED while that panel is visible, hollow when hidden. Instantly readable , 
// the chevron/label rails were not.
export const ICON_PANEL_LEFT = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><line x1="6.2" y1="2.5" x2="6.2" y2="13.5"/></svg>;
export const ICON_PANEL_LEFT_FILLED = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><path d="M1.5 4.3A1.8 1.8 0 013.3 2.5h2.9v11H3.3a1.8 1.8 0 01-1.8-1.8z" fill="currentColor" stroke="none"/></svg>;
export const ICON_PANEL_RIGHT = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><line x1="9.8" y1="2.5" x2="9.8" y2="13.5"/></svg>;
export const ICON_PANEL_RIGHT_FILLED = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><path d="M9.8 2.5h2.9a1.8 1.8 0 011.8 1.8v7.4a1.8 1.8 0 01-1.8 1.8H9.8z" fill="currentColor" stroke="none"/></svg>;
// Terminal layout: split the pane right / down, and the terminal docked under
// the left view (its bottom compartment filled while docked).
export const ICON_SPLIT_RIGHT = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><line x1="8" y1="2.5" x2="8" y2="13.5"/></svg>;
export const ICON_SPLIT_DOWN = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><line x1="1.5" y1="8" x2="14.5" y2="8"/></svg>;
export const ICON_PANEL_BOTTOM = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><line x1="1.5" y1="9.5" x2="14.5" y2="9.5"/></svg>;
export const ICON_PANEL_BOTTOM_FILLED = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><path d="M1.5 9.5h13v2.2a1.8 1.8 0 01-1.8 1.8H3.3a1.8 1.8 0 01-1.8-1.8z" fill="currentColor" stroke="none"/></svg>;
export const ICON_SEARCH = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="7" cy="7" r="5"/><path d="M11 11l3.5 3.5"/></svg>;
export const ICON_LOCATE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="3.5"/><line x1="8" y1="1" x2="8" y2="3.5"/><line x1="8" y1="12.5" x2="8" y2="15"/><line x1="1" y1="8" x2="3.5" y2="8"/><line x1="12.5" y1="8" x2="15" y2="8"/></svg>;
export const ICON_CHAT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M2 2h12v9H5l-3 3V2z"/></svg>;
export const ICON_TERMINAL = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="1" y="2" width="14" height="12" rx="2"/><path d="M4 6l3 2.5L4 11"/><path d="M9 11h3"/></svg>;
/** Nothing here yet: an open tray (EmptyState's default icon). */
export const ICON_EMPTY = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 9.5l2-6.5h9l2 6.5"/><path d="M1.5 9.5v3.5h13V9.5h-4a2.5 2.5 0 01-5 0z"/></svg>;
export const ICON_WARNING = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M8 1L1 14h14z"/><path d="M8 6v4"/><circle cx="8" cy="12" r=".5" fill="currentColor" stroke="none"/></svg>;
export const ICON_LIGHTNING = <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" stroke="none"><path d="M9 1L3 9h4.5L6 15l7-8H8.5z"/></svg>;
export const ICON_CLIPBOARD = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="2" width="10" height="12" rx="1.5"/><path d="M6 2V1h4v1"/><path d="M6 6h4M6 9h4M6 12h2"/></svg>;
/** Two stacked sheets: every "Copy …" menu row (same shape as the message copy button). */
export const ICON_COPY = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 009.5 2H3.5A1.5 1.5 0 002 3.5v6A1.5 1.5 0 003.5 11H5"/></svg>;
/** A page with a folded corner and two lines of text: a note. */
export const ICON_NOTE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M9.5 1.5v3h3"/><path d="M5.5 8.5h5M5.5 11.5h3.5"/></svg>;
/** a file (a page with a folded corner): the @ picker's file rows */
export const ICON_FILE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M9.5 1.5v3h3"/></svg>;
/** a person (head and shoulders): a source's people rows */
export const ICON_PERSON = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 14a5.25 5.25 0 0110.5 0"/></svg>;
/** a letter (an envelope): a source's message rows */
export const ICON_MAIL = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.25"/><path d="M2.25 4l5.75 4.5L13.75 4"/></svg>;
export const ICON_NOTES_EXPAND = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="M6 2v12M2 6h12"/></svg>;
/** ⧉ open in new tab: box with an arrow leaving the top-right corner */
export const ICON_NEW_TAB = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3H3.5A1.5 1.5 0 002 4.5v8A1.5 1.5 0 003.5 14h8a1.5 1.5 0 001.5-1.5V8"/><polyline points="10 2 14 2 14 6"/><line x1="7" y1="9" x2="14" y2="2"/></svg>;
/** Clock with a back arrow: a file's version history. */
export const ICON_HISTORY = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M2 8a6 6 0 1 0 1.8-4.3"/><polyline points="2 2 2 4.5 4.5 4.5"/><path d="M8 5v3.2l2.2 1.4"/></svg>;
/** Three boxes joined as a tree: the org chart (the CEO over the VPs). */
export const ICON_ORG_CHART = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><rect x="5.5" y="1.5" width="5" height="4" rx="1"/><rect x="1.5" y="10.5" width="5" height="4" rx="1"/><rect x="9.5" y="10.5" width="5" height="4" rx="1"/><path d="M8 5.5v2.5M4 10.5V8h8v2.5"/></svg>;
/** Three dots, lying: the key that opens a menu. The one drawing of a key's dots, and they never stand upright,
 *  so every menu key looks the same (guarded by tests/web/kebab-icon-guard.test.ts). `overflow`: an svg clips its box by itself, and a
 *  long list has two of these an item, each one more clip for the browser to lay in place on every frame of a scroll. */
export const ICON_MORE = <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" overflow="visible"><circle cx="3.5" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.5" cy="8" r="1.25"/></svg>;
/** Arrow into a tray: download. */
export const ICON_DOWNLOAD = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2v8.5M4.5 7L8 10.5 11.5 7"/><path d="M2.5 13.5h11"/></svg>;
/** Arrow out of a square: open in another app. */
export const ICON_OPEN_APP = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="2" width="12" height="12" rx="2.5"/><path d="M6 10l4-4M6.5 6H10v3.5"/></svg>;
/** Angle brackets: the source of a file. */
export const ICON_CODE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/></svg>;
/** Arrow up: the parent folder. */
export const ICON_ARROW_UP = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V3.5M4 7.5l4-4 4 4"/></svg>;
export const ICON_VSCODE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2.5v11l-3.2 1.2L5.5 9.8 2.7 12 1 10.7l3-2.7-3-2.7L2.7 4l2.8 2.2 5.3-4.9z"/><path d="M10.8 1.3v13.4M5.5 6.2L8 8l-2.5 1.8"/></svg>;
export const ICON_ROBOT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="10" height="8" rx="2"/><circle cx="6" cy="9" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="9" r="1" fill="currentColor" stroke="none"/><path d="M8 2v3"/><circle cx="8" cy="1.5" r="1"/></svg>;
export const ICON_QUESTION = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="8" cy="8" r="6.5"/><path d="M6 6a2 2 0 013.5 1.5c0 1-1.5 1.5-1.5 2.5"/><circle cx="8" cy="12" r=".5" fill="currentColor" stroke="none"/></svg>;
export const ICON_TRASH = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M2 4h12"/><path d="M5 4V2.5a.5.5 0 01.5-.5h5a.5.5 0 01.5.5V4"/><path d="M3.5 4l.7 9.5a1 1 0 001 .5h5.6a1 1 0 001-.5L12.5 4"/></svg>;
export const ICON_STOP = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/></svg>;
export const ICON_LOCK = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 016 0v2"/></svg>;
export const ICON_UNLOCK = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 015.5-1.2"/></svg>;
// Gear (settings) icon: a toothed ring around a hole.
export const ICON_GEAR = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v1.8M8 12.7v1.8M14.5 8h-1.8M3.3 8H1.5M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3M12.6 12.6l-1.3-1.3M4.7 4.7L3.4 3.4"/><circle cx="8" cy="8" r="4.6"/></svg>;
// Sliders / filter-options icon: three horizontal tracks each with a knob.
export const ICON_SLIDERS = <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><line x1="2" y1="4" x2="14" y2="4"/><line x1="2" y1="8" x2="14" y2="8"/><line x1="2" y1="12" x2="14" y2="12"/><circle cx="11" cy="4" r="1.7" fill="var(--bg-elevated,#1c1e24)"/><circle cx="5" cy="8" r="1.7" fill="var(--bg-elevated,#1c1e24)"/><circle cx="10" cy="12" r="1.7" fill="var(--bg-elevated,#1c1e24)"/></svg>;

/**
 * Binary task-state icon, the glyph the interactive task toggle uses: hollow
 * circle = open, single check = done, and an hourglass for an open task that is
 * Waiting (pass `phase`). The rest of the lifecycle still exists in the data model
 * (and keeps its per-phase COLOR via .task-phase-*), but the shape stays simple so
 * a task row reads like a plain todo item.
 */
/** A snoozed row's mark: it sleeps until its date (the row's ▶︎ pill says when). */
export const ICON_SNOOZE = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M13.5 9.6A5.75 5.75 0 1 1 6.4 2.5a4.6 4.6 0 0 0 7.1 7.1z"/></svg>;
/** A To read row's mark: there is a result or an answer to read, nothing asked. */
export const ICON_TO_READ = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3.25" y="1.75" width="9.5" height="12.5" rx="1.5"/><path d="M5.75 5.25h4.5M5.75 8h4.5M5.75 10.75h2.5"/></svg>;

/**
 * The mark a status section's row wears: its section's, never its phase's. Until 2026-11-02 the rows
 * under Waiting / snoozed wore the needs ring, so they read as rows that need the user's reply.
 * Waiting: the snooze mark when snoozed, else the hourglass; To read: the page; elsewhere the phase's.
 */
export function sectionRowIcon(section: string, isDone: boolean, phase: string | undefined, snoozed: boolean, state: string | undefined): ReactNode {
  if (isDone) return binaryPhaseIcon(true, phase, state);
  if (section === 'waiting') return snoozed ? ICON_SNOOZE : ICON_PHASE_WAITING;
  if (section === 'notstarted') return ICON_NOT_STARTED;
  // Under Needs you a row with only something to read wears the page; an ask, the open ring.
  if (section === 'needs' && state === 'read') return ICON_TO_READ;
  // Working (its own build may run while it is parked) and Needs you wear the open ring.
  if (section === 'working' || section === 'needs') return ICON_PHASE_TODO;
  return binaryPhaseIcon(false, phase, state);
}

/**
 * A task's toggle icon. The one open phase with its own shape: a Waiting row says it is set
 * aside, and the toggle still completes it. `state` is the task's one user status
 * (taskUserState): a parked task whose own work runs (a build, a test run of its change) reads
 * Working, and one with only a result to read reads To read, so neither wears the hourglass
 * (until 2026-11-02 a task parked on its own running build wore it). Required, so a new caller
 * cannot draw a wait from the phase alone.
 */
export function binaryPhaseIcon(isDone: boolean, phase: string | undefined, state: string | undefined): ReactNode {
  if (isDone) return ICON_PHASE_NEED_ACTION;
  return phase === 'WAITING' && state !== 'working' && state !== 'read' ? ICON_PHASE_WAITING : ICON_PHASE_TODO;
}

// ── Phase icon map (for TodoPanel, StatusBadge, ChatMessage) ──
export function phaseIcon(phase: string): ReactNode {
  switch (phase) {
    case 'TODO': return ICON_PHASE_TODO;
    case 'WAITING': return ICON_PHASE_WAITING;
    case 'IN_PROGRESS': return ICON_PHASE_IN_PROGRESS;
    case 'NEED_ACTION': return ICON_PHASE_NEED_ACTION;
    case 'COMPLETE': return ICON_PHASE_COMPLETE;
    default: return ICON_PHASE_TODO;
  }
}

// ── Focus-tier icons (crosshair / planet+satellite / inbox tray / parking sign / bookmark) ──
// Stroke-style on purpose: task PHASE icons are filled-circle shapes, so the
// tier marks must read as a different visual family (no plain dots).

export const ICON_TIER_FOCUS = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="12" r="6.5"/><line x1="12" y1="1.5" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22.5"/><line x1="1.5" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22.5" y2="12"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/></svg>;

export const ICON_TIER_SATELLITE = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="12" r="5"/><path d="M3.3 16.8 A 10.5 10.5 0 0 1 12 1.8" opacity="0.55"/><circle cx="20" cy="17.5" r="2.8" fill="currentColor" stroke="none"/></svg>;

// Custom (user-defined) tiers: a tagged bookmark: reads as "a shelf you made".
export const ICON_TIER_CUSTOM = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3.5 h12 v17 l-6 -4.5 -6 4.5 z"/></svg>;

/** Tier icon lookup: used by tier section headers, Recent pinned badges, and the kebab menu.
 *  Custom tier ids (ct_*) get the bookmark. Callers pass the tier a task is drawn in (tierOf,
 *  shownTier), never a retired one such as Parked's `wait`. */
export function tierIcon(tier: string): ReactNode {
  switch (tier) {
    case 'focus': return ICON_TIER_FOCUS;
    case 'satellite': return ICON_TIER_SATELLITE;
    default: return ICON_TIER_CUSTOM;
  }
}

// ── Todo panel section-tab icons ──
// Same stroke family as the tier icons above (the tab strip mixes both), sized
// to 13px so every tab glyph shares one optical weight.

/** ALL: the stacked/combined view (every section at once). */
export const ICON_SECTION_ALL = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3.5" width="18" height="5" rx="1.6"/><rect x="3" y="11" width="18" height="4" rx="1.4" opacity="0.7"/><rect x="3" y="17.5" width="18" height="3.5" rx="1.2" opacity="0.45"/></svg>;

/** RECENT: clock (recently touched tasks). */
export const ICON_SECTION_RECENT = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5.4l3.6 2.4"/></svg>;

/** TASKS: checklist (the full filterable task list). */
export const ICON_SECTION_TASKS = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 6.5l2.2 2.2L10 4.4"/><path d="M3.5 16.5l2.2 2.2L10 14.4"/><path d="M13 7h7.5M13 17h7.5"/></svg>;

/** NOTES: scratchpad page with a folded corner. */
export const ICON_SECTION_NOTES = <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M8.5 13h7M8.5 17h4.5"/></svg>;

/** Side panel: shows / hides the home task panel (the rail toggle draws the same shape). */
export const ICON_SIDE_PANEL = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>;

/** Media skip: an arrow turning back (rewind a few seconds). */
export const ICON_SKIP_BACK = <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8a5 5 0 1 0 1.5-3.6"/><polyline points="2.5 2 2.5 5 5.5 5"/></svg>;
/** Media skip: an arrow turning forward. */
export const ICON_SKIP_FORWARD = <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><polyline points="13.5 2 13.5 5 10.5 5"/></svg>;

/** The chat's reading split: two panes, one above the other. */
export const ICON_READ_SPLIT = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="11" rx="1.6" />
    <path d="M2.5 8h11" />
  </svg>
);

/** Two panes side by side (the pane's switch to the other way). */
export const ICON_READ_SIDE = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="11" rx="1.6" />
    <path d="M8 2.5v11" />
  </svg>
);

// ── Menu row icons ─────────────────────────────────────────────────────────
// Every menu row is one drawn icon and one line of words, and no row has a box around it
// (on 2026-11-23 some rows of the composer + menu had one): never a typed character
// (@, /, arrows, quote marks, #, a pencil glyph) in the icon slot.
// tests/web/menu-row-icons.test.ts guards it.
const rowIcon = (children: ReactNode) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
/** Mention (the composer's @). */
export const ICON_AT = rowIcon(<><circle cx="8" cy="8" r="2.6" /><path d="M10.6 5.6v3.1a1.9 1.9 0 0 0 3.8 0V8a6.4 6.4 0 1 0-2.5 5.1" /></>);
/** Run a skill (the composer's /): a wand with a spark. */
export const ICON_SKILL = rowIcon(<><path d="M2.5 13.5l7.5-7.5" /><path d="M9 5l2 2" /><path d="M12.5 1.8v2.4M11.3 3h2.4M13.8 6.8v1.6M13 7.6h1.6M6.2 1.8v1.6M5.4 2.6H7" /></>);
/** Quote a task into a session. */
export const ICON_QUOTE = rowIcon(<><path d="M3 11.5c1.6-.5 2.5-1.6 2.5-3.5V5H2.5v3h3" /><path d="M9.5 11.5c1.6-.5 2.5-1.6 2.5-3.5V5H9v3h3" /></>);
/** A topic (a group chat). */
export const ICON_HASH = rowIcon(<><path d="M6 2.5L4.8 13.5M11.2 2.5L10 13.5M2.8 6h11M2.2 10h11" /></>);
export const ICON_ARROW_LEFT = rowIcon(<path d="M13 8H3.5M7.5 4l-4 4 4 4" />);
export const ICON_ARROW_RIGHT = rowIcon(<path d="M3 8h9.5M8.5 4l4 4-4 4" />);
export const ICON_ARROW_DOWN = rowIcon(<path d="M8 3v9.5M4 8.5l4 4 4-4" />);
/** Both ways at once (show every hidden line). */
export const ICON_ARROW_UP_DOWN = rowIcon(<path d="M8 2.5v11M5 5.5l3-3 3 3M5 10.5l3 3 3-3" />);
/** A link that leaves the app. A stylesheet draws the same path: globals.css --wn-draw-out. */
export const ICON_ARROW_OUT = rowIcon(<path d="M4 12L12 4M5 4h7v7" />);
/** Leave (back up to where it came from). */
export const ICON_LEAVE = rowIcon(<><path d="M6 4.5L2.5 8 6 11.5" /><path d="M2.5 8h7a4 4 0 0 1 4 4v1" /></>);
export const ICON_MINUS = rowIcon(<path d="M3 8h10" strokeWidth="1.8" />);
export const ICON_PENCIL = rowIcon(<><path d="M10.5 2.5l3 3-8 8h-3v-3l8-8z" /><path d="M9 4l3 3" /></>);
/** Walnut's own pick: a spark. */
export const ICON_SPARKLE = rowIcon(<path d="M8 2l1.4 3.9L13.5 7.3 9.4 8.7 8 12.8 6.6 8.7 2.5 7.3l4.1-1.4L8 2z" />);
/** A filled dot (marked unread). */
export const ICON_DOT = rowIcon(<circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />);

// ── Icons that took the place of a typed colour emoji (tests/web/no-emoji-glyphs.test.ts) ──
/** The Inbox: a tray. */
export const ICON_INBOX = rowIcon(<><path d="M2 9.5l2-6h8l2 6v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /><path d="M2 9.5h3.5a2.5 2.5 0 0 0 5 0H14" /></>);
/** A link. The notes toolbar draws the same three (link, table, image) at its own size. */
export const DRAW_LINK = <><path d="M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-1 1" /><path d="M9.5 6.5a2.5 2.5 0 0 0-3.5 0l-2 2a2.5 2.5 0 0 0 3.5 3.5l1-1" /></>;
export const ICON_LINK = rowIcon(DRAW_LINK);
/** An attached file: a paperclip. */
export const ICON_PAPERCLIP = rowIcon(<path d="M13 7.2l-5.3 5.3a3.2 3.2 0 0 1-4.5-4.5l5.6-5.6a2.1 2.1 0 0 1 3 3L6.3 10.9a1.1 1.1 0 0 1-1.5-1.5l4.9-4.9" />);
/** A heartbeat: a heart. */
export const ICON_HEART = rowIcon(<path d="M8 13.5S2 10 2 5.9A3.1 3.1 0 0 1 8 4.8a3.1 3.1 0 0 1 6 1.1C14 10 8 13.5 8 13.5z" />);
/** A paragraph of plain text. */
export const ICON_TEXT = rowIcon(<path d="M2.5 4h11M2.5 8h11M2.5 12h7" />);
/** A callout: a light bulb. */
export const ICON_BULB = rowIcon(<><path d="M5.8 10.5a4 4 0 1 1 4.4 0v1.5H5.8z" /><path d="M6.3 14h3.4" /></>);
/** A table. */
export const DRAW_TABLE = <><rect x="2" y="3" width="12" height="10" rx="1" /><path d="M2 7h12M2 10.5h12M7 3v10" /></>;
export const ICON_TABLE = rowIcon(DRAW_TABLE);
/** An image. */
export const DRAW_IMAGE = <><rect x="2" y="3" width="12" height="10" rx="1.5" /><circle cx="6" cy="6.5" r="1.2" /><path d="m2.5 12 3.5-3.5 2.5 2.5 2-2 3 3" /></>;
export const ICON_IMAGE = rowIcon(DRAW_IMAGE);
/** A checklist item: a ticked box. */
export const ICON_CHECKBOX = rowIcon(<><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="M5.2 8.2l2 2 3.6-4" /></>);

// ── Icons that took the place of a typed symbol (tests/web/typed-symbol-guard.test.ts) ──
// A symbol typed as an element's only words (a star, a tick, an arrow, three dots) is drawn by whatever
// font holds it on that machine, so it changed size and height from one machine to the next. Its host
// takes `wn-text-icon` (globals.css): the icon is as tall as the host's words, so the host keeps the box
// the character gave it. A family icon key (`btn btn-icon`) sizes its own icon.
/** A branch off a line: tasks grouped from one, a workspace on its own branch. */
export const ICON_FORK = rowIcon(<><circle cx="4.5" cy="3.6" r="1.6" /><circle cx="4.5" cy="12.4" r="1.6" /><circle cx="11.5" cy="5.6" r="1.6" /><path d="M4.5 5.2v5.6M11.5 7.2c0 2.6-7 1.4-7 3.6" /></>);
/** Paused: two bars. */
export const ICON_PAUSE = rowIcon(<path d="M5.5 3.5v9M10.5 3.5v9" strokeWidth="2.2" />);
/** A drag handle: six dots. */
export const ICON_GRIP = rowIcon(<g fill="currentColor" stroke="none"><circle cx="5.5" cy="3.5" r="1.2" /><circle cx="10.5" cy="3.5" r="1.2" /><circle cx="5.5" cy="8" r="1.2" /><circle cx="10.5" cy="8" r="1.2" /><circle cx="5.5" cy="12.5" r="1.2" /><circle cx="10.5" cy="12.5" r="1.2" /></g>);
/** A plain list: every row. */
export const ICON_LIST = rowIcon(<path d="M2.5 4h11M2.5 8h11M2.5 12h11" />);
/** Filter: lines that get shorter. */
export const ICON_FILTER = rowIcon(<path d="M2.5 4h11M4.5 8h7M6.5 12h3" />);
/** Bring back: an arrow turning back on itself. */
export const ICON_UNDO = rowIcon(<><path d="M2 8a6 6 0 1 0 1.8-4.3" /><polyline points="2 2 2 4.5 4.5 4.5" /></>);
/** A state that is on (running, live, unsaved): a full dot, the size the typed one had (0.79em). */
export const ICON_STATE_DOT = rowIcon(<circle cx="8" cy="8" r="6.3" fill="currentColor" stroke="none" />);
/** The Return key's arrow: this is what Enter does. */
export const ICON_RETURN = rowIcon(<path d="M12.5 3.5v4.5a2 2 0 0 1-2 2H3.5M6.5 7l-3 3 3 3" />);
/** Stopped, as a mark in a line of words: the square at the size the typed one had (0.75em). A key draws ICON_STOP. */
export const ICON_STOP_FULL = rowIcon(<rect x="2" y="2" width="12" height="12" rx="2" fill="currentColor" stroke="none" />);
/** A gear for a host under 12 px (a badge, a tool's mark): a thick ring and eight teeth, which still read at 9 px. */
export const ICON_GEAR_BOLD = rowIcon(<><circle cx="8" cy="8" r="3.9" strokeWidth="2.4" /><path d="M13 8h2.2M.8 8H3M8 .8V3M8 13v2.2M11.54 11.54l1.55 1.55M4.46 4.46L2.91 2.91M11.54 4.46l1.55-1.55M4.46 11.54l-1.55 1.55" strokeWidth="2.6" strokeLinecap="butt" /></>);
/** Refused: a circle with a bar across it. */
export const ICON_DENIED = rowIcon(<><circle cx="8" cy="8" r="5.5" /><path d="M4.1 11.9l7.8-7.8" /></>);
