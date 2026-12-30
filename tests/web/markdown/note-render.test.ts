import { describe, it, expect } from 'vitest';
import { renderNoteMarkdown } from '@/utils/markdown';

/**
 * Contract for the task-NOTE renderer (renderNoteMarkdown / noteMarked instance).
 * Notes are agent-written technical prose, so two GFM behaviors are retuned
 * (otherwise a pair of approximate numbers like `~100 … ~25` strikes out the text
 * between them, and a literal `<a href>` example renders as a live anchor):
 *  - del requires DOUBLE tildes; a lone `~` stays literal.
 *  - raw inline/block HTML is escaped to visible text (then DOMPurify runs).
 * These pin the custom tokenizer/renderer against marked version bumps.
 */
describe('renderNoteMarkdown (noteMarked instance)', () => {
  it('lone tildes (approx numbers) stay literal, no paragraph-wide strikethrough', () => {
    const html = renderNoteMarkdown(
      'seed list UNDERCOUNTS ~100 packets. planting is ~25 trays across 15+ beds.',
    );
    expect(html).not.toContain('<del>');
    expect(html).toContain('~100 packets');
    expect(html).toContain('~25 trays');
  });

  it('double-tilde still produces <del>, including single-char content', () => {
    expect(renderNoteMarkdown('a ~~struck~~ b')).toContain('<del>struck</del>');
    expect(renderNoteMarkdown('~~x~~')).toContain('<del>x</del>');
  });

  it('unclosed/lone double-tilde does not crash and stays literal', () => {
    expect(renderNoteMarkdown('~~')).toContain('~~');
    expect(renderNoteMarkdown('open ~~never closed')).toContain('never closed');
  });

  it('a literal <a href> example in prose renders as visible text, not a live anchor', () => {
    const html = renderNoteMarkdown(
      'every label is <a href="/shelves/SHELF/labels/ID">, header line states "N labels"',
    );
    expect(html).not.toMatch(/<a\s+href="\/shelves/);
    expect(html).toContain('&lt;a href=');
  });

  it('block-level HTML is escaped to visible text too', () => {
    const html = renderNoteMarkdown('<div class="x">\nblock content\n</div>');
    expect(html).not.toContain('<div class="x">');
    expect(html).toContain('&lt;div');
  });

  it('script tags never survive (escape + DOMPurify double layer)', () => {
    const html = renderNoteMarkdown('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
  });

  it('HTML inside backticks renders as code, unaffected by the retunes', () => {
    const html = renderNoteMarkdown('returns JSON `{"html":"<table>"}` from the endpoint');
    expect(html).toMatch(/<code>.*&lt;table&gt;.*<\/code>/);
  });

  /**
   * A markdown comment is the ONE html shape that is dropped rather than escaped.
   * Obsidian hides comments and the global Marked instance loses them to DOMPurify,
   * so escaping them here would make Walnut the only reader that prints them, and
   * a note's format examples (`<!-- example row: ... -->`) would show up as prose
   * in the project detail pane.
   */
  describe('markdown comments are invisible, like every other reader of these bytes', () => {
    it('drops a block comment instead of printing it', () => {
      const html = renderNoteMarkdown('## Log\n\n<!-- example: - 2026-01-01 garden: beds watered -->\n');
      expect(html).toContain('<h2>Log</h2>');
      expect(html).not.toContain('&lt;!--');
      expect(html).not.toContain('example:');
    });

    it('keeps a header-only table intact when a comment sits under it', () => {
      const html = renderNoteMarkdown(
        '| Item | State |\n| --- | --- |\n<!-- example row: | Repaint the shed | in progress | -->\n',
      );
      expect(html).toContain('<th>Item</th>');
      // The comment must not become a visible table row, nor visible text.
      expect(html).not.toContain('Repaint the shed');
      expect(html).not.toContain('&lt;!--');
    });

    it('still escapes an html token that is a comment PLUS something else', () => {
      // The strictness matters: anything beyond one comment keeps the old
      // escaping, which is what makes hostile note HTML inert.
      const html = renderNoteMarkdown('<!-- ok --><img src=x onerror="alert(1)">\n');
      expect(html).toContain('&lt;');
      expect(html).not.toMatch(/<img[^>]*onerror/);
    });

    it('never lets a comment smuggle live markup through', () => {
      const html = renderNoteMarkdown('<!-- <script>alert(1)</script> -->\n');
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('alert(1)');
    });
  });
});
