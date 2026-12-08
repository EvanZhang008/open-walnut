/**
 * The web's reader of threads_holding_ack (core/org/thread-answer-facts.ts readableWords): the page's
 * experiment flags, in force only with threads_card_boxes and the reply as the card, the rule the
 * server asks too (core/org/holding-ack-switch.ts). Imported with the reader of the reply-is-card
 * switch (reads-nothing-switch.ts), so every web file that draws or counts threads reads it as the
 * server does.
 */
import { replyIsCardWith, setHoldingAckRead } from '@open-walnut/thread-view';
import { experimentalOn } from '@/hooks/useExperimental';

setHoldingAckRead(() => experimentalOn('threads_holding_ack') && experimentalOn('threads_card_boxes') && replyIsCardWith((id) => experimentalOn(id)));
