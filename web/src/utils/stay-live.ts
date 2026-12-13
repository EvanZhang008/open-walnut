/**
 * What stays live on a thread card greyed in place (components/org/stay-label.tsx quietControls,
 * styles/thread-ack-stay.css): what he could DO on it is gone, what its WORDS link to still opens
 * (2026-12-13, the user, paraphrased: he acknowledges a card and later comes back to open the proof it
 * links to). Every words renderer marks its own root live (common/AgentText.tsx, chat/RichBlocks.tsx
 * RichMarkdown), so every block of words on every greyable card is live by the one rule
 * (tests/web/stay-live-words-guard.test.ts). A part a renderer draws that writes (an island's Send to
 * AI) is marked quiet inside it and stays quiet on a greyed card.
 */
export const STAY_LIVE = { 'data-stay-live': '' } as const;
/** A part inside live words that writes or changes the card: quiet on a greyed card all the same. */
export const STAY_QUIET = { 'data-stay-quiet': '' } as const;
export const STAY_LIVE_SELECTOR = '[data-stay-live]';
export const STAY_QUIET_SELECTOR = '[data-stay-quiet]';
