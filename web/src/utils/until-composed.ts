/**
 * An input method is composing (the pinyin of a word not picked yet): nothing from elsewhere is
 * written into the editor until the word is picked.
 *
 * Why: the browser holds the letters being composed in a text node of its own. Writing the document
 * under them ends the composition for the page and not for the input method: the letters so far stayed
 * in the note as text ("wo m" beside the picked word) and were saved (2026-12-27, with a real pinyin
 * input method: five of six words on a line another writer changed).
 *
 * One person composes in one place at a time, so this asks about the page, not about an editor. What
 * waits here loses nothing: the change is on the server, and the words typed have a copy.
 */

/** After the word is picked the editor still reads it from the page (prosemirror-view: 20 ms, Chrome up to 50). */
const SETTLE_MS = 80;

/** Its editor can close under a word: the page is not told, so it is looked at. */
const LOOK_MS = 500;

/** An Android keyboard holds the last word as composed for as long as it is the last: prosemirror-view ends it after this too. */
const ANDROID_MS = 5_000;

let at: Node | null = null;
let over: Promise<void> | null = null;
let end: () => void = () => {};
let settling: ReturnType<typeof setTimeout> | undefined;
let looking: ReturnType<typeof setInterval> | undefined;

let resting: ReturnType<typeof setTimeout> | undefined;
const typed = (): void => {
  clearTimeout(resting);
  if (/Android/.test(navigator.userAgent)) resting = setTimeout(ended, ANDROID_MS);
};

function begun(where: Node): void {
  clearTimeout(settling); // the next word, before the last one had settled: one wait for both
  at = where;
  over ??= new Promise((r) => { end = r; });
  looking ??= setInterval(() => { if (at && !at.isConnected) ended(); }, LOOK_MS);
  typed();
}

function ended(): void {
  if (!at) return;
  at = null;
  clearInterval(looking);
  looking = undefined;
  clearTimeout(resting);
  settling = setTimeout(() => { over = null; end(); }, SETTLE_MS);
}

/** Called once as this file loads; a test calls it for a page it made itself. */
export function watchComposing(doc: Document): void {
  doc.addEventListener('compositionstart', (e) => begun(e.target as Node), true);
  // Goes on with a word this took for ended.
  doc.addEventListener('compositionupdate', (e) => { if (at) typed(); else begun(e.target as Node); }, true);
  doc.addEventListener('compositionend', ended, true);
  // An end that was never said: a key or an input that is no part of one.
  for (const type of ['keydown', 'input'] as const) {
    doc.addEventListener(type, (e) => { if (at && (e as InputEvent).isComposing === false && (e as KeyboardEvent).keyCode !== 229) ended(); }, true);
  }
}
if (typeof document !== 'undefined') watchComposing(document);

/** Settles once no word is being composed; null when none is, so the usual change goes in without a wait. */
export function untilComposed(): Promise<void> | null {
  if (at && !at.isConnected) ended(); // its editor closed under it
  if (!over) return null;
  // Another word begun meanwhile is waited for too.
  return over.then(() => untilComposed() ?? undefined);
}
