import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { ID_LINK_KINDS, linkAgentIds } from '@/utils/id-links';
import { noteThreadLookup, resetThreadLinkFactsForTesting, setThreadLinksOn } from '@/utils/thread-link-facts';

/**
 * An id in agent text opens what it names (web/src/utils/id-links.ts, opened by
 * utils/open-anywhere.ts): a letter's always, a thread's with the experiment
 * thread_id_links on. 2026-11-02, the user on a Thread card that pointed at a
 * letter: "u can give me a link to the letter"; a thread id written beside a task
 * pill asked the same of threads.
 */

const ID = 'lt-mvx2abcd-9f3k';
const LINK = `<a class="letter-link" data-letter-id="${ID}" href="#" title="Open this letter">${ID}</a>`;

describe('letter ids in rendered agent text', () => {
  it('a bare id in prose, CJK prose and a code span becomes the letter link', () => {
    expect(renderMarkdownWithRefs(`The video is in letter ${ID}.`)).toContain(LINK);
    // U+89C6 U+9891 ... : CJK prose around the id.
    expect(renderMarkdownWithRefs(`\u89c6\u9891\u5728\u4fe1 ${ID} \u91cc`)).toContain(LINK);
    expect(renderMarkdownWithRefs(`see \`${ID}\``)).toContain(LINK);
  });

  it('[words](letter:<id>) is a link with those words', () => {
    const html = renderMarkdownWithRefs(`[the letter](letter:${ID})`);
    expect(html).toContain(`<a class="letter-link" data-letter-id="${ID}" href="#" title="Open this letter">the letter</a>`);
  });

  it('a raw <a href="letter:..."> is drawn as before the shared maker: no title of ours, the author\'s kept', () => {
    const plain = /<a [^>]*>the report<\/a>/.exec(renderMarkdownWithRefs(`<p>in <a href="letter:${ID}">the report</a></p>`))?.[0] ?? '';
    for (const attr of ['href="#"', 'class="letter-link"', `data-letter-id="${ID}"`]) expect(plain).toContain(attr);
    expect(plain).not.toContain('title=');
    const titled = /<a [^>]*>the report<\/a>/.exec(renderMarkdownWithRefs(`<p>in <a href="letter:${ID}" title="Spring planting">the report</a></p>`))?.[0] ?? '';
    expect(titled).toContain('title="Spring planting"');
    expect(titled).toContain('class="letter-link"');
  });

  it('a longer token, a path segment or an id inside a link stays as it is', () => {
    expect(linkAgentIds('<p>salt-lt-abc-defg and lt-abc-defgh-x</p>')).not.toContain('letter-link');
    expect(linkAgentIds(`<p>/tmp/${ID}/x</p>`)).not.toContain('letter-link');
    expect(linkAgentIds(`<p><a href="https://x.test/${ID}">${ID}</a></p>`)).not.toContain('letter-link');
    expect(linkAgentIds(`<button>${ID}</button>`)).not.toContain('letter-link');
  });

  it('a file preview (taskIds off) keeps the file as written', () => {
    expect(renderMarkdownWithRefs(`id ${ID}`, undefined, undefined, { taskIds: 'off' })).not.toContain('letter-link');
  });
});

const TH = 'th-3fa9c01b7e22';
const TH_LONG = 'th-0a1b2c3d4e5f60718293a4b5';
const threadLink = (id: string, label = id, title = 'Open this thread') =>
  `<a class="thread-link" data-thread-link="${id}" href="#" title="${title}">${label}</a>`;

describe('thread ids in rendered agent text (thread_id_links)', () => {
  beforeEach(() => { resetThreadLinkFactsForTesting(); setThreadLinksOn(true); });
  afterEach(() => { resetThreadLinkFactsForTesting(); });

  it('a bare id in prose, in either stored length, is the thread link', () => {
    expect(renderMarkdownWithRefs(`The tomato bed is on its card (thread ${TH}).`)).toContain(threadLink(TH));
    expect(renderMarkdownWithRefs(`held as ${TH_LONG}`)).toContain(threadLink(TH_LONG));
    // U+756A U+8304 ... : CJK prose around the id.
    expect(renderMarkdownWithRefs(`\u756a\u8304\u5728 ${TH} \u91cc`)).toContain(threadLink(TH));
  });

  it('[words](thread:<id>) is a link with those words, markdown inside kept', () => {
    expect(renderMarkdownWithRefs(`see [the seedling card](thread:${TH})`)).toContain(threadLink(TH, 'the seedling card'));
    expect(renderMarkdownWithRefs(`see [**watering**](thread:${TH})`)).toContain(threadLink(TH, '<strong>watering</strong>'));
    // No words: the id itself.
    expect(renderMarkdownWithRefs(`see [](thread:${TH})`)).toContain(threadLink(TH));
  });

  it('a raw <a href="thread:..."> written in HTML gets the same link, its words kept', () => {
    const html = renderMarkdownWithRefs(`<p>look at <a href="thread:${TH}">the compost card</a></p>`);
    const a = /<a [^>]*>the compost card<\/a>/.exec(html)?.[0] ?? '';
    for (const attr of ['href="#"', 'class="thread-link"', `data-thread-link="${TH}"`, 'title="Open this thread"']) expect(a).toContain(attr);
    // An author's own title is kept.
    const titled = /<a [^>]*>the compost card<\/a>/.exec(renderMarkdownWithRefs(`<p><a href="thread:${TH}" title="Turned weekly">the compost card</a></p>`))?.[0] ?? '';
    expect(titled).toContain('title="Turned weekly"');
    expect(titled).not.toContain('Open this thread');
  });

  it('inline code holding the id links in place, code font kept; a fenced block links the id inside it', () => {
    expect(renderMarkdownWithRefs(`see \`${TH}\``)).toContain(threadLink(TH));
    expect(renderMarkdownWithRefs(`see \`${TH}\``)).toMatch(/<code>[^]*thread-link[^]*<\/code>|thread-link[^]*<code>/);
    const block = renderMarkdownWithRefs('```\nthread_get {"id":"' + TH + '"}\n```');
    expect(block).toContain(`data-thread-link="${TH}"`);
    expect(block).toContain('<pre');
  });

  it('an id inside a URL, a path, a longer word or an existing link stays text', () => {
    expect(linkAgentIds(`<p>https://garden.test/${TH}</p>`)).not.toContain('thread-link');
    expect(linkAgentIds(`<p>/beds/${TH}/notes</p>`)).not.toContain('thread-link');
    expect(linkAgentIds(`<p>north-${TH} and ${TH}-old and ${TH}0</p>`)).not.toContain('thread-link');
    expect(linkAgentIds(`<p><a href="https://garden.test/x">${TH}</a></p>`)).not.toContain('thread-link');
    expect(linkAgentIds(`<button>${TH}</button>`)).not.toContain('thread-link');
    // Not a stored length: neither 6 nor 13 hex.
    expect(linkAgentIds('<p>th-facade and th-3fa9c01b7e22a</p>')).not.toContain('thread-link');
  });

  it('several ids in one line, letters and threads mixed, each become their own link', () => {
    const other = 'th-77aa00bb11cc';
    const html = linkAgentIds(`<p>${TH}, ${other} and ${ID}</p>`);
    expect(html).toContain(threadLink(TH));
    expect(html).toContain(threadLink(other));
    expect(html).toContain(LINK);
    expect(html.match(/<a /g)).toHaveLength(3);
  });

  it('a streaming reply cut in the middle of an id draws no link until the id is whole', () => {
    const whole = `the card ${TH} is done`;
    for (let cut = 'the card th'.length; cut < 'the card '.length + TH.length; cut++) {
      expect(renderMarkdownWithRefs(whole.slice(0, cut))).not.toContain('thread-link');
    }
    expect(renderMarkdownWithRefs(whole.slice(0, 'the card '.length + TH.length))).toContain(threadLink(TH));
  });

  it('a found thread shows its title on hover; an id no thread has reads as text and says so', () => {
    noteThreadLookup(TH, { node: 'garden-task-1', title: 'Water the "basil" bed' });
    expect(renderMarkdownWithRefs(`on ${TH}`)).toContain(threadLink(TH, TH, 'Open thread: Water the &quot;basil&quot; bed'));
    const gone = 'th-000000000bad';
    noteThreadLookup(gone, null);
    expect(renderMarkdownWithRefs(`on ${gone}`)).toContain(`<a class="thread-link thread-link-missing" data-thread-link="${gone}" href="#" title="No thread has this id" aria-disabled="true">${gone}</a>`);
  });

  // Whether the sanitizer drops a handler is the browser layer's to show (this tier's DOM is linkedom).
  it('the sanitizer keeps the link attributes', () => {
    const html = renderMarkdownWithRefs(`<a href="thread:${TH}">x</a> ${TH}`);
    expect(html.match(/data-thread-link="th-3fa9c01b7e22"/g)).toHaveLength(2);
  });

  it('the Board page text takes letters only (its frame opens no thread yet)', () => {
    const html = renderMarkdownWithRefs(`${TH} and ${ID} and [x](thread:${TH})`, undefined, undefined, { boardText: true });
    expect(html).not.toContain('thread-link');
    expect(html).toContain('letter-link');
  });

  it('a file preview (taskIds off) keeps the file as written', () => {
    expect(renderMarkdownWithRefs(`id ${TH}`, undefined, undefined, { taskIds: 'off' })).not.toContain('thread-link');
  });

  it('with the switch off a thread id is drawn exactly as before', () => {
    setThreadLinksOn(false);
    const text = `on ${TH}, \`${TH}\` and [the card](thread:${TH})`;
    const off = renderMarkdownWithRefs(text);
    expect(off).not.toContain('thread-link');
    expect(off).toContain(TH);
    // What marked itself draws for an unknown scheme: the link is dropped to its words or kept as an href, never ours.
    expect(off).not.toContain('data-thread-link');
    // Turning it on draws the links at once (the switch clears the render cache).
    setThreadLinksOn(true);
    expect(renderMarkdownWithRefs(text)).toContain('thread-link');
  });
});

describe('one maker for every id kind', () => {
  it('the kinds are exactly letter and thread: a third is classified here first', () => {
    expect(Object.keys(ID_LINK_KINDS)).toEqual(['letter', 'thread']);
  });

  it('no file draws an id link anchor itself: the maker builds every one from its registry', () => {
    const WEB = path.resolve('web/src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|js)$/.test(e.name)) files.push(p);
      }
    };
    walk(WEB);
    // Every kind's class and data attribute, as a literal in markup or in a DOM write.
    const marks = Object.values(ID_LINK_KINDS).flatMap((k) => [`class="${k.cls}`, `${k.attr}="`, `classList.add('${k.cls}')`, `setAttribute('${k.attr}'`]);
    const makers = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf-8');
      return marks.some((m) => src.includes(m));
    }).map((f) => path.relative(WEB, f).split(path.sep).join('/'));
    expect(makers).toEqual([]);
    const maker = fs.readFileSync(path.join(WEB, 'utils/id-links.ts'), 'utf-8');
    for (const k of Object.values(ID_LINK_KINDS)) expect(maker).toContain(`cls: '${k.cls}', attr: '${k.attr}'`);
  });
});
