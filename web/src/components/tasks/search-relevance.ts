/**
 * Home task-panel search: which hits lead and which fold away.
 *
 * The list has two lanes. The QUICK lane is a literal substring match on the
 * small metadata fields (title, project, tags), answered on every keystroke.
 * The SERVER lane arrives after a typing pause and adds hits from descriptions,
 * transcripts and the semantic index. The quick lane is usually what the user
 * wants, so its rows lead and never move; server hits only append.
 *
 * A server hit that shows the typed text in its own title or snippet is real
 * evidence. One that doesn't came from the semantic lane alone (look-alike
 * words, a shared digit): for a short token that can be most of the rows, and
 * many of them arriving at once would bury the literal results, so they fold
 * into one "Related (N)" row. Raw scores can't make this call: the lanes score
 * on different scales, and the noise score of a single query is not stable as
 * the index changes.
 */

export interface LiteralFields {
  title: string;
  project?: string;
  tags?: string[];
  org_role?: string;
}

/**
 * Full-width letters, digits and punctuation (a CJK input method in full-width
 * mode) folded to ASCII. Twin of `foldWidth` in src/lib/hybrid-search/tokenizer.ts,
 * which the server applies to the same query; tests/web/search-relevance.test.ts
 * pins the two together. Without it a full-width name matched no title here
 * while the server found it.
 */
export function foldWidth(text: string): string {
  return text.replace(/[\uff01-\uff5e\u3000]/g, (c) =>
    (c === '\u3000' ? ' ' : String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
}

export function taskMatchesCeoName(task: LiteralFields, lowerQuery: string): boolean {
  const query = foldWidth(lowerQuery);
  return task.org_role === 'main' && (query === 'ceo' || query === 'main');
}

/** The quick lane's test. `lowerQuery` is already trimmed and lowercased. */
export function taskMatchesLiterally(task: LiteralFields, lowerQuery: string): boolean {
  const query = foldWidth(lowerQuery);
  return taskMatchesCeoName(task, query) || task.title.toLowerCase().includes(query)
    || (task.project ?? '').toLowerCase().includes(query)
    || !!task.tags?.some((tag) => tag.toLowerCase().includes(query));
}

/** Server hits on an identifier answer exactly what was typed. */
const REFERENCE_FIELDS = new Set(['id', 'session_id', 'commit_sha', 'external_url', 'org_name']);

/** Lowercased whitespace-split terms; one-character terms are noise unless nothing else is left. */
export function queryTerms(query: string): string[] {
  const all = foldWidth(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const terms = all.filter((term) => term.length > 1);
  return terms.length > 0 ? terms : all;
}

/**
 * The server's coverage tier for a row that matched the query's terms somewhere
 * in the document (`coveredTermHits` is published on a 0-4 scale for
 * multi-term queries, each term weighted by rarity: 4 = the rare terms are all
 * there, at most a common word missing). That is keyword evidence, not a
 * semantic guess, even when the ~80-character snippet cannot show all the terms
 * at once: when some terms are only in the title and others only in the note,
 * the row matches the query in full and must not fold into Related because its
 * snippet has no room for the last term.
 */
const FULL_COVERAGE_TIER = 4;

/** Does a server row show the query (every term in its title or snippet, or full server-side coverage)? */
export function serverRowShowsQuery(
  row: { title?: string; snippet?: string; matchField?: string; coveredTermHits?: number },
  terms: readonly string[],
): boolean {
  if (row.matchField && REFERENCE_FIELDS.has(row.matchField)) return true;
  if (terms.length === 0) return false;
  if (typeof row.coveredTermHits === 'number' && row.coveredTermHits >= FULL_COVERAGE_TIER) return true;
  const text = `${row.title ?? ''}\n${row.snippet ?? ''}`.toLowerCase();
  let joined: string | null = null;
  return terms.every((term) => {
    if (text.includes(term)) return true;
    joined ??= joinWords(text);
    return joined.includes(joinWords(term));
  });
}

/**
 * The text with the separators between words removed, so a name typed as one
 * word shows in a row that writes it as two: "seedlist" in "Seed List shelf labels".
 * The server matches compounds both ways; without this a task it finds for
 * "seedlist labels" would fold into "Related" for not showing the query.
 * (Two words typed for one written word already pass: "seed" and "list" are both
 * substrings of "seedlist".) The typed term is joined too, so a version typed
 * with other separators shows: "model-1-2" in "Model 1.2 lighthouse", or
 * "2000-01-02" in "2000/01/02", which the server matches and which would
 * otherwise hide behind the Done chip.
 */
function joinWords(text: string): string {
  return text.replace(/([\p{L}\p{N}])[\s_./-]{1,3}(?=[\p{L}\p{N}])/gu, '$1');
}

export interface SearchMatchFacts<T> {
  isOpen(task: T): boolean;
  isLiteral(task: T): boolean;
  /** Literal hit, exact reference, or a server row that shows the query. */
  showsQuery(task: T): boolean;
  /** Where the query starts in the title; Infinity for a project or tag hit. */
  titlePosition(task: T): number;
  completedAt(task: T): string | undefined;
}

/**
 * Completed title hits shown inline: a finished task must be findable by its own
 * title, but a broad word can match far more completed tasks than open ones, and
 * a wall of history would push live work out of view.
 */
export const INLINE_COMPLETED_HITS = 3;

/**
 * Arrange a search's matches for display. `matches` arrives quick lane first,
 * then the server lane, each in rank order.
 *   primary:   open literal hits; then up to three completed literal hits, the
 *              query nearest the title's start first (a long pasted prompt that
 *              merely contains the word ranks last), most recently completed next;
 *              then open server hits that show the query.
 *              Literal rows are all known before the server answers, so they
 *              never move when it does.
 *   completed: the other completed hits that show the query, behind "Completed (N)".
 *   related:   open hits that don't show it, behind "Related (N)".
 *   looseDone: completed hits that don't show it; only the Done chip brings them.
 * With `includeAllDone` (the Done chip) everything that shows the query stays in
 * pure rank order and every loose hit goes to related. When primary is empty the
 * first non-empty fold is the answer, so it shows directly; not when `answered`: what was asked stands
 * above the rows (artifacts/LinkAnswer.tsx), and each fold stays a fold.
 */
export function arrangeSearchResults<T>(
  matches: readonly T[],
  facts: SearchMatchFacts<T>,
  includeAllDone: boolean,
  answered = false,
): { primary: T[]; completed: T[]; related: T[]; looseDone: number } {
  let looseDone = 0;
  const strong: T[] = [];
  const related: T[] = [];
  const literalOpen: T[] = [];
  const literalDone: T[] = [];
  const serverOpen: T[] = [];
  const serverDone: T[] = [];
  for (const task of matches) {
    const open = facts.isOpen(task);
    if (!facts.showsQuery(task)) {
      if (!open) looseDone++;
      if (open || includeAllDone) related.push(task);
      continue;
    }
    if (includeAllDone) strong.push(task);
    else if (facts.isLiteral(task)) (open ? literalOpen : literalDone).push(task);
    else (open ? serverOpen : serverDone).push(task);
  }
  let primary = strong;
  let completed: T[] = [];
  if (!includeAllDone) {
    literalDone.sort((a, b) => (facts.titlePosition(a) - facts.titlePosition(b))
      || (facts.completedAt(b) ?? '').localeCompare(facts.completedAt(a) ?? ''));
    primary = [...literalOpen, ...literalDone.slice(0, INLINE_COMPLETED_HITS), ...serverOpen];
    completed = [...literalDone.slice(INLINE_COMPLETED_HITS), ...serverDone];
  }
  if (primary.length === 0 && !answered) {
    if (completed.length > 0) return { primary: completed, completed: [], related, looseDone };
    return { primary: related, completed: [], related: [], looseDone };
  }
  return { primary, completed, related, looseDone };
}
