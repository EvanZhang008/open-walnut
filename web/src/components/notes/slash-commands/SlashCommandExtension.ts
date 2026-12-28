/**
 * Tiptap extension that detects "/" typed at the start of a line or after
 * whitespace and notifies React so a floating command panel can be shown.
 *
 * The extension tracks the range from the "/" to the cursor, allowing the
 * portal to replace the typed slash-query with the inserted content.
 *
 * Trigger-by-class (§3.3): we also report whether the "/" sits in an
 * empty/whitespace block. The menu uses this to hide block-insert commands
 * mid-sentence (a `/` after text only offers inline Reference entries), while
 * a `/` on a blank line offers the full block catalog.
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { tellOnChange } from '../extensions/tell-on-change';
import type { SlashCommandState, SlashRange } from './types';

export interface SlashCommandOptions {
  /** Includes `atBlockStart` so the menu can split block vs inline commands. */
  onStateChange: (state: SlashCommandState & { atBlockStart?: boolean }) => void;
}

const SLASH_COMMAND_KEY = new PluginKey('slashCommand');

/**
 * Find a valid slash trigger position in textBefore.
 * A valid trigger is "/" at position 0 or after whitespace, with no spaces
 * between the "/" and the cursor. Returns the index of "/" or -1.
 */
function findSlashTrigger(textBefore: string): number {
  // Walk backwards from cursor to find the nearest "/" preceded by whitespace or at line start
  for (let i = textBefore.length - 1; i >= 0; i--) {
    const ch = textBefore[i];
    // Hit a space before finding "/" — no trigger
    if (ch === ' ' || ch === '\t' || ch === '\n') return -1;
    if (ch === '/') {
      const charBefore = i > 0 ? textBefore[i - 1] : null;
      if (charBefore === null || charBefore === ' ' || charBefore === '\n' || charBefore === '\t') {
        return i;
      }
      // "/" exists but not preceded by whitespace — not a valid trigger
      return -1;
    }
  }
  return -1;
}

/** The /command being typed at the caret, as the document is now; a pick reads it anew (see wikiLinkAt). */
export function slashAt({ selection }: EditorState): (Extract<SlashCommandState, { range: SlashRange }> & { atBlockStart: boolean }) | null {
  if (!selection.empty) return null;
  const pos = selection.$from;
  // A tag or a picture in the line counts for one place, as it does in the positions.
  const textBefore = pos.parent.textBetween(0, pos.parentOffset, undefined, '\ufffc');
  const at = findSlashTrigger(textBefore);
  if (at < 0) return null;
  return {
    phase: 'commands',
    range: { from: pos.start() + at, to: pos.pos },
    query: textBefore.slice(at + 1),
    // Nothing but whitespace before the "/" in this block: only then are the block-insert commands
    // offered; mid-sentence it still opens, for the inline Reference entries.
    atBlockStart: textBefore.slice(0, at).trim().length === 0,
  };
}

export const SlashCommandExtension = Extension.create<SlashCommandOptions>({
  name: 'slashCommand',

  addOptions() {
    return {
      onStateChange: () => {},
    };
  },

  addProseMirrorPlugins() {
    const tell = tellOnChange(this.options.onStateChange);

    return [
      new Plugin({
        key: SLASH_COMMAND_KEY,

        view() {
          return {
            update(view) { tell(slashAt(view.state) ?? { phase: 'closed' }); },

            destroy() { tell({ phase: 'closed' }); },
          };
        },
      }),
    ];
  },
});
