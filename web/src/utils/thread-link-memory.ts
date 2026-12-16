/**
 * Where what a click learned about a thread id link is kept across a reload (utils/thread-link-facts.ts):
 * the page's view memory (utils/view-memory.ts), one key whose pairs are the ids, so it lasts as long as
 * the page's other view choices and goes with them to the server's ui-prefs. Read once when the switch
 * turns the links on (components/org/ThreadLinksSwitch.tsx), written only on a click's answer: nothing
 * per link on render. An id no thread has is dropped by the next write once its MISSING_MS is over.
 */
import { MISSING_MS, isThreadMissing, type ThreadLinkMemory } from './thread-link-facts';
import { keepViewIds, shownText, storedViews, viewKey, writeView } from './view-memory';

export const THREAD_LINK_FACTS_KEY = viewKey('thread-links', 'missing');

keepViewIds(THREAD_LINK_FACTS_KEY, 64, (v) => !isThreadMissing(v) || (!v.gone && Date.now() - v.at >= MISSING_MS));

export const threadLinkMemory: ThreadLinkMemory = {
  read: () => storedViews(shownText(THREAD_LINK_FACTS_KEY)),
  write: (id, fact) => { writeView(THREAD_LINK_FACTS_KEY, id, fact); },
};
