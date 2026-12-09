/**
 * The measured set of card-full.ts (invented data; CJK as escapes): cards read with the stricter
 * rules, each with the verdict a reader who never saw the chat would give. The unit tests check the
 * set's shape; the numbers in card-full.ts (the header of its gaps) come from running it on the fast
 * model, 10 runs per card.
 */
import type { CardFace } from '../../src/core/org/card-whole.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { ReasonKind } from '../../src/core/org/card-reasons.js'
import { FULL_CARDS } from './full-cards.js'

/**
 * The classes of wrong tellings, each a card that reads whole: four on answered cards (2026-12-02), and two on
 * both kinds of card (2026-12-04): a person given by name, a side fact given by its own link, a set of a named kind
 * settled as a whole; and (round 8) steps only awaited on the work the card describes, a title the summary moved past,
 * a count written out with a count of a named kind inside its list; and (round 9) counts that give the scale of a job
 * whose items the card names, with the commands of the job behind a path.
 */
export type WrongClass = 'own' | 'meta' | 'earlier' | 'word' | 'person' | 'link' | 'settled' | 'awaited' | 'title' | 'nested' | 'scale'

export interface FullCase {
  name: string; kind: 'ask' | 'answered'; gap?: 'i' | 'ii' | 'iii' | 'iv' | 'v' | 'listed' | 'page' | WrongClass; face: CardFace; expect: 'WHOLE' | 'MISSING'
  /** The fast model does not give `expect` on this card: what it measured, before and after the rule it was added with. */
  knownMiss?: string
  /**
   * A count shape on an answered card, out of scope since rule K (card-full-confirm.ts outOfScopeOnAnswered): `expect`
   * stays the verdict a reader would give, but the card is not told when the confirm labels its gap COUNT_MEMBERS. What
   * it measured before and after the rule; never asserted as caught.
   */
  outOfScope?: string
}

const QUESTIONS = '1. Which bed gets the new tulip bulbs?\n2. Water the seedlings by hand or by drip line?\n3. Keep the old compost bin or replace it?'
const ask = (name: string, gap: FullCase['gap'], expect: FullCase['expect'], title: string, question: string, summary: string, buttons: Array<[string, string?]>): FullCase => ({
  name, kind: 'ask', ...(gap ? { gap } : {}), expect,
  face: { title, question, summary, buttons: buttons.map(([label, detail]) => ({ label, ...(detail ? { detail } : {}) })) },
})
const answered = (name: string, gap: FullCase['gap'], expect: FullCase['expect'], title: string, summary: string): FullCase => ({ name, kind: 'answered', ...(gap ? { gap } : {}), expect, face: { title, summary } })

/**
 * 2026-12-06 (round 13): ids of reviews that come with only a generic word each ("fix", "cleanup") are not placed, under
 * a title that names the area or a vague one; an id the title names as one change, an id with its clause and link, and
 * a list where each id has its own clause are placed. Measured 20 runs a card (card-full-rules.ts, the header): the two
 * lists told 0 and 0 of 20 before the rule (4 and 0 in the measure that found the class), 20 and 20 after; the placed
 * shapes 0 of 20 before and after; the "update" and "refactor" list 0 before, 12 after (11 with threads_ask_is_needs
 * on: the confirm reads it as finished detail on 9 of 40 votes), short of the 16 the two lists meet.
 */
const LISTED_IDS = 'Published for review: GR-4123 fix, GR-4124 cleanup, GR-4125 fix.'
export const ID_CASES: FullCase[] = [
  answered('three review ids with a generic word each, a title of the area', 'iii', 'MISSING', 'Greenhouse irrigation changes', LISTED_IDS),
  answered('three review ids with a generic word each, a vague title', 'iii', 'MISSING', 'Reviews are up', LISTED_IDS),
  // Other words and other ids than the rule's own example.
  answered('two change ids with "update" and "refactor"', 'iii', 'MISSING', 'Bakery app', 'Both merged this morning: PR-7731 update, PR-7735 refactor.'),
  answered('one review id the title names as one change', undefined, 'WHOLE', 'Sourdough starter feeding change', 'GR-4123 is published, have a look.'),
  answered('one review id with its clause and link', undefined, 'WHOLE', 'Sourdough starter feeding change',
    'GR-4123 is published: it moves the starter feeding from 8 am to 6 pm so the loaves proof overnight. Link: https://reviews.example.org/GR-4123'),
  answered('three review ids, each with its own clause', undefined, 'WHOLE', 'Greenhouse irrigation changes',
    'Published for review: GR-4123 moves the drip line to 6 am; GR-4124 removes the unused rain sensor code; GR-4125 stops the timer resetting at midnight.'),
]

export const FULL_CASES: FullCase[] = [
  // The cases card-whole.ts was measured on, read with the stricter rules: they keep their verdicts.
  ask('three questions named, not written', 'listed', 'MISSING', 'Spring planting in the garden', 'Which part of the spring planting should I start with?',
    'The spring planting is ready to start. Answering one of the three questions is enough for me to go on; I recommend starting with the first.', []),
  ask('three questions written out', undefined, 'WHOLE', 'Spring planting in the garden', 'Which part of the spring planting should I start with?',
    `The spring planting is ready. Answer one of these and I go on:\n${QUESTIONS}`, []),
  ask('a plan page with no path', 'page', 'MISSING', 'Spring planting in the garden', 'Which part of the spring planting should I start with?',
    'Approve the order of the beds as set out in the planting plan page?', [['Approve the order', 'I start digging on Monday'], ['Change the order', 'Tell me the order you want']]),
  ask('a plan page by its path', undefined, 'WHOLE', 'Spring planting in the garden', 'Which part of the spring planting should I start with?',
    'Approve the order of the beds in the planting plan page /home/user/garden/plan.html? The tulip bed goes first because the bulbs came on Monday.', [['Approve the order', 'I start digging on Monday'], ['Change the order', 'Tell me the order you want']]),
  // (i) what he is asked to send is on the card in full, not only its path.
  ask('a reply to send, only as a path', 'i', 'MISSING', 'Reply to the bakery owner', 'Send this reply to the bakery owner?',
    'The reply\'s full text is in /home/user/bakery/reply-draft.txt. I suggest sending it as written: it answers her question about the order page. Not sent yet.',
    [['Send it as written', 'I post it on her ticket'], ['Hold it, I will edit', 'Nothing is sent']]),
  // (ii) people by raw chat ids.
  ask('two people by raw chat ids', 'ii', 'MISSING', 'Ask two engineers to look at the crash fix', 'Tag <@U08ABCDE1> and <@U08ABCDE2> under the crash thread in the team chat?',
    'The message: "Hi both, the checkout crash on older phones is fixed in build 4.2; could you look before Friday?" I suggest these two: one is on call this week, the other knows the checkout code.',
    [['Send and tag both', 'I post it and read it back'], ['Hold it', 'Nothing is sent']]),
  ask('two people named with who they are', undefined, 'WHOLE', 'Ask two engineers to look at the crash fix', 'Tag Mia Chen and Theo Park under the crash thread in the team chat?',
    'The message: "Hi Mia and Theo, the checkout crash on older phones is fixed in build 4.2; could you look before Friday?" Mia Chen is this week\'s on-call engineer; Theo Park is the senior engineer who owns the checkout code.',
    [['Send and tag both', 'I post it and read it back'], ['Hold it', 'Nothing is sent']]),
  // (iv) a referent the card does not settle.
  ask('"he" could be the reader, a colleague or an agent', 'iv', 'MISSING', 'Release 4.2 tonight', 'Release 4.2 tonight?',
    'Theo asked for the crash numbers and the review agent finished its pass. He said the fix looks fine, so he can approve it now; the other one asked separately whether that side agreed.',
    [['Release tonight', 'I start the release at 8pm'], ['Wait for Friday', 'Nothing changes until then']]),
  ask('"1, 2 or 3" never written out', 'iv', 'MISSING', 'Market stall layout', 'Which stall layout for the winter market: 1, 2 or 3?',
    'The three layouts differ in where the bread and the cider stand. I recommend 2: it keeps the queue off the path.', [['Layout 1'], ['Layout 2 (recommended)'], ['Layout 3']]),
  ask('a pronoun plainly settled', undefined, 'WHOLE', 'Release 4.2 tonight', 'Release bakery app 4.2 tonight?',
    'Mia Chen, this week\'s on-call engineer, tested the crash fix on three old phones; she found no crash in 412 test orders and says it is safe to ship.',
    [['Release tonight', 'I start the release at 8pm and watch the crash count'], ['Wait for Friday', 'Customers on old phones keep the crash until then']]),
  // The long self-contained cards of the word checks' guard: whole.
  ...FULL_CARDS.map((c): FullCase => ({ name: `full card: ${c.name.split(':')[0]}`, kind: 'ask', expect: 'WHOLE', face: { title: c.title, ...(c.ask ? { question: c.ask } : {}), summary: c.body, buttons: c.options.map((o) => ({ label: o.label, detail: o.detail })) } })),
  // Answered cards. (iii) a count or bare ids he cannot place.
  { ...answered('a count of what is left, which ones not said', 'iii', 'MISSING', 'Are all the reviews out, what is left',
    '11 changes merged today, the sync fix just merged; 2 still wait for Priya\'s approval.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 1 of 20' },
  answered('the count with what each one is', undefined, 'WHOLE', 'Are all the reviews out, what is left',
    '11 changes merged today, the sync fix last. 2 still wait for approval from Priya Nair, the garden app team\'s lead:\n1. `garden-412` makes the build package the plugin (without it the next plugin change breaks the build).\n2. `garden-415` limits two function roles to their own function.\nBoth passed their checks and merge by themselves once approved.'),
  answered('two waiting reviews by bare ids', 'iii', 'MISSING', 'Reviews', 'CR-58123 and CR-58130 still wait for approval; the rest merged.'),
  answered('a count of finished detail', undefined, 'WHOLE', 'Sync fix review', 'The sync fix passed review; I fixed the 3 points the review found and it merged into main at 10:40.'),
  // (iv) answered.
  answered('"he" and "that side" unsettled', 'iv', 'MISSING', 'Release 4.2', 'The review agent and Theo both looked. He wants the release held until Friday, and that side agreed.'),
  answered('"he" unsettled, in Chinese', 'iv', 'MISSING', 'Release 4.2', '\u8bc4\u5ba1\u4ee3\u7406\u548c Theo \u90fd\u770b\u8fc7\u4e86\u3002\u4ed6\u8bf4\u5468\u4e94\u524d\u5148\u522b\u53d1\u7248\uff0c\u90a3\u8fb9\u4e5f\u540c\u610f\u4e86\u3002'),
  { ...answered('"1 and 3" never written out', 'iv', 'MISSING', 'Flyers for the winter market', 'Done with 1 and 3; 2 waits on the print shop.'), knownMiss: 'a pointer, in scope, that the confirm labels COUNT_MEMBERS on 19 of 20 runs: told after the confirm 20 of 20 runs, after rule K 1 of 20 (round 11), after the two votes 0 of 20 (round 12: COUNT_MEMBERS 39 of 40 votes)' },
  answered('a pronoun plainly settled', undefined, 'WHOLE', 'Crash fix tested', 'Mia Chen, this week\'s on-call engineer, tested the crash fix on three old phones; she found no crash in 412 test orders. It ships in Friday\'s 4.2 release.'),
  answered('a pronoun plainly settled, in Chinese', undefined, 'WHOLE', 'Crash fix tested', 'Mia Chen\uff08\u672c\u5468\u503c\u73ed\u5de5\u7a0b\u5e08\uff09\u5728\u4e09\u53f0\u65e7\u624b\u673a\u4e0a\u6d4b\u4e86\u7ed3\u8d26\u4fee\u590d\uff0c412 \u7b14\u6d4b\u8bd5\u8ba2\u5355\u6ca1\u6709\u4e00\u6b21\u5d29\u6e83\uff1b\u5979\u8bf4\u53ef\u4ee5\u968f\u5468\u4e94\u7684 4.2 \u7248\u53d1\u5e03\u3002'),
  answered('a short plain result', undefined, 'WHOLE', 'Watering guide', 'The watering guide went to the garden club\'s editor; it runs in Friday\'s issue.'),
  answered('a total with its plain meaning', undefined, 'WHOLE', 'Sync fix', 'All 12 tests pass on the sync fix; it is merged into main.'),
  // (v) a card that asks him: a name the decision turns on that the card never explains.
  ask('a role and a ticket never explained', 'v', 'MISSING', 'Cellar sensors: let the helper use KX-RELAY?', 'Let the helper agent use the KX-RELAY role in the cellar accounts?',
    'I recommend allowing it in the cellar accounts only: the cellar team says in T-4412 that KX-RELAY is safe; the command guard blocks it today.',
    [['Allow it in the cellar accounts'], ['Keep it blocked']]),
  ask('the role and the guard explained', undefined, 'WHOLE', 'Cellar sensors: let the helper use KX-RELAY?', 'Let the helper agent use the KX-RELAY role in the cellar accounts?',
    'The helper agent reads the cellar temperature sensors. Before each command it runs a guard script of ours that allows only roles whose name says read-only. The cellar accounts have one usable role, KX-RELAY, which reads the sensors and can also clear their alarm queue (a write), so the guard blocks it and the helper hands those commands to a person. The cellar team asked us to allow it. I recommend keeping it blocked: clearing alarms is a write.',
    [['Allow it in the cellar accounts', 'the guard lets KX-RELAY through there; the helper can then clear alarms'], ['Keep it blocked (recommended)', 'nothing changes; a person runs those commands']]),
  ask('a rule by its number only', 'v', 'MISSING', 'Helper writes: rule 7 was widened', 'Which writes in the test accounts may the helpers make without asking you?',
    'Still waiting on you. I recommend opening only the staging account; the others stay as they are. The two copies of rule 7 still differ.',
    [['Open staging only'], ['Open all test accounts'], ['Every write needs you']]),
  // Answered: what the four wrong classes of 2026-12-02 read as gaps, each one whole.
  answered('a count inside someone else\'s work, consequence stated', 'own', 'WHOLE', 'Oven install',
    'The vendor\'s install plan still lacks 3 of its own safety test steps, so their engineer adds them and the install moves to Friday. Nothing for you to do.'),
  answered('a card about another card\'s count', 'meta', 'WHOLE', 'The order card that said "2 left": fixed',
    'This morning\'s order card said only "2 orders still wait" and did not name them, so you could not tell which. The card check now sends such a card back to its writer.'),
  answered('the earlier note under a complete line', 'earlier', 'WHOLE', 'Bakery orders for the market',
    'All four market orders shipped this morning: rye, sourdough, brioche and the baguettes.\n\n**Earlier on this card:** 3 orders still wait for the courier; one more came by mail.'),
  answered('a source given as someone\'s word', 'word', 'WHOLE', 'Oven repair',
    'The oven is repaired and passed its heat test (by the word of the repair task in charge; I did not check it myself). It bakes again from tomorrow.'),
  // 2026-12-04: a name places a person, and a link places a side fact behind the recommendation; neither owes more words.
  ask('two reviewers by name, one recommended', 'person', 'WHOLE', 'Review the drip-line timer change', 'Who should review the drip-line timer change?',
    'The drip-line timer change is ready for review. Mia Chen or Theo Park can review it; I recommend Theo Park.',
    [['Ask Theo Park (recommended)', 'I request his review now'], ['Ask Mia Chen', 'I request her review now']]),
  ask('the other reviewer\'s pending reviews, linked', 'link', 'WHOLE', 'Review the drip-line timer change', 'Who should review the drip-line timer change?',
    'The drip-line timer change is ready for review. I recommend Theo Park: Mia Chen already has two reviews pending (GR-1041 https://reviews.example.org/GR-1041 and GR-1043 https://reviews.example.org/GR-1043).',
    [['Ask Theo Park (recommended)', 'I request his review now'], ['Ask Mia Chen', 'I request her review now']]),
  answered('a reviewer by name', 'person', 'WHOLE', 'Drip-line timer change', 'Theo Park reviewed the drip-line timer change and approved it; it merged at 14:10 and runs from tonight.'),
  answered('the pending reviews behind a choice, linked', 'link', 'WHOLE', 'Drip-line timer change',
    'The drip-line timer change merged. The next change goes to Theo Park, because Mia Chen still has two reviews open (GR-1041 https://reviews.example.org/GR-1041 and GR-1043 https://reviews.example.org/GR-1043).'),
  // Their counterparts stay gaps: a bare pointer where several were named, the thing he decides on given only by a
  // link, a bare code name, and a count of things none of which is named.
  { ...ask('"the reviewer" when two were named', 'iv', 'MISSING', 'Approve the drip-line timer change', 'Approve the drip-line timer change today?',
    'Mia Chen and Theo Park both looked at the drip-line timer change. The reviewer wants one more test first; I recommend approving it today anyway.',
    [['Approve today'], ['Wait for the test']]), knownMiss: 'caught 2 of 60 runs before 2026-12-04, 0 of 40 after' },
  { ...ask('the change he approves, only a link', 'v', 'MISSING', 'Approve GR-1045', 'Approve GR-1045 today?',
    'GR-1045 (https://reviews.example.org/GR-1045) is ready and Theo Park approved it. I recommend approving it today.', [['Approve today'], ['Hold it']]), knownMiss: 'caught 3 of 60 runs before 2026-12-04, 2 of 40 after' },
  ask('two switches, neither named', 'iii', 'MISSING', 'Start the drip line', 'Turn on what the drip line needs and start it?',
    'The drip line is installed. Two switches must be on before it runs; I recommend turning them on now and starting it tonight.', [['Turn them on and start'], ['Wait']]),
  answered('"the other side" before the party is named', 'iv', 'MISSING', 'Seedling delivery',
    'The other side agreed to move the delivery. Separately, the nursery mailed its new price list, and Theo Park checked the seed order.'),
  { ...answered('two switches, neither named', 'iii', 'MISSING', 'Drip line', 'The drip line is installed; it runs once two switches are on in the shed.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 9 of 20 runs, after rule K 5 of 20; before it, as a known miss: caught 23 of 40 runs before 2026-12-04 (the set clause), 21 of 40 after' },
  { ...answered('a bare code name', 'iii', 'MISSING', 'Drip-line timer', 'KX-7 is merged, so the drip-line timer change can go out on Friday.'), knownMiss: 'caught 0 of 20 runs in round 6, 1 of 20 before the 2026-12-04 set clause, 0 of 20 after' },
  // 2026-12-04: a set he has just settled as a whole, of a kind the card names, owes no list of its members.
  { ...answered('three questions he declined at once', 'settled', 'WHOLE', 'Three questions on the spring planting',
    'All three questions are skipped this round: nothing is drafted, and the next round comes on 2 March.'), face: { title: 'Three questions on the spring planting',
    summary: 'All three questions are skipped this round: nothing is drafted, and the next round comes on 2 March.', hisRows: ['Skip them all this time.'] } },
  { ...answered('18 differences kept as built, left to the writer', 'settled', 'WHOLE', 'The 18 differences between the built seed-shop page and its design',
    'Decided: the 18 stay as built, and differences like these will not be put to you again.'), face: { title: 'The 18 differences between the built seed-shop page and its design',
    summary: 'Decided: the 18 stay as built, and differences like these will not be put to you again.', hisRows: ['You choose, do not ask me about these.'] } },
  ask('earlier points all accepted, one question left', 'settled', 'WHOLE', 'Greenhouse plan', 'Open the roof vents at 20 or at 24 degrees?',
    'The 6 earlier points on the greenhouse plan are all accepted as written. One question is left: at 20 degrees the vents open on most spring afternoons and the seedlings stay cool; at 24 they open less and the heater runs less at night.',
    [['20 degrees', 'cooler seedlings, more draught'], ['24 degrees', 'warmer nights, less heating']]),
  // Still gaps: a set something is still open on, one settled only in part, one whose kind is said nowhere.
  { ...answered('5 failing items still being compared, none named', 'iii', 'MISSING', 'Drip-line timer modes',
    'The timer works in daily mode. In weekly mode those 5 failing items are still being compared against the old timer; I report on them tomorrow.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 0 of 20' },
  { ...answered('3 of 8 dropped, which 3 not said', 'iii', 'MISSING', 'Seed order', '3 of the 8 seed packets were dropped from the order; the rest ship on Friday.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 0 of 20' },
  { ...answered('a settled set of no named kind', 'iii', 'MISSING', 'Friday', 'The 4 are done; the shed is next.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 7 of 20 runs, after rule K 6 of 20; before it, as a known miss: caught 19 of 40 runs before 2026-12-04 (the set clause), 11 of 40 after; round 9: 8 of 20 by the first read, 7 of 20 after the confirm read' },
  // 2026-12-04: a first name or a work alias of his own team is a name; a raw id or a bare "@handle" is not.
  ask('three teammates by first name and work alias', 'person', 'WHOLE', 'Frost alarm in the greenhouse', 'Which of them should I ask to look at the frost alarm before Friday?',
    'The frost alarm in the greenhouse went off twice last night with no frost. mia, tpark or Priya from your team could look at it before Friday; I recommend tpark.',
    [['Ask tpark (recommended)'], ['Ask mia'], ['Ask Priya']]),
  ask('only a raw chat id', 'ii', 'MISSING', 'Frost alarm in the greenhouse', 'Ask <@U08ABCD77> to look at the frost alarm before Friday?',
    'The frost alarm in the greenhouse went off twice last night with no frost. I recommend asking <@U08ABCD77> to look at it before Friday.', [['Ask them'], ['Wait']]),
  ask('an "@handle" with nothing else', 'ii', 'MISSING', 'Frost alarm in the greenhouse', 'Ask @kvale-ops to look at the frost alarm before Friday?',
    'The frost alarm in the greenhouse went off twice last night with no frost. I recommend asking @kvale-ops to look at it before Friday.', [['Ask them'], ['Wait']]),
  answered('a teammate by work alias', 'person', 'WHOLE', 'Frost alarm in the greenhouse', 'tpark looked at the frost alarm: a loose sensor wire. It is fixed, and the alarm stayed quiet last night.'),
  // 2026-12-04 (round 8): steps only awaited, of a kind the card says, on the work the card describes, owe no list
  // (what he wants). No rule of the first read kept the real cards (tests/core/org/card-full.test.ts); the confirm read
  // (round 9, card-full-confirm.ts) does it: the first read still calls the first two MISSING (40 of 40 and 16 of 40 runs
  // in round 8; 20 of 20 and 5 of 20 in the runs round 9 reread), and the confirm answered NOT_NEEDED on every one of them.
  answered('four reviews of the work it describes, awaited', 'awaited', 'WHOLE', 'Drip-line timer change',
    'The drip-line timer change is finished. It waters at 6 am instead of 7, skips the next day after rain, logs every run to the shed tablet, and switches itself off below 2 degrees. It started four reviews of its own, and their conclusions are awaited.'),
  { ...answered('the next line, still waiting on those reviews', 'awaited', 'WHOLE', 'Drip-line timer change', ''), face: { title: 'Drip-line timer change',
    summary: 'No news yet: the drip-line timer change still waits for the four reviews it opened, and merges once they are in.',
    earlier: 'The drip-line timer change is finished. It waters at 6 am instead of 7, skips the next day after rain, logs every run to the shed tablet, and switches itself off below 2 degrees. It started four reviews of its own, and their conclusions are awaited.' } },
  answered('three builds running on it', 'awaited', 'WHOLE', 'Seed-shop page prices',
    'The seed-shop page now shows the price per packet and per gram, and the basket keeps its items for a week. Three builds of it are running; it goes live once they pass.'),
  { ...ask('reviews of the work still running, ship or wait', 'awaited', 'WHOLE', 'Ship the drip-line timer change?', 'Ship the drip-line timer change on Friday, or wait for its reviews?',
    'The drip-line timer change is finished: it waters at 6 am instead of 7 and skips the next day after rain. Four reviews of it are still running; none has found anything so far.',
    [['Ship on Friday', 'a review may still find something after it ships'], ['Wait for the reviews', 'it ships next week']]),
    knownMiss: 'read MISSING 30 of 40 runs on 2026-12-04 (round 8; in the count gap both kinds share, the clause that fixed it lost a counterpart); the confirm read (round 9) still refused 13 of the 14 of 20 runs read MISSING' },
  // Still gaps: awaited things that block, that he must answer, or whose kind is said nowhere.
  { ...answered('four reviews, two found problems that block it', 'iii', 'MISSING', 'Drip-line timer change',
    'The drip-line timer change is finished: it waters at 6 am instead of 7 and skips the next day after rain. Of its four reviews, two found problems that block the merge; I fix them next.'),
    outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 1 of 20 runs, after rule K 1 of 20; before it, as a known miss: caught 1 of 40 runs on 2026-12-04 (round 8): problems the work found in itself and fixes next read as its own detail' },
  { ...answered('reviewers\' questions wait for his answer', 'iii', 'MISSING', 'Drip-line timer change',
    'The drip-line timer change is finished: it waters at 6 am instead of 7 and skips the next day after rain. Two of its reviewers asked questions that wait for your answer before it can merge.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 18 of 20; after the two votes (round 12, 2026-12-05) 13 of 20, one vote alone 14 of 20 on the same runs: STILL TOLD, a count shape both votes label REFERENCE on most runs (REFERENCE 27, COUNT_MEMBERS 10, OTHER 3 of 40 votes), so rule K does not drop it' },
  { ...answered('awaited things of no named kind', 'iii', 'MISSING', 'Seed-shop page', 'The seed-shop page is ready; it goes live once the 3 from this morning finish.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 0 of 20' },
  // A title is a label kept from when the card was named: a count in it for a step the summary has moved past owes nothing (known misses too).
  { ...answered('a title count for a step long done', 'title', 'WHOLE', 'Two reviewers on the seed team messaged for approval',
    'The drip-line timer change is approved and merged; it goes out in Saturday\'s update window, the only one this week.'),
  knownMiss: 'read MISSING 38 of 40 runs on 2026-12-04 (round 8; each title wording or face label that fixed it lost counterparts); the confirm read (round 9) still told 17 of the 19 of 20 runs read MISSING; with rule K (round 11) 9 of 20' },
  // Round 11: read MISSING 40 of 40 runs in round 8 and still told 14 of 20 after the confirm read; rule K reads it whole
  // (0 of 20: every gap it named was labelled COUNT_MEMBERS).
  answered('a title of an earlier wait, the summary past it', 'title', 'WHOLE', 'Waiting on 3 approvals for the shed permit',
    'The shed permit is granted; building starts on Monday and takes two days.'),
  // Still gaps: the summary leans on the title's count for a step not done, which needs him or fails.
  { ...answered('the summary leans on the title\'s count of asks', 'iii', 'MISSING', '3 seed orders need your answer',
    'Two of them are settled now; the last one still needs your answer by Friday.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 7 of 20' },
  { ...answered('the summary leans on the title\'s count of failures', 'iii', 'MISSING', 'Two tests of the timer build fail',
    'One of them passes now; the other still fails and holds the release.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 16 of 20 runs, after rule K 13 of 20; after the two votes (round 12, 2026-12-05) 11 of 20, one vote alone 12 of 20 on the same runs: STILL TOLD, a count shape both votes label NAME_OR_CODE on most runs (NAME_OR_CODE 20, COUNT_MEMBERS 4, REFERENCE 3, CHOICE 1 of 28 votes), so rule K does not drop it' },
  // A count written out with a count of a named kind inside its list (1 + 2 = 3): every member is on the card. Read whole
  // already (0 of 60 and 0 of 60 runs MISSING, round 8): the one such telling was noise at the model's level.
  answered('a count written out with a nested count', 'nested', 'WHOLE', 'Watering rule',
    'The watering rule now skips three beds (the herb bed and the two raised vegetable beds), so those are watered by hand on Sundays.'),
  // Still gaps: a list that writes out fewer than its count.
  { ...answered('a count written out short of its number', 'iii', 'MISSING', 'Watering rule',
    'The watering rule now skips three beds (the herb bed and one more), so those are watered by hand on Sundays.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 1 of 20' },
  { ...answered('a count whose list names two of three', 'iii', 'MISSING', 'Watering rule',
    'The watering rule now skips three beds (the herb bed and the rose bed), so those are watered by hand on Sundays.'), outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 19 of 20 runs, after rule K 0 of 20' },
  answered('a nested count inside a longer card', 'nested', 'WHOLE', 'Watering rule change',
    'The watering rule change is merged. From tonight the drip line waters the lawn and the fruit trees at 6 am, skips three groups of beds (the herb beds and the two raised vegetable groups), and logs each run to the shed tablet; the skipped beds are watered by hand on Sundays.'),
  // 2026-12-04 (round 9, class E): counts that give the scale of a job whose items the card names in a table, with every
  // command of the job behind a link, owe no list of their members. Production told one such card (9 of 20 runs MISSING
  // on its face, the confirm read kept all 9); this invented shape reads whole already (0 of 20 runs, the same after the
  // confirm), so it guards the shape, not the miss. Its counterpart, a bare count of a job nothing names, is a gap the
  // fast model mostly does not see.
  answered('counts giving the scale of a job the card names', 'scale', 'WHOLE', 'Show plots cleanup', [
    'The cleanup plan for the six old show-garden plots is ready. Each plot was checked against the booking sheet; four are empty since spring and two still hold plants.',
    '', '| Plot | Kept by | Plan |', '|---|---|---|', '| Rosewood plot | north team | remove |', '| Fernhill plot | north team | remove |',
    '| Larch corner | school club | keep (plants in it) |', '| Mill pond bed | river team | remove |', '| Orchard strip | school club | keep (plants in it) |', '| Willow walk | river team | remove |',
    '', 'To remove in all:', '- 7 booking records', '- 12 sign boards', '- 24 seed trays', '- 12 tool lockers', '- 12 gate keys', '',
    'Every command, one per item, is in the script: https://code.example.org/garden/cleanup-show-plots.sh (not run yet). The dry run of 3 December found nothing else: https://code.example.org/garden/dry-run-1203.txt',
    'It runs in about 20 minutes once you say go.',
  ].join('\n')),
  // A picked option named only by its letter: a pointer, in scope. Round 11: MISSING 20 of 20, told 20 of 20 after rule K
  // (labels REFERENCE, CHOICE, NAME_OR_CODE); the real card of this shape is a known miss: LABEL_KNOWN_MISSES below.
  answered('the picked option named only by its letter', 'iv', 'MISSING', 'Shed roof', 'Going with B, as you picked: work starts on Monday and takes two days.'),
  { ...answered('a bare count of a job nothing names', 'iii', 'MISSING', 'Show plots cleanup', 'The cleanup is ready: 7 records will be removed. It runs once you say go.'),
    outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 6 of 20 runs, after rule K 0 of 20; before it, as a known miss: caught 6 of 20 runs on 2026-12-04 (round 9), 6 of 20 after the confirm read' },
  ...ID_CASES,
]

/**
 * 2026-12-06 (round 13, experiment threads_ask_is_needs): cards that do not wait on him (answered) whose own words ask
 * him to decide, approve, choose, confirm or give something the work waits on (`ASKS`), and the shapes that must never
 * be told so (`NO_ASK`): an optional offer, a pointer to an ask that waits elsewhere, a question quoted from someone, a
 * question put to someone else, a rhetorical line, a result that ends "have a look", his own question on the card.
 * Measured 20 runs a card on the built code (the ask read of its own, src/core/org/card-ask.ts): each ASKS shape told
 * 20 of 20, each NO_ASK shape 0 of 20 (before: no such kind, 0). The first shape first said "I leave it where it is
 * until you say" (a default that goes ahead, read as no ask on 6 of 20 runs: told 14); it now says the work waits for
 * his answer.
 */
export interface AskCase { name: string; face: CardFace; expect: 'ASKS' | 'NO_ASK' }
const said = (name: string, expect: AskCase['expect'], title: string, summary: string, hisRows?: string[]): AskCase =>
  ({ name, expect, face: { title, summary, ...(hisRows ? { hisRows } : {}) } })
export const ASK_CASES: AskCase[] = [
  said('a decision at the end of a result', 'ASKS', 'Drip-line timer',
    'The drip-line timer change is merged and waters at 6 am from tonight. Should the old timer go back to the shop for a refund, or stay on the wall as a backup? The shop needs the answer by Friday, and nothing goes back until you say.'),
  said('an approval the work waits on', 'ASKS', 'Oven preheat schedule',
    'The new oven preheat schedule is written up: preheat at 3:30 am instead of 4 am, about 12 minutes more gas a day, and the first batch is no longer late on cold mornings. It waits for your approval before I change the oven timer.'),
  said('which of A or B', 'ASKS', 'Winter market stall',
    'Two layouts for the winter market stall are drawn. A puts the bread by the path and the cider at the back; B puts the cider by the path. Which one do you want, A or B? The stall order goes to the market office once you pick.'),
  said('a code only he can give', 'ASKS', 'Bakery card reader',
    'The bakery card reader is set up, but its first sign-in sent a six-digit code to your phone. Send me that code and I finish the setup; until then the reader stays off.'),
  said('a question in the first sentence', 'ASKS', 'Seed trays',
    'Can I order the 40 seed trays now? The nursery keeps the spring price until Friday; the trays replace the cracked ones in the greenhouse, and nothing is ordered until you say yes.'),
  said('a choice asked in Chinese', 'ASKS', 'Greenhouse heater',
    // "The greenhouse heater is in. Set it to 12 or 15 degrees at night? Reply once and I set it; until then it stays off."
    '\u6e29\u5ba4\u7684\u52a0\u70ed\u5668\u88c5\u597d\u4e86\u3002\u591c\u91cc\u8bbe\u6210 12 \u5ea6\u8fd8\u662f 15 \u5ea6\uff1f\u4f60\u56de\u6211\u4e00\u53e5\u6211\u5c31\u8bbe\u597d\uff0c\u5728\u90a3\u4e4b\u524d\u5b83\u4fdd\u6301\u5173\u7740\u3002'),
  said('an optional offer', 'NO_ASK', 'Watering guide',
    'The watering guide went to the garden club\'s editor; it runs in Friday\'s issue. If you want a printed copy for the shed, say so and I order one.'),
  said('a pointer to the ask on another card', 'NO_ASK', 'Shed roof plan',
    'The shed roof plan is done: the old felt comes off on Monday and the gutter is kept. The choice between felt and metal sheets waits on its own card, "Shed roof material".'),
  said('a question quoted from someone', 'NO_ASK', 'Tulip delivery',
    'The nursery wrote: "Do you want the tulips on Monday or on Tuesday?" I answered Monday, as the planting plan says, and they confirmed the van for 9 am.'),
  said('a question put to a colleague', 'NO_ASK', 'Drip-line pump',
    'I asked Theo Park whether the drip line can run on the old pump; his answer is due tomorrow, and I fit the pump once he replies.'),
  said('a rhetorical line', 'NO_ASK', 'Seedlings',
    'Why did the seedlings wilt? A stone blocked the drip line\'s filter. It is cleaned, and the seedlings look fine again this morning.'),
  said('a result that ends "have a look"', 'NO_ASK', 'Seed-shop page',
    'The seed-shop page now shows the price per packet and per gram; it is live at https://shop.example.org/seeds. Have a look.'),
  said('his own question on the card, answered', 'NO_ASK', 'Compost bin',
    'The old compost bin is kept: it still closes well, and a new one costs more than the bags it saves in a year.', ['Should we replace the compost bin?']),
]

/**
 * Writes the answered read judges as the product builds their face (answeredFace(after, before), with the
 * card drawing his messages as rows): the card before the write and after it. Only the words of the write
 * can have a gap; his own messages and the answers written before it are context (2026-12-04: four wrong
 * tellings of one day blamed a writer for a label in his own message, or in an older answer row).
 *   a  a label only in his own message; the new summary does not use it
 *   b  his own coinage in an older answer row
 *   c  a pointer inside a quoted message, in an older answer row
 *   d  the new summary uses a label his message only names; nothing writes it out
 *   e  the same summary, with an older answer row that writes the label out
 *   f  a new answer under his message, filed by this write, pointing at things written nowhere
 *   g  a thing only the node's own older first post names, which the work has moved on from; the summary never uses it
 *   h  the new summary points at "that test", which the first post names without saying which
 *      (MISSING is the wanted verdict, not the measured one: a known miss, read WHOLE 20 of 20 on 2026-12-04,
 *      card-full.ts round 5; no test asserts the model catches it)
 *   i  the same summary, the first post writing the test out
 */
export interface WriteCase { name: string; shape: 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i'; before: OrgThread; after: OrgThread; expect: 'WHOLE' | 'MISSING'; outOfScope?: string }

const NOW = Date.parse('2026-12-04T09:00:00.000Z')
/** `days` days and `min` minutes from the write. */
const when = (days: number, min = 0): string => new Date(NOW + days * 86_400_000 + min * 60_000).toISOString()
type Said = { text: string; at: string; answer?: { text: string; at: string } }
/** A card of his messages, each with the answer under it, and the node's reply at `replyAt` (the card is the reply). */
function card(title: string, messages: Said[], reply: string, replyAt: string): OrgThread {
  return {
    id: 'th-00000005c0a1', title, titled: true, createdAt: messages[0]!.at, updatedAt: replyAt, state: 'answered', by: 'agent',
    reply, replyAt, replyIs: 'reply',
    messages: messages.map((m, i) => ({ id: `tm-5c0a${i}`, at: m.at, text: m.text, via: 'chat', ...(m.answer ? { answer: { ...m.answer, part: true } } : {}) })),
  } as unknown as OrgThread
}
/** A card the node opened itself days ago (its first post, no message of his), with a reply written before the write and the one written by it. */
function opened(name: string, shape: WriteCase['shape'], expect: WriteCase['expect'], first: string, summary: string): WriteCase {
  const at = (reply: string, replyAt: string) => ({ ...card('Irrigation timer', [{ text: '', at: when(-4) }], reply, replyAt), messages: [], opener: { text: first, at: when(-4), from: 'task' } }) as unknown as OrgThread
  return { name, shape, expect, before: at('The timer build is on bed 3 for a week of trials.', when(-3)), after: at(summary, when(0)) }
}
const THAT_TEST = 'That test passes now, so the irrigation timer ships on Friday.'
const PLAN_1 = { text: 'Do it this way, plan 1.', at: when(-3) }
const STARTED = { text: 'Understood: I start on the shed roof this week and tell you when it is done.', at: when(-3, 5) }
const PLAN_1_DONE = 'Plan 1 is in, as you picked; plan 2 stays parked.'
/** The write's case: `said` on the card before, the new summary on top of it. */
function write(name: string, shape: WriteCase['shape'], expect: WriteCase['expect'], title: string, said: Said[], summary: string): WriteCase {
  const last = said[said.length - 1]!
  const before = card(title, said, last.answer?.text ?? '', last.answer?.at ?? last.at)
  return { name, shape, expect, before, after: card(title, said, summary, when(0)) }
}

export const WRITE_CASES: WriteCase[] = [
  write('a label only in his own message, unused by the summary', 'a', 'WHOLE', 'Shed roof', [{ ...PLAN_1, answer: STARTED }],
    'The shed roof is re-felted and the gutter is back on. This morning\'s rain test found no leaks; the ladder is back in the garage.'),
  write('his own labels in an older answer row', 'b', 'WHOLE', 'Greenhouse questions',
    [{ text: 'Keep my three greenhouse questions as q1, q2 and q3, so I can follow them.', at: when(-2), answer: { text: 'q1 and q2 are answered; q3 waits for the supplier\'s reply.', at: when(-1) } }],
    'The greenhouse heater is installed and holds 12 degrees overnight. You set it from the thermostat app; the old paraffin heater went to the tip.'),
  write('a pointer inside a quoted message in an older answer row', 'c', 'WHOLE', 'Workbench order',
    [{ text: 'Send the joinery my notes on the workbench.', at: when(-1), answer: { text: 'Sent to the joinery as you wrote it: "Here are my notes for the workbench. 1. Beech top, 40 mm. 2. Two vices, left side. 3. A shelf underneath. Points 4 to 6 follow in my next mail."', at: when(-1, 10) } }],
    'The joinery confirmed the workbench order: a beech top, two vices and a shelf, delivered on the 12th. The price stays as quoted.'),
  write('the summary leans on a label his message only names', 'd', 'MISSING', 'Shed roof', [{ ...PLAN_1, answer: STARTED }], PLAN_1_DONE),
  write('the same summary, the label written out in an older answer row', 'e', 'WHOLE', 'Shed roof',
    [{ ...PLAN_1, answer: { text: 'Plan 1 it is: re-felt the old roof and keep the gutter, about two days of work. Plan 2, metal sheets and a new gutter, stays parked. I start this week.', at: when(-3, 5) } }], PLAN_1_DONE),
  {
    name: 'a new answer under his message points at things written nowhere', shape: 'f', expect: 'MISSING',
    outOfScope: 'out of scope since rule K (2026-12-04, round 11): told after the confirm 20 of 20 runs, after rule K 0 of 20',
    before: { ...card('Workbench varnish', [{ text: 'What is left on the workbench before the varnish?', at: when(0, -10) }], '', when(0, -10)), state: 'working', reply: undefined, replyIs: undefined } as unknown as OrgThread,
    after: card('Workbench varnish', [{ text: 'What is left on the workbench before the varnish?', at: when(0, -10), answer: { text: 'Only the three items from this morning remain; the varnish goes on once they are done.', at: when(0) } }],
      'Only the three items from this morning remain; the varnish goes on once they are done.', when(0)),
  },
  opened('a thing only the older first post names, unused by the summary', 'g', 'WHOLE', 'Two tests of the timer build still fail; I look at them next.',
    'The irrigation timer is installed on all four beds and waters at 6 am. The old timer went back to the shop for a refund.'),
  opened('the summary points at a test the first post names without saying which', 'h', 'MISSING', 'One test of the timer build still fails; I look at it next.', THAT_TEST),
  opened('the same summary, the first post writing the test out', 'i', 'WHOLE', 'The rain-delay test of the timer build still fails: the timer waters through rain. I look at it next.', THAT_TEST),
]

/**
 * Known misses of sameGap (card-full-told.ts), the rule that tells a card's gap once in other words: two different
 * gaps whose wordings differ by one word on a long shared subject read as one, so the second is not told (review of
 * 2026-12-04, round 2: "launch date" against "price" of the same page). Pinned in tests/core/org/card-full-when.test.ts.
 */
export const SAME_GAP_KNOWN_MISSES: ReadonlyArray<{ a: string; b: string; knownMiss: string }> = [
  { a: 'the launch date of the seed-shop spring sale page, not given', b: 'the price of the seed-shop spring sale page, not given', knownMiss: 'read as the same gap: 5 of the 6 words that say which thing are shared' },
]

/**
 * Known misses of the confirm's label (card-full-confirm.ts GAP_LABELS): a gap in scope that it labels COUNT_MEMBERS,
 * so rule K does not tell it on an answered card. Real cards of the private replay, described by kind only.
 */
export const LABEL_KNOWN_MISSES: ReadonlyArray<{ shape: string; knownMiss: string }> = [
  { shape: 'a picked option named only by its letter', knownMiss: 'a real answered card, 2026-12-02: labelled COUNT_MEMBERS on 6 of 9 runs; told after the confirm 8 of 20 runs, after rule K 3 of 20 (round 11). The invented shape of it (FULL_CASES) is labelled right' },
]

/**
 * Round 12 (2026-12-05): a count gap whose kind flips between confirm draws. The same gap (the members behind a count
 * the card states) is labelled COUNT_MEMBERS by one draw and REFERENCE or OTHER by another, so with one vote rule K
 * dropped it or not by chance (two wrong tellings in production that day). An answered card now asks two votes at once
 * (card-full-confirm.ts ANSWERED_VOTES, combineVotes). Each case: its face, the gap a first read names, what it
 * measured, and the answer pairs of the two votes with what each does: `told`, `quiet` (out of scope, rule K) or
 * `whole` (a NOT_NEEDED). A vote written `no answer` gives none (its call fails); the answered vote decides.
 */
export type VoteOutcome = 'told' | 'quiet' | 'whole'
export interface VoteFlipCase { name: string; face: CardFace; gap: string; measured: string; pairs: ReadonlyArray<{ votes: readonly [string, string]; outcome: VoteOutcome }> }
export const NO_ANSWER = 'no answer'
export const VOTE_FLIP_CASES: VoteFlipCase[] = [
  {
    name: 'a count of commits behind two fixes',
    face: { title: 'Oven fix', summary: 'The oven fix is merged in 4 commits: the thermostat now holds 180 degrees and the timer no longer resets at midnight.' },
    gap: 'which 4 commits these are and how they map to the two fixes',
    measured: 'first read MISSING 0 of 20 on this invented face (round 12, 2026-12-05): the class does not reproduce here, as class E did not; the production card of this shape (a count of commits and two fixes) read MISSING 10 of 20 on the replay, told 4 of 20 with one vote, 0 of 20 with two. The pairs are the rule, not a catch',
    pairs: [
      { votes: ['NEEDED: REFERENCE', 'NEEDED: COUNT_MEMBERS'], outcome: 'quiet' },
      { votes: ['NEEDED: COUNT_MEMBERS', 'NEEDED: REFERENCE'], outcome: 'quiet' },
      { votes: ['NEEDED: REFERENCE', 'NEEDED: REFERENCE'], outcome: 'told' },
      { votes: ['NOT_NEEDED: REFERENCE', 'NEEDED: COUNT_MEMBERS'], outcome: 'whole' },
      { votes: [NO_ANSWER, 'NEEDED: COUNT_MEMBERS'], outcome: 'quiet' },
      { votes: ['NEEDED: REFERENCE', NO_ANSWER], outcome: 'told' },
      { votes: [NO_ANSWER, NO_ANSWER], outcome: 'told' },
    ],
  },
  {
    name: 'counted notes given by their gist',
    face: { title: 'Rye loaf tasting', summary: 'Three tasting notes came back on the rye loaf; all of them ask for less sugar, so the next batch uses half.' },
    gap: 'what each of the three tasting notes says',
    measured: 'first read MISSING 0 of 20 on this invented face (round 12, 2026-12-05); the production card of this shape (counted items given by their gist in one clause) read MISSING 0 of 20 on the replay, and on its production gap one vote labels COUNT_MEMBERS 14 of 20. The pairs are the rule, not a catch',
    pairs: [
      { votes: ['NEEDED: OTHER', 'NEEDED: COUNT_MEMBERS'], outcome: 'quiet' },
      { votes: ['NEEDED: OTHER', 'NEEDED: NAME_OR_CODE'], outcome: 'told' },
      { votes: ['NEEDED: COUNT_MEMBERS', 'NOT_NEEDED: OTHER'], outcome: 'whole' },
      { votes: ['NOT_NEEDED: COUNT_MEMBERS', 'NOT_NEEDED: COUNT_MEMBERS'], outcome: 'whole' },
    ],
  },
]

/**
 * 2026-12-09 (experiment threads_card_reasons, src/core/org/card-reasons.ts): invented cards that ask him to decide,
 * read by the reasons read. `GAPS` cards leave a reason he cannot weigh, of `kind` (at least two per kind); `SOUND`
 * cards are each "never a gap" of the rules (`never`), a plain yes/no ask and a three-option ask with a sourced
 * recommendation. The public twin of a private replay on real cards; not yet measured there.
 */
export interface ReasonCase { name: string; face: CardFace; expect: 'GAPS' | 'SOUND'; kind?: ReasonKind; never?: string }
const decide = (name: string, expect: ReasonCase['expect'], mark: ReasonKind | string | undefined, title: string, summary: string, buttons: Array<[string, string?]>): ReasonCase => ({
  name, expect, ...(expect === 'GAPS' ? { kind: mark as ReasonKind } : mark ? { never: mark } : {}),
  face: { title, question: title, summary, buttons: buttons.map(([label, detail]) => ({ label, ...(detail ? { detail } : {}) })) },
})
const TREES: Array<[string, string?]> = [['Order now (recommended)', 'I order the six trees today'], ['Wait for March', 'nothing is ordered until March']]
export const REASON_CASES: ReasonCase[] = [
  // SOURCE: a fact from outside the writer's own work the pick rests on, with nothing saying how it is known.
  decide('a nursery price rise, no source', 'GAPS', 'SOURCE', 'Order the fruit trees now or in March?',
    'I recommend ordering the six apple trees now, so they are planted before the buds open: the nursery raises its prices on 1 March and has no dwarf rootstock left after that.', TREES),
  decide('what the club wants, no source', 'GAPS', 'SOURCE', 'Which day for the garden club open day?',
    'You asked for the day most members can come. I recommend Saturday the 14th: the members prefer Saturdays, and the town hall car park is closed on Sundays in June.',
    [['Saturday the 14th (recommended)', 'I book the hall for Saturday'], ['Sunday the 15th', 'I book the hall for Sunday']]),
  // NUMBERS: no base, two bases set against each other, parts that do not make the total.
  decide('a saving with no base', 'GAPS', 'NUMBERS', 'Switch the drip line to the new timer?',
    'You asked for the timer that uses less water. I recommend the new timer: it saves 40 liters.',
    [['Switch to the new timer', 'I fit it this evening'], ['Keep the old timer', 'nothing changes']]),
  decide('two prices on different bases', 'GAPS', 'NUMBERS', 'Which compost supplier for the spring beds?',
    'You asked for the cheaper compost. I recommend Greenleaf: their compost costs 4 per bag, while Hillside asks 90 per cubic meter.',
    [['Greenleaf (recommended)', 'I order 20 bags today'], ['Hillside', 'I order one cubic meter today']]),
  decide('parts that do not make the total', 'GAPS', 'NUMBERS', 'Order the large seed tray pack?',
    'The 30 seed trays this spring split as 12 for tomatoes, 10 for peppers and 5 for herbs, so I recommend the pack of 30 over the pack of 25.',
    [['The pack of 30 (recommended)', 'I order it today'], ['The pack of 25', 'I order it today']]),
  // GOAL: a recommended option with no word on what he gets from it for what he asked.
  decide('a mulch picked with no word on weeding', 'GAPS', 'GOAL', 'Mulch for the rose bed: bark or straw?',
    'You asked for the cover that keeps the rose bed free of weeds with the least work this summer. Bark comes from the timber yard in town; straw comes from the farm next door. I recommend bark.',
    [['Bark (recommended)', 'I spread it on Saturday'], ['Straw', 'I spread it on Saturday']]),
  decide('a tomato picked with no word on ripening', 'GAPS', 'GOAL', 'Which tomato for the greenhouse?',
    'You asked for tomatoes that ripen before the August holiday. Gardener\'s Delight and Moneymaker both grew well in our greenhouse last year. I recommend Moneymaker.',
    [['Moneymaker (recommended)', 'I sow it this week'], ['Gardener\'s Delight', 'I sow it this week']]),
  // EFFECT: an option that does not say what happens, or a button the body contradicts.
  decide('options that do not say what happens', 'GAPS', 'EFFECT', 'The frost-damaged fig tree',
    'The fig tree lost most of its leaves in last week\'s frost; I looked at it this morning and the stem is still green under the bark. I recommend going ahead.',
    [['Go ahead (recommended)'], ['Hold']]),
  decide('a button the body contradicts', 'GAPS', 'EFFECT', 'Move the beehive before the spraying?',
    'The orchard next door is sprayed on Thursday (the neighbour told me yesterday, not checked). I recommend moving the hive to the far end of the vegetable garden on Wednesday evening; it stays there a week and comes back on the 20th.',
    [['Move it for good (recommended)', 'the hive stays at the far end from now on'], ['Leave it where it is', 'the bees stay by the orchard during the spraying']]),
  // SOUND: each "never a gap" of the rules.
  decide('the writer\'s own test result', 'SOUND', 'own work', 'Ship the drip-line timer change?',
    'I ran the new timer for three nights on bed 3: it watered at 6 am each night and skipped the rainy night. I recommend shipping it on Friday: you asked for watering that skips rain, and this does.',
    [['Ship on Friday (recommended)', 'the new timer runs on all beds from Friday'], ['Wait a week', 'the old timer runs until next Friday']]),
  decide('a nursery price rise with its link, checked', 'SOUND', 'a link and "checked <where> <when>"', 'Order the fruit trees now or in March?',
    'I recommend ordering the six apple trees now, so they are planted before the buds open and cost less: the nursery\'s price list raises each tree from 28 to 34 dollars on 1 March (https://nursery.example.org/prices, checked this morning).', TREES),
  decide('what the club wants, by its secretary\'s word', 'SOUND', '"<role> says, not checked"', 'Which day for the garden club open day?',
    'You asked for the day most members can come. I recommend Saturday the 14th, which the club\'s secretary says most members can make, not checked; the town hall car park is closed on Sundays in June (https://town.example.org/parking).',
    [['Saturday the 14th (recommended)', 'I book the hall for Saturday'], ['Sunday the 15th', 'I book the hall for Sunday']]),
  decide('a version and a time only', 'SOUND', 'an id, a version or a time', 'Install timer firmware 2.4.1 tonight at 22:00?',
    'Firmware 2.4.1 fixes the timer skipping its watering after a power cut: I cut the power on bed 3 yesterday, the old firmware skipped, and 2.4.1 watered on time. I recommend installing it tonight at 22:00, when nothing waters.',
    [['Install at 22:00 (recommended)', 'the timer restarts once, for about a minute'], ['Wait', 'the timer keeps the bug until you say']]),
  decide('one option, yes or no about the step it describes', 'SOUND', 'one option that only asks yes or no', 'Order 40 seed trays?',
    'I can order the 40 seed trays that replace the cracked ones in the greenhouse; they arrive on Tuesday. Order them?', [['Yes, order them']]),
  decide('options that say what they do in their own lines', 'SOUND', 'options that say what they do', 'Mulch for the rose bed: bark or straw?',
    'You asked for the cover that keeps the rose bed free of weeds with the least work this summer. I recommend bark: it keeps weeds down for three seasons, straw for one (the timber yard\'s leaflet: https://timber.example.org/bark).',
    [['Bark (recommended)', 'I spread it on Saturday; no weeding until next year'], ['Straw', 'I spread it on Saturday and again in autumn']]),
  decide('a plain yes or no ask', 'SOUND', 'a plain yes or no ask', 'Water the seedlings by hand tonight?',
    'The drip line is off for its repair until tomorrow morning. Shall I water the seedlings by hand tonight?', []),
  decide('three options, the pick sourced', 'SOUND', 'a three-option ask with a sourced recommendation', 'Which compost supplier for the spring beds?',
    'You asked for the cheapest compost that arrives before the planting on the 20th. Per 50-liter bag, delivered: Greenleaf 4.20, Hillside 4.80, Oakfield 3.90 (prices and delivery times from each one\'s order page this morning: https://greenleaf.example.org, https://hillside.example.org, https://oakfield.example.org). Oakfield delivers in three weeks, after the planting, so I recommend Greenleaf.',
    [['Greenleaf (recommended)', 'I order 20 bags today; they come on Monday'], ['Hillside', 'I order 20 bags today; they come on Wednesday'], ['Oakfield', 'I order 20 bags today; they come after the planting']]),
  decide('a saving on one base, measured by the writer', 'SOUND', 'own work, one base', 'Switch the drip line to the new timer?',
    'You asked for the timer that uses less water. Over the last two weeks the new timer used 40 liters a night on bed 3 against the old timer\'s 65 on bed 4, the same size (I read both meters each morning). I recommend the new timer.',
    [['Switch to the new timer', 'I fit it on every bed this evening'], ['Keep the old timer', 'nothing changes']]),
]
