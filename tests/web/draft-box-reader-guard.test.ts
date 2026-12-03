/**
 * A box reads its words through ONE reader, and every send entry of a thread card goes through a
 * composer that settles its draft with the store.
 *
 * 2026-12-03: a thread card left in the frame of its Follow up and was drawn again a frame later
 * while the send was on its way; its new box read the stored draft raw (the send keeps its words
 * stored until it settles, so a reload keeps them) and showed the words that were already sent,
 * and nothing told it when the send was accepted. The rule (web/src/utils/drafts.ts):
 *  - the words a box shows for a key come from `shownDraft`, which leaves out a send's words;
 *  - an accepted send settles with `settleSentDraft` (its stored copy goes unless typed again, and
 *    every box of the key hears it), a refused one with `draftSentBack` (every box shows it again).
 *
 * Read off the source: every `readDraft(` / `readDraftJson(` call in web/src, and every raw
 * `getItem(` of a composer's draft key, is listed below with why it is not a box's read; a new one
 * fails until it reads through `shownDraft` or says why it does not.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../web/src');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}
const count = (src: string, re: RegExp) => (src.match(re) ?? []).length;

/**
 * The readers of the stored words that are no box's read, per file, with how many calls:
 *  - store: the draft store itself (readDraft's declaration, readDraftJson, shownDraft).
 *  - check: asks whether the key holds words at all (a page kept as a draft, a list opened).
 *  - claim: a reload's unsaved-work check, reporting what storage holds.
 *  - seed: writes a box's first words when it holds none (the box then reads them as usual).
 */
const RAW_READERS: Record<string, { calls: number; why: 'store' | 'check' | 'claim' | 'seed' }> = {
  'utils/drafts.ts': { calls: 3, why: 'store' },
  'hooks/useThreadStack.ts': { calls: 3, why: 'check' },
  'components/routines/RoutinesView.tsx': { calls: 1, why: 'check' },
  'components/tasks/TasksPageTable.tsx': { calls: 1, why: 'check' },
  'hooks/useDraft.ts': { calls: 3, why: 'claim' },
  'components/settings/sections/cloud/CloudConfigureForm.tsx': { calls: 1, why: 'claim' },
  'components/settings/sections/PluginConfigCards.tsx': { calls: 1, why: 'claim' },
};
/** Raw `getItem(` of a composer's draft key outside the composer (it reads through shownDraft). */
const RAW_GETS: Record<string, { calls: number; why: 'check' | 'seed' }> = {
  'components/board/BoardReplyDock.tsx': { calls: 2, why: 'seed' },
  'components/sessions/draft-column-persist.ts': { calls: 1, why: 'check' },
  'pages/MainPage.tsx': { calls: 1, why: 'check' },
  'popout/PopoutSession.tsx': { calls: 1, why: 'check' },
};

describe('a box reads its words through shownDraft', () => {
  const files = walk(ROOT).map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));

  it('every readDraft / readDraftJson call is listed as no box read', () => {
    const found: Record<string, number> = {};
    for (const { rel, src } of files) {
      const n = count(src, /\breadDraft(?:Json)?\(/g);
      if (n > 0) found[rel] = n;
    }
    const listed = Object.fromEntries(Object.entries(RAW_READERS).map(([k, v]) => [k, v.calls]));
    expect(found, 'a box reads its stored words with shownDraft (utils/drafts.ts); a check or a claim is listed in RAW_READERS').toEqual(listed);
  });

  it('every raw getItem of a composer draft key is listed as no box read', () => {
    const found: Record<string, number> = {};
    for (const { rel, src } of files) {
      if (rel === 'components/chat/ChatInput.tsx' || rel === 'utils/drafts.ts') continue;
      const n = count(src, /getItem\((?:draftKey\)|draftComposerKey\(|composerDraftKey\(|sessionDraftKey\()/g);
      if (n > 0) found[rel] = n;
    }
    const listed = Object.fromEntries(Object.entries(RAW_GETS).map(([k, v]) => [k, v.calls]));
    expect(found, 'a box reads its stored words with shownDraft (utils/drafts.ts)').toEqual(listed);
  });

  it('the composer and useDraft read a box\'s words only through shownDraft', () => {
    const chat = read('components/chat/ChatInput.tsx');
    // Its storage reads: write dedupes (`getItem(k) !== v`) and the kept attachments, never words into the box.
    const gets = chat.match(/localStorage\.getItem\([^)]*\)[^;\n]{0,4}/g) ?? [];
    for (const g of gets) expect(g.includes('!==') || /getItem\(k\)\)/.test(g), `ChatInput reads a draft into the box: ${g}`).toBe(true);
    expect(chat).not.toMatch(/\breadDraft\(/);
    expect(chat).toMatch(/function readDraftSplit[\s\S]{0,200}shownDraft\(key\)/);
    expect(chat).toMatch(/const saved = shownDraft\(draftKey\)/);
    const hook = read('hooks/useDraft.ts');
    expect(hook).toMatch(/const load = \(from: string \| null\) => \(from && shownDraft\(from\)\)/);
    expect(hook).not.toMatch(/localStorage\.getItem\(/);
    // A change heard from the store is the shown words too.
    expect(read('utils/drafts.ts')).toMatch(/function emit\(key: string\): void \{[\s\S]{0,200}const text = shownDraft\(key\)/);
    // The plugin box (walnut.ui.useDraft) is useDraft.
    expect(read('plugins/use-draft.ts')).toMatch(/useDraft\(key, \{ followElsewhere: false \}\)/);
  });
});

describe('every send entry of a thread card settles its draft with the store', () => {
  // The thread card's files: every one that takes words through the card's one path out (useLeaveCard.ts).
  const cardFiles = walk(path.join(ROOT, 'components/org'))
    .map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }))
    .filter(({ rel, src }) => rel.endsWith('.tsx') && /\buseLeaveCard\(|\bCardLeave\b|\bleave\??\.(?:words|answer)\(/.test(src));

  it('finds the card files (Follow up, a reply on a card waiting on him, a choice, a letter answer)', () => {
    const names = cardFiles.map((f) => f.rel);
    for (const f of ['components/org/thread-card-answer.tsx', 'components/org/ThreadChoiceAnswer.tsx', 'components/org/ThreadLetterAnswer.tsx', 'components/org/OrgThreads.tsx', 'components/org/PoppedThreadCard.tsx']) {
      expect(names).toContain(f);
    }
  });

  it('no card file draws a box of its own: its words go through ReplyComposer (or OrgInlineAnswer, which uses it)', () => {
    for (const { rel, src } of cardFiles) {
      expect(src, `${rel}: a raw text box`).not.toMatch(/<textarea\b|contentEditable|<input\b(?![^>]*type="(?:checkbox|radio|file)")/);
      expect(src, `${rel}: a box with its own draft hook settles nothing for the boxes beside it`).not.toMatch(/\buseDraft\(/);
    }
    const inline = read('components/org/OrgInlineAnswer.tsx');
    expect(inline).not.toMatch(/<textarea\b|contentEditable|\buseDraft\(/);
    expect(inline).toMatch(/<ReplyComposer\b/);
  });

  it('ReplyComposer is ChatInput under the card\'s key, and ChatInput settles every send with the store', () => {
    const reply = read('components/chat/ReplyComposer.tsx');
    expect(reply).toMatch(/<ChatInput\b[\s\S]*?draftKey=\{draftKey\}/);
    // A card keeps no row of a refused send: its words come back to the box, before what was typed since.
    expect(reply).toMatch(/<ChatInput\b[\s\S]*?\brefusedWordsStay\b/);
    const chat = read('components/chat/ChatInput.tsx');
    // Accepted: settleSentDraft (through clearSentDraft, on both the promise and the void path).
    expect(chat).toMatch(/settleSentDraft\(sentKey, text, mark, keeperRef\.current\)/);
    expect(count(chat, /clearSentDraft\(sentKey, text, sentMark\)/g)).toBe(2);
    // Refused: the words back in every box of the key, the gone sender's included.
    expect(chat).toMatch(/if \(sentKey && restored\) draftSentBack\(sentKey, text, sentMark, keeperRef\.current\)/);
    expect(chat).toMatch(/const here = aliveRef\.current && sentKey === draftKeyRef\.current/);
    // Every box hears it.
    expect(chat).toMatch(/onDraftSendNews\(\(n\) =>/);
    expect(read('hooks/useDraft.ts')).toMatch(/onDraftSendNews\(\(n\) =>/);
  });
});
