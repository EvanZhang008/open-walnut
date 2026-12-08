/**
 * The web's reader of threads_holding_ack (core/org/thread-answer-facts.ts readableWords): in force
 * only with threads_card_boxes and the reply as the card, as the page's flags say, and only once the
 * server has recorded the moment the switch came on (config.yaml `experimental_on`, written by the
 * server when it has the switch in force: core/org/holding-ack-switch.ts). So the page follows the
 * server's word: a box draws an Acknowledge only when the server takes one. Imported with the reader of
 * the reply-is-card switch (reads-nothing-switch.ts), so every web file that draws or counts threads
 * reads it as the server does.
 */
import { replyIsCardWith, setHoldingAckRead } from '@open-walnut/thread-view';
import { experimentOnAt, experimentalOn } from '@/hooks/useExperimental';

setHoldingAckRead(() => (experimentalOn('threads_holding_ack') && experimentalOn('threads_card_boxes') && replyIsCardWith((id) => experimentalOn(id)) ? experimentOnAt('threads_holding_ack') : undefined));
