/**
 * Undo of the option he picked on a decision: for as long as another one could be pressed (thread-repick.ts), the choice is taken
 * back and the question waits on him again (thread-take-back.ts pickTakenBack; the record of it stays on his message). A pick the
 * agent has not read leaves its queue, and it hears nothing; one it read is told, in one sentence (sessions/answer-taken-back.ts).
 */
import { pickOutOfQueue } from './thread-reply.js';
import type { SentWithPick } from './thread-take-back.js';
import { notePickTakenBack } from './threads-store.js';

/** `undone` false: his pick stands, for the agent wrote since or nothing of his is there to take back. `sent`: what he sent with it, for his field. */
export async function takePickBack(node: string, threadId: string, askId: string): Promise<{ undone: boolean; sent: SentWithPick[] }> {
  const back = await notePickTakenBack(node, threadId, askId);
  if (!back) return { undone: false, sent: [] };
  if (await pickOutOfQueue(node, back.messages)) await (await import('../sessions/answer-taken-back.js')).tellPickTakenBack(node, threadId, back);
  return { undone: true, sent: back.sent };
}
