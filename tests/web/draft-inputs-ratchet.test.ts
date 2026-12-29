/**
 * Every box a person can type into keeps its unsent words, or says why not.
 *
 * Every input box must keep its unsent text permanently. Until 2026-10-27 a
 * reply typed into the Ask here card was gone after the user went to chat
 * elsewhere and came back: that box held its words in React state only.
 *
 * The rule, read off the source: each `<textarea>`, text `<input>` and
 * `contentEditable` element in web/src carries, in its own opening tag,
 *   - `data-draft-key={…}`: its words live in the draft store (hooks/useDraft.ts,
 *     utils/drafts.ts) under that key, or
 *   - `data-no-draft="<reason>"`: it holds no unsent words worth keeping. The
 *     reasons are a closed list (NO_DRAFT_REASONS), so "I did not bother" is not one.
 * Each `<ChatInput>` passes a `draftKey`. A new box that does neither fails here.
 */
import { describe, it, expect } from 'vitest';
import { boxSites, openingTag, type BoxSite } from '../helpers/text-box-sites';

/**
 * Why a box may keep nothing:
 *  - search: a search, filter or find box; its query is not a message.
 *  - picker: a combobox or palette query that picks an item and is gone.
 *  - number: a number, size or count spinner that applies as it changes.
 *  - autosave: it edits a stored value and saves it as it changes or on blur,
 *    so the value itself is the draft.
 *  - secret: a password, token or key: never written to storage in clear.
 *  - rename: an inline rename that commits on Enter or blur (Esc cancels).
 *  - document: a document editor with its own save (files, notes).
 *  - mirror: a read-only or hidden mirror of text kept elsewhere (copy buffer,
 *    measuring box, a box driven by a parent that keeps the draft).
 */
export const NO_DRAFT_REASONS = ['search', 'picker', 'number', 'autosave', 'secret', 'rename', 'document', 'mirror'] as const;


function verdict(site: BoxSite): string | null {
  if (site.kind === 'ChatInput') return /\bdraftKey=/.test(site.tag) ? null : 'a <ChatInput> without draftKey';
  if (/\bdata-draft-key=/.test(site.tag)) return null;
  const reason = /\bdata-no-draft=["']([\w-]+)["']/.exec(site.tag)?.[1];
  if (reason) return (NO_DRAFT_REASONS as readonly string[]).includes(reason) ? null : `unknown data-no-draft reason "${reason}"`;
  return 'neither data-draft-key nor data-no-draft';
}

describe('every input box keeps its unsent draft', () => {
  const sites = boxSites();

  it('reads a tag past comments between its attributes', () => {
    const src = `<ChatInput\n  // the move's confirm, and a > in prose\n  sendBlocked={a > b}\n  /* it's > */ draftKey={k}\n/>`;
    expect(openingTag(src, 0)).toBe(src);
  });

  it('finds the boxes (the scanner still works)', () => {
    expect(sites.length).toBeGreaterThan(50);
    expect(sites.some((s) => s.file.endsWith('ThreadCommentCard.tsx') && s.kind === 'textarea')).toBe(true);
  });

  it('each box keeps its words (data-draft-key / draftKey) or names why not (data-no-draft)', () => {
    const bad = sites.map((s) => ({ s, why: verdict(s) })).filter((x) => x.why)
      .map(({ s, why }) => `${s.file}:${s.line} <${s.kind}>: ${why}`);
    expect(bad, `Wire these through useDraft (or ChatInput draftKey), or mark data-no-draft="<${NO_DRAFT_REASONS.join('|')}>":\n${bad.join('\n')}`).toEqual([]);
  });

  it('the Ask here card keeps its reply under the question\'s key', () => {
    const card = sites.find((s) => s.file.endsWith('ThreadCommentCard.tsx') && s.kind === 'textarea');
    expect(card?.tag).toMatch(/data-draft-key=\{draft\.key/);
  });
});
