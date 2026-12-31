/**
 * The files (a recording and its stills, a PDF, a long paste) that a message names on the host its task leaves.
 * A phone or the web uploads them to the session's own host and the message names the path there
 * (session-uploads.ts); a move then puts that message on a session of another host, where the path is nothing.
 *
 * So as a move puts its messages on the new session, each such file is brought to this machine's uploads, from
 * where every message's files go to the session's host (providers/outbound-attachments.ts). One that cannot be
 * brought keeps its path with where it is and why: the agent reads it, and the file's card in the chat shows it.
 * Pictures have their own store and way (unread-lines.ts).
 */
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from '../../logging/index.js';
import { everyAttachmentBlock } from '../../lib/attachment-headers.js';
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js';
import { removeTree } from '../../utils/remove-tree.js';
import { noteDiskWrite } from '../observability/disk-writes.js';
import { CARRIED_UPLOAD_PREFIX, localShipRoots, rewriteShipped, walnutFile } from '../../providers/outbound-uploads.js';
import { isUploadName, UPLOAD_ID_RE } from './session-uploads.js';
import type { QueuedMessage } from '../session-queue-store.js';

/** Walnut's own limits, so a move's messages do not wait for a film: raise them here. A larger file stays, and is named. */
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const BRING_MS = 90_000;
const PART_BYTES = 1024 * 1024;

/** The files `text` lists, wherever their block stands: never the pictures, never a recording's words. */
const filesIn = (text: string): string[] => [...new Set(everyAttachmentBlock(text.split('\n'))
  .filter((b) => b.kind !== 'images' && b.kind !== 'narration').flatMap((b) => b.paths).filter((p) => path.isAbsolute(p)))];

/** The file's name when `p` has the form of a file Walnut put on a host (`.../uploads/up-<id>/<name>`), else null. */
function uploadedName(p: string): string | null {
  const [dir, id, name] = p.split('/').slice(-3);
  return dir === 'uploads' && UPLOAD_ID_RE.test(id ?? '') && isUploadName(name) && !p.split('/').includes('..') ? name : null;
}

/**
 * `rows` of switch `switchId`, about to go on session `to`, naming files where that session's messages can take them
 * from. Unchanged when the task stays on its host. Never throws: a message goes whatever becomes of its files.
 */
export async function withCarriedFiles<T extends QueuedMessage>(rows: T[], switchId: string, to: string): Promise<T[]> {
  try {
    const { getStore } = await import('../session-queue-store.js');
    const transit = (await getStore()).transit?.[switchId];
    // Their own words, as the transit holds them: the first of `rows` may carry the conversation in front, whose older
    // messages name files too, and those came along with the task's directory.
    const own = new Map((transit?.rows ?? []).map((r) => [r.id, r.message] as const));
    const paths = [...new Set([...own.values()].flatMap(filesIn))];
    if (!transit || !paths.length) return rows;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const { readHostOf } = await import('./session-row-owner.js');
    const [old, next] = await Promise.all([getSessionByClaudeId(transit.from), getSessionByClaudeId(to)]);
    const host = readHostOf(old) ?? '__local__';
    if (!old || host === (readHostOf(next) ?? '__local__')) return rows;
    const { here, stayed } = await bring(paths, host, old.claudeSessionId);
    if (!here.size && !stayed.size) return rows;
    const given = new Set(rows.map((r) => r.id));
    return [...rows, ...(transit.rows as T[]).filter((r) => !given.has(r.id))].map((r) => {
      const words = own.get(r.id);
      return words !== undefined && r.message.endsWith(words)
        ? { ...r, message: r.message.slice(0, r.message.length - words.length) + rewriteShipped(words, here, stayed, { anywhere: true }),
          // What a Stop hands back names the same files; one that stayed keeps its path, with no note in his box.
          ...(r.asSent !== undefined ? { asSent: rewriteShipped(r.asSent, here) } : {}) } : r;
    });
  } catch (err) {
    log.session.warn('engine switch: the files of the messages it carries could not be looked at', { switchId, to, error: err instanceof Error ? err.message : String(err) });
    return rows;
  }
}

/** Each of `paths`, files of `host`, as a file of this machine's uploads (`here`), or why it stayed. */
async function bring(paths: string[], host: string, sessionId: string): Promise<{ here: Map<string, string>; stayed: Map<string, string> }> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const { hostDisplayName } = await import('../hosts/host-display-name.js');
  const roots = localShipRoots();
  const reader = host === '__local__' ? null : new DaemonFileReader(host);
  const until = Date.now() + BRING_MS;
  const here = new Map<string, string>();
  const stayed = new Map<string, string>();

  /**
   * Whether `p` is a file of this machine: the words of a message sent from here name its own. One Walnut keeps gets the
   * id of one that came along too: with the conversation in front of it, its block no longer stands at the top, where a
   * send looks for this machine's files.
   */
  const isHere = async (p: string): Promise<boolean> => {
    if (!await fsp.access(p).then(() => true, () => false)) return false;
    const mine = walnutFile(p, roots);
    if (mine) await keep(mine.name, (file) => fsp.copyFile(mine.readPath, file, fsp.constants.COPYFILE_FICLONE)).then((file) => { here.set(p, file); }, () => { /* named as it was */ });
    return true;
  };
  /** A file of this machine's uploads, written by `write`: a copy is counted here too. */
  const keep = async (name: string, write: (file: string) => Promise<void>): Promise<string> => {
    const dir = path.join(roots.uploads[0]!, `${CARRIED_UPLOAD_PREFIX}${randomUUID()}`);
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    try { await write(path.join(dir, name)); } catch (err) { await removeTree(dir).catch(() => {}); throw err; }
    noteDiskWrite(path.join(dir, name), await fsp.stat(path.join(dir, name)).then((s) => s.size, () => 0));
    return path.join(dir, name);
  };
  const one = async (p: string): Promise<void> => {
    const name = uploadedName(p);
    if (!name) throw new Error('Walnut did not put it there, so it is not copied');
    if (!reader) throw new Error('no such file there any more');
    const stat = await reader.stat(p);
    if (!stat) throw new Error('no such file there any more');
    if (stat.size > MAX_FILE_BYTES) throw new Error(`it is ${Math.round(stat.size / 1024 / 1024)} MB, and Walnut brings at most ${MAX_FILE_BYTES / 1024 / 1024} MB with a move`);
    here.set(p, await keep(name, async (file) => {
      const out = await fsp.open(file, 'wx', 0o600);
      try {
        for (let at = 0; at < stat.size;) {
          if (Date.now() > until) throw new Error('it took too long to copy');
          const part = await reader.readRangeBytes(p, at, PART_BYTES);
          if (!part?.buf.length) throw new Error('it changed or went away while it was copied');
          await out.write(part.buf, 0, part.buf.length, at);
          at += part.buf.length;
        }
      } finally { await out.close(); }
    }));
  };

  for (const p of paths) {
    // This machine's own files wait for no host, however long the others took.
    if (await isHere(p)) continue;
    let timer: AwakeTimer | undefined;
    // A host that is gone answers nothing: the wait ends with the time, whatever the read does.
    const late = new Promise<never>((_, no) => { timer = setAwakeTimeout(() => no(new Error(`${hostDisplayName(host)} did not answer in time`)), Math.max(0, until - Date.now())); });
    const copy = one(p);
    copy.catch(() => { /* told below, or too late to matter */ });
    await Promise.race([copy, late]).catch((err: unknown) => {
      const why = err instanceof Error ? err.message : String(err);
      log.session.warn('engine switch: a file of a carried message stayed on the old host', { sessionId, host, path: p, error: why });
      stayed.set(p, `sent before the task moved, it was left at this path on ${hostDisplayName(host)}; ${why}`);
    });
    timer?.clear();
  }
  for (const p of stayed.keys()) here.delete(p);
  if (here.size) log.session.info('engine switch: files of the messages it carries came along', { sessionId, host, files: here.size, stayed: stayed.size });
  return { here, stayed };
}
