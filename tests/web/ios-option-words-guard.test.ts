/**
 * An option he presses on the phone takes the words he typed for it (2026-12-23: he typed a condition,
 * pressed an option, only the option went and the work began on the wrong terms). Every screen that
 * draws option rows says here how the words beside them go; a new one fails until it does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../ios-native/Walnut');
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.swift'));
const source = (f: string) => readFileSync(join(root, f), 'utf8');

/** The one drawing of a decision's rows: the screens that use it are the ones that answer for the words. */
const shared = 'Views/Org/OrgOptionButtons.swift';

/** How the words beside the options go: with the box's own send (AnswerFields), or in another way, named by what the source must hold. */
const ways: Record<string, string[]> = {
  'Views/Org/OrgThreadsView.swift': ['answerFields.press(', 'answers: answerFields'],
  'Views/Tasks/ActionNeededView.swift': ['answerFields.press(', 'answers: answerFields'],
  // The note under a letter's choices is read by its own answer.
  'Views/Inbox/LetterReaderView.swift': ['decisionNote'],
  // A question's words and a permission's note are read when he submits.
  'Views/Sessions/PermissionRequestCard.swift': ['otherText: otherText', 'note: note'],
  // The same rows in the chat (OrgOptionButtons): the model of the chat's cards sends them, with the words of that card's box.
  'Timeline/TimelineCardViews.swift': [],
  // The last choice opens the field for his own words: it answers with nothing itself.
  'Views/Org/OrgThreadBoxViews.swift': ['Button { pressReply(k) } label: { WalnutOptionLabel(label: Self.ownAnswerLabel) }'],
  // Picks a task to file under: no words beside it.
  'Views/Inbox/InboxItemTaskSelector.swift': [],
};

describe('an option pressed on the phone takes the words typed for it', () => {
  const drawn = files.filter((f) => source(f) !== undefined && f !== shared && (source(f).includes('.buttonStyle(.walnut(.option(') || source(f).includes('OrgOptionButtons(')));

  it('every screen with option rows says how the words beside them go', () => {
    expect(drawn.sort()).toEqual(Object.keys(ways).sort());
    for (const f of drawn) for (const need of ways[f]!) expect(source(f), f).toContain(need);
  });

  it('the cards in the chat send a pick with the words of the box he types in', () => {
    expect(source('Views/Sessions/ChatCardsModel.swift')).toContain('if answerFields.holds(keys) { return answerFields.press(keys, send: goes) }');
  });

  it('a screen with option rows and a words box sends them by that box', () => {
    for (const f of drawn.filter((d) => source(d).includes('ReplyBox('))) expect(source(f), f).toContain('answerFields.press(');
  });
});
