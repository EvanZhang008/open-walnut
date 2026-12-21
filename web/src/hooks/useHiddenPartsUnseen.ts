import { createUiFlag } from './ui-flag';

/**
 * `ui.hidden_parts_unseen`: with hidden parts shown in session chats (experiment
 * chat_hidden_parts) and the engine's own lines among them, whether the lines the model does not
 * see show too (request copies, a turn's duration, hook summaries: the duller ones) or only the
 * rest. Settings > Experimental, under the engine's switch. Default on, as before the switch
 * (2026-12-21, the user: "a sub option to turn the modelnot see one hideen"). One app-wide value
 * read by every chat row (ui-flag.ts).
 */
const flag = createUiFlag({ key: 'hidden_parts_unseen', storageKey: 'walnut:hidden-parts-unseen', fallback: true });

export const useHiddenPartsUnseen = flag.use;

export const setHiddenPartsUnseen = flag.set;
