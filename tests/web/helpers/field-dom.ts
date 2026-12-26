/**
 * What linkedom leaves out that a card's own field needs (card-foot-field.ts): a textarea drawn with a kept draft holds
 * it (React writes it as `defaultValue`), it takes a caret, and what is on the page has a place there.
 */
export function fieldsAsInABrowser(window: { HTMLElement: unknown; HTMLTextAreaElement: unknown }): void {
  const el = (window.HTMLElement as { prototype: object }).prototype
  // The first only: once it holds words, a browser's textarea keeps them whatever its default becomes.
  const drawn = new WeakSet<Element>()
  Object.defineProperty((window.HTMLTextAreaElement as { prototype: object }).prototype, 'defaultValue', {
    configurable: true, get(this: Element) { return this.textContent ?? '' }, set(this: Element, v: string) { if (!drawn.has(this)) { drawn.add(this); this.textContent = v } },
  })
  Object.assign(el, { setSelectionRange() {}, getClientRects(this: Element) { return this.isConnected ? [{}] : [] } })
}
