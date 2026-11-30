/**
 * What the Mac app shell (desktop/WebContentWatchdog.swift) may ask the page.
 *
 * The shell replaces the page process when it is bloated and the user is idle,
 * or when the server serves a newer bundle. Before it does, it asks whether a
 * reload would throw away typed text, and it wants the SAME answer the page's
 * own stale-asset reload uses (stale-assets.ts) so the two never disagree
 * about what counts as unsaved. The shell falls back to its own DOM scan when
 * this hook is missing (an older bundle), so the hook is an upgrade, not a
 * dependency. The app also hands it the `open-walnut://` links it is asked to
 * open (`openLink`), so a link reaches an open page without a reload.
 *
 * Installed on `window` rather than exported: the shell reaches it through
 * `evaluateJavaScript`, which sees only globals.
 */
import { hasUnsavedWork } from '@/utils/stale-assets';
import { listUnsavedWork, revealUnsavedWork, type UnsavedScope } from '@/utils/unsaved-work';
import { openLink } from '@/utils/open-link';
import { claimAgentRef } from '@/utils/agent-ref-open';

/** One thing a restart would lose in this window, for the restart notice in another one. */
export interface DesktopUnsavedItem {
  what: string;
  where: string;
}

export interface DesktopBridge {
  /** `reload`: the shell reloads this page in place; anything else (or nothing, an older
   *  shell) means the page goes away, a restart or a closing window. */
  hasUnsavedWork(scope?: string): boolean;
  /** The same answer as hasUnsavedWork for the same scope, item by item; null when the check failed. */
  listUnsavedWork(scope?: string): DesktopUnsavedItem[] | null;
  /** Bring the item at `index` of a fresh listUnsavedWork() into view. */
  revealUnsavedWork(index: number): boolean;
  /** An `open-walnut://` link the app was asked to open (desktop/AppLink.swift).
   *  Handled in place, never by a reload: the page may hold unsaved text. */
  openLink(link: string): boolean;
  openAgentRef(link: string): boolean;
  /** A key chord the app's menu took before the page saw it ("Cmd+W", desktop/main.swift):
   *  played to the page as the key press it was. True when something here used it. */
  menuChord(chord: string): boolean;
}

declare global {
  interface Window {
    __walnutDesktop?: DesktopBridge;
  }
}

/** The chord as a key press on what has the focus, which bubbles to every key handler. */
function playChord(target: Window, chord: string): boolean {
  const parts = chord.split('+');
  const key = parts.pop() ?? '';
  if (!/^[A-Z0-9]$/.test(key)) return false;
  const code = /[0-9]/.test(key) ? `Digit${key}` : `Key${key}`;
  const Ctor = (target as Window & { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
  const event = new Ctor('keydown', {
    key: key.toLowerCase(), code, bubbles: true, cancelable: true,
    metaKey: parts.includes('Cmd'), ctrlKey: parts.includes('Ctrl'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'),
  });
  const at: EventTarget = target.document.activeElement ?? target.document.body ?? target;
  at.dispatchEvent(event);
  return event.defaultPrevented;
}

export function installDesktopBridge(target: Window = window): DesktopBridge {
  const scopeOf = (scope?: string): UnsavedScope => (scope === 'reload' ? 'reload' : 'leave');
  const bridge: DesktopBridge = {
    hasUnsavedWork: (scope) => {
      try { return hasUnsavedWork(target.document, scopeOf(scope)); } catch { return true; }
    },
    // The memory notice's reload asks with 'reload', so it never names work a reload keeps
    // (a quick bar message waiting to go out); a restart asks with nothing, as before.
    listUnsavedWork: (scope) => {
      try {
        const doc = target.document;
        return listUnsavedWork(doc, doc.activeElement, scopeOf(scope)).map(({ what, where }) => ({ what, where }));
      } catch { return null; }
    },
    revealUnsavedWork: (index) => {
      try {
        const found = listUnsavedWork(target.document)[Number(index)];
        if (!found) return false;
        revealUnsavedWork(found);
        return true;
      } catch { return false; }
    },
    openLink: (link) => openLink(String(link)),
    openAgentRef: (link) => claimAgentRef(String(link)),
    menuChord: (chord) => playChord(target, String(chord)),
  };
  target.__walnutDesktop = bridge;
  return bridge;
}
