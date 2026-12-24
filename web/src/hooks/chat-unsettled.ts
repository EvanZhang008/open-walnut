/**
 * Messages of an agent chat (useChat) the server may not have: what a restart leaves open.
 *
 * The `chat` call answers only when its turn ends, so a restart cuts it both before the server
 * wrote the message down and after (src/web/routes/chat.ts writes it before the turn runs). The
 * server's own list says which, once it is back.
 */
import { KEEP_SAVING_LIMIT_MS, untilAnswered } from '@/api/keep-saving';
import type { ChatMessage } from './useChat';

/** Server and browser clocks may differ by this much. */
const CLOCK_SLACK_MS = 5_000;

const personsOwn = (m: ChatMessage) => m.role === 'user' && !m.source;

/** How many of the person's last messages in `list`, in a row, are `text` (queued and failed ones never went). */
export function endRun(list: readonly ChatMessage[], text: string): number {
  const own = list.filter((m) => personsOwn(m) && !m.queued && !m.failed);
  let n = 0;
  while (n < own.length && own[own.length - 1 - n]!.content === text) n++;
  return n;
}

/**
 * Whether the server's list has this send: the last of the person's own rows with its text, whatever
 * they sent after it (a server that says nothing of `chat:accepted` lets the next message go first).
 * `before`: how many times in a row the same text was already there, so a second "yes" is not taken
 * for the first.
 */
export function holdsSend(server: readonly ChatMessage[], text: string, sentAt: number, before: number): boolean {
  const own = server.filter(personsOwn);
  const upTo = own.slice(0, own.map((m) => m.content).lastIndexOf(text) + 1);
  return endRun(upTo, text) > before && Date.parse(upTo.at(-1)?.timestamp ?? '') >= sentAt - CLOCK_SLACK_MS;
}

/** The server's list, then the bubbles of `shown` it does not have: on their way, queued, or failed with a Retry. */
export function withUnsettled(server: ChatMessage[], shown: readonly ChatMessage[]): ChatMessage[] {
  const open = shown.filter((m, i) => m.role === 'user' && (m.queued
    || (m.failed && m.queueId != null)
    || (m.sending && !holdsSend(server, m.content, Date.parse(m.timestamp ?? ''), endRun(shown.slice(0, i), m.content)))));
  return open.length ? [...server, ...open] : server;
}

/** Whether the server wrote a cut send down, asked until it answers (at most KEEP_SAVING_LIMIT_MS). */
export async function serverKeptSend(read: () => Promise<ChatMessage[]>, text: string, sentAt: number, before: number): Promise<boolean> {
  try { return holdsSend(await untilAnswered(read, Date.now() + KEEP_SAVING_LIMIT_MS), text, sentAt, before); } catch { return false; }
}
