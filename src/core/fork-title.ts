/**
 * Fork title summarizer.
 *
 * When a session is forked, the child task is named `Fork of <parent>` — useless
 * when you have a dozen forks. This turns the fork's new prompt into a 2-4 word
 * English label so the final title reads `<label> - fork of <parent>`.
 *
 * Design notes:
 * - ENGLISH-ONLY by contract. Fork titles flow through updateTask →
 *   runPluginContentValidation, which rejects CJK for externally-synced sources
 *   (and this is a public repo). The prompt forces English; we also strip any
 *   stray non-ASCII as a belt-and-suspenders guard.
 * - Uses a cheap, no-thinking Haiku-tier model — this is a trivial labeling task,
 *   not worth an Opus call. Falls back to the configured main model if the
 *   provider has no Haiku entry.
 * - Best-effort: every failure path returns a heuristic label (or '') so the
 *   caller can always fall back to the plain `Fork of <parent>` title. NEVER
 *   throws — the fork must not depend on the LLM being reachable.
 */

import { withoutCredentials } from './credential-text.js';
import { sendMessage } from '../model/model.js';
import { log } from '../logging/index.js';
import { fastCallBudgetMs, fastModelFor, fastCallText } from './cheap-model.js';
import { screenTitle } from './title-answer.js';

const MAX_WORDS = 4;
const MAX_LABEL_LEN = 40; // keep the prefix short; the full title also carries "- fork of <parent>"

const SUMMARIZE_SYSTEM =
  'You label coding tasks. Given a prompt, reply with a 2-4 word English title in ' +
  'Title Case. No quotes, no punctuation, no trailing period, English only. ' +
  'Examples: "Fix Login Redirect", "Add Retry Backoff", "Refactor Stream Parser".';

/**
 * Normalize an LLM (or fallback) string into a clean 2-4 word English label.
 * Strips non-ASCII, collapses whitespace, drops punctuation, caps word count
 * and length. Returns '' if nothing usable survives.
 */
export function normalizeLabel(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/[^\x00-\x7F]+/g, ' ') // drop any non-ASCII (CJK guard)
    .replace(/["'`]/g, '') // strip quotes the model may wrap around
    .replace(/[^\w\s-]/g, ' ') // drop punctuation except hyphen
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  const words = s.split(' ').filter(Boolean).slice(0, MAX_WORDS);
  s = words.join(' ');
  if (s.length > MAX_LABEL_LEN) s = s.slice(0, MAX_LABEL_LEN).trimEnd();
  return s;
}

/**
 * Heuristic fallback: first few meaningful English words of the prompt. Used when
 * the LLM is unreachable or returns garbage. May return '' (then caller keeps the
 * plain `Fork of <parent>` title).
 */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'with', 'please',
  'can', 'you', 'i', 'we', 'this', 'that', 'continue', 'working',
]);
function heuristicLabel(prompt: string): string {
  const asciiWords = prompt
    .replace(/[^\x00-\x7F]+/g, ' ')
    .replace(/[^\w\s-]/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w));
  if (!asciiWords.length) return '';
  const picked = asciiWords.slice(0, MAX_WORDS).map((w) => w[0].toUpperCase() + w.slice(1));
  return normalizeLabel(picked.join(' '));
}

/**
 * Summarize a fork's new prompt into a short English label. Best-effort: returns
 * a label string, or '' if nothing usable could be produced. NEVER throws.
 */
export async function summarizeForkPrompt(prompt: string, timeoutMs?: number): Promise<string> {
  // Neither the model nor the word-cut fallback sees a code or a password (credential-text.ts).
  const trimmed = withoutCredentials(prompt ?? '').trim();
  if (!trimmed) return '';

  try {
    const { getConfig } = await import('./config-manager.js');
    const config = await getConfig();
    const model = fastModelFor(config); // undefined → model.ts uses main_model

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? fastCallBudgetMs(config, 15_000));
    let result;
    try {
      result = await sendMessage({
        system: SUMMARIZE_SYSTEM,
        messages: [{ role: 'user', content: `Prompt:\n${trimmed.slice(0, 2000)}\n\nTitle:` }],
        // maxTokens MUST be small: the output is a 2-4 word label, and more
        // importantly the catalog default for Haiku is 64K, which makes the SDK
        // reject the NON-streaming request with "Streaming is required for
        // operations that may take longer than 10 minutes" → every call would
        // fall back to the heuristic. A tiny cap keeps it a fast non-stream call.
        config: { maxTokens: 64, ...(model ? { model } : {}) },
        signal: controller.signal,
        // A helper nobody waits on: the utility band when the server was raised.
        purpose: 'background',
        usage: { source: 'title', agentId: 'fork-title' },
      });
    } finally {
      clearTimeout(timer);
    }

    const text = fastCallText(result);

    // English by contract, so a prompt in another script is not compared (title-answer.ts).
    const label = screenTitle(normalizeLabel(text), { words: trimmed });
    if (label) return label;
    log.web.debug('summarizeForkPrompt: empty label from model, falling back to heuristic');
    return heuristicLabel(trimmed);
  } catch (err) {
    log.web.warn('summarizeForkPrompt failed, using heuristic', {
      error: err instanceof Error ? err.message : String(err),
    });
    return heuristicLabel(trimmed);
  }
}

const GROUP_LABEL_SYSTEM =
  'You name a group of related coding tasks. Given several task titles, reply ' +
  'with a 2-4 word English group name in Title Case that captures their common ' +
  'theme. No quotes, no punctuation, no trailing period, English only. ' +
  'Examples: "Login Flow", "Stream Parser Forks", "Onboarding Polish".';

/**
 * Offline group name: the LEAD title (callers pass it first), shortened. Joining
 * every title read only its first few words, so a short lead bled into the next
 * title: ["Bakery website", "Bakery site: home page"] became "Bakery Website
 * Bakery Site".
 */
function groupHeuristicLabel(titles: string[]): string {
  return heuristicLabel(titles[0] ?? '');
}

/**
 * Summarize a set of task titles into a short English group label. Mirrors
 * summarizeForkPrompt: cheap Haiku-tier call, best-effort, NEVER throws (returns
 * a heuristic label or '' so the caller can fall back to the lead task's title).
 */
export async function summarizeGroupLabel(titles: string[], timeoutMs?: number): Promise<string> {
  const cleaned = titles.map((t) => (t ?? '').trim()).filter(Boolean);
  if (cleaned.length === 0) return '';
  const joined = cleaned.slice(0, 12).map((t) => `- ${t}`).join('\n');

  try {
    const { getConfig } = await import('./config-manager.js');
    const config = await getConfig();
    const model = fastModelFor(config);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? fastCallBudgetMs(config, 15_000));
    let result;
    try {
      result = await sendMessage({
        system: GROUP_LABEL_SYSTEM,
        messages: [{ role: 'user', content: `Task titles:\n${joined.slice(0, 2000)}\n\nGroup name:` }],
        config: { maxTokens: 64, ...(model ? { model } : {}) },
        signal: controller.signal,
        // A helper nobody waits on: the utility band when the server was raised.
        purpose: 'background',
        usage: { source: 'title', agentId: 'group-label' },
      });
    } finally {
      clearTimeout(timer);
    }

    const text = fastCallText(result);

    const label = screenTitle(normalizeLabel(text), { words: cleaned.join('\n') });
    if (label) return label;
    return groupHeuristicLabel(cleaned);
  } catch (err) {
    log.web.warn('summarizeGroupLabel failed, using heuristic', {
      error: err instanceof Error ? err.message : String(err),
    });
    return groupHeuristicLabel(cleaned);
  }
}

/**
 * Split an auto-generated fork title into its parts, or null when the title is
 * NOT the auto-fork shape (`Fork of <source>` / `<label> - fork of <source>`).
 * Null means a human named it — callers must never rewrite such a title.
 */
export function parseForkTitle(title: string): { label: string | null; sourceTitle: string } | null {
  const m = /^(?:(.+?) - )?[Ff]ork of (.+)$/.exec((title ?? '').trim());
  if (!m) return null;
  return { label: m[1]?.trim() || null, sourceTitle: m[2].trim() };
}

/**
 * Does `title` already cover `label`'s topic? True when at least half the
 * label's words appear in the title. Damps paraphrase flip-flops ("Star System
 * Removal" vs "Remove Star System") so a drift refresh only fires on a REAL
 * topic change, not on the model re-wording the same one.
 */
export function titleCoversLabel(title: string, label: string): boolean {
  const titleWords = new Set(title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const labelWords = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (labelWords.length === 0) return true;
  const hits = labelWords.filter((w) => titleWords.has(w)).length;
  return hits >= Math.ceil(labelWords.length / 2);
}

/** Separator between a title's stable head and the drifted topic appended after it. */
const TOPIC_SEP = ' · ';
/** The stacking era (2026-08-25 to 2026-09-24) wrote `Newer · New · original`:
 *  a title with this many segments or more can only have come from it, and its
 *  ORIGINAL name is the last segment, not the first. */
const LEGACY_STACKED_MIN_SEGMENTS = 3;

/**
 * Append a drifted topic to a title WITHOUT losing the name people remember it
 * by: `original title · New Topic`. A title carries at most TWO segments: the
 * HEAD (what the human or the first auto-namer wrote, never modified or
 * dropped) and ONE topic. A newer topic REPLACES the previous one; nothing
 * stacks.
 *
 * User direction 2026-09-24 (supersedes the 2026-08-25 newest-first stacking):
 * people find a task by its original keyword, so that keyword stays in front,
 * where a scanning eye and a truncating column both land first; the fresh
 * topic is context, so it rides at the end and the older context gives way.
 *
 * Legacy shape: a title with LEGACY_STACKED_MIN_SEGMENTS or more segments is
 * read tail-first (the stacking era kept the original LAST) and collapses to
 * `original · label`. A two-segment title is taken at face value (head first):
 * a stacking-era `Topic · original` pair looks exactly like the new shape and
 * nothing recorded which half was auto-added, so it settles into the new shape
 * on its next drift and no sooner.
 *
 * Returns null when the topic is already covered (no change needed) — the
 * default posture is "don't touch the title".
 */
export function appendTopicToTitle(title: string, label: string): string | null {
  const trimmed = (title ?? '').trim();
  if (!label || titleCoversLabel(trimmed, label)) return null;
  // Split on a middle dot bounded by whitespace or the string edge: `a·b` inside a
  // name stays whole, while a dangling `Head ·` or `· Head` yields no empty part.
  const parts = trimmed.split(/(?:^|\s)·(?:\s|$)/).map((p) => p.trim()).filter(Boolean);
  const head = parts.length >= LEGACY_STACKED_MIN_SEGMENTS ? parts[parts.length - 1] : parts[0];
  return head ? `${head}${TOPIC_SEP}${label}` : label;
}
