/**
 * What stays live on a thread card greyed in place (components/org/stay-label.tsx quietControls,
 * styles/thread-ack-stay.css): what he could DO on it is gone, what its WORDS link to still opens
 * (2026-12-13, the user, paraphrased: he acknowledges a card and later comes back to open the proof it
 * links to). Every words renderer marks its own root live (common/AgentText.tsx, chat/RichBlocks.tsx
 * RichMarkdown), so every block of words on every greyable card is live by the one rule
 * (tests/web/stay-live-words-guard.test.ts). In the node's words, links, file paths, pictures and a code
 * block's keys open; inside his own bubble (thread-bubble.tsx, a quiet key that shows the message in
 * the chat) only links do: a link takes its own click, a picture is no control and its click would
 * reach the bubble, which stays quiet. A part a renderer draws that writes (an island's Send to AI) is
 * marked quiet (the part itself or around it) and stays quiet on a greyed card.
 */
export const STAY_LIVE = { 'data-stay-live': '' } as const;
/** A part inside live words that writes or changes the card: quiet on a greyed card all the same. */
export const STAY_QUIET = { 'data-stay-quiet': '' } as const;
export const STAY_LIVE_SELECTOR = '[data-stay-live]';
export const STAY_QUIET_SELECTOR = '[data-stay-quiet]';
