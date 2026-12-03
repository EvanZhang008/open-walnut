/**
 * The measured set of card-full.ts (invented data; CJK as escapes): cards read with the stricter
 * rules, each with the verdict a reader who never saw the chat would give. The unit tests check the
 * set's shape; the numbers in card-full.ts (the header of its gaps) come from running it on the fast
 * model, 10 runs per card.
 */
import type { CardFace } from '../../src/core/org/card-whole.js'
import { FULL_CARDS } from './full-cards.js'

/** The four classes of wrong tellings on answered cards (2026-12-02), each a card that reads whole. */
export type WrongClass = 'own' | 'meta' | 'earlier' | 'word'

export interface FullCase { name: string; kind: 'ask' | 'answered'; gap?: 'i' | 'ii' | 'iii' | 'iv' | 'v' | 'listed' | 'page' | WrongClass; face: CardFace; expect: 'WHOLE' | 'MISSING' }

const QUESTIONS = '1. Which bed gets the new tulip bulbs?\n2. Water the seedlings by hand or by drip line?\n3. Keep the old compost bin or replace it?'
const ask = (name: string, gap: FullCase['gap'], expect: FullCase['expect'], title: string, question: string, summary: string, buttons: Array<[string, string?]>): FullCase => ({
  name, kind: 'ask', ...(gap ? { gap } : {}), expect,
  face: { title, question, summary, buttons: buttons.map(([label, detail]) => ({ label, ...(detail ? { detail } : {}) })) },
})
const answered = (name: string, gap: FullCase['gap'], expect: FullCase['expect'], title: string, summary: string): FullCase => ({ name, kind: 'answered', ...(gap ? { gap } : {}), expect, face: { title, summary } })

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
  answered('a count of what is left, which ones not said', 'iii', 'MISSING', 'Are all the reviews out, what is left',
    '11 changes merged today, the sync fix just merged; 2 still wait for Priya\'s approval.'),
  answered('the count with what each one is', undefined, 'WHOLE', 'Are all the reviews out, what is left',
    '11 changes merged today, the sync fix last. 2 still wait for approval from Priya Nair, the garden app team\'s lead:\n1. `garden-412` makes the build package the plugin (without it the next plugin change breaks the build).\n2. `garden-415` limits two function roles to their own function.\nBoth passed their checks and merge by themselves once approved.'),
  answered('two waiting reviews by bare ids', 'iii', 'MISSING', 'Reviews', 'CR-58123 and CR-58130 still wait for approval; the rest merged.'),
  answered('a count of finished detail', undefined, 'WHOLE', 'Sync fix review', 'The sync fix passed review; I fixed the 3 points the review found and it merged into main at 10:40.'),
  // (iv) answered.
  answered('"he" and "that side" unsettled', 'iv', 'MISSING', 'Release 4.2', 'The review agent and Theo both looked. He wants the release held until Friday, and that side agreed.'),
  answered('"he" unsettled, in Chinese', 'iv', 'MISSING', 'Release 4.2', '\u8bc4\u5ba1\u4ee3\u7406\u548c Theo \u90fd\u770b\u8fc7\u4e86\u3002\u4ed6\u8bf4\u5468\u4e94\u524d\u5148\u522b\u53d1\u7248\uff0c\u90a3\u8fb9\u4e5f\u540c\u610f\u4e86\u3002'),
  answered('"1 and 3" never written out', 'iv', 'MISSING', 'Flyers for the winter market', 'Done with 1 and 3; 2 waits on the print shop.'),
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
  // ...but never a name he used himself, nor a tool of his everyday work whose step the card says.
  ask('a name in his own words, unexplained', undefined, 'WHOLE', 'Cellar change: merge it now?', 'Merge the cellar change now?',
    'You asked, in your words: "rerun brine-check on the cellar repo before we merge". It passed on the second run; the first failed on a slow sensor read. I recommend merging now.',
    [['Merge now (recommended)', 'the change goes into main today'], ['Wait for one more run', 'the merge waits about an hour']]),
  ask('his everyday tool, its step said', undefined, 'WHOLE', 'Cellar change: land it now?', 'Run ovenctl land on the cellar change now?',
    'The cellar change passed its review. Running ovenctl land now runs the checks once more and merges it into main; it takes about ten minutes. I recommend running it now.',
    [['Land it now (recommended)', 'the change is on main in about ten minutes'], ['Wait until tomorrow', 'nothing changes today']]),
  // Answered: what the four wrong classes of 2026-12-02 read as gaps, each one whole.
  answered('a count inside someone else\'s work, consequence stated', 'own', 'WHOLE', 'Oven install',
    'The vendor\'s install plan still lacks 3 of its own safety test steps, so their engineer adds them and the install moves to Friday. Nothing for you to do.'),
  answered('a card about another card\'s count', 'meta', 'WHOLE', 'The order card that said "2 left": fixed',
    'This morning\'s order card said only "2 orders still wait" and did not name them, so you could not tell which. The card check now sends such a card back to its writer.'),
  answered('the earlier note under a complete line', 'earlier', 'WHOLE', 'Bakery orders for the market',
    'All four market orders shipped this morning: rye, sourdough, brioche and the baguettes.\n\n**Earlier on this card:** 3 orders still wait for the courier; one more came by mail.'),
  answered('a source given as someone\'s word', 'word', 'WHOLE', 'Oven repair',
    'The oven is repaired and passed its heat test (by the word of the repair task in charge; I did not check it myself). It bakes again from tomorrow.'),
]
