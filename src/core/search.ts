import { log } from '../logging/index.js';
import { credentialValuesIn, maskValuesIn, withoutCredentials } from './credential-text.js';
import { count, observe, timed } from './observability/metrics.js';
import { companionSearchReady } from './search/companion-ready.js';
import { isFollower } from './server-role.js';
import { contentQueryTerms, countTermsInText, termHitsInText, termInText, termUnitsReader } from './cjk.js';
import { bus, EventNames } from './event-bus.js';
import { taskStoreSnapshot } from './task-manager.js';
import { sessionRowsWhere, isLaneSession } from './session-tracker.js';
import { matchIdQuery, parseIdQuery } from './search/id-lookup.js';
import { isMainAgentTask } from './org/main-stays-active.js';
import { isLedgerJunk, isSearchArtifact } from './task-junk.js';
import type { SessionRecord, Task } from './types.js';
import type { QuerySegments } from '../lib/hybrid-search/index.js';
import { foldWidth } from '../lib/hybrid-search/tokenizer.js';
import { refNamesId } from '../lib/id-ref.js';
import { LOOP_BUDGET_MS } from '../providers/loop-budget.js';
import { mergedSnippet, threadHitOf, threadScopePrefixes, type ThreadHit } from './search/thread-docs.js';
import { mergedLanes } from './search/merged-lanes.js';
import { numberChecker, singleDigits, singleDigitsIn } from './search/title-numbers.js';
import type { SearchV2Hit } from './search/search-lane.js';
import { onThreadIndexWritten } from './search/thread-index-written.js';

import type { SearchType } from './search-types.js';
export { SEARCH_TYPES, type SearchType } from './search-types.js';

export interface SearchResult {
  type: SearchType;
  title: string;
  snippet: string;
  path?: string;
  taskId?: string;
  sessionId?: string;
  parentTaskId?: string;  // populated for child tasks
  isAutoExpanded?: boolean; // true if included because parent matched (not direct hit)
  score: number;
  matchField: string;   // field name of best keyword match
  /** The coverage tier this row was SORTED by (distinct query terms matched,
   *  halved for grab-bag lanes; a task's 3 can sort as a 4, see searchInner's sortTier). Rows come back ordered by
   *  (reference, coveredTermHits, score) — publishing the middle key is what
   *  makes that order explainable instead of looking arbitrary. */
  coveredTermHits?: number;
  /** A thread row (type `thread`): the request it found and how to open it; `taskId` is the node
   *  whose Threads hold it (search/thread-docs.ts). */
  thread?: ThreadHit;
}

export interface SearchOptions {
  limit?: number;
  types?: SearchType[];
  /** How long the semantic lane may wait for the query embedding (library
   *  default 150ms, sized for the home list's typing loop). A caller with a
   *  seconds-long budget of its own (the AI search) passes more, since that
   *  lane is what finds a paraphrase or a misspelling no keyword shares. */
  semanticDeadlineMs?: number;
  /** Told when the thread lane's recall by meaning stopped at its time: that answer's threads found
   *  by meaning are partial (web/routes/search.ts says so). Such an answer is never memoized. */
  onThreadsPartial?: () => void;
  /**
   * Thread rows only from this scope (one agent's Threads view): each item a node (every thread it
   * keeps) or `<node>/<thread>` (that thread alone). Absent: every thread. A filter, the same ranking.
   */
  threadsWithin?: readonly string[];
  /**
   * The caller no longer wants the answer (web/routes/search.ts: the browser dropped the request).
   * The index lanes not yet asked are not asked, a read still waiting for the index's search
   * worker leaves its queue, and the search rejects with the signal's reason (no fallback runs).
   */
  signal?: AbortSignal;
}

/** The values of the lines around content[start, end), for maskValuesIn: a label may sit just outside the cut. */
function valuesAround(content: string, start: number, end: number): string[] {
  const from = Math.max(0, content.lastIndexOf('\n', start - 1) + 1, start - 400);
  const nl = content.indexOf('\n', end);
  const to = Math.min(content.length, nl === -1 ? content.length : nl, end + 400);
  return credentialValuesIn(content.slice(from, to));
}

/**
 * `row` with its snippet cut from the document `text` when it is first read. The index lanes bring up to 80 rows of
 * each kind and the page keeps about 20, while a snippet reads the whole document, so the other 200 were most of
 * the time a search held the server's loop (up to half a second, 2026-12-28).
 */
function withSnippet(row: Omit<SearchResult, 'snippet'>, text: string, query: string): SearchResult {
  const settle = (value: string): string => {
    Object.defineProperty(row, 'snippet', { value, writable: true, enumerable: true, configurable: true });
    return value;
  };
  return Object.defineProperty(row, 'snippet', {
    get: () => settle(extractSnippet(text, query)), set: settle, enumerable: true, configurable: true,
  }) as SearchResult;
}

/** Cut the snippets the page shows, giving the loop back between documents. */
async function cutSnippets(rows: readonly SearchResult[]): Promise<void> {
  let from = performance.now();
  for (const row of rows) {
    void row.snippet;
    if (performance.now() - from < LOOP_BUDGET_MS) continue;
    await new Promise<void>((r) => setImmediate(r));
    from = performance.now();
  }
}

/** A search hit's snippet: the densest window of the query's terms, never a code or a password in it (credential-text.ts). */
export function extractSnippet(
  content: string,
  query: string,
  contextChars: number = 40,
): string {
  // Terms come from contentQueryTerms, not a whitespace split: that drops English
  // glue words AND segments CJK, which a raw split cannot. Without it a Chinese
  // query the FTS and semantic lanes had matched found nothing here and fell
  // through to the head-of-document fallback below — i.e. the title.
  const terms = contentQueryTerms(query);
  // The emitted snippet spans focus +/- contextChars, so DENSITY MUST BE SCORED
  // OVER EXACTLY THAT SPAN. Scoring over a wider one credited an anchor for terms
  // that fall outside the text actually returned: on the task that motivated this,
  // the head of the title won on the strength of an "app" and an "iOS" 280 and 330
  // characters away, and the snippet it emitted contained neither.
  const window = contextChars;
  // contentQueryTerms lowercases; the matcher is case-SENSITIVE, so search a
  // lowered copy and index back into the original (same convention as every
  // other termInText caller).
  const lower = content.toLowerCase();

  // Score every occurrence by how many DISTINCT query terms sit within a window
  // of it, and take the densest. The old code took the earliest occurrence of any
  // term, so a term inside a long title always beat the real match deep in the
  // body: the row came back correct and its snippet explained nothing.
  // Bounded work on a 250KB body. Compound spellings count ("dock hub" for the
  // term "dockhub", "dockhub" for the adjacent terms "dock" "hub"), with their real
  // matched length, so the window that proves the hit also shows it.
  const hits = termHitsInText(lower, terms, 400);

  if (hits.length === 0) {
    // No query term is present at all: fall back to the head, at the same width
    // the matched path emits (focus +/- contextChars).
    const budget = contextChars * 2;
    const plain = withoutCredentials(content.slice(0, budget * 4)).replace(/\n/g, ' ').trim();
    return plain.length > budget ? plain.slice(0, budget) + '...' : plain;
  }

  hits.sort((a, b) => a.at - b.at);
  let best = hits[0]!;
  let bestDistinct = 0;
  let bestCount = 0;
  // Span of the hits that justified the winning window. The word-boundary
  // trimming below must not cut inside it: scoring a window for containing a term
  // and then emitting text without that term is the same failure this function
  // was rewritten to fix, one step later. A real case: the only "docx" in the
  // text sat 3 characters inside the window and the trim removed it.
  let bestFrom = hits[0]!.at;
  let bestTo = hits[0]!.at + hits[0]!.len;
  for (let i = 0; i < hits.length; i++) {
    const anchor = hits[i]!;
    const distinct = new Set<string>();
    let count = 0;
    let from = anchor.at;
    let to = anchor.at + anchor.len;
    // Both directions: the emitted window reaches BACKWARD from the anchor too, so
    // a forward-only count undervalues an anchor that sits at the end of a dense
    // run and makes the choice depend on which hit happens to be scanned first.
    for (let j = i; j >= 0 && anchor.at - hits[j]!.at <= window; j--) {
      distinct.add(hits[j]!.term);
      count++;
      from = Math.min(from, hits[j]!.at);
    }
    for (let j = i + 1; j < hits.length && hits[j]!.at - anchor.at <= window; j++) {
      distinct.add(hits[j]!.term);
      count++;
      to = Math.max(to, hits[j]!.at + hits[j]!.len);
    }
    if (distinct.size > bestDistinct || (distinct.size === bestDistinct && count > bestCount)) {
      bestDistinct = distinct.size;
      bestCount = count;
      best = anchor;
      bestFrom = from;
      bestTo = to;
    }
  }

  const focus = best.at;
  // contextChars is a soft budget; covering the matched span is the point. The
  // hard cap alone sliced the final "docx" down to "doc" — a snippet that shows
  // a term's prefix has not shown the term.
  const start = Math.max(0, Math.min(focus - contextChars, bestFrom));
  let end = Math.min(content.length, Math.max(focus + contextChars, bestTo));
  let trimmedStart = start;

  // Snap to word boundaries, but never across a matched term: a trim that hides
  // the evidence is worse than a snippet that starts mid-word.
  if (start > 0) {
    const spaceAfter = content.indexOf(' ', start);
    if (spaceAfter !== -1 && spaceAfter < focus && spaceAfter + 1 <= bestFrom) {
      trimmedStart = spaceAfter + 1;
    }
  }
  if (end < content.length) {
    const spaceBefore = content.lastIndexOf(' ', end);
    if (spaceBefore > focus && spaceBefore >= bestTo) {
      end = spaceBefore;
    }
  }

  let snippet = content.slice(trimmedStart, end).replace(/\n/g, ' ').trim();
  if (trimmedStart > 0) snippet = '...' + snippet;
  if (end < content.length) snippet = snippet + '...';

  return maskValuesIn(snippet, valuesAround(content, trimmedStart, end));
}

/**
 * Title-paraphrase lane: a deterministic score for "the query is a reworded
 * title". Humans and agents overwhelmingly query by paraphrasing what they
 * remember of the title, one or two synonyms off ("Photo gallery album *upload
 * handling* in iCloud" for the title "Photo album *sync behavior* in iCloud") — and
 * a pure keyword lane loses exactly this shape: a strict AND annihilates on
 * the synonym, and the relaxed lane ranks the true hit behind longer documents
 * that happen to repeat one common word (2026-08-20 eval: A08-A10 all MISS
 * despite 4+ of the title's words appearing verbatim).
 *
 * Fires only when the query has >= 2 terms and at least half of them (and
 * >= 2 absolute) appear in the title. Returns a score in the 0.6..1.0 band —
 * deliberately comparable to the index lane's normalized score scale, so a
 * full title paraphrase (1.0) ties the semantic #1 and a half match (0.8)
 * lands just under it. Single-term queries stay with FTS (which handles them
 * well) — firing there would surface every title containing one common word.
 */
export const TITLE_LANE_MIN_MATCHED = 2;
// 0.4, not 0.5: the cross-language paraphrase shape maxes out around 0.44
// (English query vs a Chinese title — only the title's Latin tokens can ever
// match, and the CJK runs dilute both fractions). The junk shape this guards
// against (two common words in a long unrelated title) scores ~0.16, so the
// gap stays wide; the 3-row cap bounds whatever lands between.
const TITLE_LANE_MIN_F1 = 0.4;

/** Liveness penalty for COMPLETED tasks in ranked search (2026-08-28).
 *
 * The engine's own recency component is 0.03-weighted with a 180-day
 * half-life — negligible — and phase never reaches the index, so pure text
 * relevance let 20x more finished history bury the one running task. This
 * additive penalty sinks stale completed matches WITHOUT the old binary
 * open-first partition (removed 2026-08-26 by user request): it applies at
 * the score level, below the coverage sort tier, so a full-coverage (exact)
 * completed match still wins — the "strong match is exempt" rule falls out
 * of the sort structure instead of a special case.
 *
 * Freshly completed ≈ no penalty; half the max at 14 days; full 0.12 for old
 * history. Running/TODO/NEED_ACTION (awaiting the human) pay nothing. */
export const LIVENESS_PENALTY_MAX = 0.12;
export const LIVENESS_HALF_LIFE_DAYS = 14;

export function completedLivenessPenalty(
  task: { phase?: string; status?: string; completed_at?: string; updated_at?: string },
  now: number = Date.now(),
): number {
  const done = task.phase === 'COMPLETE' || task.status === 'done';
  if (!done) return 0;
  const stamp = Date.parse(task.completed_at ?? task.updated_at ?? '');
  const ageDays = Number.isNaN(stamp) ? Infinity : Math.max(0, (now - stamp) / 86_400_000);
  return -LIVENESS_PENALTY_MAX * (1 - Math.exp(-ageDays * Math.LN2 / LIVENESS_HALF_LIFE_DAYS));
}

export function titleMatchScore(title: string | undefined, query: string): number {
  return titleScorer(query)(title);
}

/** titleMatchScore of one query against many titles: the query is read once, not once a title. */
export function titleScorer(query: string): (title: string | undefined) => number {
  // Stopword-free terms: an agent-phrased query ("WHICH task removed THE star
  // rating system FROM tasks") is half glue, and glue words dilute the query-
  // side fraction below the threshold for exactly the paraphrase shape this
  // lane exists to catch.
  const terms = contentQueryTerms(query);
  // A one-digit number is a word of the query too: "4-8" tells one version from the next.
  const digits = terms.length > 0 ? singleDigits(query) : [];
  if (terms.length + digits.length < TITLE_LANE_MIN_MATCHED) return () => 0;
  const unitsIn = termUnitsReader(terms);
  return (title) => {
    if (!title) return 0;
    const hay = title.toLowerCase();
    const words = unitsIn(hay);
    const held = digits.length > 0 ? singleDigitsIn(hay) : undefined;
    const units = words.units + digits.length;
    const matched = words.matched + digits.filter((d) => held?.has(d)).length;
    if (words.matched === 0) return 0;
    if (matched < TITLE_LANE_MIN_MATCHED) return 0;
    // Bidirectional F1, not one-way query coverage. One-way breaks the
    // cross-language paraphrase: an English query against the Chinese title
    // "云端Walnut迁移架构调查+设计(plan)" can only ever match the title's TWO Latin
    // tokens — 2/5 query coverage fails a flat threshold even though the query
    // matched 100% of the title vocabulary it could. The title-side fraction
    // tells those apart from a long title that happens to contain two common
    // words (2/20 title coverage → F1 0.16, stays out).
    const fq = matched / units;
    const titleTermCount = Math.max(1, contentQueryTerms(title).length + (held?.size ?? 0));
    const ft = Math.min(1, matched / titleTermCount);
    const f1 = (2 * fq * ft) / (fq + ft);
    if (f1 < TITLE_LANE_MIN_F1) return 0;
    return 0.6 + 0.4 * f1;
  };
}

/** The rows whose title the query rewords, best first. Only they get an object of their own. */
export function titleHits<T extends { title?: string }>(rows: Iterable<T>, query: string): Array<{ row: T; score: number }> {
  const scoreOf = titleScorer(query);
  const hits: Array<{ row: T; score: number }> = [];
  for (const row of rows) {
    const score = scoreOf(row.title);
    if (score > 0) hits.push({ row, score });
  }
  return hits.sort((a, b) => b.score - a.score);
}

/** Cap on rows the title lane may add per type — a broad two-word query
 * ("walnut task") half-matches dozens of titles; a handful of rows surfaces
 * the lane without flooding the merged page. 5, not 3: cross-language titles
 * bottom out at the 0.76 score band where ties are common, and a 3-row cap
 * dropped the right doc on a tie (A08, 2026-08-20). */
const TITLE_LANE_MAX_ROWS = 5;

/** What a title that rewords the query adds to its row's score, on top of the title's own (0.76 to 1,
 *  titleScorer), for a row of any kind. A long transcript or note that holds the
 *  same words somewhere covers the query as fully, so only the score is left to tell it from what the
 *  person named, and an old finished task lost there by completedLivenessPenalty, which is
 *  meant to put it under his running tasks. */
export const TITLE_MATCH_BONUS = 0.2;

export function scoreMatch(text: string, query: string, weight: number): number {
  if (!text) return 0;
  const lower = text.toLowerCase();
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  if (terms.length === 0) return 0;

  let score = 0;
  for (const term of terms) {
    if (lower.includes(term)) {
      score += weight;
      // Bonus for exact word boundary match
      const regex = new RegExp(`\\b${escapeRegex(term)}\\b`, 'i');
      if (regex.test(text)) {
        score += weight * 0.5;
      }
      // TF bonus: multiple occurrences signal stronger relevance.
      // log(count) dampens: 8 hits ≈ 2× single hit, not 8×.
      const count = countOccurrences(lower, term);
      if (count > 1) {
        score += weight * 0.3 * Math.log(count);
      }
    } else if (termInText(lower, term)) {
      // Written as two words ("Dock Hub" for "dockhub"): the compound rule the
      // index lane applies, so a cloud replica finds what the Mac finds.
      score += weight;
    }
  }
  return score;
}

function countOccurrences(text: string, term: string): number {
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(term, pos)) !== -1) {
    count++;
    pos += term.length;
  }
  return count;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── BM25 keyword scoring — fallback when the search index is unavailable
// (WALNUT_DISABLE_SEARCH=1, a cloud replica, or the index lane throwing) ──

export function bm25ScoreTasks(tasks: readonly Task[], query: string): SearchResult[] {
  const results: SearchResult[] = [];
  for (const task of tasks) {
    let bestScore = 0;
    let matchField = '';

    const titleScore = scoreMatch(task.title, query, 3);
    if (titleScore > bestScore) { bestScore = titleScore; matchField = 'title'; }

    if (task.description) {
      const descScore = scoreMatch(task.description, query, 2.5);
      if (descScore > bestScore) { bestScore = descScore; matchField = 'description'; }
    }

    if (task.summary) {
      const sumScore = scoreMatch(task.summary, query, 2);
      if (sumScore > bestScore) { bestScore = sumScore; matchField = 'summary'; }
    }

    if (task.note) {
      const noteScore = scoreMatch(task.note, query, 1.5);
      if (noteScore > bestScore) { bestScore = noteScore; matchField = 'note'; }
    }

    const projScore = scoreMatch(task.project || '', query, 1);
    if (projScore > bestScore) { bestScore = projScore; matchField = 'project'; }

    if (task.tags?.length) {
      const tagsText = task.tags.join(' ');
      const tagScore = scoreMatch(tagsText, query, 2);
      if (tagScore > bestScore) { bestScore = tagScore; matchField = 'tags'; }
    }

    // Searchable IDs and links — exact-match friendly with high weight
    const idScore = scoreMatch(task.id, query, 3);
    if (idScore > bestScore) { bestScore = idScore; matchField = 'id'; }

    if (task.session_id) {
      const sessionScore = scoreMatch(task.session_id, query, 3);
      if (sessionScore > bestScore) { bestScore = sessionScore; matchField = 'session_id'; }
    }

    // Legacy session_ids array — may still hold older session IDs
    if (task.session_ids?.length) {
      const legacyText = task.session_ids.join(' ');
      const legacyScore = scoreMatch(legacyText, query, 3);
      if (legacyScore > bestScore) { bestScore = legacyScore; matchField = 'session_id'; }
    }

    if (task.external_url) {
      const extScore = scoreMatch(task.external_url, query, 2);
      if (extScore > bestScore) { bestScore = extScore; matchField = 'external_url'; }
    }

    if (bestScore > 0) {
      const snippetSource =
        matchField === 'description' ? task.description
        : matchField === 'summary' ? task.summary
        : matchField === 'note' ? task.note
        : matchField === 'tags' ? (task.tags ?? []).join(', ')
        : matchField === 'id' ? task.id
        : matchField === 'session_id' ? (task.session_id ?? (task.session_ids ?? []).join(', '))
        : matchField === 'external_url' ? task.external_url!
        : task.title;
      results.push({
        type: 'task',
        title: task.title,
        snippet: extractSnippet(snippetSource, query),
        taskId: task.id,
        parentTaskId: task.parent_task_id,
        score: bestScore,
        matchField,
      });
    }
  }
  return results;
}

export function bm25ScoreSessions(
  sessions: ReadonlyArray<Readonly<SessionRecord>>,
  query: string,
): SearchResult[] {
  const results: SearchResult[] = [];
  for (const session of sessions) {
    const candidates: Array<[string, string | undefined, number]> = [
      ['title', session.title, 3],
      ['description', session.description, 2.5],
      ['summary', session.summary, 2],
      ['planContent', session.planContent, 1.5],
      ['project', session.project, 1],
      ['cwd', session.cwd, 0.75],
    ];
    let bestScore = 0;
    let matchField = '';
    let snippetSource = '';
    for (const [field, value, weight] of candidates) {
      if (!value) continue;
      const score = scoreMatch(value, query, weight);
      if (score > bestScore) {
        bestScore = score;
        matchField = field;
        snippetSource = value;
      }
    }
    if (bestScore === 0) continue;
    results.push({
      type: 'session',
      title: session.title || session.claudeSessionId,
      snippet: extractSnippet(snippetSource, query),
      sessionId: session.claudeSessionId,
      // A session hit must carry its owning task: "which TASK did X?" is the
      // question users actually ask, and a hit that names only the session
      // leaves the answer one un-navigable hop away (2026-08-16 eval: the
      // agent found the session, then could not name the task).
      ...(session.taskId ? { taskId: session.taskId } : {}),
      score: bestScore,
      matchField,
    });
  }
  return results.sort((a, b) => b.score - a.score);
}

const MIN_PARTIAL_REFERENCE_LENGTH = 8;

/** How well an id or a url is the one `query` (lowercased) names: whole 1, its start 0.99, else 0. */
function referenceScorer(query: string, kind: 'id' | 'url' = 'id'): (value: string | undefined) => number {
  const partial = query.length >= MIN_PARTIAL_REFERENCE_LENGTH && !/\s/.test(query)
    && (kind !== 'url' || /^https?:\/\//.test(query));
  return (value) => {
    if (!value) return 0;
    const normalized = value.toLowerCase();
    if (normalized === query) return 1;
    return partial && normalized.startsWith(query) ? 0.99 : 0;
  };
}

/**
 * Deterministic identifier lane beside the index. Opaque task/session IDs and
 * URLs are poor embedding inputs, but copied references must always resolve.
 */
export function searchTaskReferences(tasks: readonly Task[], rawQuery: string): SearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const idScore = referenceScorer(query);
  const urlScore = referenceScorer(query, 'url');
  const results: SearchResult[] = [];
  for (const task of tasks) {
    if (isMainAgentTask(task) && (query === 'ceo' || query === 'main')) {
      results.push({
        type: 'task', title: task.title, snippet: 'CEO (main agent)', taskId: task.id,
        score: 0.99, matchField: 'org_name',
      });
    }
    // No list of the candidates: this runs for every task of the store on every search.
    let best: { field: 'id' | 'session_id' | 'external_url'; value: string; score: number } | undefined;
    const consider = (field: 'id' | 'session_id' | 'external_url', value: string | undefined): void => {
      const score = field === 'external_url' ? urlScore(value) : idScore(value);
      if (value && score > (best?.score ?? 0)) best = { field, value, score };
    };
    consider('id', task.id);
    consider('session_id', task.session_id);
    for (const value of task.session_ids ?? []) consider('session_id', value);
    consider('session_id', task.plan_session_id);
    consider('session_id', task.exec_session_id);
    consider('external_url', task.external_url);
    if (!best) continue;

    results.push({
      type: 'task',
      title: task.title,
      snippet: extractSnippet(best.value, rawQuery),
      taskId: task.id,
      ...(best.field === 'session_id' ? { sessionId: best.value } : {}),
      parentTaskId: task.parent_task_id,
      score: best.score,
      matchField: best.field,
    });
  }

  return results.sort((a, b) => b.score - a.score);
}

export function searchSessionReferences(
  sessions: ReadonlyArray<Readonly<SessionRecord>>,
  rawQuery: string,
): SearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const scoreOf = referenceScorer(query);
  const refOf = (session: Readonly<SessionRecord>): SearchResult | null => {
    const idScore = scoreOf(session.claudeSessionId);
    if (idScore > 0) {
      return {
        type: 'session',
        title: session.title || session.claudeSessionId,
        snippet: session.claudeSessionId,
        sessionId: session.claudeSessionId,
        ...(session.taskId ? { taskId: session.taskId } : {}),
        score: idScore,
        matchField: 'session_id',
      };
    }
    // Commit SHA lane (2026-08-15 star incident): commitShas is the
    // structured commit→session→task link the indexer backfills. A pasted
    // SHA must resolve deterministically — as an embedding input it is
    // noise, and BM25 ranked the right session #7. Prefix match both ways
    // (7-char short SHA query vs 40-char stored, and vice versa).
    for (const sha of session.commitShas ?? []) {
      const score = scoreOf(sha)
        || (query.length >= MIN_PARTIAL_REFERENCE_LENGTH && sha.startsWith(query) ? 0.99 : 0)
        || (sha.length >= 7 && query.startsWith(sha) && /^[0-9a-f]+$/.test(query) ? 0.99 : 0);
      if (score > 0) {
        return {
          type: 'session',
          title: session.title || session.claudeSessionId,
          snippet: `commit ${sha}`,
          sessionId: session.claudeSessionId,
          ...(session.taskId ? { taskId: session.taskId } : {}),
          score,
          matchField: 'commit_sha',
        };
      }
    }
    return null;
  };
  const results: SearchResult[] = [];
  for (const session of sessions) {
    const result = refOf(session);
    if (result) results.push(result);
  }
  return results.sort((a, b) => b.score - a.score);
}

/**
 * Resolve a copied session reference back to its owning task from the
 * authoritative SessionRecord.taskId relation. This repairs discovery for
 * legacy or partially-linked tasks whose session slot/history fields are empty.
 */
export function searchSessionTaskReferences(
  tasks: readonly Task[],
  sessions: ReadonlyArray<Readonly<SessionRecord>>,
  rawQuery: string,
  sessionHits: readonly SearchResult[] = searchSessionReferences(sessions, rawQuery),
): SearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  if (sessionHits.length === 0) return [];
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const bestByTask = new Map<string, SearchResult>();
  // Reuse the id + commit-SHA reference lanes: a hit on EITHER resolves to the
  // owning task, so "which task made commit X?" is a one-hop lookup.
  for (const hit of sessionHits) {
    const session = sessions.find((s) => s.claudeSessionId === hit.sessionId);
    if (!session?.taskId) continue;
    const task = tasksById.get(session.taskId);
    if (!task) continue;

    const existing = bestByTask.get(task.id);
    if (existing && existing.score >= hit.score) continue;
    bestByTask.set(task.id, {
      type: 'task',
      title: task.title,
      snippet: hit.snippet,
      taskId: task.id,
      sessionId: session.claudeSessionId,
      parentTaskId: task.parent_task_id,
      score: hit.score,
      matchField: hit.matchField,
    });
  }

  return [...bestByTask.values()].sort((a, b) => b.score - a.score);
}

/**
 * Resolve task IDs, task URLs, and task-owning session IDs consistently across
 * HTTP and agent search. SessionRecord.taskId wins over stale task-side links.
 */
export function searchTaskAndSessionReferences(
  tasks: readonly Task[],
  sessions: ReadonlyArray<Readonly<SessionRecord>>,
  rawQuery: string,
  sessionHits: readonly SearchResult[] = searchSessionReferences(sessions, rawQuery),
): SearchResult[] {
  const taskReferences = searchTaskReferences(tasks, rawQuery);
  const sessionOwners = searchSessionTaskReferences(tasks, sessions, rawQuery, sessionHits);
  const authoritativeSessionIds = new Set(
    sessionOwners
      .map((result) => result.sessionId?.toLowerCase())
      .filter((sessionId): sessionId is string => Boolean(sessionId)),
  );
  const merged = [
    ...taskReferences.filter((result) =>
      result.matchField !== 'session_id'
      || !result.sessionId
      || !authoritativeSessionIds.has(result.sessionId.toLowerCase())),
    ...sessionOwners,
  ];

  const bestByTask = new Map<string, SearchResult>();
  for (const result of merged) {
    if (!result.taskId) continue;
    const existing = bestByTask.get(result.taskId);
    if (!existing || result.score > existing.score) {
      bestByTask.set(result.taskId, result);
    }
  }
  return [...bestByTask.values()].sort((a, b) => b.score - a.score);
}

// ── query-result memo ──

/**
 * Short-TTL memo in front of search().
 *
 * One /api/search is not one search: it fans out into three hybrid lanes plus a
 * full task + session store read, and identical queries arrive in bursts —
 * the AI-search child re-asks the same question while it reasons, the browser
 * re-issues on focus/mount, and a human editing a query re-submits prefixes it
 * already sent. Measured on the live server under load (2026-08-30): the same
 * query repeated back-to-back cost 1.08s and 1.37s after a 4.5s cold run, i.e.
 * the repeat paid full price for an answer that had not changed.
 *
 * 20s, not minutes: the index is written continuously (event-bus upserts debounce
 * at 2s), so a memo long enough to matter for a burst is still short enough that
 * a task created mid-session shows up in the next search a human would notice.
 */
export const SEARCH_RESULT_CACHE_TTL_MS = 20_000;
export const SEARCH_RESULT_CACHE_CAP = 100;

export interface TtlLru<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
  clear(): void;
  /** Drop every entry whose key `drop` names. */
  deleteWhere(drop: (key: string) => boolean): void;
  readonly size: number;
}

/**
 * Insertion-ordered Map as a TTL+LRU: `get` re-inserts (youngest end) but never
 * refreshes the stamp — a hot key must still go stale on schedule, otherwise a
 * repeatedly-queried term could serve a minutes-old answer forever.
 */
export function createTtlLru<V>(
  options: { ttlMs: number; cap: number; now?: () => number },
): TtlLru<V> {
  const now = options.now ?? Date.now;
  const entries = new Map<string, { value: V; at: number }>();
  const evictOldest = () => {
    for (const oldest of entries.keys()) { entries.delete(oldest); break; }
  };
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (now() - hit.at >= options.ttlMs) {
        entries.delete(key);
        return undefined;
      }
      entries.delete(key);
      entries.set(key, hit);
      return hit.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, at: now() });
      while (entries.size > options.cap) evictOldest();
    },
    clear() { entries.clear(); },
    deleteWhere(drop) {
      for (const key of [...entries.keys()]) if (drop(key)) entries.delete(key);
    },
    get size() { return entries.size; },
  };
}

const resultCache = createTtlLru<SearchResult[]>({
  ttlMs: SEARCH_RESULT_CACHE_TTL_MS,
  cap: SEARCH_RESULT_CACHE_CAP,
});

/** Test hook / safety valve; the bus subscriber below calls it on every write. */
export function clearSearchResultCache(): void {
  resultCache.clear();
}

/** Whether a cache key's type set holds `thread` (searchResultCacheKey's middle field). */
export function cacheKeyHasThreads(key: string): boolean {
  return (key.split('\u0000')[1] ?? '').split(',').includes('thread');
}

/**
 * Thread writes reach the thread index with no bus event of their own: the index's sync tells
 * (search/thread-index-written.ts) once its documents are written, and only the answers that hold
 * thread rows go; a search of tasks alone keeps its memo. The count stops a search that was running
 * across the write from storing what it read before it.
 */
let threadIndexWrites = 0;
onThreadIndexWritten(() => {
  threadIndexWrites++;
  resultCache.deleteWhere(cacheKeyHasThreads);
});

/**
 * Writes that change what a search would return. Without invalidation the memo's
 * own 20s TTL IS the staleness window, and that window is user-visible: the memo
 * also fronts the frozen `/api/v1/search` the iOS app calls, whose global section
 * renders ONLY server hits (the web TodoPanel hides the same gap behind its own
 * client-side substring match). Create a task, search its exact title within 20s,
 * and the memoized pre-create answer comes back even though the index has it.
 *
 * These are exactly the events the search-v2 indexer syncs on (src/core/search/
 * wiring.ts), so a clear here can never run ahead of the index. A whole-cache
 * clear is the right granularity at cap 100 — the entries are keyed by query text,
 * so there is no way to tell which of them a given task/session could appear in.
 */
const CACHE_INVALIDATING_EVENTS: readonly string[] = [
  EventNames.TASK_CREATED,
  EventNames.TASK_UPDATED,
  EventNames.TASK_COMPLETED,
  EventNames.TASK_DELETED,
  EventNames.SESSION_STARTED,
  EventNames.SESSION_CONTENT_UPDATED,
  EventNames.SESSION_RESULT,
  EventNames.SESSION_ERROR,
  EventNames.SESSION_DELETED,
  // His touch reorders equally covering matches (RECENT_TOUCH_BOOST_MS).
  'recent:changed',
];

let resultCacheInvalidationBound = false;

/**
 * Bound lazily, the first time an answer is actually memoized: importing this
 * module must not register a bus subscriber in a process that only ever reads
 * (CLI, agent tools), and a process with the memo off needs no invalidation.
 * `interest` keeps the subscriber from being woken by streaming events.
 */
function bindResultCacheInvalidation(): void {
  if (resultCacheInvalidationBound) return;
  resultCacheInvalidationBound = true;
  try {
    bus.subscribe(
      'search-result-cache',
      (event) => { if (CACHE_INVALIDATING_EVENTS.includes(event.name)) resultCache.clear(); },
      { global: true, interest: [...CACHE_INVALIDATING_EVENTS] },
    );
    // A task opened in a window lands in ui-prefs with no bus event, and it reorders ties
    // (recentTouchesForSearch).
    void import('../web/routes/ui-prefs.js')
      .then(({ onUiPrefsWritten }) => { onUiPrefsWritten(() => resultCache.clear()); })
      .catch(() => { /* same hygiene */ });
  } catch { /* invalidation is hygiene — never break search over it */ }
}

/**
 * Cache key. Case is PRESERVED on purpose: the query reaches FTS tokenization
 * and snippet extraction, so 'CDK' and 'cdk' are not provably the same request.
 * Whitespace collapse IS provably safe (every lane splits on /\s+/ anyway).
 */
export function searchResultCacheKey(
  query: string,
  types: ReadonlyArray<string>,
  limit: number,
  threadsWithin?: ReadonlyArray<string>,
): string {
  // A thread scope rides the first field, only when given: `<limit> within <scope>`. The limit alone
  // is a number (never a space), and a scope item holds no NUL (thread-docs.ts SCOPE_ITEM), so no
  // query, whatever it holds, makes an unscoped key equal to a scoped one; every other key reads as it did.
  const head = threadsWithin ? `${limit} within ${[...threadsWithin].sort().join(',')}` : `${limit}`;
  return `${head}\u0000${[...types].sort().join(',')}\u0000${query.trim().replace(/\s+/g, ' ')}`;
}

function resultCacheEnabled(): boolean {
  const flag = process.env.WALNUT_SEARCH_RESULT_CACHE;
  if (flag === '1') return true;
  if (flag === '0') return false;
  // OFF by default under vitest: the suite mutates its mocked stores between
  // two identical queries (and asserts a THROW on the second), so a memo would
  // serve the previous test's answer. Tests that want it set the flag.
  return !process.env.VITEST && process.env.NODE_ENV !== 'test';
}

// ── Main search function ──

export async function search(
  query: string,
  options: SearchOptions = {},
): Promise<SearchResult[]> {
  const types = options.types ?? DEFAULT_SEARCH_TYPES;
  const limit = options.limit ?? 20;
  // Metric per lane combo (bounded: a handful of type sets exist in the UI).
  const laneLabel = types.slice().sort().join(',');
  // Timed by hand, not via timed(): a memo hit and a real search differ by two
  // orders of magnitude, so ONE unlabelled series would go bimodal and
  // search.global p50/p90 would sink as the hit rate climbs — hiding a real
  // regression in the miss path. timed() takes its labels up front, and the
  // hit/miss decision only exists inside the measured block, hence `cached`
  // as a label here ('off' = memo disabled, so the label stays bounded at 3).
  const startedAt = performance.now();
  let cached: 'hit' | 'miss' | 'off' = 'off';
  let failed = false;
  try {
    // Memo INSIDE the timer: a cache hit is still an /api/search latency, and
    // hiding it would make search.global look better than the app feels.
    const memoable = resultCacheEnabled() && query.trim().length > 0;
    const key = memoable ? searchResultCacheKey(query, types, limit, options.threadsWithin) : '';
    if (memoable) {
      const hit = resultCache.get(key);
      if (hit) {
        cached = 'hit';
        count('search.result_cache', 1, { result: 'hit' });
        // Defensive copy: callers decorate rows in place (score penalties,
        // isAutoExpanded, slim-mode enrichment), and a memo that hands out its
        // own array would accumulate every caller's edits.
        return hit.map((row) => ({ ...row }));
      }
      cached = 'miss';
      count('search.result_cache', 1, { result: 'miss' });
    }
    const run: SearchRun = { semanticIncomplete: false };
    const threadWritesBefore = threadIndexWrites;
    const results = await searchInner(query, options, run);
    const threadsMoved = types.includes('thread') && threadIndexWrites !== threadWritesBefore;
    // Store the copy, hand out the fresh array (nothing else references it yet).
    // Never an answer a lane gave without its semantic half (a timeout, or a
    // cold model still loading): its embedding is still being computed and
    // lands in the embedder's cache, so the next identical search (the AI
    // search's seed after the list's, a second look) gets the real answer
    // instead of this one replayed for the memo's lifetime. Decided by the
    // lane's own report, not by its hits: a paraphrase with no keyword overlap
    // comes back EMPTY from a cold lane, and that empty list was memoized
    // (measured 2026-10-03: 0 results for 20 s, then 5 once the worker was warm).
    // Nor an answer whose caller asked for no semantic wait (`semanticWaitMs=0`):
    // that caller chose keyword order, and the next one, under the same key, did not.
    const askedNoWait = options.semanticDeadlineMs !== undefined && options.semanticDeadlineMs <= 0;
    if (memoable && !run.semanticIncomplete && !askedNoWait && !threadsMoved) {
      bindResultCacheInvalidation();
      resultCache.set(key, results.map((row) => ({ ...row })));
    }
    return results;
  } catch (err) {
    // A request the browser dropped is no search failure.
    failed = !options.signal?.aborted;
    throw err;
  } finally {
    const labels = { types: laneLabel, cached };
    observe('search.global', performance.now() - startedAt, labels);
    if (failed) count('search.global.error', 1, labels);
  }
}

/**
 * Lazy loader for the v2 lane, plus one-time registration of the hybrid
 * library's timing observer.
 *
 * Dynamic import on purpose: a static one would drag better-sqlite3 (and the
 * embed worker chain) into every consumer of this module — CLI, agent tools,
 * and the WALNUT_DISABLE_SEARCH=1 keyword-only path that must never touch it.
 * The library cannot import walnut's metrics registry (it is a standalone
 * directory, gated by tests/lib/hybrid-search-boundary.test.ts), so the host
 * registers a callback and owns where the numbers land.
 */
let hybridObserverInstalled = false;
async function loadSearchV2Lane() {
  const [wiring, lib] = await Promise.all([
    import('./search/wiring.js'),
    import('../lib/hybrid-search/index.js'),
  ]);
  if (!hybridObserverInstalled) {
    hybridObserverInstalled = true;
    lib.setQuerySegmentObserver(publishHybridSegments);
  }
  return wiring.searchV2Lane;
}

/** Label values are fixed enum strings (5 semantic states x 4 embed sources at
 *  most) — the registry caps at 500 series process-wide. */
function publishHybridSegments(seg: QuerySegments): void {
  observe('search.hybrid.keyword_ms', seg.keywordMs);
  observe('search.hybrid.embed_ms', seg.embedMs);
  observe('search.hybrid.rescore_ms', seg.rescoreMs);
  observe('search.hybrid.total_ms', seg.totalMs);
  count('search.hybrid.query', 1, { semantic: seg.semantic, embed: seg.embedSource });
}

/**
 * Default search lanes when the caller doesn't pick.
 *
 * Sessions are IN by default (2026-08-15): "which task retired the star
 * system?" was unanswerable through every search front door because the
 * transcript content — the only place the answer lived — sat in a session
 * index no default query ever consulted. Task titles/summaries routinely
 * under-describe what actually happened (fork-inherited titles, one summary
 * field overwritten by later topics); the transcript is the ground truth, so
 * the default must include it.
 */
export const DEFAULT_SEARCH_TYPES: ReadonlyArray<SearchType> = ['task', 'memory', 'session'];

/** How long a touch of his lifts a task among equally covering matches (search merge). */
/** His words per task (user-asks), kept until a message is filed anywhere (taskSearchGeneration)
 *  or for PERSON_WORDS_TTL_MS. */
const PERSON_WORDS_TTL_MS = 60_000;
const PERSON_WORDS_MEMO_MAX = 2_000;
const personWordsMemo = new Map<string, { at: number; generation: number; words: string }>();

/**
 * His own words in each of `taskIds` he wrote in, with what the index stores of the task's meta
 * (the right spellings of what he mistyped, its project and tags): the text whose query terms count
 * in full toward a task row's coverage. The index keeps his words in the note, where a task with a
 * summary gets half credit for a term (noteOnlyCoverage, meant for long agent notes); his words
 * name his task, and with half credit a search for them ranked it 79th and hid its row (a two-word
 * search, 2026-11-19). Counted here and not by moving them in the index: in meta the body
 * coverage of a descriptive query cannot see them, and in both places the extra weight moved other
 * searches (scripts/search-robustness-eval.mjs). Only the rows of this search are read.
 */
async function personTextForSearch(taskIds: readonly string[], signal?: AbortSignal): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const [{ taskSearchGeneration }, { readPersonWords }, { getSearchV2Index }] = await Promise.all([
      import('./search/task-requeue.js'),
      import('./sessions/user-asks.js'),
      import('./search/wiring.js'),
    ]);
    const generation = taskSearchGeneration();
    const now = Date.now();
    if (personWordsMemo.size > PERSON_WORDS_MEMO_MAX) personWordsMemo.clear();
    const index = getSearchV2Index();
    const written: Array<{ taskId: string; words: string }> = [];
    for (const taskId of new Set(taskIds)) {
      let hit = personWordsMemo.get(taskId);
      if (!hit || hit.generation !== generation || now - hit.at > PERSON_WORDS_TTL_MS) {
        hit = { at: now, generation, words: await readPersonWords(taskId) };
        personWordsMemo.set(taskId, hit);
      }
      if (hit.words) written.push({ taskId, words: hit.words });
    }
    // Their metas in one read on the index's search worker, never on the loop; none when it cannot answer.
    let docs: Array<{ meta: string } | null> = [];
    try { docs = written.length > 0 ? await index.getDocs(written.map((w) => ({ kind: 'task', ref: w.taskId })), { signal }) : []; } catch { /* closed, or the worker could not answer */ }
    written.forEach((w, i) => out.set(w.taskId, `${w.words}\n${docs[i]?.meta ?? ''}`.toLowerCase()));
  } catch {
    // No words or no index: coverage stays the index's.
  }
  return out;
}

/** Rows the index lane hands the merge at least: the web's and the phone's own limit. */
export const HYBRID_CANDIDATE_FLOOR = 80;

export const RECENT_TOUCH_BOOST_MS = 3 * 24 * 3600_000;

/** His Recent touches (task id -> ms); empty without the web layer or on a read failure. */
async function recentTouchesForSearch(): Promise<Map<string, number>> {
  try {
    const { readRecentTouches } = await import('../web/routes/ui-prefs.js');
    return await readRecentTouches();
  } catch {
    return new Map();
  }
}

/** What searchInner learned beyond its rows. */
interface SearchRun {
  /** Some hybrid lane answered without its semantic half: the query embedding
   *  missed its deadline (a cold worker loads the model in the background), or
   *  no candidate had vectors yet. */
  semanticIncomplete: boolean;
}

/** Semantic states after which an answer may change within seconds on its own. */
const INCOMPLETE_SEMANTIC = new Set(['timeout', 'cold']);

async function searchInner(
  query: string,
  options: SearchOptions = {},
  run: SearchRun = { semanticIncomplete: false },
): Promise<SearchResult[]> {
  const limit = options.limit ?? 20;
  const types = options.types ?? DEFAULT_SEARCH_TYPES;

  // Every lane sees the half-width text (see foldWidth), not just the index's.
  const normalizedQuery = foldWidth(query).trim();
  if (normalizedQuery.length === 0) return [];

  const results: SearchResult[] = [];
  let laneFailure: unknown;
  /** The request was dropped: a lane's failure is that, and no fallback runs for it. */
  const dropped = (): boolean => options.signal?.aborted === true;
  /** The index's search worker did not answer a lane in time (or cannot start): the lanes after it
   *  in this request take their fallback at once rather than wait a deadline each. */
  let workerMissed: unknown;
  const oneLane = async (kinds: readonly string[], scaleKinds?: readonly string[]) => {
    if (dropped()) throw options.signal!.reason;
    if (workerMissed) throw workerMissed;
    const searchV2Lane = await loadSearchV2Lane();
    try {
      return await searchV2Lane(normalizedQuery, {
        ...(options.signal ? { signal: options.signal } : {}),
        kinds: [...kinds],
        ...(scaleKinds ? { scaleKinds: [...scaleKinds] } : {}),
        // The merge reorders the lane's rows (coverage tiers, his own words, his Recent touches),
        // so it reads the same candidates whatever the caller's limit and cuts after: with the lane
        // cut at limit 3, the task he wrote in never reached the merge that ranks it first, while
        // the web's and the phone's limit 80 found it (2026-11-19).
        limit: Math.max(limit, HYBRID_CANDIDATE_FLOOR),
        semanticDeadlineMs: options.semanticDeadlineMs,
        onSemantic: (state) => { if (INCOMPLETE_SEMANTIC.has(state)) run.semanticIncomplete = true; },
      });
    } catch (err) {
      // search-reader.ts SearchWorkerError, by name: a static import would load the index here.
      const reason = (err as { name?: string; reason?: string } | null)?.name === 'SearchWorkerError' ? (err as { reason?: string }).reason : undefined;
      if (reason === 'late' || reason === 'unavailable') workerMissed = err;
      throw err;
    }
  };
  // WALNUT_DISABLE_SEARCH=1 (and a cloud replica without its copy of the
  // primary's index): no index exists — the task and session lanes degrade to
  // the in-process BM25 scorers, memory is skipped. Keyword-only, but never a
  // dead end. A replica whose copy is ready searches it like the primary.
  const searchEnabled =
    process.env.WALNUT_DISABLE_SEARCH !== '1'
    && (!isFollower() || companionSearchReady());
  // v2's coverage component is a share of ITS tokenization of the query, each
  // term weighted by rarity; the merge below counts in contentQueryTerms units.
  // Scale the share to that count, unrounded: rounding first would bucket a
  // row twice, and the weighting is the point (a row holding the rare words of
  // "where is the cook rice task" is most of the way there).
  const mergeTermCount = contentQueryTerms(normalizedQuery).length;
  const v2CoveredHits = (coverageFrac: number): number | undefined =>
    mergeTermCount > 1
      ? Math.min(mergeTermCount, coverageFrac * mergeTermCount)
      : undefined;
  // One row per task (and per session) survives the lanes: the first to find
  // it. When that is the title lane, which sees only the title, the row lost
  // what the index lane saw in the whole document: its coverage, so the task
  // sank below every transcript that mentions all the terms somewhere
  // (2026-09-28: a task whose title held 3 of 4 query terms and whose note held
  // the 4th ranked 29th); its score, so a long title's weak F1 replaced a
  // stronger index score and being found twice ranked the task LOWER than being
  // found once; and its snippet, so the row showed only its title and the panel
  // folded it into "Related" for not showing the query. The dropped duplicate
  // hands all three over: a second lane can only add evidence.
  const indexCoverage = new Map<SearchResult, number>();
  /** Task rows whose document holds every query word somewhere, whatever its coverage counts them at. */
  const holdsEveryWord = new Set<SearchResult>();
  /** The part of an index row's score that its cosine gave. A title is matched by its words alone, so its
   *  score takes this on top: without it a task named "<Product> Website" fell from 2nd to 36th for
   *  its own name once the search by meaning answered, for every other row had it. */
  const cosineOf = new Map<SearchResult, number>();
  const fromIndex = (row: SearchResult, hit: SearchV2Hit): void => {
    if (hit.components.cosineAdded) cosineOf.set(row, hit.kindWeight * hit.components.cosineAdded);
  };
  const mergeDuplicate = (
    kept: SearchResult,
    dup: { coveredTermHits?: number; snippet: string; score: number },
  ): void => {
    if (dup.coveredTermHits !== undefined) {
      indexCoverage.set(kept, Math.max(indexCoverage.get(kept) ?? 0, dup.coveredTermHits));
    }
    // Both lane scales are normalized to the same band (see titleMatchScore).
    if (dup.score > kept.score) kept.score = dup.score;
    // A title-lane snippet is the title itself; a document window says more.
    const words = kept.matchField === 'title' ? dup.snippet : '';
    if (words) kept.snippet = words;
  };

  // Tasks loaded lazily — only when needed for BM25 fallback or child expansion.
  // Timed because the whole-store read is a peer of the hybrid lanes in this
  // request's budget: without its own series, a tail spent in the task store
  // looks identical to a tail spent in the index.
  // Both are the stores' own rows, read only (search reads fields and builds its own result rows):
  // a copy of every row per search was a top whole-store copier in a 2 GB burst (2026-12-15).
  let tasks: readonly Task[] | null = null;
  async function getTasks(): Promise<readonly Task[]> {
    if (!tasks) {
      tasks = await timed('search.stores.tasks', () => taskStoreSnapshot());
    }
    return tasks;
  }

  let sessions: ReadonlyArray<Readonly<SessionRecord>> | null = null;
  async function getSessions(): Promise<ReadonlyArray<Readonly<SessionRecord>>> {
    if (!sessions) {
      sessions = await timed('search.stores.sessions', () => sessionRowsWhere(() => true));
    }
    return sessions;
  }

  // ── id lane ──
  // A pasted id is a LOOKUP: answer it from the stores, ahead of every scoring
  // leg, so no embedder warms and no fuzzy score can displace it. Handles whole
  // ids AND prefixes, decorated or bare (see search/id-lookup.ts). A miss falls
  // through to the ranked legs untouched, so a word that merely looks id-shaped
  // loses nothing.
  const idQuery = parseIdQuery(normalizedQuery);
  if (idQuery) {
    // Tasks first; the session store is read only when the needle could BE a
    // session id (hex + dashes) and nothing matched — a task-id lookup, or a
    // long prose word that merely passed the shape gate, must not pay for it.
    let idMatches = types.includes('task')
      ? matchIdQuery(idQuery, { tasks: await getTasks() })
      : [];
    if (idMatches.length === 0 && idQuery.sessionShaped) {
      idMatches = matchIdQuery(idQuery, { sessions: await getSessions() });
    }
    const idRows: SearchResult[] = [];
    const seenIdRows = new Set<string>();
    // Built once, and only when a session match actually needs an owner join.
    let taskById: Map<string, Task> | null = null;
    const ownerOf = async (taskId: string): Promise<Task | undefined> => {
      if (!types.includes('task')) return undefined;
      taskById ??= new Map((await getTasks()).map((t) => [t.id, t]));
      return taskById.get(taskId);
    };
    for (const match of idMatches) {
      // A session id answers "which TASK did this?" whenever the record names
      // an owner — same rule as the reference lanes below.
      const owner = match.session?.taskId
        ? await ownerOf(match.session.taskId)
        : match.task;
      const row: SearchResult | null =
        owner && types.includes('task')
          ? {
            type: 'task', title: owner.title, snippet: match.value, taskId: owner.id,
            parentTaskId: owner.parent_task_id,
            ...(match.session ? { sessionId: match.session.claudeSessionId } : {}),
            score: match.score, matchField: match.matchField,
          }
          : match.session && types.includes('session')
            ? {
              type: 'session',
              title: match.session.title || match.session.claudeSessionId,
              snippet: match.value, sessionId: match.session.claudeSessionId,
              score: match.score, matchField: 'session_id',
            }
            : null;
      const key = row?.taskId ?? row?.sessionId;
      if (!row || !key || seenIdRows.has(key)) continue;
      seenIdRows.add(key);
      idRows.push(row);
    }
    count('search.id_lane', 1, {
      result: idRows.length === 0 ? 'miss'
        : idRows.length > 1 ? 'ambiguous'
        : idMatches[0].score === 1 ? 'exact' : 'prefix',
    });
    if (idRows.length > 0) {
      log.agent.debug('search id lane resolved', {
        query: normalizedQuery, needle: idQuery.needle, matches: idRows.length,
        taskIds: idRows.map((r) => r.taskId).filter(Boolean),
      });
      return idRows.slice(0, limit);
    }
  }

  // Exact copied references are navigation commands, not semantic queries.
  // Resolve them before the index lanes so unrelated high-similarity content
  // cannot displace or surround the authoritative target. Still needed beside
  // the id lane above: this one also resolves exact `external_url` hits and
  // exact ids in a FOREIGN format (sync-plugin GUIDs, imported ids) that the
  // id lane's base36 shape check deliberately refuses to guess at.
  // Both lists are the reference rows of the lanes below too, when none is exact.
  const sessionReferences = types.includes('task') || types.includes('session')
    ? searchSessionReferences(await getSessions(), normalizedQuery)
    : [];
  const taskReferences = types.includes('task')
    ? searchTaskAndSessionReferences(await getTasks(), await getSessions(), normalizedQuery, sessionReferences)
    : [];
  if (types.includes('task')) {
    const exactTasks = taskReferences.filter((result) => result.score === 1);
    if (exactTasks.length > 0) {
      return exactTasks.slice(0, limit);
    }
  }
  if (types.includes('session')) {
    const exactSessions = sessionReferences.filter((result) => result.score === 1);
    if (exactSessions.length > 0) return exactSessions.slice(0, limit);
  }

  const hybridLane = await mergedLanes(searchEnabled ? types : [], oneLane);

  // The index holds no probe's row (isLedgerJunk, serializers.ts), but the title lanes read the stores,
  // so "Red crane echo test" took the page of "crane test". A real task can wear such a title
  // too ("fix the deploy smoke test") and the title lane is then all that finds it: these rows sink
  // below what covers the query as well, never out of the answer, unless the query is their title.
  const probeRows = new Set<SearchResult>();
  const titleRow = (row: SearchResult, project: string | undefined): SearchResult => {
    if (row.score < 1 && isLedgerJunk({ project: project ?? '', title: row.title })) probeRows.add(row);
    return row;
  };

  // Task search: deterministic references take precedence over the hybrid
  // index's ranking. The index carries human-readable task content, not opaque
  // IDs, so an identifier hit should not trigger semantic noise.
  if (types.includes('task')) {
    const taskResults: SearchResult[] = [];
    const keptByTaskId = new Map<string, SearchResult>();
    /** The row that stays: `result`, or the one an earlier lane found for its task. */
    const appendTaskResult = (result: SearchResult): SearchResult => {
      const kept = result.taskId ? keptByTaskId.get(result.taskId) : undefined;
      if (kept) {
        mergeDuplicate(kept, result);
        return kept;
      }
      if (result.taskId) keptByTaskId.set(result.taskId, result);
      taskResults.push(result);
      return result;
    };

    const allTasks = await getTasks();
    for (const result of taskReferences) {
      appendTaskResult(result);
    }

    // Title-paraphrase lane (see titleMatchScore). Runs before the index lane
    // so a task whose title the user is clearly rewording can't be displaced
    // by semantically-adjacent noise.
    // The title lane reads LIVE task rows, so it bypasses every exclusion the
    // index serializer applies. Without this filter an AI-search artifact still
    // surfaces here — titled with the user's exact query — even though it is
    // correctly absent from search.sqlite.
    const taskTitleHits = titleHits(allTasks, normalizedQuery)
      .filter((h) => !isSearchArtifact(h.row))
      .slice(0, TITLE_LANE_MAX_ROWS);
    for (const h of taskTitleHits) {
      appendTaskResult(titleRow({
        type: 'task',
        title: h.row.title,
        snippet: extractSnippet(h.row.title, normalizedQuery),
        taskId: h.row.id,
        parentTaskId: h.row.parent_task_id,
        score: h.score,
        matchField: 'title',
      }, h.row.project));
    }

    // Exact references returned above. Partial references remain pinned first,
    // but still merge semantic matches instead of suppressing the whole result set.
    if (!searchEnabled) {
      for (const result of bm25ScoreTasks(allTasks, normalizedQuery)) {
        appendTaskResult(result);
      }
    } else try {
      for (const hit of hybridLane('task')) {
        const row = appendTaskResult(withSnippet({
          type: 'task',
          title: hit.title,
          taskId: hit.ref,
          score: hit.score,
          matchField: 'task',
          coveredTermHits: v2CoveredHits(hit.components.coverage),
        }, hit.text, normalizedQuery));
        fromIndex(row, hit);
        if (hit.components.coverageAnywhere > 1 - 1e-9) holdsEveryWord.add(row);
      }
    } catch (err) {
      if (dropped()) throw err;
      // Index lane failed — fall back to BM25 keyword search.
      const msg = err instanceof Error ? err.message : String(err);
      log.agent.warn('hybrid task search failed — falling back to BM25 keyword search', { query: normalizedQuery, error: msg });
      laneFailure ??= err;
      for (const result of bm25ScoreTasks(allTasks, normalizedQuery)) {
        appendTaskResult(result);
      }
    }
    results.push(...taskResults);
  }

  // Session search: hybrid index over transcript-backed session docs.
  if (types.includes('session')) {
    results.push(...sessionReferences);

    // Title-paraphrase lane, session leg (same rationale as the task leg).
    const seenForTitle = new Set(results.map((r) => r.sessionId).filter(Boolean));
    // Same bypass as the task title lane, plus lane sessions: sessionToDoc drops
    // those, so a side thread wearing a "Side: <query>" label must not reappear
    // through this lane either.
    const reworded = titleHits(await getSessions(), normalizedQuery);
    const artifactTaskIds = new Set(
      reworded.length > 0 ? (await getTasks()).filter((t) => isSearchArtifact(t)).map((t) => t.id) : [],
    );
    const sessionTitleHits = reworded
      .filter(({ row: s }) => !isLaneSession(s) && !(s.taskId && artifactTaskIds.has(s.taskId))
        && !seenForTitle.has(s.claudeSessionId))
      .slice(0, TITLE_LANE_MAX_ROWS);
    for (const h of sessionTitleHits) {
      results.push(titleRow({
        type: 'session',
        title: h.row.title || h.row.claudeSessionId,
        snippet: extractSnippet(h.row.title ?? '', normalizedQuery),
        sessionId: h.row.claudeSessionId,
        ...(h.row.taskId ? { taskId: h.row.taskId } : {}),
        score: h.score,
        matchField: 'title',
      }, h.row.project));
    }
    // Dedup set for the lanes below: reference hits AND title-lane hits.
    const seenSessionIds = new Set(
      results.filter((r) => r.type === 'session' && r.sessionId).map((r) => r.sessionId),
    );
    if (!searchEnabled) {
      results.push(...bm25ScoreSessions(await getSessions(), normalizedQuery)
        .filter((result) => !seenSessionIds.has(result.sessionId)));
    } else try {
      // Join the owning task from the record so every session hit answers
      // "which task?" too (see the taskId note in bm25ScoreSessions). One
      // already-read session list, no per-hit I/O.
      const taskBySession = new Map(
        (await getSessions()).map((s) => [s.claudeSessionId, s.taskId]),
      );
      // A session this box holds no record of (the cloud companion searching
      // its copy of the primary's index) still names its task: the task copy
      // lists every session of every task. The record wins where there is one.
      if (isFollower()) {
        for (const t of await getTasks()) {
          for (const sid of [t.session_id, ...(t.session_ids ?? []), t.plan_session_id, t.exec_session_id]) {
            if (sid && !taskBySession.get(sid)) taskBySession.set(sid, t.id);
          }
        }
      }
      const keptSessionRows = new Map(
        results.filter((r) => r.type === 'session' && r.sessionId).map((r) => [r.sessionId!, r]),
      );
      for (const hit of hybridLane('session')) {
        if (seenSessionIds.has(hit.ref)) {
          const kept = keptSessionRows.get(hit.ref);
          if (kept) {
            mergeDuplicate(kept, {
              coveredTermHits: v2CoveredHits(hit.components.coverage),
              get snippet() { return extractSnippet(hit.text, normalizedQuery); },
              score: hit.score,
            });
            fromIndex(kept, hit);
          }
          continue;
        }
        const ownerTaskId = taskBySession.get(hit.ref);
        const row = withSnippet({
          type: 'session',
          title: hit.title || hit.ref,
          sessionId: hit.ref,
          ...(ownerTaskId ? { taskId: ownerTaskId } : {}),
          score: hit.score,
          matchField: 'session',
          coveredTermHits: v2CoveredHits(hit.components.coverage),
        }, hit.text, normalizedQuery);
        fromIndex(row, hit);
        results.push(row);
      }
    } catch (err) {
      if (dropped()) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      log.agent.warn('hybrid session search failed — falling back to metadata keyword search', {
        query: normalizedQuery,
        error: msg,
      });
      laneFailure ??= err;
      results.push(...bm25ScoreSessions(await getSessions(), normalizedQuery)
        .filter((result) => !seenSessionIds.has(result.sessionId)));
    }
  }

  // Memory search: the file-backed universe (memory + notes + skills) in one
  // index lane; matchField carries the v2 kind so callers can tell them apart.
  // No BM25 fallback here — with no index there is no file content in memory
  // to score, so the lane simply contributes nothing.
  if (types.includes('memory') && searchEnabled) {
    try {
      for (const hit of hybridLane('memory')) {
        const row = withSnippet({
          type: 'memory',
          title: hit.title,
          path: hit.ref,
          score: hit.score,
          matchField: hit.kind,
          coveredTermHits: v2CoveredHits(hit.components.coverage),
        }, hit.text, normalizedQuery);
        fromIndex(row, hit);
        results.push(row);
      }
    } catch (err) {
      if (dropped()) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      log.agent.warn('hybrid memory search failed — no memory results', { query: normalizedQuery, error: msg });
      laneFailure ??= err;
    }
  }

  // Thread search (experiment threads_search): one row per request of a thread, from the thread
  // index (search/thread-search-index.ts), never the shared one. Only when asked by type
  // (DEFAULT_SEARCH_TYPES leaves it out) and only while the switch is on. A follower holds no
  // thread index (its copy is of the shared index): it finds none, and the companion's console
  // asks the leader while it answers (web/routes/search.ts).
  if (types.includes('thread') && searchEnabled && !isFollower()) {
    try {
      // wiring.js lends the thread index its shared index as it loads (thread-search-index.ts).
      const [{ threadsSearchOn }, { threadSearchLane }] = await Promise.all([
        import('./search/threads-search-switch.js'),
        import('./search/thread-search-index.js'),
        import('./search/wiring.js'),
      ]);
      if (await threadsSearchOn()) {
        if (dropped()) throw options.signal!.reason;
        const lane = await threadSearchLane(normalizedQuery, {
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.threadsWithin ? { refPrefixes: threadScopePrefixes(options.threadsWithin) } : {}),
          limit: Math.max(limit, HYBRID_CANDIDATE_FLOOR),
          semanticDeadlineMs: options.semanticDeadlineMs,
          onSemantic: (state) => { if (INCOMPLETE_SEMANTIC.has(state)) run.semanticIncomplete = true; },
          onRecallPartial: () => {
            run.semanticIncomplete = true;
            options.onThreadsPartial?.();
          },
        });
        for (const hit of lane) {
          const thread = threadHitOf(hit.ref, hit.meta);
          if (!thread) continue;
          const row = withSnippet({
            type: 'thread',
            title: hit.title,
            taskId: thread.node,
            thread,
            score: hit.score,
            matchField: 'thread',
            coveredTermHits: v2CoveredHits(hit.components.coverage),
          }, hit.text, normalizedQuery);
          if (thread.mergedId) row.snippet = mergedSnippet(hit.text);
          fromIndex(row, hit);
          results.push(row);
        }
      }
    } catch (err) {
      if (dropped()) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      log.agent.warn('hybrid thread search failed — no thread results', { query: normalizedQuery, error: msg });
      laneFailure ??= err;
    }
  }

  // A total index outage must not look like an authoritative empty result. The
  // browser preserves its immediate local matches when this request fails.
  if (results.length === 0 && laneFailure) throw laneFailure;

  // What the title says of every row, whichever lane found it: the title lanes read tasks and sessions
  // alone, at most TITLE_LANE_MAX_ROWS of each, and a note named by the query earns as much.
  const titleScoreOf = titleScorer(normalizedQuery);
  const holdsNumbers = numberChecker(normalizedQuery);
  const taskById = results.some((r) => r.type === 'task') ? new Map((await getTasks()).map((t) => [t.id, t])) : undefined;
  for (const row of results) {
    const titled = titleScoreOf(row.title);
    if (titled > 0) {
      const cosine = cosineOf.get(row) ?? 0;
      // A title without a number the query names is about another one: no bonus.
      const bonus = holdsNumbers(row.title) ? TITLE_MATCH_BONUS : 0;
      row.score = Math.max(row.score - cosine, titled) + cosine + bonus;
    }
    // Liveness: a stale completed task sinks within its coverage tier. References are untouched in
    // practice: isReference sorts above score.
    const owner = row.type === 'task' && row.taskId ? taskById?.get(row.taskId) : undefined;
    if (owner) row.score += completedLivenessPenalty(owner);
  }

  const isReference = (result: SearchResult): boolean =>
    result.matchField === 'id'
    || result.matchField === 'session_id'
    || result.matchField === 'commit_sha'
    || result.matchField === 'org_name'
    || result.matchField === 'external_url';

  // Multi-term queries: rank by term coverage before per-lane score. The
  // reference, title, and index lanes score on different scales, so the merge
  // cannot compare raw scores across them — docs covering more of the query
  // are what a human means by a multi-term query, so coverage wins the merge.
  //
  // Graded (hits/terms), not all-or-nothing: on long queries even the best doc
  // usually misses a term or two, and a binary rule would silently never fire.
  // Buckets (×4, rounded) absorb one-term noise so near-ties fall through to
  // the score comparator. Widened from CJK-only to ALL multi-term queries
  // (2026-08-20 eval: English paraphrase queries were stuck at #4-#5 purely
  // because the merge sorted by scores from different scales). Stopword-free
  // terms so agent-phrased glue ("which…from…") doesn't dilute every
  // candidate's fraction equally except the right one's.
  const coverage = new Map<SearchResult, number>();
  {
    const terms = contentQueryTerms(normalizedQuery);
    if (terms.length > 1) {
      const personText = await personTextForSearch(
        results.flatMap((r) => (r.type === 'task' && r.taskId ? [r.taskId] : [])),
        options.signal,
      );
      for (const result of results) {
        // Whole-document hit count from the index lane when available; the
        // title+snippet scan is the fallback for lanes that never had the
        // body (references, title lane, BM25 fallback). The snippet is ONE
        // slice of a transcript and routinely misses terms the document
        // contains, which made coverage punish exactly the right docs.
        let hits = result.coveredTermHits;
        if (hits === undefined) {
          const haystack = `${result.title}\n${result.snippet}`.toLowerCase();
          hits = countTermsInText(haystack, terms);
        }
        hits = Math.max(hits, indexCoverage.get(result) ?? 0);
        const own = result.type === 'task' && result.taskId ? personText.get(result.taskId) : undefined;
        if (own) hits = Math.max(hits, countTermsInText(own, terms));
        coverage.set(result, Math.round((Math.min(hits, terms.length) / terms.length) * 4));
      }
    }
  }

  // Mega-doc guard on the coverage tiebreak: grab-bag docs (MEMORY.md, 40KB+
  // progress logs, whale transcripts) contain almost any term combination
  // SOMEWHERE, so raw coverage crowns them on every multi-term query. A
  // focused doc earning full coverage is signal; a junk drawer earning it is
  // base rate. Halve (floor) the coverage bucket of known grab-bag sources so
  // they still rank by score within their reduced tier but can't sweep the
  // page. Task docs and session docs are focused by construction (one task /
  // one session's work) and keep full credit.
  const GRAB_BAG_SOURCES = new Set([
    // Skill docs (SKILL.md + support files) are reference manuals: they
    // mention almost any term combination somewhere.
    'skill',
  ]);
  const effectiveCoverage = (r: SearchResult): number => {
    const c = coverage.get(r) ?? 0;
    return GRAB_BAG_SOURCES.has(r.matchField) || probeRows.has(r) ? Math.floor(c / 2) : c;
  };
  // A task's coverage is counted strictly: a word only its note holds counts half (noteOnlyCoverage),
  // so that tasks rank by what they are about. Every word of a transcript or a note counts whole, so a
  // task that holds them all sat a tier under each of those. Such a task sorts in the full tier when
  // its strict coverage is three quarters, by its score, which holds the difference.
  const FULL_TIER = 4;
  const nearlyFull = (r: SearchResult): boolean => holdsEveryWord.has(r) && effectiveCoverage(r) === FULL_TIER - 1;
  const sortTier = (r: SearchResult): number => (nearlyFull(r) ? FULL_TIER : effectiveCoverage(r));

  // Among equally covering matches of a query of several words, the task he touched lately
  // (created, opened or wrote in: his Recent list) comes first: "which task was I handling" is the
  // search he makes, and a generic two-word query (2026-11-19) matched dozens of older tasks as
  // fully. Never above a better-covering match, only task rows (not their sessions), and only for
  // touches of the last RECENT_TOUCH_BOOST_MS. A one-word query has no coverage buckets, so there
  // the touch would outrank every score: it stays out.
  const tieBreakByTouch = coverage.size > 0 && results.some((r) => r.type === 'task');
  const touched = tieBreakByTouch ? await recentTouchesForSearch() : new Map<string, number>();
  const touchedLately = (r: SearchResult): number => {
    const at = r.type === 'task' && r.taskId ? touched.get(r.taskId) : undefined;
    return at !== undefined && Date.now() - at <= RECENT_TOUCH_BOOST_MS && !nearlyFull(r) ? 1 : 0;
  };

  results.sort((a, b) =>
    Number(isReference(b)) - Number(isReference(a))
    || sortTier(b) - sortTier(a)
    || touchedLately(b) - touchedLately(a)
    || b.score - a.score);

  // Publish the coverage tier the sort used (a task's 3 sorted as a 4, see sortTier), so the
  // returned order is reproducible from the returned fields. Without this a reader sees a row
  // scoring 0.658 sitting below one scoring 0.279 and concludes the ranking is
  // arbitrary — which is how a correct top hit got skipped over by both a human
  // and an agent reading the same result list.
  for (const r of results) {
    const eff = effectiveCoverage(r);
    if (eff > 0 || r.coveredTermHits !== undefined) r.coveredTermHits = eff;
  }

  // Per-type floor on the merged page. Lane scores are not comparable across
  // types, so one prolific lane can legally fill the whole page and blank
  // out a lane the caller explicitly asked for. Guarantee each requested type
  // that HAS results at least a few visible rows; the remainder stays
  // score-ordered. floor = limit/(3×types), i.e. 2 rows/type at the default
  // limit 20 with 3 lanes — enough to surface the lane without distorting the
  // overall order. References are exempt (they outrank everything by design).
  // Counted over the three original lanes, so asking for threads too leaves the others' floor as it was.
  const perTypeFloor = Math.max(1, Math.floor(limit / (3 * Math.max(1, types.filter((t) => t !== 'thread').length))));
  // A plugin's own task (Task.plugin_only), and its sessions, are in no general search:
  // its plugin's view is where it lives. Dropped before the page is cut so it still fills.
  // Read only when a row names a task (the title lane has usually loaded them already).
  const hiddenTaskIds = results.some((r) => r.taskId)
    ? new Set((await getTasks()).filter((t) => t.plugin_only).map((t) => t.id))
    : new Set<string>();
  if (hiddenTaskIds.size > 0) {
    for (let i = results.length - 1; i >= 0; i--) {
      const id = results[i].taskId;
      if (id && hiddenTaskIds.has(id)) results.splice(i, 1);
    }
  }
  const sliced = results.slice(0, limit);
  if (types.length > 1) {
    for (const type of types) {
      const have = sliced.filter((r) => r.type === type).length;
      if (have >= perTypeFloor) continue;
      const candidates = results
        .slice(limit)
        .filter((r) => r.type === type)
        .slice(0, perTypeFloor - have);
      if (candidates.length === 0) continue;
      // Evict the lowest-scored rows of over-represented types (never a
      // reference row, never a row of a still-under-floor type).
      for (const candidate of candidates) {
        for (let i = sliced.length - 1; i >= 0; i--) {
          const row = sliced[i];
          if (isReference(row) || row.type === type) continue;
          const rowTypeCount = sliced.filter((r) => r.type === row.type).length;
          if (rowTypeCount <= perTypeFloor) continue;
          sliced.splice(i, 1);
          sliced.push(candidate);
          break;
        }
      }
    }
  }

  await cutSnippets(sliced);

  // Keep child task expansion for task results (lazy-loads tasks only if needed)
  if (types.includes('task')) {
    const allTasks = await getTasks();
    return expandChildTasks(sliced, allTasks);
  }
  return sliced;
}

/**
 * Auto-expand child tasks for matched parents.
 * For each parent task in results, inserts its children right after it
 * (if not already present). Children are marked with isAutoExpanded=true.
 * Accepts pre-loaded tasks to avoid redundant disk reads.
 */
export function expandChildTasks(results: SearchResult[], allTasks: readonly Task[]): SearchResult[] {
  // Collect parent task IDs (tasks that are NOT children themselves)
  const taskResults = results.filter((r) => r.type === 'task' && !r.parentTaskId);
  if (taskResults.length === 0) return results;

  const parentFullIds = taskResults.map((r) => r.taskId!);
  const existingIds = new Set(results.filter((r) => r.taskId).map((r) => r.taskId!));

  // parent_task_id may be a prefix — resolve to full parent ID via prefix match
  const childrenByParent = new Map<string, Task[]>();
  const allIds = new Set(allTasks.map((t) => t.id));
  for (const task of allTasks) {
    if (!task.parent_task_id || existingIds.has(task.id)) continue;
    // Match: task.parent_task_id names one of our parent full IDs (the whole id wins over a prefix)
    const ref = task.parent_task_id;
    const matchedParent = parentFullIds.find((pid) => refNamesId(ref, pid, allIds.has(ref)));
    if (matchedParent) {
      const children = childrenByParent.get(matchedParent) ?? [];
      children.push(task);
      childrenByParent.set(matchedParent, children);
    }
  }

  if (childrenByParent.size === 0) return results;

  // Insert children after their parent. Capped: expansion runs AFTER the
  // page is sliced, so every inserted child physically pushes real hits down
  // — a parent with 7 fork-children shoved the star-incident session from #4
  // to #11 (2026-08-20 eval). Two children signal "this task has sub-work";
  // the full fork family is one click away on the task itself.
  const MAX_EXPANDED_CHILDREN = 2;
  const expanded: SearchResult[] = [];
  for (const result of results) {
    expanded.push(result);
    if (result.type === 'task' && result.taskId && childrenByParent.has(result.taskId)) {
      const children = childrenByParent.get(result.taskId)!.slice(0, MAX_EXPANDED_CHILDREN);
      for (const child of children) {
        expanded.push({
          type: 'task',
          title: child.title,
          snippet: '',
          taskId: child.id,
          parentTaskId: child.parent_task_id,
          isAutoExpanded: true,
          score: result.score * 0.9,
          matchField: 'child',
        });
      }
    }
  }

  return expanded;
}
