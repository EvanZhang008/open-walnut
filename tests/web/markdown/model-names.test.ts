/**
 * A model's names are its own (web/src/utils/model-names.ts).
 *
 * 2026-12-15: model markup kept every class, id, name and data attribute it wrote, and the
 * app's own selectors matched them from outside the reply's box: a phone rule hid the
 * composer for `<span data-session-gone="true">`, and `[data-prompt-pending]` set the phone
 * bar's subtitle from a fake card. The class of the bug is "an app selector that can match
 * an element a model wrote", so this file pins both halves:
 *  - the renaming: every name a model writes lands in `wnm-`, and its own `<style>` follows;
 *    the pipeline's own names (links, code frames) are a fixed point of it;
 *  - the app's stylesheets: every `:has()` (the selector that reads an element INSIDE a box
 *    to style one OUTSIDE it) keys on a name a model cannot write, or is listed with why
 *    it cannot reach model output. A new one fails here until it is one of the two.
 * All inputs are made up.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renameModelNames, renameSelectorNames, isPipelineClass, isPipelineData, MODEL_NAME_PREFIX,
  CODE_BUTTON_CLASSES, OVERLAY_ROLES,
} from '@/utils/model-names';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { scopeStyleHtml } from '@/utils/rich-css-scope';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WEB = path.join(ROOT, 'web/src');

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (ext.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

/** Parse `html` into a detached container (the tier's DOM has no live document to write to). */
function fragment(html: string): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = html;
  return box;
}

function renamed(html: string): string {
  const box = fragment(html);
  for (const el of box.querySelectorAll('*')) renameModelNames(el);
  return box.innerHTML;
}

describe('every name a model writes is its own', () => {
  it('classes, ids, names, labels and data attributes move into the namespace', () => {
    const out = renamed('<div class="open-walnut-fullscreen card" id="root" data-session-gone="true" data-prompt-tool="x"><input type="radio" name="wz" id="s1"><label for="s1">Go</label><span aria-labelledby="a b">t</span></div>');
    expect(out).toContain('class="wnm-open-walnut-fullscreen wnm-card"');
    expect(out).toContain('id="wnm-root"');
    expect(out).toContain('data-wnm-session-gone="true"');
    expect(out).toContain('data-wnm-prompt-tool="x"');
    expect(out).toContain('name="wnm-wz"');
    expect(out).toContain('for="wnm-s1"');
    expect(out).toContain('aria-labelledby="wnm-a wnm-b"');
    expect(out).not.toMatch(/\sdata-session-gone=|\sid="root"|class="open-walnut/);
  });

  it('fragment links and SVG paint references follow the ids they name', () => {
    const out = renamed('<a href="#part">p</a><a href="#">file</a><svg><defs><linearGradient id="g"></linearGradient></defs><rect fill="url(#g)" style="stroke: url(\'#g\')"></rect><use href="#g"></use></svg>');
    expect(out).toContain('href="#wnm-part"');
    expect(out).toContain('href="#"');
    expect(out).toContain('id="wnm-g"');
    expect(out).toContain('fill="url(#wnm-g)"');
    expect(out).toContain("url('#wnm-g')");
    expect(out).toContain('<use href="#wnm-g"');
  });

  it("the pipeline's own names stay (the app's handlers find links and code frames by them)", () => {
    const out = renamed('<a class="task-link" data-task-id="t1" href="/tasks/t1">t</a><div class="md-code" data-md-code-key="k"><code class="language-ts">x</code></div><span data-ink="1">i</span>');
    expect(out).toContain('class="task-link" data-task-id="t1"');
    expect(out).toContain('class="md-code" data-md-code-key="k"');
    expect(out).toContain('class="language-ts"');
    expect(out).toContain('data-ink="1"');
  });

  it("a reply's <style> names what its markup names", () => {
    const css = '.wz .step{display:none} #s1:checked ~ .body .p1{display:block} [data-tone="warm"]{color:red} [class~="card"]{x:1} [id^="s"]{x:2} .task-link{x:3} .a\\:b{x:4} rect{fill:url(#g)} [title=".x #y"]{x:5}';
    const out = scopeStyleHtml(`<style>${css}</style>`, 's1');
    expect(out).toContain('[data-rblk="s1"] .wnm-wz .wnm-step');
    expect(out).toContain('#wnm-s1:checked ~ .wnm-body .wnm-p1');
    expect(out).toContain('[data-wnm-tone="warm"]');
    expect(out).toContain('[class~="wnm-card"]');
    expect(out).toContain('[id^="wnm-s"]');
    expect(out).toContain('[data-rblk="s1"] .task-link');
    expect(out).toContain('.wnm-a\\:b');
    expect(out).toContain('fill:url(#wnm-g)');
    expect(out).toContain('[title=".x #y"]');
  });

  it('@scope names the reply\'s own elements', () => {
    expect(scopeStyleHtml('<style>@scope (.card) to (.foot) { p { color: red } }</style>', 's1')).toContain('@scope (.wnm-card) to (.wnm-foot)');
  });

  it('selector renaming leaves pseudo-classes, numbers and strings alone', () => {
    expect(renameSelectorNames('li:nth-child(2n+1 of .x)::before')).toBe('li:nth-child(2n+1 of .wnm-x)::before');
    expect(renameSelectorNames(':is(.a, #b) > [lang|="en"]')).toBe(':is(.wnm-a, #wnm-b) > [lang|="en"]');
  });

  it("the pipeline's own output is a fixed point of the renaming (a pipeline name it missed fails here)", () => {
    const corpus = [
      'Task `abcd1234-0000-4000-8000-000000000001` and session <session-ref id="5e551011-0000-4000-8000-000000000002"/> here.',
      'See /tmp/example/report.md:12 and src/app/main.ts, thread th-0123456789ab.',
      '```ts title="src/demo.ts"\nconst a = 1;\nfunction f() { return a; }\n```',
      '```diff\n+ added\n- removed\n```',
      ['```js', ...Array.from({ length: 60 }, (_, i) => `line${i}();`), '```'].join('\n'),
      '| a | b |\n|---|---|\n| 1 | **2** |\n\n- [ ] todo\n- [x] done\n\n> quote\n\n![shot](/tmp/example/shot.png)',
      '<project-ref id="Demo" label="Demo"/> and <source-ref id="slack:user:U1" label="A person"/>',
    ];
    const changed: string[] = [];
    for (const text of corpus) {
      const box = fragment(renderMarkdownWithRefs(text, '/tmp/example'));
      for (const el of box.querySelectorAll('*')) {
        // Syntax colour spans are written after the sanitizer (highlightCodeBlocks): never renamed.
        if (/^token\b/.test(el.getAttribute('class') ?? '')) continue;
        const before = el.outerHTML;
        const copy = el.cloneNode(false) as Element;
        renameModelNames(copy);
        if (copy.outerHTML !== (el.cloneNode(false) as Element).outerHTML) changed.push(`${before.slice(0, 160)}`);
      }
    }
    expect(changed).toEqual([]);
  });

  it("the pipeline's own class and data names are listed (source scan)", () => {
    const missing: string[] = [];
    for (const f of ['utils/markdown.ts', 'utils/id-links.ts', 'utils/code-block.ts', 'utils/html-contrast.ts']) {
      const src = fs.readFileSync(path.join(WEB, f), 'utf-8');
      // Static class tokens in an emitted class="…" (template holes skipped).
      for (const m of src.matchAll(/class="([^"]*)"/g)) {
        for (const tok of m[1]!.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) {
          // A token cut by a template hole (`language-${lang}`) is checked by its pattern.
          if (/^[a-z][\w-]*[a-z0-9]$/.test(tok) && !isPipelineClass(tok) && !CODE_BUTTON_CLASSES.has(tok) && !['token'].includes(tok)) missing.push(`${f}: .${tok}`);
        }
      }
      for (const m of src.matchAll(/[\s'"`]data-([a-z][a-z0-9-]*)=/g)) {
        const attr = `data-${m[1]}`;
        if (!isPipelineData(attr) && attr !== 'data-rblk') missing.push(`${f}: [${attr}]`);
      }
    }
    expect(missing, 'a name the pipeline writes before the sanitizer: add it to model-names.ts').toEqual([]);
  });

  it('no app stylesheet or code uses the model namespace', () => {
    const hits: string[] = [];
    for (const f of walk(WEB, /\.(?:css|tsx?)$/)) {
      if (f.endsWith(path.join('utils', 'model-names.ts'))) continue;
      const src = fs.readFileSync(f, 'utf-8');
      if (src.includes(MODEL_NAME_PREFIX)) hits.push(path.relative(ROOT, f));
    }
    expect(hits).toEqual([]);
  });
});

/** Balanced `(…)` after `from` (which is the `(`), or -1. */
function closeParen(s: string, from: number): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Top-level comma split. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(' || s[i] === '[') depth++;
    else if (s[i] === ')' || s[i] === ']') depth--;
    else if (s[i] === ',' && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

/** The last compound of a complex selector (after its last top-level combinator). */
function subject(sel: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i]!;
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) cut = i + 1;
  }
  return sel.slice(cut).trim();
}

/** Does this compound need a name a model cannot write (an app class, an id, an app data attribute)? */
function keyed(compound: string): boolean {
  let c = compound;
  // What a compound must NOT be does not key it.
  for (let at = c.indexOf(':not('); at >= 0; at = c.indexOf(':not(')) {
    const end = closeParen(c, at + 4);
    c = c.slice(0, at) + (end < 0 ? '' : c.slice(end + 1));
  }
  // A group keys the compound only when every one of its alternatives does
  // (`:where(img, .rich-blocks)` is satisfied by a model's <img>).
  for (let m = /:(?:is|where|matches)\(/.exec(c); m; m = /:(?:is|where|matches)\(/.exec(c)) {
    const open = m.index + m[0].length - 1;
    const end = closeParen(c, open);
    const alts = splitTop(c.slice(open + 1, end < 0 ? c.length : end));
    if (alts.every((alt) => keyed(subject(alt.trim())))) return true;
    c = c.slice(0, m.index) + (end < 0 ? '' : c.slice(end + 1));
  }
  for (const m of c.matchAll(/\.([a-zA-Z_][\w-]*)/g)) if (!isPipelineClass(m[1]!)) return true;
  if (/#[a-zA-Z_]/.test(c)) return true;
  for (const m of c.matchAll(/\[\s*(data-[\w-]+)/g)) if (!isPipelineData(m[1]!)) return true;
  return false;
}

/**
 * `:has()` rules whose argument matches by tag, state or a pipeline name, with why no element
 * a model wrote can be what they find (or why it is meant to). Key: `file: <rule>:has(<branch>)`.
 */
const UNKEYED_HAS: Record<string, string> = {
  "web/src/styles/thread-light-decision.css: .thread-light .light-choices .org-answer-words .chat-send-group:has(> :disabled)":
    "the send button of his own answer (no rendered output inside it)",
  "web/src/styles/thread-light-decision.css: .thread-light .light-choices .org-answer-words:focus-within .chat-send-group:has(> :disabled)":
    "the send button of his own answer (no rendered output inside it)",
  "web/src/styles/thread-light-card.css: .org-request-mine[data-pictures]:not([data-whole]) .org-thread-words > p:has(> .inline-image-block)":
    "his own message's pictures, folded to one line; it changes that message only",
  "web/src/styles/globals.css: .model-picker-rail:has(:focus-visible)":
    "the model picker's own rail (no rendered output inside it)",
  "web/src/styles/globals.css: .fv-wysiwyg-editor > .editor-mic-dock:has(:active)":
    "the editor's microphone dock (no rendered output inside it)",
  "web/src/styles/globals.css: .session-panel-body:has(> :first-child:not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor])))":
    "the session body's own direct children (the timeline, the thread stack): rendered output sits deeper",
  "web/src/styles/globals.css: .session-panel-body:where([data-kept]):has(> :where([data-kept-anchor]:first-child) + :nth-child(2):not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor])))":
    "the session body's own direct children (the timeline, the thread stack): rendered output sits deeper",
  "web/src/styles/org-threads.css: .org-thread .org-thread-fold:has(:where(.markdown-body) > :where(:not(p, h1, h2, h3, h4, h5, h6)))":
    "on purpose: a thread card's fold shows a structured reply (a block, a picture) whole instead of cutting it; it changes that card's own fold only",
  "web/src/styles/org-threads.css: .org-thread .org-thread-fold:has(:where(img, a[data-file-path], .rich-blocks))":
    "on purpose: a thread card's fold shows a structured reply (a block, a picture) whole instead of cutting it; it changes that card's own fold only",
  "web/src/styles/session-header-labels.css: .session-panel-header-top[data-header-fit=\"tight\"]:has(.session-panel-title-meta > :not(.task-quick-actions))":
    "the session header's own title parts (no rendered output inside it)",
  "web/src/styles/session-scroll-glass.css: .session-panel.is-glass-chat .session-panel-body:has(> :first-child:not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor])))":
    "the session body's own direct children (the timeline, the thread stack): rendered output sits deeper",
  "web/src/styles/session-scroll-glass.css: .session-panel.is-glass-chat .session-panel-body:where([data-kept]):has(> :where([data-kept-anchor]:first-child) + :nth-child(2):not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor])))":
    "the session body's own direct children (the timeline, the thread stack): rendered output sits deeper",
  "web/src/styles/settings-rows.css: div):has(> :is(input, textarea, .mic-field))":
    "a settings row's own field (no rendered output inside it)",
  "web/src/styles/code-block.css: .md-code:has(> pre:focus-visible)":
    "a code frame's own <pre>, inside the reply's box; it styles that frame only",
  "web/src/styles/code-block.css: .md-code[data-kbd-focus]:has(> pre:focus)":
    "a code frame's own <pre>, inside the reply's box; it styles that frame only",
  "web/src/styles/router-settings.css: .org-router-value:has(> input:not([type]):first-child)":
    "a router setting's own field (no rendered output inside it)",
  "web/src/styles/top-thread.css: .session-top:has(> :not(.is-hidden))":
    "the thread strip's own children (a fixed list of app parts)",
  "web/src/styles/page-head.css: .app-shell.app-shell-navigation .page-search-row >:has(input)":
    "a page's search row (no rendered output inside it)",
  "web/src/styles/page-head.css: :where(.app-shell.app-shell-navigation .page-search-row) >:has(input)":
    "a page's search row (no rendered output inside it)",
  "web/src/styles/chat-reading.css: :root .session-panel-body:has(> :first-child:not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor])))":
    "the session body's own direct children (the timeline, the thread stack): rendered output sits deeper",
  "web/src/styles/chat-reading.css: :root .session-panel-body:where([data-kept]):has(> :where([data-kept-anchor]:first-child) + :nth-child(2):not(.session-history, .thread-stack-off, :where(.thread-stack[data-thread-bare]), :where(.session-top[data-float]), :where([data-kept-anchor])))":
    "the session body's own direct children (the timeline, the thread stack): rendered output sits deeper",
  "web/src/styles/input-box.css: .mic-field-over:has(> [aria-invalid='true'])":
    "a field over a thread card's own title or Description: its own textarea (no rendered output inside it)",
  "web/src/styles/input-box.css: .wn-field:has(> [aria-invalid='true'])":
    "a form field's own input (no rendered output inside it)",
};

describe("the app's :has() rules key on the app's own names", () => {
  const found: Array<{ key: string; arg: string }> = [];
  for (const f of walk(WEB, /\.css$/)) {
    const src = fs.readFileSync(f, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
    const file = path.relative(ROOT, f).split(path.sep).join('/');
    for (let at = src.indexOf(':has('); at >= 0; at = src.indexOf(':has(', at + 5)) {
      const end = closeParen(src, at + 4);
      if (end < 0) continue;
      const arg = src.slice(at + 5, end);
      // The element the rule reads from, so a listed exception holds for that rule only.
      const before = src.slice(0, at);
      const anchor = before.slice(Math.max(before.lastIndexOf('{'), before.lastIndexOf('}'), before.lastIndexOf(';'), before.lastIndexOf(',')) + 1).trim().replace(/\s+/g, ' ');
      for (const sel of splitTop(arg)) {
        const s = sel.trim().replace(/\s+/g, ' ');
        if (s === '') continue;
        found.push({ key: `${file}: ${anchor}:has(${s})`, arg: s });
      }
    }
  }

  it('finds them (a broken scan would pass everything)', () => {
    expect(found.length).toBeGreaterThan(100);
  });

  it('each keys on a name a model cannot write, or is listed with why', () => {
    const unkeyed = [...new Set(found.filter((h) => !keyed(subject(h.arg))).map((h) => h.key))];
    expect(unkeyed.filter((k) => !(k in UNKEYED_HAS)), 'a :has() a model element can satisfy: key it on an app name, or list why it cannot reach model output').toEqual([]);
  });

  it('no listed exception is stale', () => {
    const keys = new Set(found.map((h) => h.key));
    expect(Object.keys(UNKEYED_HAS).filter((k) => !keys.has(k))).toEqual([]);
  });
});

describe('the app finds its own controls, never a model\'s', () => {
  const ts = walk(WEB, /\.(?:tsx?)$/).map((f) => ({ file: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf-8') }));

  it('a group keys a :has() branch only when every alternative does (the scan above)', () => {
    expect(keyed(':where(img, .rich-blocks)')).toBe(false);
    expect(keyed(':is(.a-panel, .b-panel)')).toBe(true);
    expect(keyed('.btn')).toBe(true);
    expect(keyed('.task-link')).toBe(false);
  });

  it('overlay roles and aria-modal never survive in model markup; other roles do', () => {
    const out = renamed('<div role="menu" aria-modal="true">m</div><div role="dialog">d</div><span role="button" tabindex="0">b</span>');
    expect(out).not.toMatch(/role="(?:menu|dialog)"|aria-modal/);
    expect(out).toContain('role="button"');
  });

  it("a model's .btn is its own; the code frame's buttons keep theirs", () => {
    expect(renamed('<span class="btn btn-primary">x</span>')).toContain('class="wnm-btn wnm-btn-primary"');
    expect(renamed('<button class="btn btn-ghost btn-sm md-code-btn md-code-copy">c</button>')).toContain('class="btn btn-ghost btn-sm md-code-btn md-code-copy"');
  });

  it('a data attribute and its renamed twin on one element keep both values', () => {
    const out = renamed('<span data-tone="a" data-wnm-tone="b">x</span>');
    expect(out).toContain('data-wnm-tone="a"');
    expect(out).toContain('data-wnm-wnm-tone="b"');
  });

  it("a reply's fragment-link rule follows its renamed links", () => {
    expect(scopeStyleHtml('<style>a[href="#part"]{color:red}</style>', 's1')).toContain('a[href="#wnm-part"]');
  });

  it("a reply's ARIA relation rules follow the renamed ids (a flag kept), and URL() in any case", () => {
    const out = scopeStyleHtml('<style>[aria-controls="panel" i]{color:red} [aria-describedby~="tip"]{x:1}</style>', 's1');
    expect(out).toContain('[aria-controls="wnm-panel" i]');
    expect(out).toContain('[aria-describedby~="wnm-tip"]');
    expect(renamed('<rect style="fill: URL(#g)"></rect>')).toContain('URL(#wnm-g)');
  });

  it('every role the app selects on is dropped from model markup, or listed with why a model element with it is harmless', () => {
    /** Roles of controls: the app finds them from the user's own pointer or key target, or inside its own components. */
    const CONTROL_ROLES = new Set(['button', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'radio', 'radiogroup', 'tab', 'link', 'checkbox', 'switch', 'treeitem', 'alert', 'status', 'list']);
    const roles = new Set<string>();
    for (const { src } of ts) for (const m of src.matchAll(/\[role=['"]?([a-z]+)['"]?\]/g)) roles.add(m[1]!);
    expect(roles.size).toBeGreaterThan(5);
    expect([...roles].filter((r) => !OVERLAY_ROLES.has(r) && !CONTROL_ROLES.has(r)), 'a new role the app selects on: drop it from model markup (OVERLAY_ROLES) or say why a model element with it is harmless').toEqual([]);
  });

  it('every document-wide query by tag or state is listed with why it skips model markup', () => {
    /** `file: selector` → why. */
    const LISTED: Record<string, string> = {
      "web/src/utils/unsaved-work.ts: textarea": 'skips a text box inside a model host (MODEL_MARKUP_HOSTS)',
      "web/src/utils/unsaved-work.ts: input": 'skips a text field inside a model host (MODEL_MARKUP_HOSTS), by the same check as the text boxes (tests/web/self-move-page.test.ts)',
      "web/src/utils/unsaved-work.ts: [contenteditable]": 'skips a block inside a model host (MODEL_MARKUP_HOSTS), by the same check as the text boxes (tests/web/self-move-page.test.ts)',
      "web/src/utils/self-move-page.ts: body *": "asks whether any box is scrolled where a reload would not bring it back: one in a model's markup holds the hidden page still as any other, the safe side, and inside a message or a card it is part of a place that comes back",
      "web/src/utils/self-move-page.ts: audio, video": "asks whether anything plays, or stands half way on screen: a reply's own player holds the hidden page still as the app's does",
      "web/src/utils/self-move-page.ts: video": "asks whether a video stands in a small window of its own: a reply's own holds the hidden page still as the app's does",
      "web/src/utils/self-move-page.ts: iframe": "asks only whether the page holds any frame, a reply's own island included: what is typed, plays or is scrolled in one cannot be asked from here, so the hidden page stays",
      'web/src/components/context/SessionContextLayers.tsx: [aria-haspopup="menu"][aria-expanded="true"]': 'skips a menu button inside a model host (MODEL_MARKUP_HOSTS)',
      "web/src/utils/page-vitals.ts: *": 'counts nodes for a vitals sample; reads nothing from them',
      "web/src/utils/page-layer-candidates.ts: *": "tallies a vitals sample's likely layers by computed style and first class name; acts on none of them",
      "web/src/components/tasks/useFoldStore.ts: :hover": "the element under the user's own pointer",
      "web/src/components/context/skills-index-parse.ts: parsererror": 'a parsed XML document of its own, not the page',
      "web/src/components/context/skills-index-parse.ts: category": 'a parsed XML document of its own, not the page',
      'web/src/utils/page-shortcut.ts: [role="dialog"]:not([hidden], [inert]), [role="menu"]:not([hidden], [inert]), [role="alertdialog"]': 'overlay roles: model markup keeps none (OVERLAY_ROLES)',
      'web/src/components/common/PageFind.tsx: [role="menu"], [role="listbox"], [data-tippy-root], .tippy-box': 'overlay roles: model markup keeps none (OVERLAY_ROLES)',
      'web/src/undo/TaskUndoContext.tsx: .wn-context-menu, .task-kebab-menu, [role="menu"]': 'overlay roles: model markup keeps none (OVERLAY_ROLES)',
      'web/src/components/board/kanban/KanbanCardDetail.tsx: .task-kebab-menu, [role="menu"], .lightbox-overlay': 'the app\'s own names, and overlay roles: model markup keeps none (OVERLAY_ROLES)',
      'web/src/utils/composer-caret-keep.ts: [aria-modal="true"], dialog[open]': 'model markup keeps neither: <dialog> is forbidden (markdown.ts) and aria-modal is taken off (model-names.ts)',
      'web/src/utils/composer-caret-keep.ts: iframe': "asks only whether the page holds any frame, a reply's own island included: a press in either takes the keys the same way",
    };
    // The whole page: the document itself, its body or its root element (a model's markup is in the
    // body). The head is not: it holds the app's own links and none of a model's.
    const DOC_WIDE = /(?:document|\bdoc|ownerDocument)(?:\??\.(?:body|documentElement))?\??\.querySelector(?:All)?(?:<[^>]*>)?\(\s*(['"`])((?:(?!\1).)*)\1/g;
    const seen = (text: string) => [...text.matchAll(DOC_WIDE)].map((m) => m[2]);
    expect(seen("doc.querySelectorAll('a'); document.body.querySelector('b'); doc.body?.querySelectorAll<HTMLElement>('c'); el.ownerDocument.documentElement.querySelector('d')")).toEqual(['a', 'b', 'c', 'd']);
    expect(seen("doc.head.querySelectorAll('link'); box.querySelector('e')")).toEqual([]);
    const found: string[] = [];
    for (const { file, src } of ts) {
      for (const m of src.matchAll(DOC_WIDE)) {
        const sel = m[2]!;
        // Keyed on an app class, an id or an app data attribute: a model's element cannot match.
        if (/\.[a-zA-Z_]|#[a-zA-Z_$]|\[data-|\$\{/.test(sel) && !/\[role=/.test(sel)) continue;
        found.push(`${file}: ${sel}`);
      }
    }
    expect(found.length).toBeGreaterThan(3);
    expect(found.filter((k) => !(k in LISTED)), 'a document-wide query a model element can satisfy: key it on an app name, skip MODEL_MARKUP_HOSTS, or list why').toEqual([]);
    expect(Object.keys(LISTED).filter((k) => !found.includes(k))).toEqual([]);
  });
});
