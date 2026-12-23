/**
 * Voice takes this page holds in memory: recording, or recorded and still being
 * heard. Nothing else has their audio until the whole clip reaches the server,
 * so a reload or a page recycle in between throws the take away.
 *
 * 2026-11-20, the user's 11-minute mock interview: a deploy made the tab's bundle
 * stale and the Mac app recycled the page process (`stale_bundle`) while he was
 * still talking. The take was never transcribed and no recording was saved. Every
 * reload and recycle asks unsaved-work.ts first, which counts these takes.
 */

const live = new Set<symbol>();

/** A take began; call the returned function once it is delivered, failed or dropped. */
export function holdLiveTake(): () => void {
  const id = Symbol('take');
  live.add(id);
  return () => { live.delete(id); };
}

/** How many takes this page holds that no server has yet. */
export function liveTakeCount(): number {
  return live.size;
}

/**
 * Where a dictation is running now: recording, or its words still arriving. Each mic key says so
 * while it is busy (MicButton.tsx), by its own place on the page, so a list can tell that he is
 * writing into one of its fields with his voice (components/org/shows-new-at-top.ts: dictating
 * counts as typing). Never read from the focus: it can leave the field while he speaks.
 */
const places = new Set<() => Element | null>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };

/** A dictation runs at the mic key `at` gives; call the returned function once it ended. */
export function holdDictationAt(at: () => Element | null): () => void {
  places.add(at);
  tell();
  return () => { if (places.delete(at)) tell(); };
}

/** The mic keys inside `root` a dictation is running at now. */
export function dictationPlacesIn(root: Pick<Element, 'contains'>): Element[] {
  const out: Element[] = [];
  for (const at of places) { const el = at(); if (el && root.contains(el)) out.push(el); }
  return out;
}

/** A dictation is running whose mic key is inside `root` (a list: the field it writes into is one of its fields). */
export const dictatingIn = (root: Pick<Element, 'contains'>): boolean => dictationPlacesIn(root).length > 0;

/** Told when a dictation starts or ends anywhere on the page. */
export function onDictationChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
