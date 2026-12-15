/**
 * What a thread id written in agent text looks like (`th-3fa9c01b7e22`).
 *
 * The stores write two lengths: 12 hex (threads-model.ts newThreadId) and 24 hex (a thread Walnut
 * keeps for a held ask, held-thread-model.ts). Only those two link, bounded on both sides so a
 * longer token, a path or a URL never matches: the store accepts 6 to 32 (THREAD_ID_RE), but a
 * shorter run of hex is too often a word (`th-facade`). Zero imports: the markdown test tier runs
 * it in a bare node env (web/src/utils/id-links.ts).
 */
export const THREAD_ID_SRC = '(?<![\\w./-])th-(?:[0-9a-f]{24}|[0-9a-f]{12})(?![\\w-])';

/** `thread:<thread id>` as a link destination (markdown `[x](thread:th-…)`, an `<a href>`). */
export const THREAD_HREF_SRC = '^thread:(th-(?:[0-9a-f]{24}|[0-9a-f]{12}))$';
