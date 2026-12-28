import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { fromOutside } from './outside-write';

/**
 * A key acts where the page shows the caret. The browser moves it at once (a press, End, an arrow) and tells
 * the editor in a task of its own, which a key pressed right after can come before: End after a press on a tag
 * left the tag selected for the editor, and the next letter took its place (2026-12-28).
 */
export const KeysAtCaret = Extension.create({
  name: 'keysAtCaret',
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handleDOMEvents: {
          keydown: (view, e) => (view.composing || e.keyCode === 229 ? false : fromOutside(view, () => false)),
          keypress: (view) => (view.composing ? false : fromOutside(view, () => false)),
        },
      },
    })];
  },
});
