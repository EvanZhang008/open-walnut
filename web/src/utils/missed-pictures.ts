/**
 * A picture that did not load is asked for again when the server says it may load now.
 *
 * A row of a session on another machine keeps the words its writer wrote: no history read waits
 * for a host. The picture is drawn from those words by a request of its own (/api/local-image,
 * on the session's host), which may wait for the host. When the host was away, that request
 * fails and a browser never repeats it: the picture stayed missing until the conversation was
 * opened again. The server says when it is worth asking again (`pictures:may-load`: a picture
 * came, the host is due to be asked once more, the host's link is back), naming the machine the
 * pictures are asked of.
 *
 * Pure DOM, like utils/embedded-image-freshness.ts: the pictures sit in rendered markdown and in
 * React strips alike, in a session's panel, a fork's ancestors, a subagent's view, and none is
 * redrawn for this. A failed <img> of that route is marked wherever it stands. On the event each
 * marked picture of that machine is PROBED with a plain request, a few at a time (a request may
 * wait for a host, and a browser gives one origin few connections): the picture is there, so the
 * <img> is pointed at it under a versioned URL (the same picture, a request the memory cache
 * cannot answer); the server has no such file (404), so the mark comes off for good; the host
 * has not said (503), so the mark stays for a later event. The event names a machine, not a
 * picture, and other sessions of that machine cause it too: one picture is asked for ever less
 * often (the gap doubles up to MISSED_PICTURE_MAX_GAP_MS), never a fixed number of times, so a
 * host that is away for an hour still gets its pictures shown when it is back.
 */
import { wsClient } from '@/api/ws';
import { withImageVersion } from './embedded-image-freshness';

/** Probes on their way at once, on the whole page. */
export const MISSED_PICTURE_PROBES = 2;
/** One picture is not asked for again sooner than this after its last probe; doubled by each probe that brought nothing. */
export const MISSED_PICTURE_GAP_MS = 5_000;
export const MISSED_PICTURE_MAX_GAP_MS = 60_000;
/** The wait after a picture's `tries`th probe brought nothing. */
export const missedPictureGap = (tries: number): number => Math.min(MISSED_PICTURE_MAX_GAP_MS, MISSED_PICTURE_GAP_MS * 2 ** Math.max(0, tries - 1));

/** The machine a picture of /api/local-image is asked of (`''`: this one); null for any other address. */
export function pictureHostOf(src: string): string | null {
  const q = src.indexOf('?');
  if (q < 0 || !src.slice(0, q).endsWith('/api/local-image')) return null;
  const host = new URLSearchParams(src.slice(q + 1)).get('host') ?? '';
  return host === 'local' || host === '__local__' ? '' : host;
}

/** The box a strip hides when its picture fails: the same rule as SessionMessage.tsx hideOnImgError. */
function boxOf(img: HTMLImageElement): HTMLElement | null {
  return (img.closest('.tool-result-image-item') ?? img.parentElement) as HTMLElement | null;
}

/** An <img> failed to load: marked when it is a picture of that route. */
export function noteMissedPicture(img: HTMLImageElement): void {
  if (pictureHostOf(img.getAttribute('src') ?? '') === null) return;
  if (img.dataset.pictureMissed === undefined) img.dataset.pictureMissed = '0';
}

/**
 * The box one picture stands in, which says so when the picture does not load: a picture of
 * rendered text with the path under it (markdown.ts renderImageBlock), or a picture a component
 * draws (`picture-item`: a message's attachments, the chat's pictures). Null for any other <img>:
 * a strip's picture hides its own box.
 */
export const PICTURE_BOX = '.inline-image-block, .picture-item';
function pictureBoxOf(img: HTMLImageElement): HTMLElement | null {
  const box = img.parentElement;
  return box && box.matches(PICTURE_BOX) ? box : null;
}

/**
 * A picture failed to load (its file is gone, or its machine is away): its box says so in one
 * quiet line (globals.css `[data-picture-failed]`), never the browser's broken picture mark with
 * the file name, which reads as a fault of the page. This holds on every surface, a thread card
 * included, and whatever address it has: an upload has no retry, and still must not draw broken.
 */
export function notePictureFailed(img: HTMLImageElement): void {
  const box = pictureBoxOf(img);
  if (!box) return;
  box.dataset.pictureFailed = '';
  // The box hides it, and a lazy image with no box is never requested: one whose address changes
  // later (its host becomes known, a newer version of the file) must still be asked for.
  img.loading = 'eager';
}

/** An <img> loaded: it is no longer missed, and the box hidden for it shows again. */
export function notePictureLoaded(img: HTMLImageElement): void {
  const said = pictureBoxOf(img);
  if (said && said.dataset.pictureFailed !== undefined) delete said.dataset.pictureFailed;
  if (img.dataset.pictureMissed === undefined) return;
  delete img.dataset.pictureMissed;
  const box = boxOf(img);
  if (box && box.style.display === 'none') box.style.display = '';
}

export type PictureProbe = (url: string) => Promise<{ status: number }>;
// (Only the status is wanted: the <img> downloads the picture once it is pointed at it.)
const requestProbe: PictureProbe = (url) => fetch(url, { method: 'HEAD', credentials: 'same-origin' }).then((res) => ({ status: res.status }));

/** Per marked <img>: a probe on its way, and when its last one ended. */
const probed = new WeakMap<HTMLImageElement, { busy: boolean; last: number }>();
const waiting: Array<{ img: HTMLImageElement; probe: PictureProbe }> = [];
let running = 0;

async function askAgain(img: HTMLImageElement, probe: PictureProbe): Promise<void> {
  const src = img.getAttribute('src') ?? '';
  const tries = (Number(img.dataset.pictureMissed) || 0) + 1;
  img.dataset.pictureMissed = String(tries);
  const next = withImageVersion(src, `again${tries}`);
  const status = await probe(next).then((r) => r.status, () => 0);
  probed.set(img, { busy: false, last: Date.now() });
  // Gone, drawn again or loaded meanwhile: nothing to point anywhere.
  if (!img.isConnected || img.getAttribute('src') !== src || img.dataset.pictureMissed === undefined) return;
  if (status === 200) {
    // (A lazy image in a hidden box is never requested.)
    img.loading = 'eager';
    img.src = next;
    if (img.dataset.lightboxSrc) img.dataset.lightboxSrc = next;
  } else if (status >= 400 && status < 500) {
    // No such file (or not a picture this route serves): asking again changes nothing.
    delete img.dataset.pictureMissed;
  }
}

function pump(): void {
  while (running < MISSED_PICTURE_PROBES && waiting.length > 0) {
    const { img, probe } = waiting.shift()!;
    // Left the page while it waited its turn (another conversation was opened): not asked for.
    if (!img.isConnected) { probed.delete(img); continue; }
    running++;
    void askAgain(img, probe).finally(() => { running--; pump(); });
  }
}

/**
 * Ask again for the pictures of `host` (`''`: this machine) that did not load, wherever on the
 * page they stand; returns how many were queued.
 */
export function retryMissedPictures(host: string, doc: Document = document, probe: PictureProbe = requestProbe): number {
  const now = Date.now();
  let queued = 0;
  for (const img of doc.querySelectorAll<HTMLImageElement>('img[data-picture-missed]')) {
    if (pictureHostOf(img.getAttribute('src') ?? '') !== host) continue;
    const state = probed.get(img);
    if (state && (state.busy || now - state.last < missedPictureGap(Number(img.dataset.pictureMissed) || 0))) continue;
    probed.set(img, { busy: true, last: now });
    waiting.push({ img, probe });
    queued++;
  }
  pump();
  return queued;
}

/** Test seam: the probes on their way or waiting. */
export function _missedPictureProbesForTesting(): number {
  return running + waiting.length;
}

let installed = false;
/** Watch every <img> of the page and ask again when the server says so. Once per page (main.tsx). */
export function installMissedPictureWatch(doc: Document = document): void {
  if (installed) return;
  installed = true;
  // (error and load do not bubble: they are caught on their way down.)
  doc.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement) { noteMissedPicture(e.target); notePictureFailed(e.target); } }, true);
  doc.addEventListener('load', (e) => { if (e.target instanceof HTMLImageElement) notePictureLoaded(e.target); }, true);
  wsClient.onEvent('pictures:may-load', (data: unknown) => {
    const host = (data as { host?: unknown } | null)?.host;
    if (typeof host === 'string') retryMissedPictures(host, doc);
  });
}
