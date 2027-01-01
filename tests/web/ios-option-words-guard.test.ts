/**
 * An option pressed on the phone takes the words typed beside it: sent alone, the option would lose
 * any condition the user typed, and the session would act without it. Every screen that draws option
 * rows says here how the words beside them go; a new one fails until it does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../ios-native/Walnut');
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.swift'));
const source = (f: string) => readFileSync(join(root, f), 'utf8');

/** The drawings of a decision's rows (the second with the reader's own answer as its last row): the screens that use them are the ones that answer for the words. */
const shared = ['Views/Org/OrgOptionButtons.swift', 'Views/Org/OrgLightOptions.swift'];

/** How the words beside the options go: with the box's own send (AnswerFields), or in another way, named by what the source must hold. */
const ways: Record<string, string[]> = {
  'Views/Org/OrgThreadsView.swift': ['answerFields.press(', 'answers: answerFields'],
  'Views/Tasks/ActionNeededView.swift': ['answerFields.press(', 'answers: answerFields'],
  // One Request at a time (the Card view of Threads): its pick takes the words of the field under it. The page holds its fields
  // (`OrgCardPage.fields`), so words he typed keep their thing in front too.
  'Views/Org/OrgCardPiece.swift': ['page.fields.press([acts.draft(part)]', 'answers: page.fields'],
  // The same list on a card of the lighter page, whose last row is the field.
  'Views/Org/OrgLightBox.swift': ['fields.press(row.state == .decides ? [acts.draft(box.key)] : [])', 'answers: fields'],
  // The note under a letter's choices is read by its own answer.
  'Views/Inbox/LetterReaderView.swift': ['decisionNote'],
  // A question's words and a permission's note are read when the user submits.
  'Views/Sessions/PermissionRequestCard.swift': ['otherText: otherText', 'note: note'],
  // The same rows in the chat (OrgOptionButtons): the model of the chat's cards sends them, with the words of that card's box.
  'Timeline/TimelineCardViews.swift': [],
  // The lighter look's rows there: the same press, the same model.
  'Timeline/TimelineCardLightViews.swift': [],
  // The last choice opens the field for the user's own words: it answers with nothing itself.
  'Views/Org/OrgThreadBoxViews.swift': ['Button { pressReply(k) } label: { WalnutOptionLabel(label: Self.ownAnswerLabel) }'],
  // Picks a task to file under: no words beside it.
  'Views/Inbox/InboxItemTaskSelector.swift': [],
};

describe('an option pressed on the phone takes the words typed for it', () => {
  const drawn = files.filter((f) => !shared.includes(f) && ['.buttonStyle(.walnut(.option(', 'OrgOptionButtons(', 'OrgLightOptions('].some((d) => source(f).includes(d)));

  it('every screen with option rows says how the words beside them go', () => {
    expect(drawn.sort()).toEqual(Object.keys(ways).sort());
    for (const f of drawn) for (const need of ways[f]!) expect(source(f), f).toContain(need);
  });

  it('the cards in the chat send a pick with the words of the box the user types in', () => {
    expect(source('Views/Sessions/ChatCardsModel.swift')).toContain('if answerFields.holds(keys) { return answerFields.press(keys, send: goes) }');
  });

  it('a screen with option rows and a words box sends them by that box', () => {
    for (const f of drawn.filter((d) => source(d).includes('ReplyBox('))) expect(source(f), f).toMatch(/\b(?:answerFields|page\.fields)\.press\(/);
    // Both names are that one send of the boxes.
    expect(source('Views/Org/OrgCardPage.swift')).toContain('let fields = AnswerFields()');
  });
});
