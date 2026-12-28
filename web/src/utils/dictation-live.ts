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

/**
 * The dictations whose microphone is open on this page, or opening since the press on their key:
 * every mic key and the quick bar shown in the page (useSpeechToText.ts says so, from the press until
 * its stream is closed), and a camera recording with sound,
 * whose words go in the message the same way (useClipRecorder.ts). The page has one microphone: a
 * voice conversation open on it hears the same sound, so it stands aside while one of these runs
 * (useVoiceConversation.ts). 2026-12-28: a sentence dictated into the box with voice mode on went
 * to the session as a message of its own, a pause after it was said. Whatever else opens the
 * microphone for words holds this too (tests/web/voice/dictation-mic-guard.test.ts), and so does a
 * dictation elsewhere on this machine while a conversation is open (voice/machine-dictation.ts).
 */
const mics = new Set<symbol>();

/** A dictation's microphone opens; call the returned function once it is closed (or the press was taken back). */
export function holdDictationMic(): () => void {
  const id = Symbol('dictation mic');
  mics.add(id);
  tell();
  return () => { if (mics.delete(id)) tell(); };
}

/** A dictation has the microphone now, somewhere on this page. */
export const dictationMicOpen = (): boolean => mics.size > 0;

/**
 * What runs on this page and ends with it, with nothing of it to be lost: voice mode open (nobody
 * speaking, or Walnut reading), a camera recording with no sound. A reload the reader asks for goes
 * on; a page that would move itself waits (self-move-page.ts).
 */
const captures = new Set<symbol>();
export function holdCapture(): () => void {
  const id = Symbol('capture');
  captures.add(id);
  return () => { captures.delete(id); };
}
/** Voice mode, a dictation, a take still being heard or a recording: something of these runs on this page. */
export const captureRunning = (): boolean => captures.size > 0 || mics.size > 0 || live.size > 0;

/** Told when a dictation starts or ends anywhere on the page, and when one opens or closes its microphone. */
export function onDictationChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
