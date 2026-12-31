/**
 * Cloud REPLICA: the pictures of a phone send.
 *
 * A picture reaches the CLI as a file on the SESSION'S HOST, saved through the
 * narrow bridge-allowlisted `image.save` daemon command (mediaType allowlist +
 * size cap + a fixed daemon-owned dir, deliberately NOT fs.write), and the
 * message text names the files, exactly like the primary-box path does.
 *
 * A send whose host cannot take the pictures right now is held like any other
 * (send-queue.ts): its pictures wait here, one base64 file each (no JSON
 * around 14 MB of text: a held row's list is read on every send), and are
 * saved on the host when the row drains. Before, an image send could not be
 * held at all: it failed after the save's 30 s timeout, or waited out the 45 s
 * relay, while every text send around it was held within seconds.
 *
 * Files: cache/send-queue/images/<opId>-<n>.b64 (NON-git).
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { SEND_QUEUE_DIR } from '../../constants.js';
import { log } from '../../logging/index.js';
import { hostDisplayName } from '../hosts/host-display-name.js';
import { IMAGES_ATTACHED_LINE, attachmentHeaderBlock, splitAttachmentHeaders } from '../../lib/attachment-headers.js';
import { isHistoryUserTurn } from '../../lib/history-turn-window.js';
import { hintBlocksIn } from '../hints/hint-format.js';
import { pictureQuestion } from '../answer-pictures.js';

export interface SessionImage { data: string; mediaType: string }

/** The pictures could not be saved for a reason a retry will not fix. */
export class CloudImageError extends Error {
  constructor(public code: 'images_need_daemon_upgrade' | 'image_upload_failed', message: string) { super(message); }
}

/** Per picture: up to ~14 MB of base64 over the bridge WS. */
const IMAGE_SAVE_TIMEOUT_MS = 30_000;

/** A command to a host's daemon over its bridge (bridge-registry.ts bridgeRequest's shape). */
export type HostBridgeRequest = (host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>;

/**
 * Save each picture on the host. Throws CloudImageError with a precise code
 * (never silently drops one); a transport failure (no bridge, a timeout, the
 * bridge going away) propagates as it is, and is the kind a held send waits out.
 * Every companion path that hands a session pictures saves them here: a phone
 * send (cloud-session-send.ts, the held-send sweep), a prompt's answer while the
 * companion leads the host (leader/host-session-control.ts), and both for a
 * session its host judges (session-channel/companion-host-ops.ts).
 */
export async function saveImagesViaBridge(
  host: string, sessionId: string, images: SessionImage[], label?: unknown, request?: HostBridgeRequest,
): Promise<string[]> {
  const send = request ?? (await import('../../web/ws/bridge-registry.js')).bridgeRequest;
  const savedPaths: string[] = [];
  for (const img of images) {
    const saved = await send(host, 'image.save', { data: img.data, mediaType: img.mediaType }, IMAGE_SAVE_TIMEOUT_MS);
    if (saved.ok === true && typeof saved.path === 'string') {
      savedPaths.push(saved.path);
      continue;
    }
    const reason = String(saved.error ?? 'unknown');
    if (reason.startsWith('unknown command')) {
      throw new CloudImageError('images_need_daemon_upgrade',
        "This host's Walnut server predates image support. It updates on its own the next time your Mac connects to it.");
    }
    throw new CloudImageError('image_upload_failed', `${hostDisplayName(host, label)} couldn't save the picture (${reason}).`);
  }
  log.web.info('mobile session images saved via bridge', { sessionId, host, count: savedPaths.length });
  return savedPaths;
}

/**
 * The first line of a message with pictures: byte for byte the primary box's
 * own format (the CLI is told to read the files). Defined with its parser in
 * lib/attachment-headers.ts.
 */
export { IMAGES_ATTACHED_LINE };

/**
 * The message text naming the saved files (the primary box's own format). Words an envelope frames keep
 * the files inside it: a line in front of an envelope reads as typed, the whole message then as the user's.
 */
export function withImagePaths(text: string, savedPaths: string[]): string {
  const files = attachmentHeaderBlock('images', savedPaths);
  const words = hintBlocksIn(text).reduce((rest, b) => rest.replace(b, ''), text);
  const opening = isHistoryUserTurn({ role: 'user', text: words }) ? null : /<walnut-message\b[^>]*>\n?/.exec(text);
  if (!opening) return `${files}${text}`;
  const at = opening.index + opening[0].length;
  return `${text.slice(0, at)}${files}${text.slice(at)}`;
}

/**
 * withImagePaths' inverse, as a Follow up's judgment reads a send that reached the leader as text (the
 * companion's relay frame, its bank row, its journal: org/follow-up-answer.ts): the words he typed, and
 * whether a header in front named files. Any header the attachment parser reads counts (this one, an
 * older companion's wording, a file or a pasted text), so a send from an older companion that only
 * spliced the paths into its text is still seen to carry them. Pure.
 */
export function sentWords(text: string): { words: string; attached: boolean } {
  const split = splitAttachmentHeaders(text);
  return { words: split.text, attached: split.text !== text };
}

/**
 * An answer set with the saved pictures named in front of the answer the Mac would put them on
 * (answer-pictures.ts pictureQuestion: the last asked question with an answer, by `toolInput`).
 */
export function withAnswerImagePaths(answers: Record<string, string>, savedPaths: string[], toolInput?: Record<string, unknown>): Record<string, string> {
  const last = pictureQuestion(answers, toolInput);
  if (last === undefined || savedPaths.length === 0) return answers;
  return { ...answers, [last]: withImagePaths(answers[last]!, savedPaths) };
}

/**
 * How a picture that could not be saved reads to the phone, the same on every companion path (a
 * send, a prompt's answer, through the host or while the companion leads it): a CloudImageError is
 * a 400 with its code (a retry will not fix it), its sentence in the host's own name; anything else
 * is the host's bridge not answering, a 503 `bridge_offline` the phone retries with the same id.
 */
export function imageSaveRefusal(err: unknown, host: string, label?: unknown): { status: number; code: string; message: string } {
  if (err instanceof CloudImageError) return { status: 400, code: err.code, message: err.message };
  return { status: 503, code: 'bridge_offline', message: `${hostDisplayName(host, label)} could not take the pictures right now; retrying automatically` };
}

/**
 * Sends held while the route's own save of their pictures is still out (a slow
 * link): the drain leaves them be, so the pictures are not sent twice; the
 * save's end hands the row its files (send-queue.ts adoptSavedImages).
 */
const savesInFlight = new Set<string>();

export function noteImageSaveInFlight(messageId: string): () => void {
  savesInFlight.add(messageId);
  return () => { savesInFlight.delete(messageId); };
}

export function imageSaveInFlight(messageId: string): boolean {
  return savesInFlight.has(messageId);
}

const IMAGES_DIR = (): string => path.join(SEND_QUEUE_DIR, 'images');
const imageFile = (opId: string, n: number): string => path.join(IMAGES_DIR(), `${opId}-${n}.b64`);

/**
 * All held pictures together stay under this (a companion is a small box; a
 * send is up to 5 pictures of ~14 MB of base64). Past it a picture send is not
 * held: the phone gets the honest 503 and retries on its own ladder.
 */
const MAX_HELD_IMAGE_BYTES = 256 * 1024 * 1024;

async function heldImageBytes(): Promise<number> {
  let total = 0;
  for (const name of await fsp.readdir(IMAGES_DIR()).catch(() => [] as string[])) {
    total += (await fsp.stat(path.join(IMAGES_DIR(), name)).catch(() => null))?.size ?? 0;
  }
  return total;
}

/** Keep a held send's pictures. Returns false when they could not all be written (nothing is kept then). */
export async function storeHeldImages(opId: string, images: SessionImage[]): Promise<boolean> {
  try {
    const adding = images.reduce((sum, img) => sum + img.data.length, 0);
    if (await heldImageBytes() + adding > MAX_HELD_IMAGE_BYTES) {
      log.session.warn('cloud-images: not holding a picture send, the held pictures are at their cap', { opId, adding });
      return false;
    }
    await fsp.mkdir(IMAGES_DIR(), { recursive: true });
    for (const [n, img] of images.entries()) await fsp.writeFile(imageFile(opId, n), img.data, 'utf8');
    return true;
  } catch (err) {
    log.session.error('cloud-images: could not keep a held send\'s pictures', { opId, err: String(err) });
    await removeHeldImages(opId, images.length);
    return false;
  }
}

/** A held send's pictures, or null when any is gone (the send cannot go as it was sent). */
export async function readHeldImages(opId: string, mediaTypes: string[]): Promise<SessionImage[] | null> {
  try {
    const out: SessionImage[] = [];
    for (const [n, mediaType] of mediaTypes.entries()) out.push({ data: await fsp.readFile(imageFile(opId, n), 'utf8'), mediaType });
    return out;
  } catch {
    return null;
  }
}

export async function removeHeldImages(opId: string, count: number): Promise<void> {
  for (let n = 0; n < count; n++) await fsp.rm(imageFile(opId, n), { force: true }).catch(() => {});
}
