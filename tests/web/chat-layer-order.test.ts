/**
 * The boxes of a chat message stay positioned (web/src/styles/chat-layer-order.css).
 *
 * 2026-12-02, measured in macOS WebKit: with the message, its markdown body and its action strip
 * laid out static, a reply streaming a code block made and dropped a 7 to 9 MB layer per delta
 * (about 80 MB a short reply), and the Mac app's page grew about 480 MB an hour while agents
 * streamed until the memory notice came. Positioned, the same reply drops none. Chromium and Linux
 * WebKit cannot show it (they do not composite the history the same way), so this ratchet holds
 * the rule in place, and the macOS report (tests/e2e/browser/chat-layer-memory.ts) measures it.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
/** Each surface that streams a reply, as the stylesheet names its boxes. */
const BOXES = ['.session-msg', '.session-msg-actions', '.chat-message', '.chat-message .markdown-body'];
/** A class whose box may not be put back in the flow's paint order. */
const CLASSES = ['session-msg', 'session-msg-actions', 'chat-message', 'markdown-body'];

/** Every rule in a stylesheet: its selector list and body, comments taken out. */
function rules(css: string): { selectors: string[]; body: string }[] {
  const out: { selectors: string[]; body: string }[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    out.push({ selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean), body: m[2] });
  }
  return out;
}

function cssFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? cssFiles(p) : e.name.endsWith('.css') ? [p] : [];
  });
}

describe('a chat message paints its boxes in order', () => {
  it('positions each streaming surface\'s message, markdown body and action strip', () => {
    const own = rules(read('web/src/styles/chat-layer-order.css'));
    for (const box of BOXES) {
      const rule = own.find((r) => r.selectors.includes(box));
      expect(rule, `chat-layer-order.css positions ${box}`).toBeTruthy();
      expect(rule!.body).toMatch(/position:\s*relative/);
      // No offset: the rule changes the paint order, never where a box sits.
      expect(rule!.body).not.toMatch(/\b(top|left|right|bottom|inset)\s*:/);
    }
  });

  it('leaves a session message\'s markdown body in the flow: positioned, it is one more overlap layer per message', () => {
    const own = rules(read('web/src/styles/chat-layer-order.css'));
    expect(own.some((r) => r.selectors.includes('.session-msg .markdown-body'))).toBe(false);
  });

  it('is loaded with the message rows', () => {
    for (const row of ['web/src/components/sessions/SessionMessage.tsx', 'web/src/components/chat/ChatMessage.tsx']) {
      expect(read(row), row).toContain("import '@/styles/chat-layer-order.css';");
    }
  });

  it('the action strip never fades: a fade is a layer made and dropped while it runs', () => {
    const fades: string[] = [];
    for (const file of cssFiles(path.join(root, 'web/src'))) {
      for (const r of rules(fs.readFileSync(file, 'utf8'))) {
        if (!/(transition|animation)(-[a-z]+)?\s*:\s*(?!none)/.test(r.body)) continue;
        for (const sel of r.selectors) if (/\.session-msg-actions(?![\w-])[^\s>+~]*$/.test(sel)) fades.push(`${path.relative(root, file)}: ${sel}`);
      }
    }
    expect(fades).toEqual([]);
  });

  it('no stylesheet puts one of those boxes back in the flow', () => {
    const offenders: string[] = [];
    const flow = /position:\s*(static|unset|initial|revert|revert-layer)\b/;
    const ends = new RegExp(`\\.(${CLASSES.join('|')})(?![\\w-])[^\\s>+~]*$`);
    for (const file of cssFiles(path.join(root, 'web/src'))) {
      for (const r of rules(fs.readFileSync(file, 'utf8'))) {
        if (!flow.test(r.body)) continue;
        for (const sel of r.selectors) if (ends.test(sel.replace(/:is\(|:where\(|\)/g, ' ').trim())) offenders.push(`${path.relative(root, file)}: ${sel}`);
      }
    }
    expect(offenders, 'a message box in the flow lets a streamed code block become a layer per delta in macOS WebKit').toEqual([]);
  });

  it('the check sees a box put back in the flow, however it is written', () => {
    const ends = new RegExp(`\\.(${CLASSES.join('|')})(?![\\w-])[^\\s>+~]*$`);
    for (const sel of ['.x .session-msg', 'div.session-msg[data-a]', '.foo.chat-message', '.session-msg-actions:hover', '.a > .markdown-body']) expect(ends.test(sel), sel).toBe(true);
    for (const sel of ['.session-msg-content', '.session-msg .md-code', '.chat-message-role']) expect(ends.test(sel), sel).toBe(false);
  });
});
