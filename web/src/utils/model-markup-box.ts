/**
 * What every purifier that writes model markup into the page does, so the markup stays in
 * its box (globals.css clips each host of rendered output, `.markdown-body`/`.wn-model-html`).
 *
 * Two ways out of a clip it closes:
 *  - the top layer, drawn above every ancestor's clip: a model's `<div popover id=p>`
 *    opened by its `<button popovertarget=p>` (or a `<dialog>` shown modal by
 *    `command="show-modal"`) covers the whole window and takes its clicks. DOMPurify keeps
 *    these attributes by default.
 *  - a negative top or bottom margin, which moves the host itself (below).
 * Guard: tests/web/markdown/model-markup-contained.test.ts.
 */
export const TOP_LAYER_ATTRS: ReadonlySet<string> = new Set([
  'popover', 'popovertarget', 'popovertargetaction', 'command', 'commandfor', 'interestfor',
]);

/** The part of a DOMPurify instance this needs (no import: this file writes no HTML). */
interface Purifier {
  isSupported?: boolean;
  addHook(name: 'uponSanitizeAttribute', hook: (node: Element, data: { attrName: string; keepAttr: boolean }) => void): void;
  addHook(name: 'afterSanitizeAttributes', hook: (node: Element) => void): void;
}

/**
 * A negative top or bottom margin collapses through the host's own edge and moves the
 * host itself (and its clip) over the app's elements above or below it, so a model's
 * inline style keeps none. (A rich reply's own `<style>` can still write one: its box,
 * `.rich-blocks-box`, is its own formatting context, where no margin collapses out.)
 */
const VERTICAL_MARGINS = ['margin-top', 'margin-bottom', 'margin-block-start', 'margin-block-end'];

function dropNegativeVerticalMargins(node: Element): void {
  const style = (node as HTMLElement).style as CSSStyleDeclaration | undefined;
  if (!style || !node.hasAttribute('style')) return;
  for (const prop of VERTICAL_MARGINS) {
    if (style.getPropertyValue(prop).trim().startsWith('-')) style.removeProperty(prop);
  }
}

/** Make `purify` keep model markup in its box: no TOP_LAYER_ATTRS, no negative vertical margin. */
export function holdMarkupInBox(purify: Purifier): void {
  // No DOM (a node-env import): no hooks to add.
  if (purify.isSupported) purify.addHook('uponSanitizeAttribute', (_node, data) => {
    if (TOP_LAYER_ATTRS.has(data.attrName.toLowerCase())) data.keepAttr = false;
  });
  if (purify.isSupported) purify.addHook('afterSanitizeAttributes', dropNegativeVerticalMargins);
}
