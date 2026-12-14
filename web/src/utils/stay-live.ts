/**
 * What stays live on a thread card greyed in place (components/org/stay-label.tsx quietControls,
 * styles/thread-ack-stay.css): what he could DO on it is gone, what its WORDS link to still opens
 * (2026-12-13, the user, paraphrased: he acknowledges a card and later comes back to open the proof it
 * links to). Every words renderer marks its own root live (common/AgentText.tsx, chat/RichBlocks.tsx
 * RichMarkdown), so every block of words on every greyable card is live by the one rule
 * (tests/web/stay-live-words-guard.test.ts). In the node's words, links, file paths, pictures and a code
 * block's keys open. His own words (thread-bubble.tsx) are a plain bubble where no chat of the session
 * is beside the card (the Org page, a Threads view alone): nothing around a picture there is a control,
 * so a picture in them opens whole too. Beside the chat his bubble is a quiet key (it shows the message
 * in the chat), and there only a link opens: a link takes its own click, a picture is no control and
 * takes the bubble's pointer, which is off. Opening a picture writes nothing either way.
 * A key that only goes somewhere (opens a task, a thread, a letter, a file: the owner link in a card's
 * head, a task chip, a thread id) spreads STAY_LIVE on itself and stays live too
 * (tests/web/stay-live-nav-guard.test.ts). A part a renderer draws that writes (an island's Send to AI) is
 * marked quiet (the part itself or around it) and stays quiet on a greyed card.
 */
export const STAY_LIVE = { 'data-stay-live': '' } as const;
/** A part inside live words that writes or changes the card: quiet on a greyed card all the same. */
export const STAY_QUIET = { 'data-stay-quiet': '' } as const;
export const STAY_LIVE_SELECTOR = '[data-stay-live]';
/**
 * The greyed look of a card or box greyed in place (styles/thread-ack-stay.css [data-ack-stay-box]):
 * the one definition every greyed box spreads (the Threads list's boxes and approvals, the new Threads
 * screen's cards, the chat's thread cards), so the list and the chat cannot drift apart
 * (tests/web/chat-card-greyed-guard.test.ts).
 */
export const STAY_GREYED = { 'data-ack-stay-box': '' } as const;
export const STAY_QUIET_SELECTOR = '[data-stay-quiet]';
