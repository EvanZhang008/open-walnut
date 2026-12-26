import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { PASTES_DIR, QUICK_START_MESSAGE_SPILL_LIMIT } from '../../constants.js';
import { withRepairedFolder } from '../kept-sent-files.js';

/**
 * A spilled message is the only copy of the full text: the session gets a pointer and a 500
 * character preview, and the task is named from the pointer. So where the session runs on this
 * machine the file goes in PASTES_DIR, which is kept across a reboot (core/kept-sent-files.ts), the
 * same place and the same code as an oversized paste a person sends.
 *
 * A session on another host keeps the old place, /tmp: the file is uploaded to the same path on
 * the host (RemoteSessionManager.uploadSpillFile), identical on macOS and Linux, and a path under
 * the Walnut server's own dir is one the host's file writer refuses. The host's copy is the one its
 * session reads; the leader's is a staging copy.
 */
const REMOTE_SPILL_DIR = '/tmp';

/** What the session is given instead of a long message: where its file is, and its first words. */
function pointerPrompt(filePath: string, message: string): string {
  const previewLength = 500;
  const preview = message.length > previewLength ? message.slice(0, previewLength) + '\u2026' : message;
  return [
    `User's full context has been saved to: ${filePath}`,
    `(${message.length.toLocaleString()} chars). Read it with the Read tool first, then proceed with the user's request.`,
    '',
    '\u2500\u2500\u2500 HEAD PREVIEW \u2500\u2500\u2500',
    preview,
  ].join('\n');
}

/**
 * A launch's message whose session never read it, for a later send: its spilled text whole again in
 * place of the pointer. The file is where the first start wanted it, which a later send does not copy
 * to the session's host. Text that no longer holds the pointer as written stays as it is.
 */
export async function unspill(message: string, filePath: string): Promise<string> {
  const full = await fsp.readFile(filePath, 'utf-8');
  return message.split(pointerPrompt(filePath, full)).join(full);
}

export interface SpillOptions {
  /** The session runs on this machine: keep the file in PASTES_DIR. */
  local?: boolean;
}

export interface SpillResult {
  /** Local path where the full message was saved */
  filePath: string;
  /** Rewritten prompt that references the file */
  promptWithPointer: string;
  /** Original message length in characters */
  originalLength: number;
}

/**
 * If a Quick Start message exceeds the inline limit, save the full content
 * to a temp file and return a short pointer prompt for the session.
 *
 * Returns null if the message is within the inline limit (no spill needed).
 */
export async function spillLargePromptToFile(message: string, opts: SpillOptions = {}): Promise<SpillResult | null> {
  if (message.length <= QUICK_START_MESSAGE_SPILL_LIMIT) return null;

  const timestamp = Date.now();
  const rand = crypto.randomBytes(4).toString('hex');
  const fileName = `walnut-quick-start-${timestamp}-${rand}.md`;
  const dir = opts.local ? PASTES_DIR : REMOTE_SPILL_DIR;
  const filePath = path.join(dir, fileName);
  // 0o600: Quick Start pastes may contain sensitive content (stack traces, tokens,
  // logs). The file lives in a shared /tmp so restrict reads to the owning user.
  const write = async () => {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(filePath, message, { encoding: 'utf-8', mode: 0o600 });
  };
  await (opts.local ? withRepairedFolder('pastes', write) : write());

  // A head preview, so Claude has immediate context
  const promptWithPointer = pointerPrompt(filePath, message);

  return { filePath, promptWithPointer, originalLength: message.length };
}
