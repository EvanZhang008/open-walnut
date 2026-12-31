/**
 * TipTap type augmentations for the notes editor.
 *
 * Two gaps the installed packages don't type against web's @tiptap/core@3.26.0:
 *
 * 1. `editor.storage.markdown` — `tiptap-markdown` exports a `MarkdownStorage`
 *    type but never augments core's (empty, open) `Storage` interface, so
 *    `editor.storage.markdown.getMarkdown()` is untyped. Declared here.
 *
 * 2. `setImage` — `@tiptap/extension-image` is resolved from the hoisted root
 *    (3.20.1) whose `Commands` augmentation targets a *different* core instance
 *    than web's 3.26.0, so the `image.setImage` command doesn't land on the
 *    3.26.0 `ChainedCommands`. Re-declare it against web's core here.
 *
 * Additive only — no runtime impact. Lives in the notes folder (owned).
 */
import '@tiptap/core';

declare module '@tiptap/core' {
  interface Storage {
    markdown: {
      getMarkdown(): string;
      options: Record<string, unknown>;
      /** Markdown to the HTML setContent loads (FileMarkdownEditor's untouched spelling). */
      parser: { parse(content: string, options?: { inline?: boolean }): string; /** markdown-it, with every rule the editor added once it has parsed. */ md: { parse(content: string, env: object): import('./source-blocks').Token[]; render(content: string): string; core: { ruler: { before(name: string, rule: string, run: (state: { env: { references?: Record<string, { href: string; title: string }> } }) => void): void } } } };
      serializer: { serialize(content: import('@tiptap/pm/model').Node | import('@tiptap/pm/model').Fragment): string };
    };
    /**
     * WikiEmbedNode's own storage (wiki-embed-node.ts). `notePath` is the vault
     * path of the note being edited — the NodeView sends it as `?note=` so the
     * server can break duplicate-attachment-filename ties by proximity. It is
     * document state, deliberately NOT a node attribute (it must never reach the
     * serialized markdown). Optional: the node is only registered when wiki
     * links are enabled.
     */
    wikiEmbed?: {
      notePath: string;
    };
  }

  interface Commands<ReturnType> {
    image: {
      /** Insert an image node. */
      setImage: (options: { src: string; alt?: string; title?: string }) => ReturnType;
    };
  }
}
