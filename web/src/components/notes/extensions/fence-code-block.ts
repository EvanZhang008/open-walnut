/**
 * CodeBlock whose ``` shortcut fires on the THIRD BACKTICK.
 *
 * The stock rule (`^```([a-z]+)?[\s\n]$`) waits for a space or Enter after the
 * fence, so typing ``` visibly does nothing — the editor looks like it has no
 * code-block shortcut at all (user report, 2026-09-08). Notion and Slack convert
 * the moment the third backtick lands, and that is what people's fingers expect.
 *
 * Trade-off (same as Notion): a language tag can no longer be TYPED after the
 * fence, because the block already exists by the time "ts" would follow; the
 * stock ```lang␠ rule stays registered behind ours but is unreachable by typing
 * (input rules never see pastes). The `~~~lang␠` form still sets a language.
 * Backspace in the fresh empty block returns to a plain paragraph (CodeBlock's
 * own Backspace handler runs before undoInputRule); ⌘Z restores the typed text.
 *
 * It is also written with a fence longer than any in its code. The stock serializer always writes
 * three backticks: code with a line of ``` in it then ends at that line, and what stands below it in
 * the note reads as code the next time the note is opened.
 */

import CodeBlock from '@tiptap/extension-code-block';
import { textblockTypeInputRule } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import type { MarkdownSerializerState } from 'prosemirror-markdown';

/** Three backticks, or one more than the longest run a line of `code` starts with. */
function fenceFor(code: string): string {
  const runs = [...code.matchAll(/^[ \t]*(`{3,})/gm)].map((m) => m[1]!.length);
  return '`'.repeat(Math.max(2, ...runs) + 1);
}

export const FenceCodeBlock = CodeBlock.extend({
  addInputRules() {
    return [
      textblockTypeInputRule({ find: /^```$/, type: this.type }),
      ...(this.parent?.() ?? []),
    ];
  },
  addStorage() {
    return {
      ...this.parent?.(),
      // Only the writing: tiptap-markdown keeps its own reading of a code block.
      markdown: {
        serialize(state: MarkdownSerializerState, node: Doc) {
          const fence = fenceFor(node.textContent);
          state.write(`${fence}${(node.attrs.language as string | null) ?? ''}\n`);
          state.text(node.textContent, false);
          state.ensureNewLine();
          state.write(fence);
          state.closeBlock(node);
        },
      },
    };
  },
});
