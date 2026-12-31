/**
 * tiptap-markdown runs every extension's `parse.setup` before each parse, and a setup adds its markdown-it
 * rules: without this an editor's parser has one more copy of each rule for every text it has read, and
 * every later parse tries them all. A rule of a name the parser has already is not added again; a second
 * copy never does anything the first did not.
 */
interface Ruler { __find__(name: string): number; push: Add; before: Add; after: Add }
type Add = (...args: unknown[]) => void;

const patched = new WeakSet<object>();

export function rulesOnce(md: { core: { ruler: unknown }; block: { ruler: unknown }; inline: { ruler: unknown } }): void {
  if (patched.has(md)) return;
  patched.add(md);
  for (const { ruler } of [md.core, md.block, md.inline] as Array<{ ruler: Ruler }>) {
    for (const how of ['push', 'before', 'after'] as const) {
      const add = ruler[how];
      ruler[how] = (...args) => { if (ruler.__find__(args[how === 'push' ? 0 : 1] as string) < 0) add.apply(ruler, args); };
    }
  }
}
