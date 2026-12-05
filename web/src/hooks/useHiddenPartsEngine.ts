import { createUiFlag } from './ui-flag';

/**
 * `ui.hidden_parts_engine`: with hidden parts shown in session chats (experiment
 * chat_hidden_parts), whether the engine's own lines show too (a turn's duration, hook summaries,
 * request copies, background task notices) or only what Walnut hides. Settings > Experimental,
 * under that experiment. Default on (2026-12-05, the user: a choice of everything or only
 * Walnut's, everything by default). One app-wide value read by every chat row (ui-flag.ts).
 */
const flag = createUiFlag({ key: 'hidden_parts_engine', storageKey: 'walnut:hidden-parts-engine', fallback: true });

export const useHiddenPartsEngine = flag.use;

export const setHiddenPartsEngine = flag.set;
