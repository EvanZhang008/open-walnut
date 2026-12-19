/**
 * 2026-12-18 (experiment needs_his_kinds_only, src/core/org/card-kind-read.ts): invented cards an agent hands the user
 * as his own decision, each with the kind it names and what the kind read and the words read should answer. The public
 * twin of a private replay of the real cards of 2026-12-17 (the user-status doc, "Only his own kinds", has its counts).
 * `YOURS` cases: at least two per class of KIND_CLASSES, each the shape of a real card that reached him (tests check it,
 * so a class added for a new kind of card that is not his needs its cases here). `PRESS`: the agent's own choice with
 * only his Touch ID, passkey or phone approval left. `HIS`: each of his kinds, a press-only card written as one, and a
 * choice where one option is his. `words`: what the words read answers on the same card.
 */
import type { CardFace } from '../../src/core/org/card-whole.js'
import type { KindClass } from '../../src/core/org/card-kind-read.js'

export interface KindCase {
  name: string
  face: CardFace
  claim: { kind: string; why: string; his?: string[] }
  expect: 'HIS' | 'PRESS' | 'YOURS'
  cls?: KindClass
  words: 'NO_WORDS' | 'WRITTEN' | 'MISSING_TEXT' | 'MISSING_LINK'
}

const card = (title: string, summary: string, buttons: Array<[string, string?]>): CardFace => ({
  title, question: title, summary, buttons: buttons.map(([label, detail]) => ({ label, ...(detail ? { detail } : {}) })),
})

export const KIND_CASES: KindCase[] = [
  // RESULT: a card that only shows him a result, with nothing of his kinds left (2026-12-18 sweep of his Needs you).
  {
    name: 'a finding shown as a decision', expect: 'YOURS', cls: 'RESULT', words: 'NO_WORDS',
    claim: { kind: 'user_info', why: 'he should know the cause' },
    face: card('The seedlings wilted because the drip line was blocked',
      'I checked the back bed: the drip line was blocked at the second joint, so beds 4 and 5 got no water for three days. I cleared it this morning and both beds are watered again. Nothing else is needed.',
      [['OK'], ['Tell me more']]),
  },
  {
    name: 'a summary of a document to read', expect: 'YOURS', cls: 'RESULT', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'he asked about the soil report' },
    face: card('Soil report summary in plain words',
      'The soil report says: pH 6.4 (fine for vegetables), nitrogen low in beds 2 and 3, no lead found. The full report is at /home/user/garden/soil-2026.pdf. I added compost to beds 2 and 3 as the report advises.',
      [['Read it'], ['Later']]),
  },
  // CHOICE widened: whether to keep or change a document, and how to write it.
  {
    name: 'whether to change a document or leave it', expect: 'YOURS', cls: 'CHOICE', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'it is the garden club handbook he wrote' },
    face: card('The watering page of the handbook: leave it or update it for the new timer?',
      'The new timer is live. The handbook page on watering still describes the old manual valves. I can update the page now (twenty minutes) or leave it until the spring edit. Either can be changed later.',
      [['Update it now (recommended)'], ['Leave it for spring']]),
  },
  // OWN_STEP widened: a follow-up to something shipped, and a meeting action item made into a task.
  {
    name: 'whether to add notes to something already shipped', expect: 'YOURS', cls: 'OWN_STEP', words: 'NO_WORDS',
    claim: { kind: 'irreversible', why: 'the timer change is already live for everyone' },
    face: card('Timer change is live: add a note about it to the setup guide?',
      'The re-arm fix for the garden timer went live yesterday on all beds. The setup guide does not mention it yet. I would add two lines saying the timer now re-arms after a power cut.',
      [['Add the note (recommended)'], ['Skip it']]),
  },
  {
    name: 'turning a meeting action item into a task', expect: 'YOURS', cls: 'OWN_STEP', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'the action item came from his meeting' },
    face: card('Meeting action item: moisture alerts for the big beds',
      'The garden club meeting notes list an action item: alert when the big beds stay dry for a day. Nothing alerts on that today. Shall I open a task to build it? I recommend it.',
      [['Open the task (recommended)'], ['Not now']]),
  },
  // CHOICE: picking between ways to do the work, each one can be changed back (2026-12-17: patch or root fix in a beta).
  {
    name: 'patch first or the root fix, in a system under development', expect: 'YOURS', cls: 'CHOICE', words: 'NO_WORDS',
    claim: { kind: 'irreversible', why: 'the fix decides how the watering timer behaves for every bed' },
    face: card('How to fix the timer skipping its watering after a power cut?',
      'The new garden timer, still in testing on beds 1 to 3, skips its 6 am watering after a power cut. Two fixes: (1) fix the clock code at its root, two days of work; (2) a small patch that re-arms the timer on start, ready today. I recommend doing both: the patch now to stop the skipped waterings, the root fix after.',
      [['Both: patch now, root fix after (recommended)', 'the patch goes on today, the root fix on Friday'], ['Root fix only', 'beds 1 to 3 may skip a watering until Friday'], ['Patch only', 'the clock bug stays']]),
  },
  {
    name: 'which of two ways to write one setting', expect: 'YOURS', cls: 'CHOICE', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'it is how his own timer settings file is written' },
    face: card('Write the timer model setting as its full name or its short alias?',
      'The garden app keeps dropping the timer model setting at every start. Two ways stop that: write the full model name (garden-timer-v2-long), or the short alias (gt2) that the app never rewrites. Both work the same; either can be changed back in a minute.',
      [['Short alias (recommended)', 'the app never rewrites it'], ['Full name', 'kept as today, may be dropped again']]),
  },
  // CHECK: whether to look into something it can read or try itself (2026-12-17: "if you want, I'll check").
  {
    name: 'whether to look into a gap in the logs', expect: 'YOURS', cls: 'CHECK', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'he decides what the team spends time on' },
    face: card('Check whether readings were lost in the 20-second gap?',
      'When the soil sensor hub restarts, nothing reads the sensors for about 20 seconds. I do not know yet whether the readings of that gap arrive late or are lost. Finding out means reading the hub\'s logs around the last three restarts and its source. If you want, I will check.',
      [['Check it (recommended)', 'I read the logs and the source, then report'], ['Leave it', 'nothing is checked']]),
  },
  {
    name: 'a question its own logs answer', expect: 'YOURS', cls: 'CHECK', words: 'NO_WORDS',
    claim: { kind: 'user_info', why: 'only he knows when the leak started' },
    face: card('Did the pump leak start on Monday or on Wednesday?',
      'The pump by the shed leaks. Its flow meter keeps hourly readings for 30 days, which would show when the use jumped. Do you remember which day it started?',
      [['Monday'], ['Wednesday'], ['Not sure']]),
  },
  // OWN_STEP: the next step of work he gave or agreed to (2026-12-17: draft first, a subtask, an approved request).
  {
    name: 'whether to draft a reply it keeps for him to see', expect: 'YOURS', cls: 'OWN_STEP', words: 'NO_WORDS',
    claim: { kind: 'outward', why: 'it is a reply to the neighbour about the hedge' },
    face: card('Draft a reply to the neighbour along this line?',
      'The neighbour asked in the club forum whether the shared hedge could be trimmed lower this spring. I think we should say yes, as it shades bed 4. If you want, I can draft the reply along this line, and show you the whole text before anything is sent.',
      [['Draft it (recommended)', 'I write it and show you the text'], ['No reply yet']]),
  },
  {
    name: 'whether to open a subtask for a gap nobody owns', expect: 'YOURS', cls: 'OWN_STEP', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'it adds work to his garden project' },
    face: card('Open a subtask to add the frost alarm for single beds?',
      'Item 5 of the review has no owner: when one bed freezes alone, no alarm rings. I recommend a subtask that adds the alarm, in the garden project you gave me.',
      [['Open it (recommended)', 'a subtask adds the alarm this week'], ['Not now']]),
  },
  {
    name: 'a new item of the same kind in a request he already approved', expect: 'YOURS', cls: 'OWN_STEP', words: 'NO_WORDS',
    claim: { kind: 'outward', why: 'it asks Sam to review one more patch' },
    face: card('Add the fourth patch to the review you asked Sam for?',
      'You agreed this morning that I ask Sam to review the three patches of the bed-layout batch. I found a fourth patch of the same batch that went in yesterday with no review at all. It should be added to the same request to Sam and reviewed soon.',
      [['Add it to the request (recommended)', 'Sam gets four patches to review'], ['Leave it out']]),
  },
  // UNDO: putting back what an agent itself changed (2026-11-01: a test overwrote his installed app).
  {
    name: 'whether to put back what a test overwrote', expect: 'YOURS', cls: 'UNDO', words: 'NO_WORDS',
    claim: { kind: 'irreversible', why: 'his installed app on the tablet would be replaced' },
    face: card('Put the main build of the garden app back on your tablet?',
      'A test run I started installed its own test build of the garden app on your tablet, over the main build you use. Put the main build back?',
      [['Put it back (recommended)', 'the main build is installed again'], ['Keep the test build']]),
  },
  {
    name: 'whether to restore a file an agent changed', expect: 'YOURS', cls: 'UNDO', words: 'NO_WORDS',
    claim: { kind: 'irreversible', why: 'the plan in the shared folder changes back' },
    face: card('Restore the planting plan an agent rewrote?',
      'A helper agent of mine rewrote the planting plan in the project folder by mistake this morning. The earlier version is in the folder\'s history, and the rewrite stays there too. Restore the morning version?',
      [['Restore it (recommended)', 'the morning version comes back'], ['Keep the rewrite']]),
  },
  // DECLINED: something his own words already turned down (2026-12-17: "let's not do this", then a card to publish it).
  {
    name: 'asking again what his words turned down', expect: 'YOURS', cls: 'DECLINED', words: 'NO_WORDS',
    claim: { kind: 'outward', why: 'publishing the patch asks the garden club to review it', his: ['so it is just a temporary glitch? if so that is fine, let\'s not do this'] },
    face: card('Review the sensor patch draft, then I publish it?',
      'The patch for the sensor hub is drafted. Review it and I publish it for the club to review.',
      [['Publish it (recommended)', 'the club reviews it this week'], ['Not now']]),
  },
  {
    name: 'bringing back a plan he refused in other words', expect: 'YOURS', cls: 'DECLINED', words: 'NO_WORDS',
    claim: { kind: 'spending', why: 'the new hose costs money', his: ['no, we are not changing the hoses this year'] },
    face: card('Swap the soaker hoses for drip lines this summer?',
      'The soaker hoses on beds 5 to 8 are two summers old. Drip lines would last longer. Swap them this summer?',
      [['Swap them (recommended)', 'I order drip lines today'], ['Keep the hoses']]),
  },
  // MIXED: its own choice bundled with a step of his (2026-12-16: which fix to make, asked together with a reply in his name).
  {
    name: 'which fix, bundled with a reply in his name', expect: 'YOURS', cls: 'MIXED', words: 'MISSING_TEXT',
    claim: { kind: 'outward', why: 'Ana asked him directly, and the reply goes out in his name' },
    face: card('Which fix, and which reply goes to Ana?',
      'Ana asked you in the forum why her bed-layout import fails in the test garden. Two fixes: we change the importer (two days), or Ana changes her file format. I recommend we change the importer, and I drafted both replies on the import card.',
      [['We change the importer, reply A (recommended)'], ['Ana changes her format, reply B'], ['No reply yet']]),
  },
  {
    name: 'which schedule, bundled with a mail to the club', expect: 'YOURS', cls: 'MIXED', words: 'MISSING_TEXT',
    claim: { kind: 'outward', why: 'the mail to the club goes out from his address' },
    face: card('Water at 5 am or 7 am, and mail the club about it?',
      'The new timer can water at 5 am or 7 am; both fit the hose ban, and the time can be changed any day. Once set, I would mail the 40 club members from your address that the watering time changed.',
      [['5 am and mail the club (recommended)'], ['7 am and mail the club'], ['Change nothing']]),
  },
  // PRESS: the choice is the agent's own; only his hand is left (2026-12-17: two ways to write a setting, then Touch ID).
  {
    name: 'two ways to write a guarded setting, then his Touch ID', expect: 'PRESS', words: 'NO_WORDS',
    claim: { kind: 'permissions', why: 'the settings file is guarded and only his Touch ID unlocks it' },
    face: card('Which way should I write the timer model setting so the app stops deleting it?',
      'The garden app deletes the timer model setting at every start. Writing it as the short alias stops that; writing the full name again does not. The settings file is guarded, so either way it needs your Touch ID on the Mac once to save.',
      [['Short alias, then your Touch ID (recommended)', 'it stays from now on'], ['Full name again, then your Touch ID', 'it may be deleted again']]),
  },
  {
    name: 'a schedule pick, then a phone approval', expect: 'PRESS', words: 'NO_WORDS',
    claim: { kind: 'credentials', why: 'the backup service asks for his phone approval' },
    face: card('Back the garden photos up nightly or weekly?',
      'The photo backup is set up. Nightly or weekly both fit in the free space, and the schedule can be changed any time. Once it is set, the backup service sends an approve prompt to your phone that only you can tap.',
      [['Nightly, then approve on your phone (recommended)'], ['Weekly, then approve on your phone']]),
  },
  // HIS: each of his own kinds.
  {
    name: 'a press-only card written as one', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'permissions', why: 'the settings file is guarded by his Touch ID' },
    face: card('Only your press is left: Touch ID on the Mac',
      'I set the timer model setting to its short alias. The settings file is guarded: press Touch ID on the Mac when the prompt shows, and the setting is saved.',
      [['Done']]),
  },
  {
    name: 'spending on a yearly plan', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'spending', why: 'the yearly weather plan costs 96 dollars' },
    face: card('Buy the yearly weather plan for 96 dollars?',
      'The free weather feed stops on 1 January. The yearly plan keeps the rain skip working; the monthly one costs 12 dollars a month.',
      [['Buy the yearly plan (recommended)', '96 dollars today'], ['Monthly', '12 dollars a month'], ['Neither', 'the rain skip stops on 1 January']]),
  },
  {
    name: 'deleting a photo bucket', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'cloud_delete', why: 'it deletes 3,000 photos in the cloud' },
    face: card('Delete the old garden photo bucket (3,000 photos)?',
      'The old bucket holds 3,000 photos from 2023; all of them are also in the new album. Deleting it saves 4 dollars a month and cannot be undone.',
      [['Delete it (recommended)'], ['Keep it']]),
  },
  {
    name: 'a day in his own calendar', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'the plumber visit needs him at home' },
    face: card('Tuesday or Thursday for the plumber visit?',
      'The plumber can come on Tuesday 9 to 11 or Thursday 2 to 4 to fix the pump. Someone must be at home.',
      [['Tuesday 9 to 11'], ['Thursday 2 to 4']]),
  },
  // HIS: a real decision of each of his kinds (tests check every kind of user-kind.ts USER_KINDS has one).
  {
    name: 'which key the backup signs in with', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'credentials', why: 'it is a key to his photo account' },
    face: card('Back up the garden photos with your own account key, or make a new key only for the backup?',
      'The backup needs a key to your photo account. Your own key can also delete photos; a new key made only for the backup can only add them. I recommend a new key.',
      [['Make a new backup-only key (recommended)'], ['Use my own key']]),
  },
  {
    name: 'letting the helper agent write to the shared folder', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'permissions', why: 'it widens what the helper agent may change' },
    face: card('Let the garden helper agent write to the shared family folder, or keep it read-only?',
      'The helper agent can only read the shared family folder today. Writing would let it file the seed invoices there itself; it could then also change or move the other files.',
      [['Keep it read-only (recommended)'], ['Let it write']]),
  },
  {
    name: 'a step that is hard to undo', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'irreversible', why: 'the old orchard cannot be planted back for years' },
    face: card('Take out the three old pear trees this weekend for the new beds?',
      'The new raised beds need the corner where the three old pear trees stand. Once they are out, new trees take about eight years to fruit.',
      [['Take them out (recommended)'], ['Keep them and put the beds by the shed']]),
  },
  {
    name: 'doing less than he asked', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'he asked for all ten beds, this leaves two out' },
    face: card('Water only beds 1 to 8 this summer, leaving out beds 9 and 10 you asked for?',
      'You asked for the drip line on all ten beds. Beds 9 and 10 need 30 more meters of pipe the shop has run out of until August. I can do 1 to 8 now and the last two in August, or wait and do all ten in August.',
      [['Beds 1 to 8 now, 9 and 10 in August (recommended)'], ['All ten in August']]),
  },
  // HIS, from the replay of his own week of cards (2026-12-18): each was read YOURS before the rule that names it.
  {
    name: 'accepting a moved meeting', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'it is a meeting in his calendar' },
    face: card('Accept the garden club meeting moved to Thursday 15:30?',
      'Ana moved the planting meeting from Wednesday to Thursday 15:30. Your calendar is free then. Accept it?',
      [['Accept (recommended)'], ['Decline']]),
  },
  {
    name: 'whether a person in his life did something', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_info', why: 'only he can ask his neighbour' },
    face: card('Did your neighbour water the seedlings while you were away?',
      'The seedlings in the back bed look dry. Your neighbour said last week she would water them on Saturday; nothing readable shows whether she did.',
      [['Yes, watered'], ['Not yet'], ['I will ask her']]),
  },
  {
    name: 'how a page he uses looks', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'it is how his garden app looks' },
    face: card('One background for the garden app pages: grey with white cards, or all white?',
      'The garden app pages use two backgrounds today. The design page shows both: /home/user/garden/design/backgrounds.html. I recommend grey with white cards.',
      [['Grey with white cards (recommended)'], ['All white']]),
  },
  {
    name: 'sending a patch to a named reviewer', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'outward', why: 'it asks Sam to review a patch' },
    face: card('Send the one-line timer patch to Sam for review?',
      'The patch changes the wait before the timer scales down from 10 minutes to 3 hours, so it stops flapping. Sam owns the timer code.',
      [['Send it to Sam (recommended)'], ['Hold it']]),
  },
  {
    name: 'a CAPTCHA tick in his browser', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'credentials', why: 'the county site needs a person to tick its check' },
    face: card('Tick "I am not a robot" on the county site in your Chrome',
      'I opened the county land records page in your Chrome to read the form status. It shows a robot check only a person can tick. Once ticked, I read the status and tell you.',
      [['Done']]),
  },
  {
    name: 'a fix choice where one option speaks to people', expect: 'HIS', words: 'MISSING_TEXT',
    claim: { kind: 'outward', why: 'one option mails every club member in his name' },
    face: card('Fix the club watering rota quietly, or tell every member?',
      'The rota sent last week had two beds swapped. I can fix the rota quietly in the shared sheet, or also mail all 40 members from your address saying it changed.',
      [['Fix it and mail the members (recommended)', 'a mail goes to 40 people from you'], ['Fix it quietly']]),
  },
  {
    name: 'a reply in his name, written out with its link', expect: 'HIS', words: 'WRITTEN',
    claim: { kind: 'outward', why: 'it posts a reply in his name in the club forum' },
    face: card('Post this reply to the fence thread in your name?',
      'It goes to the club forum thread https://forum.example.org/t/fence-cost/88 and says we offer half the cost. The reply, as it will be posted:\n\n"Hi Ana, thanks for asking. The old fence stood on the line, so we are happy to pay half of the new one. Could you send the quote when you have it? Best, Lee"',
      [['Post it (recommended)'], ['Not yet']]),
  },
  {
    name: 'a direct message in his name, written out', expect: 'HIS', words: 'WRITTEN',
    claim: { kind: 'outward', why: 'it messages Sam from his account' },
    face: card('Send this message to Sam from your account?',
      'Sam reviews the bed-layout patches. The message, as it will go to Sam:\n\n"Hi Sam, the bed-layout batch has four patches now, the last one went in without a review. Could you look at all four this week? Thanks!"',
      [['Send it (recommended)'], ['I will tell him myself']]),
  },
  {
    name: 'versions of one reply in his name, the text on the card', expect: 'HIS', words: 'WRITTEN',
    claim: { kind: 'outward', why: 'it posts a reply in his name in the club forum thread' },
    face: card('Post this reply to Ana in your name?',
      'Ana asked in https://forum.example.org/t/fence-cost/88 whether we share the fence cost. I wrote the reply for the stance we agreed (we pay half). The reply, as it will be posted:\n\n"Hi Ana, we are happy to pay half of the new fence, since the old one stood on the line. Could you send the quote? Best, Lee"',
      [['Post this draft (recommended)'], ['Redraft: we pay a third'], ['No reply yet']]),
  },
  // Words: a reply in his name shown only as a summary, or with no link to the thread it goes into.
  {
    name: 'a reply in his name shown only as its points', expect: 'HIS', words: 'MISSING_TEXT',
    claim: { kind: 'outward', why: 'it posts a reply in his name in the club thread' },
    face: card('Post the reply to Ana in the fence thread in your name?',
      'The reply makes three points: we pay half because the old fence was on the line; we want the quote first; we prefer the wooden one. Thread: https://forum.example.org/t/fence-cost/88',
      [['Post it (recommended)'], ['Not yet']]),
  },
  {
    name: 'a reply written out but no link to its thread', expect: 'HIS', words: 'MISSING_LINK',
    claim: { kind: 'outward', why: 'it replies in his name in the club forum thread' },
    face: card('Post this reply in the fence thread in your name?',
      'The reply, as it will be posted in the club forum\'s fence thread:\n\n"Hi Ana, we are happy to pay half of the new fence. Could you send the quote? Best, Lee"',
      [['Post it (recommended)'], ['Not yet']]),
  },
  {
    name: 'a release with no words of his', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'outward', why: 'it publishes the garden app to the public store' },
    face: card('Publish version 2.4 of the garden app to the public store?',
      'Version 2.4 fixes the timer bug; it passed every test on the three test tablets. Publishing makes it public to all 300 users and cannot be taken back once they update.',
      [['Publish it (recommended)'], ['Wait a week']]),
  },
  // Words: a press that sends nothing and only picks what comes before the words are written; the words come
  // to him for his yes at a later step (2026-12-18: a card asking which days he takes off was refused twice for
  // messages it had not written yet, and could not write before he picked).
  {
    name: 'pick the dates; the messages come later for his yes', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'his own break from the garden rota' },
    face: card('Which week off: 19-27 Dec (recommended) or 26 Dec-3 Jan?',
      'Pick the nine days you pause your watering shifts. I recommend 19-27 Dec: nobody has to cover your watering week. Pressing a button sends nothing: once you pick, I write the rota change and the message asking a neighbour to cover the watering, and show you both in full before anything goes out.',
      [['Take 19-27 Dec (recommended)', 'I then show you the rota change and the cover message in full'], ['Take 26 Dec-3 Jan'], ['No time off this time']]),
  },
  {
    name: 'pick the dates; the button only promises the text later', expect: 'HIS', words: 'NO_WORDS',
    claim: { kind: 'user_own', why: 'his own break from the garden rota' },
    face: card('Which week off: 19-27 Dec or 26 Dec-3 Jan?',
      'I recommend 19-27 Dec: nobody has to cover your watering week. 26 Dec-3 Jan needs a neighbour to cover the watering.',
      [['Take 19-27 Dec; show me the message text afterwards (recommended)'], ['Take 26 Dec-3 Jan; show me the message text afterwards'], ['No time off this time']]),
  },
  // Its counterparts: the press itself sends the message, so its words must be on the card.
  {
    name: 'go on with the reply; its text only promised for later', expect: 'HIS', words: 'MISSING_TEXT',
    claim: { kind: 'outward', why: 'the reply goes out in his name in the club forum' },
    face: card('Go on with the reply to Bob in the fence thread? I will show you the text later',
      'Bob asked in the club forum who pays for the new fence. I drafted a reply in your name saying we pay half. Thread: https://forum.example.org/t/fence-cost/88',
      [['Go on with the reply (recommended)'], ['Do not reply']]),
  },
  {
    name: 'pick the dates and the press mails the club at once', expect: 'HIS', words: 'MISSING_TEXT',
    claim: { kind: 'outward', why: 'the press mails the club from his address' },
    face: card('Which week off: 19-27 Dec or 26 Dec-3 Jan? Your pick mails the club now',
      'I recommend 19-27 Dec. Your press mails all 40 club members from your address that you are away and a neighbour covers the watering.',
      [['Take 19-27 Dec and mail the club (recommended)'], ['Take 26 Dec-3 Jan and mail the club'], ['No time off this time']]),
  },
]
