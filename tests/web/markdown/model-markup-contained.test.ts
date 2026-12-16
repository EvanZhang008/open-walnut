/**
 * Model markup never paints or takes clicks outside its own box.
 *
 * 2026-12-15, a review probe: `<a href="…" style="position:fixed;inset:0">x</a>` in a reply
 * rendered as a link over the whole window that caught every click. Rendered output keeps a
 * model's `style` and `class` on purpose (rich output draws coloured, laid-out HTML), so the
 * class is "a place that writes model HTML into the page without a box that holds it": an
 * inline style (fixed, absolute, a transform, a giant shadow), one of the app's own fixed
 * classes (`wn-scrim`), or a model `<style>` rule.
 *
 * Two ways a place is safe, and this file makes every place pick one:
 *  - BOXED: its host element carries `markdown-body` or `wn-model-html`, which globals.css
 *    clips (`clip-path`, measured to hold paint and hit testing in Chromium and WebKit for a
 *    block box; tests/e2e/browser/model-output-contained.spec.ts proves it in the real app).
 *    A clip does not hold on an inline box in WebKit, so a `span` host is never boxed by
 *    `markdown-body` (the CSS skips it); a `wn-model-html` span must be a flex item.
 *  - UNBOXED: the html it writes keeps no model `style` and no class but the pipeline's
 *    (`inline` and `boardText` renders: unboxedModelMarkup), or carries no model markup at all.
 *
 * A new `dangerouslySetInnerHTML` host fails here until it is one of the two.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdownWithRefs, unboxedModelMarkup, PIPELINE_CLASSES } from '@/utils/markdown';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WEB = path.join(ROOT, 'web/src');
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/');

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (ext.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

/** Every `dangerouslySetInnerHTML=` host: its file, tag and className text. */
function hosts() {
  const out: Array<{ file: string; tag: string; cls: string }> = [];
  for (const file of walk(WEB, /\.tsx$/)) {
    const src = fs.readFileSync(file, 'utf-8');
    for (const m of src.matchAll(/dangerouslySetInnerHTML\s*=/g)) {
      const before = src.slice(0, m.index);
      // The opening tag this attribute sits in: the last `<Name ` before it (a generic such as
      // `MouseEvent<HTMLElement>` follows a name, and a tag named in a comment has no attributes).
      const open = [...before.matchAll(/(?<![\w$])<([A-Za-z][\w.]*)\s/g)].pop();
      if (!open) continue;
      const tagText = src.slice(open.index!, m.index);
      const c = /className=\{?(?:`([^`]*)`|'([^']*)'|"([^"]*)")/.exec(tagText);
      const cls = c ? (c[1] ?? c[2] ?? c[3] ?? '') : '';
      out.push({ file: rel(file), tag: open[1]!, cls });
    }
  }
  return out;
}

const BOX_CLASS = /(?:^|\s)(?:markdown-body|wn-model-html)(?:\s|$)/;

/** Hosts with no box, and why model markup cannot leave them. Key: `file <tag.class>`. */
const UNBOXED: Record<string, string> = {
  'web/src/components/common/AgentText.tsx <Tag.markdown-body ${className ?? \'\'}>':
    'a div when block (boxed by markdown-body); a span only for `inline`, which renders with unboxedModelMarkup',
  'web/src/components/chat/ChatMessage.tsx <span.chat-collapsed-summary wn-title>':
    'renderInlineMarkdown: an inline render, unboxedModelMarkup',
  'web/src/components/sessions/SessionDiffView.tsx <span.session-diff-ai-text>':
    'SUMMARY_SANITIZE keeps no attribute (data-* and aria-* off too)',
  'web/src/components/common/FileContentView.tsx <pre.file-viewer-code>':
    "a file's text, escaped and syntax coloured by the app",
  'web/src/components/sessions/SessionMessage.tsx <pre.chat-tool-block-pre>':
    'tool input JSON, escaped (injectJsonIdLinks over escapeHtml)',
};

describe('every model HTML host is boxed or unboxed on purpose', () => {
  const all = hosts();

  it('finds the hosts (a broken scan would pass everything)', () => {
    expect(all.length).toBeGreaterThan(15);
    expect(all.some((h) => h.file.endsWith('RichBlocks.tsx') && BOX_CLASS.test(h.cls))).toBe(true);
  });

  it('each host is boxed, or listed with its reason', () => {
    const unclassified = all
      .filter((h) => !(BOX_CLASS.test(h.cls) && h.tag !== 'span' && h.tag !== 'Tag'))
      .filter((h) => !(h.tag === 'span' && /(?:^|\s)wn-model-html(?:\s|$)/.test(h.cls)))
      .map((h) => `${h.file} <${h.tag}.${h.cls}>`)
      .filter((key) => !(key in UNBOXED));
    expect(unclassified, 'a new host of model HTML: box it (markdown-body / wn-model-html) or render it unboxed').toEqual([]);
  });

  it('no listed exception is stale', () => {
    const keys = new Set(all.map((h) => `${h.file} <${h.tag}.${h.cls}>`));
    expect(Object.keys(UNBOXED).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('the box is a clip on every block host, never on an inline span', () => {
    const css = fs.readFileSync(path.join(WEB, 'styles/globals.css'), 'utf-8');
    expect(css).toMatch(/\.markdown-body:not\(span\),\s*\.wn-model-html\s*\{\s*clip-path:\s*inset\(-4px\);\s*\}/);
  });

  it("a rich reply's wrapper sits in a box its own CSS cannot match", () => {
    // `body` in a reply's <style> maps to `.rich-blocks` (rich-css-scope.ts), so the clip is its parent's.
    const src = fs.readFileSync(path.join(WEB, 'components/chat/RichBlocks.tsx'), 'utf-8');
    expect(src).toMatch(/<div key="rich" className="rich-blocks-box wn-model-html">\s*<div ref=\{setHost\} className="rich-blocks" data-rblk=/);
  });
});

/** HTML written into the page outside JSX: each place, and what holds its markup in. */
const IMPERATIVE: Record<string, string> = {
  'web/src/utils/markdown.ts': 'detached templates for post-passes; the result goes to a host above',
  'web/src/components/chat/ChatMessage.tsx': 'a detached template for a post-pass; the result goes to a host above',
  'web/src/components/notes/notes-markdown.ts': 'a detached template for a post-pass',
  'web/src/components/notes/extensions/math-render.ts': 'KaTeX output of a formula, inside the notes editor',
  'web/src/components/board/board-runtime.frame.js': 'inside the Board frame, its own document (Board text renders with boardText)',
  'web/src/components/board/board-elements.frame.js': 'the Board frame\'s own fixed markup',
  'web/src/components/board/board-items.frame.js': 'the Board frame\'s own fixed markup',
};

describe('HTML written outside JSX', () => {
  it('each file that writes innerHTML / insertAdjacentHTML / outerHTML is listed with its reason', () => {
    const writers = walk(WEB, /\.(?:tsx?|js)$/)
      // Code lines only: a comment that names `innerHTML` writes nothing.
      .filter((f) => fs.readFileSync(f, 'utf-8').split('\n').some((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)
        && /\.(?:innerHTML|outerHTML)\s*=(?!=)|insertAdjacentHTML\(/.test(line)))
      .map(rel);
    expect(writers.filter((f) => !(f in IMPERATIVE)), 'a new writer of page HTML: hold its markup in a box or list why it cannot leave').toEqual([]);
    expect(Object.keys(IMPERATIVE).filter((f) => !writers.includes(f))).toEqual([]);
  });

  it('a third-party renderer draws into a clipped box (Word and PowerPoint previews)', () => {
    expect(fs.readFileSync(path.join(WEB, 'components/common/OfficePreview.tsx'), 'utf-8'))
      .toContain('className="fv-office-body wn-model-html"');
  });
});

describe('the top layer is closed to model markup', () => {
  it('every DOMPurify instance drops the attributes that open the top layer', () => {
    // The shared singleton (markdown.ts) and every `DOMPurify()` made elsewhere.
    for (const file of walk(WEB, /\.(?:tsx?|js)$/)) {
      const src = fs.readFileSync(file, 'utf-8');
      for (const m of src.matchAll(/const (\w+) = DOMPurify\(\)/g)) {
        expect(src, `${rel(file)}: ${m[1]}`).toContain(`holdMarkupInBox(${m[1]})`);
      }
    }
    expect(fs.readFileSync(path.join(WEB, 'utils/markdown.ts'), 'utf-8')).toContain('holdMarkupInBox(DOMPurify)');
  });
});

describe('an unboxed render keeps no model style and no class but the pipeline\'s', () => {
  it('an inline render drops a fixed style and an app class, keeps a task link', () => {
    const html = renderMarkdownWithRefs(
      'See <a href="https://example.com" style="position:fixed;inset:0">x</a> and <span class="wn-scrim">y</span> <a class="wn-scrim session-link" data-session-id="abcd1234" href="/sessions?id=abcd1234">S</a>',
      undefined, undefined, { inline: true, inlineImages: false },
    );
    expect(html).not.toContain('position:fixed');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('wn-scrim');
    expect(html).toContain('class="session-link"');
  });

  it('an inline render keeps no svg (it paints past its own size with no style)', () => {
    const html = renderMarkdownWithRefs('Look <svg width="8" height="8" overflow="visible"><rect x="-5000" y="-5000" width="20000" height="20000"/></svg> here', undefined, undefined, { inline: true, inlineImages: false });
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<rect');
  });

  it('an inline render keeps ruby annotations as ruby', () => {
    const html = renderMarkdownWithRefs('<ruby>\u6f22<rt>kan</rt></ruby> word', undefined, undefined, { inline: true, inlineImages: false });
    expect(html).toContain('<ruby>');
    expect(html).toContain('<rt>kan</rt>');
  });

  it('text that reads class="…" stays as written', () => {
    expect(unboxedModelMarkup('<p>write class="wn-scrim" here</p>')).toContain('class="wn-scrim" here');
  });

  it('a boxed render keeps the model\'s colours (rich output needs them)', () => {
    const html = renderMarkdownWithRefs('<span style="color:#c00">red</span> word');
    expect(html).toContain('style="color:#c00"');
  });

  it('the pipeline classes are the ones the pipeline writes', () => {
    const src = ['utils/markdown.ts', 'utils/id-links.ts'].map((f) => fs.readFileSync(path.join(WEB, f), 'utf-8')).join('\n');
    for (const name of PIPELINE_CLASSES) expect(src, name).toMatch(new RegExp(`class="(?:[^"]*\\s)?${name}[\\s"]|'${name}'`));
  });
});
