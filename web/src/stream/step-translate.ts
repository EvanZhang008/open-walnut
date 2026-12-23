/**
 * Progress lines in another language than the user's Reply language, shown translated
 * (POST /api/v1/progress-lines/translate, src/core/sessions/step-translate.ts). A view leaves such a
 * line out (stream/sent-back.ts) until its translation is here, then draws the translation in its
 * place. 2026-12-02, Walnut VP for the user: leaving them out only stops the bleeding, he reads
 * fewer lines.
 *
 * One browser-wide copy: a line asked for is asked once (a failed ask is tried again after
 * RETRY_MS), the asks of one moment go out together, and every view re-renders when one lands.
 */
import { useSyncExternalStore } from 'react';
import { apiPost } from '@/api/client';
import { offLanguageStepIndices, stepMissesScript } from '../../../src/lib/reply-language-live';
import type { Script } from '../../../src/lib/reply-language';
import { bornAtOf, noteBornAt, type StreamingBlock } from '@/stream/stream-reducer';

const MAX_LINES = 60;
const MAX_CHARS = 4_000;
const KEEP = 2_000;
const RETRY_MS = 60_000;
const BATCH_DELAY_MS = 150;

const done = new Map<string, string>();
const asked = new Map<string, number>();
let queue: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let version = 0;
const listeners = new Set<() => void>();

function askNow(): void {
  timer = null;
  const lines = queue.splice(0, MAX_LINES);
  if (queue.length) timer = setTimeout(askNow, BATCH_DELAY_MS);
  if (!lines.length) return;
  apiPost<{ translations?: Record<string, string> }>('/api/v1/progress-lines/translate', { texts: lines }, { background: true, timeoutMs: 15_000, quietRetry: true })
    .then((r) => {
      let added = false;
      for (const [line, zh] of Object.entries(r?.translations ?? {})) {
        if (typeof zh === 'string' && zh) { done.set(line, zh); added = true; }
      }
      while (done.size > KEEP) done.delete(done.keys().next().value as string);
      if (added) { version++; for (const fn of listeners) fn(); }
    })
    .catch(() => { /* asked again after RETRY_MS */ });
}

/** The translation of `line` when it is here (a read only: askStepTranslations asks). */
export function stepTranslation(line: string): string | undefined {
  return done.get(line);
}

/** Asks for the lines that have no translation here yet (each once per RETRY_MS); from an effect, never a render. */
export function askStepTranslations(lines: readonly string[]): void {
  const now = Date.now();
  for (const line of lines) {
    if (done.has(line) || line.length > MAX_CHARS) continue;
    const at = asked.get(line);
    if (at !== undefined && now - at < RETRY_MS) continue;
    asked.set(line, now);
    queue.push(line);
  }
  while (asked.size > KEEP) asked.delete(asked.keys().next().value as string);
  if (queue.length) timer ??= setTimeout(askNow, BATCH_DELAY_MS);
}

/** The progress lines in another language of a view (its stream blocks and history rows) with no translation here yet. */
export function stepLinesToAsk(blocks: readonly StreamingBlock[], rows: ReadonlyArray<{ role: string; text?: string; tools?: readonly unknown[] }>, script: Script | null): string[] {
  if (!script) return [];
  const out = new Set<string>();
  for (const i of offLanguageStepIndices(blocks, script)) {
    const b = blocks[i]!;
    if (b.type === 'text' && !done.has(b.content)) out.add(b.content);
  }
  for (const r of rows) {
    if (r.role === 'assistant' && r.tools?.length && r.text && !done.has(r.text) && stepMissesScript(r.text, script)) out.add(r.text);
  }
  return [...out];
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** A number that moves when a translation lands: a memo that reads stepTranslation depends on it. */
export function useStepTranslations(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

/**
 * `blocks` with each progress line in another language (offLanguageStepIndices) drawn translated
 * when its translation is here; the same array when none is. A line with none stays as it is, and the
 * hold (stream/sent-back.ts heldReplies) leaves it out.
 */
export function withTranslatedSteps(blocks: StreamingBlock[], script: Script | null): StreamingBlock[] {
  if (!script) return blocks;
  let out: StreamingBlock[] | null = null;
  for (const i of offLanguageStepIndices(blocks, script)) {
    const b = blocks[i]!;
    if (b.type !== 'text') continue;
    const zh = stepTranslation(b.content);
    if (!zh) continue;
    out ??= blocks.slice();
    out[i] = noteBornAt({ ...b, content: zh }, bornAtOf(b));
  }
  return out ?? blocks;
}

/** Test seam. */
export function resetStepTranslationsForTest(seed: Record<string, string> = {}): void {
  done.clear();
  asked.clear();
  queue = [];
  if (timer) { clearTimeout(timer); timer = null; }
  for (const [k, v] of Object.entries(seed)) done.set(k, v);
  version++;
}
