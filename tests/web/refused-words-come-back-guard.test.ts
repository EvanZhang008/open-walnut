/**
 * A refused send's words are never lost: either a row of the send's own keeps them, or they come
 * back to the box, in front of words typed since.
 *
 * 2026-12-03: the composer (ChatInput) assumed every send had a session row with Retry to hold
 * refused words, so a box typed in during a send that was then refused kept only the new words;
 * in a card's box, a dock's or a notes chat's (no row at all) the refused message was gone. The
 * composer now asks the store (drafts.ts refusedRowHolds: the session send bound the words to its
 * user line), never its caller, and every other box gets them back.
 *
 * Read off the source by what each thing is: every element that mounts the composer (`<ChatInput`)
 * and every component that keeps a box's words with `useDraft` / `useDraftValue`, in web/src, each
 * with how a refused write keeps its words. A new one fails until it is listed (or, for useDraft,
 * clears its draft only once its write was accepted). The early-clear check reads the lines around
 * each `<handle>.clear(` call, so it can be fooled by an unusual shape; the behaviour of a refusal
 * itself is tested in sent-draft-every-box and refused-words-stored.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../web/src');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}
const FILES = walk(ROOT).map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
const read = (rel: string) => FILES.find((f) => f.rel === rel)!.src;

/**
 * Every mount of the composer:
 *  - row: its send goes through a session send with the draft origin (useSessionSend binds it to
 *    the user line), so a refused send is a failed bubble with Retry, and the box keeps only what
 *    was typed since;
 *  - box: no row; the composer puts the refused words back in front of what was typed since.
 */
const COMPOSER_MOUNTS: Record<string, 'row' | 'box'> = {
  'components/sessions/SessionPanel.tsx': 'row',
  'components/sessions/TreeSplitLeft.tsx': 'row',
  'components/chat/ReplyComposer.tsx': 'box',
  'components/dock/FocusDock.tsx': 'box',
  'components/chat/PluginChatView.tsx': 'box',
  'components/sessions/SideQuestionDrawer.tsx': 'box',
  'components/sessions/DraftSessionPanel.tsx': 'box',
  'components/notes/NotesChat.tsx': 'box',
  'components/notes/NotesSessionChat.tsx': 'box',
  'components/topics/TopicComposer.tsx': 'box',
  'components/tasks/AgentSearchFollowUp.tsx': 'box',
  'components/board/BoardReplyDock.tsx': 'box',
};

/**
 * useDraft users that clear their draft before (or without) a write that can be refused, and how the
 * words survive a refusal. Every other user clears only once its write resolved, or on Cancel/Escape
 * (checked below).
 *  - row: the words go on a row of their own that keeps them when refused.
 *  - local: the words go into this page's own list or form, which nothing refuses.
 *  - handed: the box hands the words to its caller and closes (a prompt dialog's value).
 *  - restores: the box puts the words back itself when the write fails.
 *  - cancel: the clear shown is the box's Cancel or close.
 *  - plugin: a plugin's box (walnut.ui.useDraft); the plugin clears it when it chooses.
 *  - after: the write resolved (or its answer arrived) earlier in the same handler.
 */
const USE_DRAFT_EARLY_CLEARS: Record<string, { how: 'row' | 'local' | 'handed' | 'restores' | 'cancel' | 'plugin' | 'after'; why: string }> = {
  'components/board/kanban/KanbanAddLane.tsx': { how: 'cancel', why: 'close() of the add-lane form' },
  'components/common/ConfirmDialog.tsx': { how: 'handed', why: 'a prompt dialog closes with its value; its caller acts on it' },
  'components/common/DocCommentCard.tsx': { how: 'row', why: 'the comment card follows its passage while sending and when it failed' },
  'components/common/MicButton.tsx': { how: 'local', why: 'a word already in the vocabulary: nothing is written' },
  'components/drawing/DrawingWorkspace.tsx': { how: 'after', why: 'cleared once the diagram answer arrived and was applied' },
  'components/quickbar/QuickBar.tsx': { how: 'row', why: 'the send leaves a receipt with Resend and Put back' },
  'components/sessions/QuotePinSelectionBar.tsx': { how: 'local', why: 'the comment joins the passage kept on this page; Discard throws it away' },
  'components/sessions/SessionChatHistory.tsx': { how: 'row', why: 'an edit of a queued message: the queued row keeps it' },
  'components/sessions/SessionCommitRepo.tsx': { how: 'after', why: 'cleared from the finished commit or PR job' },
  'components/sessions/SessionDiffView.tsx': { how: 'row', why: 'Add joins the comment list; Send now is a chat send, a failed bubble with Retry' },
  'components/settings/sections/AudioCaptureSection.tsx': { how: 'local', why: 'the app joins the settings list being edited' },
  'components/settings/sections/SearchSection.tsx': { how: 'local', why: 'the folder joins the form value being edited' },
  'components/tasks/TasksPageRail.tsx': { how: 'cancel', why: 'cancelCreate of the new project row' },
  'components/tasks/TasksPageTable.tsx': { how: 'cancel', why: 'Escape on the ghost row' },
  'components/transfer/TransferDialog.tsx': { how: 'restores', why: 'a failed transfer puts the message and path back from the form' },
  'plugins/use-draft.ts': { how: 'plugin', why: 'walnut.ui.useDraft hands clear() to the plugin' },
};

/** A clear that comes after its write resolved, or that is the box's Cancel. */
const AFTER_WRITE = /await |\.then\(|if \(ok|if \(made|if \(await|\bok\b/;
const CANCELS = /[Cc]ancel|Escape|onClose\(|close\(|discard/;

describe('a refused send is decided by the store, never by the caller', () => {
  it('the composer asks refusedRowHolds, and offers no prop to change it', () => {
    const chat = read('components/chat/ChatInput.tsx');
    // What a refusal does in each box is the behaviour of sent-draft-every-box and refused-words-stored;
    // here only that the store decides it.
    expect(chat).toMatch(/\brefusedRowHolds\(origin\)/);
    const props = chat.slice(chat.indexOf('interface ChatInputProps'), chat.indexOf('\n}\n', chat.indexOf('interface ChatInputProps')));
    expect(props, 'no composer prop decides whether refused words come back').not.toMatch(/refused/i);
  });

  it('every mount of the composer is listed, and a row mount passes the draft origin to its send', () => {
    const found = FILES.filter((f) => f.rel !== 'components/chat/ChatInput.tsx' && /<ChatInput\b/.test(f.src)).map((f) => f.rel).sort();
    expect(found, 'a new composer mount: list it in COMPOSER_MOUNTS (row only when its send binds the draft origin)').toEqual(Object.keys(COMPOSER_MOUNTS).sort());
    for (const [rel, how] of Object.entries(COMPOSER_MOUNTS)) {
      if (how === 'row') expect(read(rel), `${rel}: a row mount passes the origin on`).toMatch(/origin\?: DraftOrigin/);
    }
    // ReplyComposer (every card's box) mounts the composer as any other box.
    expect(read('components/chat/ReplyComposer.tsx')).toMatch(/<ChatInput\b/);
  });

  it('every useDraft user clears only once its write resolved, or is listed with how the words survive', () => {
    const unlisted: string[] = [];
    for (const { rel, src } of FILES) {
      if (rel === 'hooks/useDraft.ts' || !/\buseDraft(?:Value)?\(/.test(src)) continue;
      const lines = src.split('\n');
      // The handle's clear, whatever it is named: `draft.clear(`, or a destructured `clear(` (renamed too).
      const clears = [
        ...[...src.matchAll(/const (\w+) = useDraft(?:Value)?\(/g)].map((m) => new RegExp(`\\b${m[1]!}\\.clear\\(`)),
        ...[...src.matchAll(/const \{([^}]*)\} = useDraft(?:Value)?\(/g)].flatMap((m) => {
          const c = /\bclear(?:\s*:\s*(\w+))?\b/.exec(m[1]!);
          return c ? [new RegExp(`(?<![.\\w])${c[1] ?? 'clear'}\\(`)] : [];
        }),
      ];
      const early = lines.some((l, i) => clears.some((re) => re.test(l))
        && !CANCELS.test(l) && !AFTER_WRITE.test(lines.slice(Math.max(0, i - 8), i + 1).join('\n')));
      if (early && !USE_DRAFT_EARLY_CLEARS[rel]) unlisted.push(rel);
    }
    expect(unlisted, 'a useDraft box that clears before its write was accepted loses refused words: clear after it resolved, or list how they survive').toEqual([]);
    for (const rel of Object.keys(USE_DRAFT_EARLY_CLEARS)) expect(FILES.some((f) => f.rel === rel), `${rel} is gone: take it off the list`).toBe(true);
  });
});
