/**
 * Where a prefill lands in what is already typed (prefill-place.ts). The 'stack'
 * mode is the transcript's Quote / Comment: the user collects several quotes and
 * comments and sends them as one message, in the order added. Adding one sends
 * nothing; only pressing Send does.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { placePrefill } from '@/components/chat/prefill-place';
import { buildPassagePrefill } from '@/components/sessions/diffPrefill';

describe('placePrefill', () => {
  it('replace drops what was typed', () => {
    expect(placePrefill('replace', 'typed', 'P')).toEqual({ text: 'P', caret: 'block' });
  });

  it('keep-draft puts the block first and keeps the sentence after it', () => {
    expect(placePrefill('keep-draft', '  my words', '> q\n\n')).toEqual({ text: '> q\n\nmy words', caret: 'block' });
    expect(placePrefill('keep-draft', '', '> q\n\n')).toEqual({ text: '> q\n\n', caret: 'block' });
  });

  it('attach puts a terminal block after what is typed, as its own paragraph, in the order added', () => {
    expect(placePrefill('attach', '', 'B1\n')).toEqual({ text: 'B1\n', caret: 'end' });
    expect(placePrefill('attach', 'why does this fail?  \n', 'B1\n')).toEqual({ text: 'why does this fail?\n\nB1\n', caret: 'end' });
    const once = placePrefill('attach', '', 'B1\n').text;
    expect(placePrefill('attach', once, 'B2\n').text).toBe('B1\n\nB2\n');
  });

  it('restore keeps what was typed and puts the message handed back after it, the caret at the end', () => {
    // A rewind's text must not replace a half-typed sentence: those words exist nowhere else.
    expect(placePrefill('restore', 'half-typed thought', 'stake the dahlias')).toEqual({ text: 'half-typed thought\n\nstake the dahlias', caret: 'end' });
    expect(placePrefill('restore', '', 'stake the dahlias')).toEqual({ text: 'stake the dahlias', caret: 'end' });
    expect(placePrefill('restore', '  \n', 'stake the dahlias').text).toBe('stake the dahlias');
    // Every word typed is kept, over several lines, with its own start.
    expect(placePrefill('restore', '\n first line\n\nsecond  line \n', 'one\n\ntwo').text).toBe('\n first line\n\nsecond  line\n\none\n\ntwo');
    // A long draft: the message stands last, where the box scrolls to and the caret goes.
    const long = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
    const placed = placePrefill('restore', long, 'stake the dahlias');
    expect(placed.text.startsWith(`${long}\n\n`)).toBe(true);
    expect(placed.text.endsWith('stake the dahlias')).toBe(true);
    expect(placed.caret).toBe('end');
    // The box already holds that message (recalled, then taken back): once.
    expect(placePrefill('restore', ' stake the dahlias\n', 'stake the dahlias').text).toBe('stake the dahlias');
    // Words typed after a recalled copy of it are a draft like any other.
    expect(placePrefill('restore', 'stake the dahlias today', 'stake the dahlias').text).toBe('stake the dahlias today\n\nstake the dahlias');
  });

  it('withdraw takes out the words a Stop gave back, that paragraph alone, wherever it stands', () => {
    expect(placePrefill('withdraw', 'The north bed', 'The north bed')).toEqual({ text: '', caret: 'end' });
    expect(placePrefill('withdraw', '\n The north bed \n', 'The north bed').text).toBe('');
    expect(placePrefill('withdraw', 'The north bed\n\nand oil the hinge', 'The north bed').text).toBe('and oil the hinge');
    expect(placePrefill('withdraw', 'oil the hinge\n\nThe north bed', 'The north bed').text).toBe('oil the hinge');
    expect(placePrefill('withdraw', 'one\n\nThe north bed\n\ntwo', 'The north bed').text).toBe('one\n\ntwo');
    // Words of several paragraphs, as he wrote them.
    expect(placePrefill('withdraw', 'one\n\nThe north bed\n\nIt is dry\n\ntwo', 'The north bed\n\nIt is dry').text).toBe('one\n\ntwo');
    // Two answers given back alike: the one he gave again goes, the other stays.
    expect(placePrefill('withdraw', 'Yes\n\nYes', 'Yes').text).toBe('Yes');
  });

  it('withdraw leaves what he made his own: words he went on from, and a sentence that only holds them', () => {
    for (const typed of ['The north bed, and dig it today', 'Not The north bed', 'The north bed\nand the hinge', 'The north bedding', 'something else', '']) {
      expect(placePrefill('withdraw', typed, 'The north bed').text, typed).toBe(typed);
    }
    expect(placePrefill('withdraw', 'typed', '  ').text).toBe('typed');
  });

  it('a block from beside the chat lands after a sentence already begun: a code selection as a terminal block', () => {
    expect(placePrefill('attach', 'why is this slow', 'About src/x.ts:10 `foo`: ')).toEqual({ text: 'why is this slow\n\nAbout src/x.ts:10 `foo`: ', caret: 'end' });
    expect(placePrefill('attach', '', 'About src/x.ts:10 `foo`: ')).toEqual({ text: 'About src/x.ts:10 `foo`: ', caret: 'end' });
  });

  it('append joins the sentence in progress with one space', () => {
    expect(placePrefill('append', 'look at  \n', '@[Task]')).toEqual({ text: 'look at @[Task]', caret: 'end' });
    expect(placePrefill('append', '', '@[Task]')).toEqual({ text: '@[Task]', caret: 'end' });
  });

  it('stack leads like keep-draft while the box holds no quote', () => {
    expect(placePrefill('stack', 'what does this mean', '> q1\n\n')).toEqual({ text: '> q1\n\nwhat does this mean', caret: 'block' });
    expect(placePrefill('stack', '', '> q1\n\n')).toEqual({ text: '> q1\n\n', caret: 'block' });
    // A ">" inside a line is not a quote.
    expect(placePrefill('stack', 'a > b', '> q1\n\n').caret).toBe('block');
  });

  it('a quote line inside a code fence is not a quote', () => {
    expect(placePrefill('stack', 'run this:\n```\n> npm test\n```\n', '> q1\n\n').caret).toBe('block');
    expect(placePrefill('stack', '```sh\n> npm test', '> q1\n\n').caret).toBe('block');
    expect(placePrefill('stack', '```\ncode\n```\n> q0\n', '> q1\n\n').caret).toBe('end');
  });

  it('stack appends once the box holds a quote, a blank line apart, caret at the end', () => {
    expect(placePrefill('stack', '> q1\n\nmy note  \n', '> q2\n\n')).toEqual({ text: '> q1\n\nmy note\n\n> q2\n\n', caret: 'end' });
    expect(placePrefill('stack', 'lead\n> q1\n\n', '> q2\n\n').text).toBe('lead\n> q1\n\n> q2\n\n');
  });

  it('three quotes and two comments stack in the order added, the typed words kept', () => {
    const blocks = [
      buildPassagePrefill('First passage.'),
      buildPassagePrefill('Second passage,\nover two lines.', 'Why two lines?'),
      buildPassagePrefill('Third passage.'),
      buildPassagePrefill('Fourth passage.', '  Is this still true?\n\nCheck the log.  '),
      // "Fifth passage" in Chinese.
      buildPassagePrefill('\u7b2c\u4e94\u6bb5'),
    ];
    let box = 'please review';
    for (const b of blocks) box = placePrefill('stack', box, b).text;
    expect(box).toBe([
      '> First passage.',
      '',
      'please review',
      '',
      '> Second passage,',
      '> over two lines.',
      '',
      'Why two lines?',
      '',
      '> Third passage.',
      '',
      '> Fourth passage.',
      '',
      'Is this still true?',
      '',
      'Check the log.',
      '',
      '> \u7b2c\u4e94\u6bb5',
      '',
      '',
    ].join('\n'));
  });
});

/**
 * Only the 'replace' mode throws typed words away, and the default mode of a prefill is 'replace'.
 * So every file that hands a composer a prefill is listed here with the mode it uses, and the ones
 * that replace say why nothing typed can be in the box. A new file, or a session composer that
 * replaces again, fails until it keeps what is typed or is listed with its reason.
 */
describe('a prefill never throws away typed words', () => {
  const WEB = path.resolve(__dirname, '../../web/src');
  const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = path.join(dir, e.name);
    if (e.isDirectory()) return sources(at);
    return /\.tsx?$/.test(e.name) ? [at] : [];
  });
  const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf8');

  it('the files that hand a composer a prefill are the listed ones', () => {
    const REPLACES: Record<string, string> = {
      // Its "@Name" pick writes the whole text again, built from what the box holds.
      'components/topics/TopicComposer.tsx': 'replace',
      // Its seeds are offered and taken only while the box is empty.
      'components/sessions/DraftSessionPanel.tsx': 'replace',
      // It puts back a question its own send took and could not use: the box emptied as it handed
      // the words over, and takes no typing while the conversation opens.
      'components/tasks/AgentSearchFollowUp.tsx': 'replace',
      // Every mode but 'replace' (below).
      'components/sessions/SessionPanel.tsx': 'keeps',
    };
    const hands = sources(WEB).filter((f) => /\bprefillText[=:]/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(WEB, f).split(path.sep).join('/'))
      .filter((rel) => rel !== 'components/chat/ChatInput.tsx');
    expect(hands.sort()).toEqual(Object.keys(REPLACES).sort());
    expect(read('components/sessions/DraftSessionPanel.tsx')).toMatch(/if \(!text\.trim\(\)\) setPrefill\(/);
  });

  it('a session\'s composer gets no prefill in the mode that replaces: a rewind\'s text is placed by the restore rule, in place and into a copy', () => {
    const panel = read('components/sessions/SessionPanel.tsx');
    expect(panel).not.toMatch(/setPrefillMode\(\s*'replace'\s*\)/);
    const rewound = panel.slice(panel.indexOf('onRewound={(result) => {'));
    expect(rewound).toMatch(/setPrefillMode\('restore'\)/);
    expect(rewound).toMatch(/writeDraft\(sessionDraftKey\(result\.sessionId\), placePrefill\('restore', typed, result\.restoredPrompt\)\.text\)/);
    // The one write of a rewind's text into a draft key goes through that rule.
    expect(rewound.slice(0, rewound.indexOf('onSessionReplaced')).match(/writeDraft\(/g)).toHaveLength(1);
  });
});
