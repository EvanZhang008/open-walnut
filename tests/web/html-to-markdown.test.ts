/**
 * Rich paste → markdown for the plain-textarea composers.
 *
 * The plain-text flavour of a copied wiki page is a flat run of lines with no
 * list markers and no nesting, so the converter walks the clipboard's text/html
 * instead. These pin the shapes rich editors put on the clipboard, and the gate
 * that leaves prose-only HTML to the browser's native paste.
 */
import { describe, it, expect } from 'vitest';
import { parseHTML } from 'linkedom';
import { pastedHtmlToMarkdown, domToMarkdown, isOfficeClipboardHtml } from '../../web/src/utils/html-to-markdown';

const parse = (html: string) => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document.body as unknown as ParentNode;
const md = (html: string) => pastedHtmlToMarkdown(html, parse);

describe('pastedHtmlToMarkdown: the gate', () => {
  it('leaves prose-only HTML to the native paste', () => {
    expect(md('<meta charset="utf-8"><p>Just a sentence.</p><p>Another.</p>')).toBeNull();
  });

  it('leaves syntax-coloured editor code (div/span soup) to the native paste', () => {
    const vscode = '<meta charset="utf-8"><div style="color:#d4d4d4;white-space:pre;"><div><span style="color:#569cd6;">const</span><span> x = 1;</span></div><div><span>  return x;</span></div></div>';
    expect(md(vscode)).toBeNull();
  });

  it('ignores empty input and non-HTML strings', () => {
    expect(md('')).toBeNull();
    expect(md('1 < 2 and 3 > 2')).toBeNull();
  });

  it('takes over as soon as there is a list, heading, table, code block or quote', () => {
    expect(md('<ul><li>a</li></ul>')).toBe('- a');
    expect(md('<h2>Title</h2>')).toBe('## Title');
    expect(md('<blockquote><p>quoted</p></blockquote>')).toBe('> quoted');
    expect(md('<pre>x = 1</pre>')).toBe('```\nx = 1\n```');
  });
});

describe('lists: the shape a ProseMirror-style wiki editor copies', () => {
  // Each item's text is wrapped in <p>; nested lists sit after it inside the same <li>;
  // empty paragraphs and an empty trailing item pad the selection.
  const wiki = `<meta charset='utf-8'>
<p></p><p></p>
<p>Garden</p>
<ol>
  <li><p>Seeds - sort the seed list, each packet goes to a different bed.</p></li>
  <li><p>Why raised beds over pots</p>
    <ol>
      <li><p>Good points</p>
        <ol>
          <li><p>Pots dry out quickly; a raised bed stays damp after one watering.</p></li>
          <li><p>More flexible: a bed can hold herbs or a row of beans.</p></li>
        </ol>
      </li>
      <li><p>The downside is bed upkeep: weeds, slugs.</p>
        <ol>
          <li><p>Easier: a layer of straw covers the soil, so fewer weeds grow.</p></li>
          <li><p>The shed's rake is enough</p></li>
        </ol>
      </li>
    </ol>
  </li>
  <li><p>Watering</p></li>
  <li><p>Repaint the shed and label the shelves</p></li>
  <li><p>Compost, and plant markers</p></li>
  <li><p></p></li>
</ol>
<p></p>
<p>Not included :</p>
<ol><li><p>Pond</p></li><li><p>The lighthouse model is covered on a separate page</p></li></ol>`;

  it('keeps numbering, nesting and drops the empty padding blocks', () => {
    expect(md(wiki)).toBe([
      'Garden',
      '',
      '1. Seeds - sort the seed list, each packet goes to a different bed.',
      '2. Why raised beds over pots',
      '   1. Good points',
      '      1. Pots dry out quickly; a raised bed stays damp after one watering.',
      '      2. More flexible: a bed can hold herbs or a row of beans.',
      '   2. The downside is bed upkeep: weeds, slugs.',
      '      1. Easier: a layer of straw covers the soil, so fewer weeds grow.',
      "      2. The shed's rake is enough",
      '3. Watering',
      '4. Repaint the shed and label the shelves',
      '5. Compost, and plant markers',
      '',
      'Not included :',
      '',
      '1. Pond',
      '2. The lighthouse model is covered on a separate page',
    ].join('\n'));
  });

  it('bullets nest under numbers with marker-width indentation', () => {
    expect(md('<ol><li>one<ul><li>sub a</li><li>sub b</li></ul></li><li>two</li></ol>'))
      .toBe('1. one\n   - sub a\n   - sub b\n2. two');
  });

  it('honours the start attribute of a list copied mid-way', () => {
    expect(md('<ol start="7"><li>seven</li><li>eight</li></ol>')).toBe('7. seven\n8. eight');
  });

  it('renders task lists with checkboxes', () => {
    expect(md('<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>'))
      .toBe('- [x] done\n- [ ] todo');
  });

  it('keeps a fenced code block inside a list item indented to the item', () => {
    expect(md('<ol><li><p>Run</p><pre><code class="language-sh">npm test\nnpm run build</code></pre></li><li>Done</li></ol>'))
      .toBe('1. Run\n   ```sh\n   npm test\n   npm run build\n   ```\n2. Done');
  });

  it('renders a stray <li> without a list parent as a bullet', () => {
    expect(domToMarkdown(parse('<div><li>alone</li></div>'))).toBe('- alone');
  });
});

describe('inline formatting', () => {
  it('bold, italic, strikethrough and inline code, with the spaces kept outside the marks', () => {
    expect(md('<h3>t</h3><p>a <strong>bold </strong>word, <em>it</em>, <s>gone</s>, <code>x</code></p>'))
      .toBe('### t\n\na **bold** word, *it*, ~~gone~~, `x`');
  });

  it("ignores Google Docs' font-weight:normal <b> wrapper", () => {
    expect(md('<b style="font-weight:normal;" id="docs-internal-guid-1"><h1>Doc</h1><p>text</p></b>'))
      .toBe('# Doc\n\ntext');
  });

  it('links: labelled ones become markdown links, bare URLs stay bare, relative hrefs keep only the text', () => {
    expect(md('<ul><li><a href="https://example.com/x">Docs</a></li><li><a href="https://example.com/y">https://example.com/y</a></li><li><a href="/rel">Rel</a></li></ul>'))
      .toBe('- [Docs](https://example.com/x)\n- https://example.com/y\n- Rel');
  });

  it('drops data-URI images down to their alt text', () => {
    expect(md('<h1>H</h1><p><img alt="diagram" src="data:image/png;base64,AAAA"></p><p><img alt="" src="https://example.com/a.png"></p>'))
      .toBe('# H\n\ndiagram\n\n![](https://example.com/a.png)');
  });

  it('collapses HTML whitespace runs and nbsp like a browser would', () => {
    expect(md('<ul><li>a&nbsp;&nbsp;b\n   c</li></ul>')).toBe('- a b c');
  });
});

describe('blocks', () => {
  it('headings, horizontal rules and line breaks', () => {
    expect(md('<h1>One</h1><p>first<br>second</p><hr><h2>Two</h2>')).toBe('# One\n\nfirst\nsecond\n\n---\n\n## Two');
  });

  it('blockquotes prefix every line, keeping blank lines between their paragraphs', () => {
    expect(md('<blockquote><p>a</p><p>b</p></blockquote>')).toBe('> a\n>\n> b');
  });

  it('code blocks keep their whitespace verbatim (including blank lines) and pick up the language', () => {
    expect(md('<pre class="language-ts">a\n\n\n  b</pre>')).toBe('```ts\na\n\n\n  b\n```');
  });

  it('tables become GFM tables with a header row and escaped pipes', () => {
    expect(md('<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a|b</td><td>1</td></tr><tr><td>c</td></tr></tbody></table>'))
      .toBe('| Name | Value |\n| --- | --- |\n| a\\|b | 1 |\n| c | |');
  });

  it('skips scripts, styles and hidden nodes', () => {
    expect(md('<style>p{}</style><script>x()</script><ul><li>keep</li><li style="display:none">hide</li></ul>')).toBe('- keep');
  });
});

/**
 * Excel/Word/PowerPoint put a PICTURE of the selection on the clipboard next to
 * the real HTML. Copied cells must paste as cells, not as a screenshot, so the
 * text has to win over the composer's image branch. These pin the sniff that
 * makes it win, and the cases that must still paste as an image.
 */
describe('isOfficeClipboardHtml', () => {
  // The shape Excel for Mac actually puts on the clipboard, trimmed.
  const excel = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta name=Generator content="Microsoft Excel 15"><style>.xl65 { mso-number-format:General; }</style></head>
<body><table><tr><td class=xl65>Bed</td><td class=xl65>Seeds</td></tr><tr><td>herb-bed-2</td><td>120</td></tr></table></body></html>`;

  const word = `<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=ProgId content=Word.Document>
<meta name=Generator content="Microsoft Word 15"></head><body><p class=MsoNormal>A sentence from Word.</p></body></html>`;

  it('recognises an Excel and a Word clipboard', () => {
    expect(isOfficeClipboardHtml(excel)).toBe(true);
    expect(isOfficeClipboardHtml(word)).toBe(true);
  });

  it('leaves every other clipboard alone, so screenshots still paste as images', () => {
    expect(isOfficeClipboardHtml(null)).toBe(false);
    expect(isOfficeClipboardHtml('')).toBe(false);
    expect(isOfficeClipboardHtml('<meta charset="utf-8"><p>From a web page.</p>')).toBe(false);
    // A Google Sheets range: no Office markers, and its plain flavour is fine.
    expect(isOfficeClipboardHtml('<google-sheets-html-origin><table><tr><td>a</td></tr></table>')).toBe(false);
  });

  it('an image copied OUT of a Word doc stays an image (Office HTML with no text)', () => {
    const picture = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><!--StartFragment-->`
      + `<img width=320 height=200 src="file:///image001.png">&nbsp;<!--EndFragment--></body></html>`;
    expect(isOfficeClipboardHtml(picture)).toBe(false);
  });

  it('an Excel range becomes a markdown table, not a screenshot', () => {
    expect(md(excel)).toBe('| Bed | Seeds |\n| --- | --- |\n| herb-bed-2 | 120 |');
  });
});
