/**
 * The thread each message this page sent was sent on, by the id the server gave the message. A card's box
 * sends through its own useSessionSend, so the chat's bubble for it comes from the queue and may not name it.
 */
const KEPT = 200;
const sentOn = new Map<string, string>();

export function noteSentOn(messageId: string, threadId: string): void {
  sentOn.set(messageId, threadId);
  if (sentOn.size > KEPT) sentOn.delete(sentOn.keys().next().value!);
}

export const threadSentOn = (messageId: string): string | undefined => sentOn.get(messageId);
