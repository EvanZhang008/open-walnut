import { describe, it, expect } from 'vitest';
import { renderMarkdownWithRefs, renderNoteMarkdown, markdownToRichHtml } from '@/utils/markdown';

/**
 * Contract: strikethrough requires DOUBLE tildes on EVERY renderer, not just the
 * task-note one.
 *
 * marked's default `del` tokenizer opens on a SINGLE `~`, so two unrelated
 * approximations in one paragraph ("holding ~300K seeds … tray (~15 min refill)")
 * pair up and strike out everything between them, including the <strong> runs.
 * The same global `marked` singleton backs the session Files tab, chat, the
 * Changed tab's markdown rows, the context inspector and copy-as-rich-text.
 *
 * The note renderer has its own LOCAL rule; these tests pin the retune at the
 * shared level so a marked bump or a new consumer can't silently regress it.
 * GitHub itself only strikes on `~~`, so double-tilde is the GFM-correct behavior.
 */

/** Several lone tildes around a bold run; a "(~" can close a strike under the single-tilde rule. */
const GARDEN_PROSE =
  'The garden seed cabinet (holding ~300K seeds, the largest in the village) is ' +
  '**sorted by colour and then by season**, with ~120 labels on each of the ' +
  'shelves, one for every kind of flower, and a spare drawer at the bottom (for ' +
  'empty packets). Each sorting round empties the top tray (~15 min to refill), ' +
  'updates the SEED list on the door, and leaves the watering cans on Shelf 2.';

describe('del requires double tildes (global marked singleton)', () => {
  it('a paragraph with several approximations renders with NO strikethrough', () => {
    const html = renderMarkdownWithRefs(GARDEN_PROSE);
    expect(html).not.toContain('<del>');
    // The approximations survive as literal text…
    expect(html).toContain('~300K');
    expect(html).toContain('~120');
    expect(html).toContain('~15 min');
    // …and the bold run inside the former strike range is still bold.
    expect(html).toContain('<strong>sorted by colour and then by season</strong>');
  });

  it('a single pair of lone tildes cannot strike across a paragraph', () => {
    const html = renderMarkdownWithRefs('grew to ~100 nodes, then dropped to ~25 nodes.');
    expect(html).not.toContain('<del>');
    expect(html).toContain('~100 nodes');
    expect(html).toContain('~25 nodes');
  });

  it('double-tilde still produces <del> on the chat/file path', () => {
    expect(renderMarkdownWithRefs('a ~~struck~~ b')).toContain('<del>struck</del>');
    expect(renderMarkdownWithRefs('~~x~~')).toContain('<del>x</del>');
  });

  it('an odd lone tilde does not swallow a later real strike', () => {
    const html = renderMarkdownWithRefs('about ~5 items and ~~this is struck~~ here');
    expect(html).toContain('<del>this is struck</del>');
    expect(html).toContain('~5 items');
  });

  it('unclosed double-tilde stays literal and does not crash', () => {
    expect(renderMarkdownWithRefs('~~')).toContain('~~');
    expect(renderMarkdownWithRefs('open ~~never closed')).toContain('never closed');
  });

  it('tildes inside code are untouched by the retune', () => {
    const html = renderMarkdownWithRefs('run `rm ~/tmp/~cache~` now');
    expect(html).not.toContain('<del>');
    expect(html).toContain('<code>');
  });

  it('copy-as-rich-text shares the contract (same singleton)', () => {
    const html = markdownToRichHtml('grew ~100 then ~25');
    expect(html).not.toContain('<del>');
    expect(markdownToRichHtml('a ~~struck~~ b')).toContain('<del>struck</del>');
  });

  it('the note renderer keeps its own double-tilde behavior', () => {
    const html = renderNoteMarkdown('the seed list HOLDS ~100 packets, the shed has ~25 pots.');
    expect(html).not.toContain('<del>');
    expect(renderNoteMarkdown('a ~~struck~~ b')).toContain('<del>struck</del>');
  });

  it('a tilde-fenced code block is still code, not a strike', () => {
    const html = renderMarkdownWithRefs(['~~~', 'approx ~5 things', '~~~'].join('\n'));
    expect(html).not.toContain('<del>');
    expect(html).toContain('<code');
  });
});
