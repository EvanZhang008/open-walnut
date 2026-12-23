/** The class of a rendered paragraph whose box spaces a paragraph after a paragraph (RenderMarkdownOptions paragraphClass). */
export const PARAGRAPH_CLASS = 'md-para';

/**
 * What the sanitizer returns for a render that holds no markup but marked's own paragraph, or null
 * when the render needs the sanitizer. No `<` anywhere: the sanitizer hands that back as it came.
 * One `<p>` around words that a parse and a write leave as they are (no tag, entity, NUL, CR or
 * no-break space): the same bytes, with the class when the box asks for it.
 *
 * Most card, status and chat lines are this, and the sanitizer's setup alone (its lists are built
 * again on every call) was a third of such a line's render: 25 ms of a 60 card Board's open
 * (2026-12-22). Held to the sanitizer's own answer in tests/e2e/browser/plain-render.spec.ts.
 */
export function plainRender(html: string, paragraphClass: boolean): string | null {
  if (!html.includes('<')) return html;
  const words = /^<p>([^<>&\0\r\u00a0]*)<\/p>(\n?)$/.exec(html);
  if (!words) return null;
  return paragraphClass ? `<p class="${PARAGRAPH_CLASS}">${words[1]}</p>${words[2]}` : html;
}
