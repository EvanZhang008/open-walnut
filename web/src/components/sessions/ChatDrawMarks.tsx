import { useInsertionEffect, useLayoutEffect } from 'react';
import { chatDrawn, chatLayoutStart, chatMutationEnd, chatMutationStart, type ChatDrawMarks } from '@/utils/chat-draw-clock';

/**
 * A chat history's first and last children, the inner marks of its draw (utils/chat-draw-clock.ts;
 * the history marks its own body and its own last layout effect). React commits children first and
 * in order: the first child's insertion effect runs as its DOM writes reach the chat, the last
 * child's once they are past every child; the first child's layout effect as its layout effects
 * reach the chat. Each renders nothing.
 */
export function ChatDrawFirst({ marks }: { marks: ChatDrawMarks }) {
  useInsertionEffect(() => { chatMutationStart(marks); });
  useLayoutEffect(() => { chatLayoutStart(marks); });
  return null;
}

/** The last child: its body runs once every child before it has drawn. */
export function ChatDrawLast({ marks }: { marks: ChatDrawMarks }) {
  chatDrawn(marks);
  useInsertionEffect(() => { chatMutationEnd(marks); });
  return null;
}
