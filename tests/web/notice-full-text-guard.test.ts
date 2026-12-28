/**
 * Every notice in the corner lets the person read its whole message (2026-11-05, the user on a
 * Mac app toast: "ui broken"; a daemon error read as one ellipsized line, the command it named
 * cut off, its x pushed outside the toast, and nothing opened the rest).
 *
 * The kinds are read from the source: every CORNER_ORDER key, every <CornerSlot> and every
 * appendToCornerStack() call. Each kind is listed below with how its whole message shows, and
 * that way is checked. A NEW kind fails here until it is listed with its way.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { noticeParts, prettyDetail, wholeTitle } from '../../web/src/components/common/NoticeText';
import { withWholeLine } from '../../src/core/notifications/log-error-bridge';
import { humanizeErrorNotification } from '../../src/core/notifications/humanize';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sources = () =>
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'web/src/**/*.tsx', 'web/src/**/*.ts'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean).filter((f) => fs.existsSync(path.join(ROOT, f)));
const CSS = () => `${read('web/src/styles/globals.css')}\n${read('web/src/styles/corner-stack.css')}\n${read('web/src/styles/notice-card.css')}`;
/** The declarations of one exact selector's rules (every rule written for it). */
const rulesOf = (css: string, selector: string) => {
  const out: string[] = [];
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`, 'g');
  for (let m = re.exec(css); m; m = re.exec(css)) out.push(m[2]);
  return out.join('\n');
};

/** Each kind and how its whole message shows. */
const KINDS: Record<string, { file: string; how: string; check: (src: string, css: string) => void }> = {
  toasts: {
    file: 'web/src/components/common/NotificationToaster.tsx',
    how: 'title two lines, body three, Details opens the rest and the record\'s detail; commands copyable',
    check: (src, css) => {
      // The title is the card's two-line preview (NoticeCard `line`), measured for Details.
      expect(src).toMatch(/line=\{<NoticeWords text=\{whole\.title\} copy=\{!oneCopy\} \/>\}/);
      expect(src).toContain("parts={{ line: 'notification-toast-title'");
      expect(src).toContain('lineRef={titleRef}');
      expect(src).toMatch(/className="notification-toast-body"><NoticeWords text=\{toast\.body\} copy=\{!oneCopy\} \/>/);
      // One command: one "Copy command" that stays whether the words are cut or open.
      expect(src).toContain('{oneCopy && <CopyCommandButton command={commands[0]} label />}');
      expect(src).toContain('useCutOff([titleRef, bodyRef]');
      expect(src).toMatch(/<NoticeDetailsToggle open=\{open\}/);
      // A permission prompt's command: two lines, Details, Copy.
      expect(src).toContain('<PermCommand command={detail.command}');
      expect(src).not.toMatch(/<code className="nfc-perm-cmd">\{detail\./);
      const title = rulesOf(css, '.wn-notice-line');
      expect(title).not.toMatch(/white-space:\s*nowrap/);
      expect(title).toMatch(/-webkit-line-clamp:\s*2/);
      expect(title).toMatch(/min-width:\s*0/);
      expect(rulesOf(css, '.wn-notice-head')).toMatch(/min-width:\s*0/);
      expect(rulesOf(css, '.wn-notice-text')).toMatch(/min-width:\s*0/);
      expect(rulesOf(css, '.nfc-perm-context')).not.toMatch(/white-space:\s*nowrap/);
      expect(css).toMatch(/\.notification-toast\.is-open :is\(\.notification-toast-title, \.notification-toast-body\) \{[^}]*display: block/);
      // A folded toast the notification center does not keep (an Undo) is unfolded in place.
      expect(src).toContain('const foldsEphemeral = folded.some((t) => !t.persistent);');
      expect(src).toMatch(/const openCenter = foldsEphemeral\s*\? \(\) => setUnfolded\(true\)/);
      // The phone hides the body until Details opens it.
      expect(css).toContain('.notification-toast:not(.nfc-perm-toast):not(.is-open) .wn-notice-body > :not(.notice-tools) { display: none; }');
    },
  },
  receipts: {
    file: 'web/src/components/quickbar/QuickBarReceipts.tsx',
    how: 'the reply\'s first line two lines long; a click opens the whole reply, which scrolls',
    check: (src) => {
      expect(src).toContain('onOpen={() => onToggle(r.id)}');
      // The reply's own words: Walnut's lines out, a half-written one too while it still comes (stripTurnMarker).
      expect(src).toContain("const reply = r.reply ? stripTurnMarker(r.reply, r.state === 'thinking') : '';");
      expect(src).toMatch(/<AgentText text=\{reply\} className="qb-receipt-reply"/);
      expect(read('web/src/styles/quickbar.css')).toMatch(/\.qb-receipt-reply \{[^}]*overflow-y: auto/);
    },
  },
  board: {
    file: 'web/src/components/board/kanban/KanbanToasts.tsx',
    how: 'three lines, Details opens the rest and holds the clocks',
    check: (src, css) => {
      expect(src).toContain('<KanbanToastText text={t.text}');
      expect(src).toContain('useCutOff([ref], text)');
      expect(src).toContain('if (reading.current.size > 0) return;');
      expect(css).toMatch(/\.corner-stack \.kanban-toast-text\.is-open \{ display: block/);
    },
  },
  flash: {
    file: 'web/src/popout/openPopout.ts',
    how: 'fixed short sentences of Walnut\'s own, which wrap: nothing to cut',
    check: (src) => {
      const calls = [...src.matchAll(/flashNotice\(([^)]*)\)/g)].map((m) => m[1]).filter((a) => !a.startsWith('text'));
      for (const arg of calls) expect(arg).toMatch(/^'[^']{1,80}'$/);
      expect(src).not.toMatch(/popout-flash-notice[\s\S]{0,400}nowrap/);
    },
  },
  fileAsk: {
    file: 'web/src/components/common/FileAskNotice.tsx',
    how: 'fixed short sentences of Walnut\'s own (FILE_ASK_FAILURE_TEXT), which wrap: nothing to cut',
    check: (src) => {
      expect(src).toContain('>{text}</div>');
      const texts = read('web/src/components/common/FileThreadLayer.tsx');
      const table = texts.slice(texts.indexOf('export const FILE_ASK_FAILURE_TEXT'), texts.indexOf('};', texts.indexOf('export const FILE_ASK_FAILURE_TEXT')));
      const lines = [...table.matchAll(/^\s+'[\w-]+':\s*'((?:[^'\\]|\\.)*)',$/gm)].map((m) => m[1]);
      expect(lines.length).toBeGreaterThanOrEqual(5);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(80);
      expect(read('web/src/styles/file-thread.css')).not.toMatch(/\.fv-ask-notice\s*\{[^}]*(nowrap|text-overflow)/);
    },
  },
  hostConnect: {
    file: 'web/src/components/hosts/HostConnectCard.tsx',
    how: 'the card wraps every line; its one-line form carries the whole line in its title, and a click opens the card',
    check: (src) => {
      expect(src).toContain('title={`${line}: show the details`}');
      expect(src).toContain("onClick={(e) => choose(e, 'card')}");
      const own = read('web/src/components/hosts/host-connect-card.css');
      expect(own).toMatch(/\.hcc-title \{[^}]*overflow-wrap: anywhere/);
      expect(own).not.toMatch(/\.hcc-(?:card|rows?|title|note)\b[^{]*\{[^}]*(?:nowrap|text-overflow)/);
      expect(read('web/src/styles/setup-progress.css')).toMatch(/\.setup-progress-label \{[^}]*overflow-wrap: anywhere/);
    },
  },
  voice: {
    file: 'web/src/components/sessions/VoiceElsewhereCard.tsx',
    how: 'short words of Walnut\'s own and the task\'s title, which wraps whole on the card; in its one row the title is metadata (one line, whole on hover), and whole again when two rows need it to be told apart',
    check: (src) => {
      expect(src).toContain('line: row ? voiceCardTask(card) : voiceCardWhere(card),');
      expect(src).toContain("parts: { line: 'voice-elsewhere-line' },");
      // The line is the card's preview, which cuts at two lines: this card's is shown whole.
      const own = read('web/src/styles/voice-conversation.css');
      expect(rulesOf(own, '.voice-elsewhere .voice-elsewhere-line')).toMatch(/display:\s*block;\s*-webkit-line-clamp:\s*unset;\s*overflow:\s*visible/);
      expect(own).not.toMatch(/\.voice-elsewhere[\w-]*\s*\{[^}]*(?:white-space:\s*nowrap|text-overflow)/);
      // The row (NoticeCard `row`): the task is `.wn-meta` there, cut on one line with its whole text
      // on hover, unless there is more than one row: then it is `.wn-title`, on a line of its own.
      expect(src).toContain('wrapTitle: row && many,');
      expect(read('web/src/components/common/NoticeCard.tsx')).toContain("p.row && (p.wrapTitle ? 'is-wrap wn-title' : 'wn-meta')");
      const card = read('web/src/styles/notice-card.css');
      expect(card).toMatch(/\.wn-notice\.is-row \.wn-notice-text \{[^}]*flex-wrap: wrap;/);
      expect(card).not.toMatch(/\.wn-notice\.is-row \.wn-notice-line(?:\.is-wrap)? \{[^}]*(?:nowrap|text-overflow|display: none)/);
    },
  },
  approvals: {
    file: 'web/src/components/approvals/ApprovalPrompts.tsx',
    how: 'the card is a summary; a click opens the request\'s dialog with its whole words',
    check: (src) => {
      // The title opens the whole request; the asking task's name is the way to the task (2026-11-06).
      expect(src).toMatch(/approval-what-open" title="Open the request" data-testid="approval-what" onClick=\{onOpen\}/);
      // The task link is AskerLink, shared by the card and the dialog (approval-context.tsx).
      expect(src).toMatch(/<AskerLink a=\{card\}/);
      expect(read('web/src/components/approvals/approval-context.tsx')).toMatch(/data-testid="approval-task-link"/);
      expect(src).toContain('data-testid="approval-dialog"');
    },
  },
};

describe('every corner notice shows its whole message', () => {
  it('lists every kind the corner has', () => {
    const corner = read('web/src/components/common/corner-stack.tsx');
    const block = corner.slice(corner.indexOf('export const CORNER_ORDER = {'), corner.indexOf('} as const', corner.indexOf('export const CORNER_ORDER = {')));
    const keys = [...block.matchAll(/^\s+(\w+):\s*\d+/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys)).toEqual(new Set(Object.keys(KINDS)));
    // Every place that renders into the corner, by the kind it names.
    const used = new Map<string, string>();
    for (const f of sources()) {
      if (f.endsWith('corner-stack.tsx')) continue;
      const src = read(f);
      for (const m of src.matchAll(/(?:<CornerSlot order=\{CORNER_ORDER\.|appendToCornerStack\([^,]+,\s*CORNER_ORDER\.)(\w+)/g)) used.set(m[1], f);
    }
    for (const [kind, file] of used) {
      expect(KINDS[kind], `${kind} (${file}) renders into the corner: list how its whole message shows`).toBeDefined();
      expect(file).toBe(KINDS[kind].file);
    }
  });

  for (const [kind, k] of Object.entries(KINDS)) {
    it(`${kind}: ${k.how}`, () => k.check(read(k.file), CSS()));
  }

  it('reads a backticked command as one, and leaves an unpaired backtick as words', () => {
    expect(noticeParts('use `walnut daemon install --yes` on that host.')).toEqual([
      { text: 'use ' }, { command: 'walnut daemon install --yes' }, { text: ' on that host.' },
    ]);
    expect(noticeParts('a ` b')).toEqual([{ text: 'a ` b' }]);
    expect(noticeParts('`x``y`')).toEqual([{ command: 'x' }, { command: 'y' }]);
  });

  it('shows a cut title whole when the detail leads with its line, and keeps the rest as detail', () => {
    const line = 'A long line that the server cut, ending in `walnut x --y` on that host.';
    const cutTitle = `${line.slice(0, 40)}…`;
    expect(wholeTitle(cutTitle, `${line}\n[session] {}`)).toEqual({ title: line, detail: '[session] {}' });
    expect(wholeTitle(cutTitle, line)).toEqual({ title: line, detail: '' });
    // A detail that is not this title's line, or a title that was not cut, is left alone.
    expect(wholeTitle(cutTitle, '[session] {}')).toEqual({ title: cutTitle, detail: '[session] {}' });
    expect(wholeTitle('Short title', `Short title and more\n[x]`)).toEqual({ title: 'Short title', detail: 'Short title and more\n[x]' });
  });

  it('renders old deferred daemon logs without asking for a terminal command', () => {
    const h = humanizeErrorNotification({
      title: 'DaemonConnection: managed daemon update was deferred; use `walnut daemon install --yes --executable <daemon binary>` on that host.',
      subsystem: 'session',
      meta: { host: 'devbox', expected: '2.3.0', remoteVersion: '2.2.9' },
    });
    expect(h.title).toBe('The Walnut update on devbox is pending');
    expect(h.message).toContain('No terminal command is needed.');
    expect(h.message).not.toContain('walnut daemon');
    // This machine's own daemon says it in other words; the same card.
    const local = humanizeErrorNotification({ title: 'Managed local daemon version differs; automatic update was deferred; use walnut daemon install --yes --executable <daemon binary>', subsystem: 'session', meta: {} });
    expect(local.title).toBe("This machine's Walnut update is pending");
    expect(local.message).toContain('No terminal command is needed.');
    expect(noticeParts(h.message).filter((p) => 'command' in p)).toEqual([]);
  });

  it('lays a raw log line\'s JSON out one field a line', () => {
    expect(prettyDetail('[session] {"host":"devbox","n":1}')).toBe('[session]\n{\n  "host": "devbox",\n  "n": 1\n}');
    expect(prettyDetail('plain words')).toBe('plain words');
    expect(prettyDetail('[x] {not json}')).toBe('[x] {not json}');
  });

  it('keeps the whole log line in Details when the title shows only its head', () => {
    const line = `DaemonConnection: managed daemon update was deferred; use \`walnut daemon install --yes --executable <daemon binary>\` on that host.`;
    const title = `${line.slice(0, 119)}…`;
    expect(withWholeLine(title, line, '[session] {"host":"devbox"}')).toBe(`${line}\n[session] {"host":"devbox"}`);
    expect(withWholeLine(title, line, undefined)).toBe(line);
    expect(withWholeLine('Short title', 'Short title', '[web] {}')).toBe('[web] {}');
  });
});
