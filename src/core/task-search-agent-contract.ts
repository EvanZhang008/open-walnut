/**
 * Agent task search — the pure contract layer: prompt text, tolerant JSON
 * extraction, id validation/enrichment, and ranking. No I/O, no heavy imports;
 * everything here is unit-testable without a model or a server.
 *
 * The failure this feature exists for (2026-08-23): a session-created task had
 * a placeholder title and an empty note — all intent lived only in the session
 * transcript, so task-lane search could never find it. The agent searches the
 * session lane too, and a session hit carries taskId = the OWNING task.
 */

import type { Task } from './types.js';
import { HELPER_CALL_CURL_AUTH } from '../lib/self-api-root.js';
import {
  AGENT_SEARCH_MAX_RESULTS,
  EVIDENCE_MAX_CHARS,
  SEARCH_PROMPT_HEAD,
  SEED_BLOCK_HEAD,
  SUMMARY_MAX_CHARS,
  cleanSearchText,
  extractResultsObject,
} from './task-search-transcript.js';
import { CALLER_HEADER } from '../lib/caller-name.js';

/** Bump to invalidate cached agent answers when the prompt contract changes. */
export const AGENT_SEARCH_PROMPT_V = 'v5';

// The row cap and the two message shapes live in task-search-transcript.ts: the
// browser reads the same prompt and the same answer back out of the adopted
// session's transcript, so building and parsing them must have ONE owner.
export { AGENT_SEARCH_MAX_RESULTS };

// v5 (2026-09-05): the answer is a RESULTS LIST, not one pick. A live query
// ("side quesiton ask walnut") had two genuine matches in the seed; v4's
// "Usually ONE result" made the model return only the one whose title shared
// the user's misspelling, and the IN_PROGRESS task the user actually wanted
// (a plain "side question" in its title) never showed. Rows now carry
// phase + updated so recency is a real signal instead of a wish.
const PROMPT_HEADER = `You produce the ranked results list of the user's Walnut task search: WHICH tasks match a search phrase. You are a search tool, not a chat assistant. Reply with JSON only.

## The failure you exist to prevent
A task's own title/note are often WRONG or EMPTY (tasks auto-created for a coding session start as "Session: <folder>" with a blank note); the real intent lives ONLY in the session transcript. Task-lane-only search misses these.`;

const PROMPT_FOOTER = `## Owner rule
- A result with type:"task": its taskId is a candidate answer.
- A result with type:"session": its taskId is the task that OWNS that transcript — return THAT task. A session hit with a placeholder title but a matching snippet is a STRONG hit, not a weak one.
- The same task reached via both lanes is ONE result. Never list a session as a result.

## Judging rows
- Judge MEANING, not string identity. The phrase is typed fast and often misspelled ("quesiton" = "question"); a row that repeats the user's exact typo is NOT more relevant than a row with the correct spelling, and a row's numeric score measures string similarity, not relevance.
- Rows carry phase and updated (YYYY-MM-DD). When two tasks fit comparably, the active one (not COMPLETE) and the recently-updated one ranks FIRST; an old COMPLETE task on the same topic still belongs in the list, below it.
- confidence: high = the phrase's meaning is plainly this task's topic; medium = same topic, looser wording; low = shares a word or two.

## Output — your ENTIRE final reply is this JSON object. No prose before it, no quoted rows, no code fence. Every extra output token is user-visible latency: keep it SHORT.
{"summary":"<at most 8 words, or omit>",
 "results":[{"task_id":"<EXACT id copied from tool output>",
             "evidence":"<ONE short phrase (max 12 words) from a snippet you actually saw>",
             "confidence":"high"|"medium"|"low"}]}
List EVERY distinct task that plausibly matches, best first, up to 5 — this is a results list, and the user frequently wants the SECOND match. Returning one task when another row also fits the phrase is a wrong answer. Zero matches -> {"results":[]} — that is a correct answer.
NEVER invent or reconstruct a task_id; an id not present in a tool result is discarded and counts as a wrong answer.
Do NOT output titles, phases, or projects — those are attached from the database.`;

/**
 * System prompt for the claude -p child (the default engine; slim shell,
 * Bash-only). With `apiBase` (the running server's own 127.0.0.1 address)
 * the child searches via curl against the local HTTP API — tens of ms per
 * search vs spawning a whole `walnut` CLI process per query (~0.5s quiet,
 * ~10s under machine load; a 70s hard query was mostly these spawns).
 * Each curl carries the helper credential from the child's env (HELPER_CALL_CURL_AUTH,
 * lib/self-api-root.ts): a host replica and the companion trust no loopback caller.
 * Without apiBase (tests, pre-listen callers) it falls back to the walnut
 * CLI, which rides PATH and needs no URL.
 *
 * slim=1 + tight limits are LOAD-BEARING, not politeness: the CLI persists
 * any Bash output over ~10k chars to a file (`<persisted-output>`) instead
 * of showing it, and verbose rows at limit=15 x 5 variants hit 25KB — the
 * child then burned its whole 80s budget cat/grep/python-ing a file it
 * could never inline (2026-08-29 transcripts). Slim rows (~350 chars) at 4
 * variants x limit=5 stay ~7KB, safely inline.
 */
export function buildCliSystemPrompt(apiBase?: string): string {
  const single = apiBase
    ? `curl -sGm15 ${HELPER_CALL_CURL_AUTH} -H "${CALLER_HEADER}: search-helper" "${apiBase}/api/search" --data-urlencode "q=<terms>" -d "types=task,session" -d "limit=8" -d "slim=1"`
    : `walnut tools call search '{"q":"<terms>","types":"task,session","limit":15}'`;
  const batched = apiBase
    ? `for q in 'variant one' 'variant two' '变体三'; do curl -sGm15 ${HELPER_CALL_CURL_AUTH} -H "${CALLER_HEADER}: search-helper" "${apiBase}/api/search" --data-urlencode "q=$q" -d "types=task,session" -d "limit=5" -d "slim=1" & done; wait`
    : `for q in 'variant one' 'variant two' '变体三'; do walnut tools call search "{\\"q\\":\\"$q\\",\\"types\\":\\"task,session\\",\\"limit\\":15}" & done; wait`;
  const rowNote = apiBase
    ? `\n   Rows are compact {type,id,title,summary,phase,updated}: a task row's id IS the task_id; a session row's id is ALREADY the owning task's id — copy id exactly.`
    : '';
  return `${PROMPT_HEADER}

## Method — search via Bash. Every extra Bash call costs seconds; fewest calls wins.
  ${single}${rowNote}
0. The user message already contains SEED RESULTS: the raw query was searched for you. If they already show the plausible matches, answer IMMEDIATELY with ALL of them — run nothing.
1. Otherwise run your query variants in ONE Bash command, concurrently — AT MOST 4 variants (more overflows the tool output and you see NOTHING):
  ${batched}
   Use DIFFERENT vocabulary — the literal strings a transcript would contain (package names, file extensions, commands, API names) plus an English <-> Chinese translation. The seed query counts as already used.
2. At most ONE more such batched command if nothing was convincing. Two batches is the HARD budget: after the second, print the JSON answer from what you have seen — lower confidence or {"results":[]} both beat a third command.
Stop as soon as you are confident. Never repeat a query. Do not narrate between commands — run them silently.

${PROMPT_FOOTER}`;
}

/**
 * System prompt for the in-process engine (the configured provider, used when
 * Claude Code is not installed or the provider runs on the user's own machine):
 * the model has ONE native tool, `search`, and a batch of calls in one reply runs
 * concurrently. Latency is model round-trips, so it pushes hard on batching.
 */
export const SYSTEM_PROMPT_TOOL_LOOP = `${PROMPT_HEADER}

## Method: every model round costs the user seconds. Fewest rounds wins.
0. The user message already contains SEED RESULTS: the raw query was searched for you. If they already show the plausible matches, answer IMMEDIATELY with ALL of them, no tool calls at all.
1. Otherwise issue SEVERAL search calls AT ONCE (parallel tool calls in one reply), AT MOST 4: variants with DIFFERENT vocabulary (the literal strings a transcript would contain: package names, file extensions, commands, API names) plus an English <-> Chinese translation when the query could be phrased in the other language.
2. At most ONE more such batch if nothing was convincing. Never repeat a query (the seed query counts as used). Then print the JSON answer from what you have seen: lower confidence or {"results":[]} both beat another round.
Do not narrate between rounds. A reply without the JSON object is a total failure.

${PROMPT_FOOTER}`;

/** apiBase-less fallback shape (what injected-engine tests pin). */
export const SYSTEM_PROMPT = buildCliSystemPrompt();

/** Appended to the user prompt: the raw query's own search results, pre-fetched
 *  server-side so the common case needs ONE model round instead of two (search
 *  round + answer round). */
export function buildSeedResultsBlock(rowsJson: string): string {
  return `\n\n${SEED_BLOCK_HEAD} (search tool, same format):\n${rowsJson}\nIf these already show the plausible matches, answer now with ALL of them, without any tool calls.`;
}

export function buildUserPrompt(query: string): string {
  return `${SEARCH_PROMPT_HEAD}\n"""${query}"""`;
}

export type AgentConfidence = 'high' | 'medium' | 'low';

export interface RawAgentAnswer {
  summary?: unknown;
  results: Array<{ task_id?: unknown; evidence?: unknown; confidence?: unknown }>;
}

export interface AgentSearchResult {
  taskId: string;
  /** Always from the Task record — never the model's text. */
  title: string;
  phase?: string;
  project?: string;
  evidence: string;
  confidence?: AgentConfidence;
  updatedAt?: string;
}

/**
 * Tolerant extraction for the LIVE pipeline: a best-effort answer beats a 502,
 * so this accepts an object wrapped in fences or prose. The walk itself lives in
 * task-search-transcript.ts (extractResultsObject) because the browser reads the
 * same answer back out of the adopted session's transcript; only the throwing
 * contract is local — the route turns it into a 502.
 */
export function parseAgentAnswer(answer: string): RawAgentAnswer {
  const parsed = extractResultsObject(answer);
  if (!parsed) throw new Error('no parseable results object in agent answer');
  return parsed;
}

/**
 * Validate the model's task ids against the real task table and enrich from
 * it. Unknown ids are dropped and counted (the model invented them); 8-char
 * prefixes resolve like everywhere else in Walnut; duplicates collapse — this
 * is where task+session dedupe lands when the model lists a task twice.
 */
export function validateAndEnrich(
  raw: RawAgentAnswer,
  tasks: Task[],
): { summary?: string; results: AgentSearchResult[]; droppedIds: number } {
  const byId = new Map<string, Task>();
  for (const task of tasks) {
    byId.set(task.id, task);
    if (task.id.length > 8) byId.set(task.id.slice(0, 8), task);
  }
  const seen = new Set<string>();
  const results: AgentSearchResult[] = [];
  let droppedIds = 0;
  for (const row of raw.results) {
    if (results.length >= AGENT_SEARCH_MAX_RESULTS) break;
    const id = typeof row.task_id === 'string' ? row.task_id.trim() : '';
    const task = byId.get(id) ?? (id.length >= 8 ? byId.get(id.slice(0, 8)) : undefined);
    if (!task) { droppedIds += 1; continue; }
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    const confidence = row.confidence === 'high' || row.confidence === 'medium' || row.confidence === 'low'
      ? row.confidence
      : undefined;
    results.push({
      taskId: task.id,
      title: task.title,
      phase: task.phase,
      ...(task.project ? { project: task.project } : {}),
      evidence: cleanSearchText(row.evidence, EVIDENCE_MAX_CHARS),
      ...(confidence ? { confidence } : {}),
      ...(task.updated_at ? { updatedAt: task.updated_at } : {}),
    });
  }
  const summary = cleanSearchText(raw.summary, SUMMARY_MAX_CHARS);
  return { ...(summary ? { summary } : {}), results, droppedIds };
}

const CONFIDENCE_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * Stable sort: confidence buckets preserve the agent's own ordering; ONLY the
 * tiebreak inside a bucket is recency — a recently-active task beats an old
 * loosely-related one (acceptance requirement 4).
 */
export function rankAgentResults(results: AgentSearchResult[]): AgentSearchResult[] {
  return [...results].sort((a, b) => {
    const ca = CONFIDENCE_RANK[a.confidence ?? ''] ?? 3;
    const cb = CONFIDENCE_RANK[b.confidence ?? ''] ?? 3;
    if (ca !== cb) return ca - cb;
    return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  });
}

export function normalizeQueryKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}
