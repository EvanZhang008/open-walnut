/**
 * WikiLink Tiptap Extension — detects [[ input and triggers autocomplete.
 * Uses the same ProseMirror Plugin pattern as SlashCommandExtension.
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { tellOnChange } from '../extensions/tell-on-change';

export interface WikiLinkRange {
  from: number;
  to: number;
}

export type WikiLinkState =
  | { phase: 'closed' }
  | { phase: 'searching'; range: WikiLinkRange; query: string };

export interface WikiLinkOptions {
  onStateChange: (state: WikiLinkState) => void;
}

const WIKI_LINK_KEY = new PluginKey('wikiLink');

/**
 * Walk backwards from cursor position to find [[ trigger.
 * Returns the position of the first [ if valid, or -1.
 * `after` is the text after the cursor in the same block: a cursor inside a link that is
 * already closed (`[[a|b` before it, `]]` after it) is editing that link, not starting one,
 * so Enter there must not pick a suggestion (2026-11-04: it made a note named `b|b` and left
 * the old `]]` behind as text).
 */
export function findWikiLinkTrigger(text: string, after = ''): number {
  // Find the last occurrence of [[
  const idx = text.lastIndexOf('[[');
  if (idx < 0) return -1;

  // Ensure [[ is at start of text or preceded by whitespace/punctuation
  if (idx > 0) {
    const charBefore = text[idx - 1];
    if (charBefore !== ' ' && charBefore !== '\t' && charBefore !== '\n' && charBefore !== '(') {
      return -1;
    }
  }

  // Ensure no ]] closing bracket in the query part
  const afterBrackets = text.slice(idx + 2);
  if (afterBrackets.includes(']]')) return -1;

  // Ensure no newline in the query (single-line only)
  if (afterBrackets.includes('\n')) return -1;

  // Inside a link that is already closed after the cursor.
  const nextOpen = after.indexOf('[[');
  const rest = (nextOpen < 0 ? after : after.slice(0, nextOpen)).split('\n')[0];
  if (rest.includes(']]')) return -1;

  return idx;
}

/**
 * The [[ being typed at the caret, as the document is now. A pick from the list reads it anew: a range told
 * before another writer's change came in stood for other words by the time Enter was pressed, and a piece of
 * the next line was deleted (2026-12-28).
 */
export function wikiLinkAt({ selection }: EditorState): Extract<WikiLinkState, { range: WikiLinkRange }> | null {
  if (!selection.empty) return null; // only a cursor, never a range
  const pos = selection.$from;
  const textBefore = pos.parent.textBetween(0, pos.parentOffset, undefined, '\ufffc');
  const textAfter = pos.parent.textBetween(pos.parentOffset, pos.parent.content.size, undefined, '\ufffc');
  const at = findWikiLinkTrigger(textBefore, textAfter);
  if (at < 0) return null;
  return { phase: 'searching', range: { from: pos.start() + at, to: pos.pos }, query: textBefore.slice(at + 2) };
}

export const WikiLinkExtension = Extension.create<WikiLinkOptions>({
  name: 'wikiLink',

  addOptions() {
    return {
      onStateChange: () => {},
    };
  },

  addProseMirrorPlugins() {
    const tell = tellOnChange(this.options.onStateChange);

    return [
      new Plugin({
        key: WIKI_LINK_KEY,
        view() {
          return {
            update(view) { tell(wikiLinkAt(view.state) ?? { phase: 'closed' }); },
          };
        },
      }),
    ];
  },
});
