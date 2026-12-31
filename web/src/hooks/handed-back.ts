/**
 * What a Stop hands back to the message box: the messages the agent never read, exactly as the
 * person sent them. His words, and the pictures and files he attached; nothing Walnut put around them.
 *
 * The server says each row's own send (`asSent`, src/core/sessions/as-sent.ts). A row queued by an
 * older version has none: Walnut's blocks are then taken off the composed text, as its bubble does.
 */
import { splitAttachmentHeaders } from '@open-walnut/attachment-headers';
import type { OptimisticMessage } from '@/components/sessions/SessionChatHistory';
import { sentAttachments, type ComposerAttachment } from '@/components/common/composer-attachments';
import { queuedRowSend } from './useSessionSend';

/** `session:queued-cancelled` (src/core/event-types.ts SessionQueuedCancelledEvent). */
export interface QueuedCancelledWire {
  sessionId?: string;
  messageIds?: string[];
  messages?: string[];
  asSent?: Array<string | null>;
}

export interface HandedBack {
  /** '' when he sent only attachments. */
  text: string;
  attachments: ComposerAttachment[];
}

/** Each row's own part of that, by its id: what one answer he took back put in the box (hooks/useGivenBack.ts). */
export function handedBackByRow(d: QueuedCancelledWire, bubbleOf: Parameters<typeof handedBackOf>[1]): Array<HandedBack & { row: string }> {
  return (d.messageIds ?? []).map((id, i) => ({ row: id, ...handedBackOf({ messageIds: [id], ...(d.messages?.[i] !== undefined ? { messages: [d.messages[i]] } : {}), asSent: [d.asSent?.[i] ?? null] }, bubbleOf) }));
}

/** One box's worth of what the event's rows held, in order. `bubbleOf` finds a row's bubble on this page. */
export function handedBackOf(d: QueuedCancelledWire, bubbleOf: (id: string) => Pick<OptimisticMessage, 'text' | 'images'> | undefined): HandedBack {
  const texts: string[] = [];
  const attachments: ComposerAttachment[] = [];
  (d.messageIds ?? []).forEach((id, i) => {
    const bubble = bubbleOf(id);
    const composed = d.messages?.[i];
    const sent = d.asSent?.[i] ?? (composed !== undefined ? queuedRowSend(composed) : undefined);
    const split = sent !== undefined ? splitAttachmentHeaders(sent) : undefined;
    const text = split ? split.text : bubble?.text ?? '';
    if (text.trim()) texts.push(text);
    attachments.push(...sentAttachments(split, bubble?.images));
  });
  return { text: texts.join('\n\n'), attachments };
}
