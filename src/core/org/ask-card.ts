/**
 * The parts of a card that asks the user, as fields: its choices, its first sentence, and the one shape
 * that shows him too little to read. How a question reads is the charter's (tell-and-ask-rule.ts): nothing
 * here, and no other door, reads its words. Pure.
 */
import { recommendedFirst } from '../ask-options.js';

/** One choice as the user sees it: its label, the line under it, and whether it is the asker's pick. */
export interface ChoiceShape { label: string; detail?: string; recommended?: boolean }

/** The choices a caller passed, whatever their shape: strings, {label, detail | description, recommended}; the pick first. */
export function choiceShapes(raw: unknown, kind?: unknown): ChoiceShape[] {
  // A yes/no ask's card shows these two keys (user-status.ts askAnswerText, org-ask-form.ts formOptions).
  if (kind === 'yes_no') return [{ label: 'Yes' }, { label: 'No' }];
  if (!Array.isArray(raw)) return [];
  const out: ChoiceShape[] = [];
  for (const o of raw.slice(0, 12)) {
    if (typeof o === 'string') { if (o.trim()) out.push({ label: o }); continue; }
    if (!o || typeof o !== 'object') continue;
    const r = o as { label?: unknown; detail?: unknown; description?: unknown; recommended?: unknown };
    if (typeof r.label !== 'string' || !r.label.trim()) continue;
    const detail = typeof r.detail === 'string' ? r.detail : typeof r.description === 'string' ? r.description : '';
    out.push({ label: r.label, ...(detail.trim() ? { detail } : {}), ...(r.recommended === true ? { recommended: true } : {}) });
  }
  return recommendedFirst(out);
}

/** The first sentence of a text, its list or heading mark off. */
export function firstSentence(text: string): string {
  const t = text.trim().split('\n').find((l) => l.trim()) ?? '';
  const m = /^.*?[?\uff1f.!\u3002\uff01](?=\s|$|[^?\uff1f.!\u3002\uff01])/u.exec(t.trim());
  return (m ? m[0] : t).trim().replace(/^[#>*\-\s]+/, '');
}

/**
 * A card that waits on him with no summary shows him one line: its question, or the first line of its
 * post, all below it hidden (2026-11-21, the user, of a card that showed one line and "has not written a
 * summary yet"). The refusal, or null when it has a summary, or a post that is that one line.
 */
export function noSummaryRefusal(summary: string | undefined, opener: string | undefined): string | null {
  if (summary?.trim() || (opener ?? '').split('\n').filter((l) => l.trim()).length === 1) return null;
  return 'Not handed to the user: the card has no summary, so it shows him one line. Write it (reply; in a card line, the words above it).';
}
