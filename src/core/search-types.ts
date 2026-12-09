/**
 * What a search can return (src/core/search.ts). A leaf of its own, so a route that validates the
 * list does not need the search module (and a test that mocks that module keeps the list). `thread`
 * only while the experiment threads_search is on, and only when asked by type.
 */
export const SEARCH_TYPES = ['task', 'memory', 'session', 'thread'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
