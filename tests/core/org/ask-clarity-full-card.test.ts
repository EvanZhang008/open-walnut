/**
 * A full card is never refused for looks or place (2026-12-01): a card that carried its whole context
 * (background, who the people are, the message it would send, what each button does) was refused as
 * "about where something goes on screen", because "above" stood in the message it quoted and the word
 * for "button" in another paragraph. The place and looks rules read the QUESTION only (its title and
 * ask; a card with no ask, its title and first sentence), whole and as written, never the body under it
 * (src/core/org/ask-clarity.ts, ask-card-context.ts questionOfCard). The table runs long self-contained
 * cards (invented; CJK as escapes) through every door that runs these word checks; the guard below
 * enumerates the doors from the source and fails when a new one is not in the table.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { askClarityRefusal, askUserQuestionRefusal, boardChoiceRefusal, questionOfCard, turnEndAskRefusal } from '../../../src/core/org/ask-clarity.js'
import { emptyThreads, openThread, threadCardShown, updateThread } from '../../../src/core/org/threads-model.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { reportOfChange } from '../../../src/core/sessions/report-set.js'

export interface FullCard { name: string; title: string; ask?: string; body: string; options: Array<{ label: string; detail: string; recommended?: boolean }> }

export const FULL_CARDS: FullCard[] = [
  {
    name: 'bakery reply: a quoted message with place words, a screen noun in another paragraph, named counts',
    title: 'Reply to the bakery owner about the order page',
    ask: 'Send this reply to the bakery owner as written?',
    body: 'Background: the corner bakery\'s owner wrote in after Saturday\'s rush, when 40 orders came in within an hour. Her message, quoted:\n> The order button sits above the menu and people tap it before they pick a cake. Can you move it below the list?\n\nWhat I found: 3 tickets say the same thing (`bakery-114`, `bakery-117`, `bakery-121`), all from the last week; the button moved above the menu in last week\'s release, which reordered the page.\n\nThe reply I would send, in full:\n"Thank you for writing. We will put the order button back under the cake list in Monday\'s release, and the menu stays where it is. Orders placed this week are not affected."\n\nWho she is: the bakery\'s owner, who pays for the shop\'s plan and answers her customers herself.\nRecommended: send it as written; the fix itself is already merged and goes out on Monday.',
    options: [{ label: 'Send the reply as written', detail: 'I post it on her ticket and read it back to confirm', recommended: true }, { label: 'Hold the reply, I will edit it', detail: 'Nothing is sent until you say so' }],
  },
  {
    name: 'balcony garden guide: no ask, its question the first sentence, a place word and a screen noun in one body sentence',
    title: 'Balcony garden app: the spring watering guide',
    body: 'Publish the spring watering guide to the garden club newsletter on Friday? I recommend yes.\n\nBackground: the guide covers 12 balcony plants (tomatoes, basil, mint, chillies and eight more), with how much water each needs per week in April and May, and what overwatering looks like. The club\'s editor asked for it last month and holds a slot in Friday\'s issue.\n\nNot part of this decision: the app\'s Settings screen has a Reminders tab where the guide\'s schedule would go later, below the plant list; that is a separate change for next month.\n\nEvidence: the guide is /home/user/garden/spring-watering-guide.md (1,400 words, checked by the club\'s two volunteer gardeners). If it waits a week, it misses the first warm weekend.',
    options: [{ label: 'Publish the guide on Friday', detail: 'I send it to the editor today for Friday\'s issue', recommended: true }, { label: 'Wait a week and publish next Friday', detail: 'The guide stays as it is until then' }],
  },
  {
    name: 'Chinese garden reminder: a long quote with a pointing word, the word for position and for button in other paragraphs',
    title: '\u9633\u53f0\u82b1\u56ed\u5e94\u7528\uff1a\u6d47\u6c34\u63d0\u9192\u7684\u8bf4\u660e\u6587\u5b57',
    ask: '\u628a\u8fd9\u6bb5\u8bf4\u660e\u7167\u539f\u6587\u53d1\u5230\u82b1\u56ed\u4ff1\u4e50\u90e8\u7684\u7fa4\u91cc\u5417\uff1f',
    body: '\u80cc\u666f\uff1a\u4e0a\u5468\u6709 3 \u4f4d\u7528\u6237\u53cd\u9988\u627e\u4e0d\u5230\u6d47\u6c34\u63d0\u9192\uff0c\u4ff1\u4e50\u90e8\u7684\u8d1f\u8d23\u4eba\u60f3\u5728\u7fa4\u91cc\u53d1\u4e00\u6bb5\u8bf4\u660e\u3002\u5979\u7684\u539f\u8bdd\u662f\uff1a\u300c\u628a\u63d0\u9192\u6309\u94ae\u653e\u8fd9\u91cc\u5c31\u884c\uff0c\u6253\u5f00\u5e94\u7528\u7b2c\u4e00\u773c\u5c31\u80fd\u770b\u5230\uff0c\u8c22\u8c22\u4f60\u4eec\u7684\u5e2e\u5fd9\u3002\u300d\n\n\u6211\u67e5\u5230\u7684\u60c5\u51b5\uff1a\u63d0\u9192\u5728\u8bbe\u7f6e\u91cc\u7684\u4f4d\u7f6e\u6bd4\u8f83\u6df1\uff0c\u8981\u70b9\u4e09\u6b21\u624d\u80fd\u6253\u5f00\uff1b\u8fd9\u6b21\u53ea\u53d1\u8bf4\u660e\uff0c\u4e0d\u6539\u5e94\u7528\u3002\n\n\u8981\u53d1\u7684\u8bf4\u660e\u5168\u6587\uff1a\u6253\u5f00\u5e94\u7528\uff0c\u70b9\u53f3\u4e0b\u89d2\u7684\u8bbe\u7f6e\uff0c\u518d\u70b9\u6d47\u6c34\u63d0\u9192\uff0c\u9009\u6bcf\u5929\u65e9\u4e0a\u516b\u70b9\uff0c\u5c31\u4f1a\u6bcf\u5929\u63d0\u9192\u4f60\u6d47\u6c34\u3002\u5468\u672b\u51fa\u95e8\u7684\u8bdd\uff0c\u53ef\u4ee5\u5148\u628a\u63d0\u9192\u5173\u6389\u3002\n\n\u8fd8\u5269 2 \u4e2a\u5de5\u5355\uff1a`garden-31`\uff08\u63d0\u9192\u7684\u6587\u5b57\u592a\u5c0f\uff09\u548c `garden-35`\uff08\u63d0\u9192\u65f6\u95f4\u4e0d\u80fd\u6539\u5230\u665a\u4e0a\uff09\uff0c\u90fd\u548c\u8fd9\u6bb5\u8bf4\u660e\u65e0\u5173\uff0c\u4e0b\u5468\u518d\u5904\u7406\u3002\n\n\u4e3a\u4ec0\u4e48\u73b0\u5728\u53d1\uff1a\u4e0b\u5468\u5f00\u59cb\u5347\u6e29\uff0c\u9633\u53f0\u4e0a\u7684\u756a\u8304\u548c\u8584\u8377\u6bcf\u5929\u90fd\u8981\u6d47\u6c34\uff0c\u5fd8\u4e86\u6d47\u7684\u8bdd\u4e24\u4e09\u5929\u5c31\u4f1a\u852b\u3002\u4ff1\u4e50\u90e8\u7fa4\u91cc\u6709 180 \u4f4d\u6210\u5458\uff0c\u5927\u591a\u6570\u4eba\u662f\u4eca\u5e74\u6625\u5929\u624d\u5f00\u59cb\u7528\u8fd9\u4e2a\u5e94\u7528\u7684\uff0c\u5f88\u591a\u4eba\u4e0d\u77e5\u9053\u6709\u63d0\u9192\u8fd9\u4e2a\u529f\u80fd\u3002\u8d1f\u8d23\u4eba\u8bf4\u4e0a\u4e2a\u6708\u7fa4\u91cc\u6709\u4eba\u95ee\u8fc7\u540c\u6837\u7684\u95ee\u9898\uff0c\u5f53\u65f6\u6ca1\u6709\u4eba\u56de\u7b54\uff0c\u6240\u4ee5\u8fd9\u6b21\u60f3\u53d1\u4e00\u6bb5\u5b8c\u6574\u7684\u8bf4\u660e\uff0c\u5927\u5bb6\u7167\u7740\u505a\u4e00\u904d\u5c31\u80fd\u8bbe\u597d\u3002\n\n\u53d1\u5b8c\u4ee5\u540e\uff1a\u6211\u4f1a\u5728\u7fa4\u91cc\u770b\u4e24\u5929\uff0c\u6709\u4eba\u95ee\u5230\u5c31\u56de\u7b54\uff1b\u5982\u679c\u8fd8\u6709\u4eba\u627e\u4e0d\u5230\uff0c\u6211\u4eec\u518d\u8003\u8651\u628a\u63d0\u9192\u632a\u5230\u9996\u9875\uff0c\u90a3\u662f\u53e6\u4e00\u4e2a\u6539\u52a8\uff0c\u5230\u65f6\u5019\u518d\u95ee\u4f60\u3002\n\n\u5efa\u8bae\uff1a\u7167\u539f\u6587\u53d1\uff0c\u6587\u5b57\u5df2\u7ecf\u7531\u4ff1\u4e50\u90e8\u7684\u4e24\u4f4d\u5fd7\u613f\u8005\u770b\u8fc7\uff0c\u5979\u4eec\u7167\u7740\u8bf4\u660e\u5728\u81ea\u5df1\u7684\u624b\u673a\u4e0a\u8bbe\u4e86\u4e00\u904d\uff0c\u90fd\u80fd\u7528\u3002',
    options: [{ label: '\u7167\u539f\u6587\u53d1\u5230\u7fa4\u91cc', detail: '\u6211\u53d1\u51fa\u540e\u8bfb\u56de\u786e\u8ba4', recommended: true }, { label: '\u5148\u4e0d\u53d1\uff0c\u6211\u8981\u6539\u6587\u5b57', detail: '\u7b49\u4f60\u544a\u8bc9\u6211\u600e\u4e48\u6539' }],
  },
  {
    name: 'winter market flyer: the flyer text in a fenced block that points at a place and names a button',
    title: 'Flyer text for the bakery stall at the winter market',
    ask: 'Print 200 flyers with the text below for the winter market stall?',
    body: 'Background: the bakery has a stall at the town\'s winter market on the 14th and 15th; the owner wants a flyer to hand out, and the print shop needs the text by Wednesday.\n\nThe flyer text, in full:\n```\nFind our stall right here, at the fountain corner. Hot cider, rye loaves and the cinnamon knot.\nTap the Order button on our home page to reserve a loaf for pickup.\n```\n\nCost: 200 flyers on recycled paper are $38 at the print shop on Main Street, paid from the market budget ($120 left).\nWho decides: you, as the stall\'s organiser; the owner already approved the wording.\nRecommended: print them now, so they are ready a week early.',
    options: [{ label: 'Print 200 flyers now', detail: 'I send the text to the print shop today', recommended: true }, { label: 'Print 100 flyers to test them first', detail: 'Half the cost; a second run takes two days' }],
  },
  {
    name: 'Chinese chat draft: the shape of the refused card, an English message quoting "above", the word for button in another paragraph',
    title: '\u9762\u5305\u5e97\u5e94\u7528\u7684\u7ed3\u8d26\u5d29\u6e83\uff1a\u53d1\u7ed9\u4e24\u4f4d\u540c\u4e8b\u7684\u6d88\u606f\u8349\u7a3f',
    ask: '\u628a\u4e0b\u9762\u8fd9\u6761\u6d88\u606f\u7167\u539f\u6587\u53d1\u5230\u9762\u5305\u5e97\u56e2\u961f\u7684\u804a\u5929\u7fa4\uff0c\u5e76\u63d0\u5230 Mia \u548c Theo \u5417\uff1f',
    body: '\u80cc\u666f\uff1a\u7ed3\u8d26\u9875\u9762\u5728\u65e7\u624b\u673a\u4e0a\u4f1a\u5d29\u6e83\uff0c\u4fee\u590d\u5df2\u7ecf\u5728 4.2 \u7248\u91cc\uff0c\u9700\u8981\u4e24\u4f4d\u540c\u4e8b\u5728\u5468\u4e94\u524d\u770b\u4e00\u4e0b\u3002\n\n\u4e24\u4f4d\u662f\u8c01\uff1aMia Chen \u662f\u672c\u5468\u503c\u73ed\u7684\u5de5\u7a0b\u5e08\uff08\u8d1f\u8d23\u7ebf\u4e0a\u95ee\u9898\uff09\uff0cTheo Park \u662f\u56e2\u961f\u91cc\u8d1f\u8d23\u7ed3\u8d26\u529f\u80fd\u7684\u8d44\u6df1\u5de5\u7a0b\u5e08\u3002\n\n\u8981\u53d1\u7684\u6d88\u606f\u5168\u6587\uff1a\n> Hi Mia and Theo, the checkout crash shown above on older phones is fixed in build 4.2. Could you look at it before Friday? The fix is in the bakery-app repo, branch checkout-crash-fix.\n\n\u4e09\u4e2a\u6309\u94ae\u5206\u522b\u662f\uff1a\u7167\u539f\u6587\u53d1\u5e76\u63d0\u5230\u4e24\u4f4d\uff1b\u628a Theo \u6362\u6210 Ana Lopez\uff08\u7ed3\u8d26\u529f\u80fd\u7684\u53e6\u4e00\u4f4d\u5de5\u7a0b\u5e08\uff09\u518d\u53d1\uff1b\u5148\u4e0d\u53d1\uff0c\u7b49\u4f60\u6539\u6587\u5b57\u3002\n\n\u4e3a\u4ec0\u4e48\u8981\u4ed6\u4eec\u770b\uff1a\u8fd9\u4e2a\u5d29\u6e83\u4e0a\u5468\u5f71\u54cd\u4e86\u5927\u7ea6 60 \u7b14\u8ba2\u5355\uff0c\u90fd\u662f\u7528\u4e09\u5e74\u4ee5\u4e0a\u65e7\u624b\u673a\u7684\u987e\u5ba2\uff1b\u4fee\u590d\u6539\u4e86\u7ed3\u8d26\u9875\u9762\u52a0\u8f7d\u56fe\u7247\u7684\u65b9\u5f0f\uff0c\u6539\u52a8\u4e0d\u5927\uff0c\u4f46\u6d89\u53ca\u4ed8\u6b3e\uff0c\u6240\u4ee5\u9700\u8981\u503c\u73ed\u7684\u4eba\u548c\u6700\u719f\u6089\u8fd9\u90e8\u5206\u4ee3\u7801\u7684\u4eba\u5404\u770b\u4e00\u6b21\u3002\u4e24\u4f4d\u90fd\u770b\u8fc7\u4ee5\u540e\uff0c\u4fee\u590d\u4f1a\u5728\u5468\u4e94\u665a\u4e0a\u968f 4.2 \u7248\u4e00\u8d77\u53d1\u5e03\u3002\n\n\u4e0d\u53d1\u7684\u540e\u679c\uff1a\u5468\u4e94\u524d\u6ca1\u4eba\u770b\u7684\u8bdd\uff0c4.2 \u7248\u5c31\u8981\u63a8\u8fdf\u5230\u4e0b\u5468\u4e09\uff0c\u8fd9\u51e0\u5929\u65e7\u624b\u673a\u4e0a\u7684\u987e\u5ba2\u8fd8\u662f\u6ca1\u6cd5\u7ed3\u8d26\uff0c\u53ea\u80fd\u6253\u7535\u8bdd\u4e0b\u5355\u3002\n\n\u5efa\u8bae\uff1a\u7167\u539f\u6587\u53d1\uff0cMia \u5f53\u5468\u503c\u73ed\uff0cTheo \u6700\u719f\u6089\u7ed3\u8d26\u4ee3\u7801\uff1bAna \u8fd9\u5468\u5728\u4f11\u5047\uff0c\u6362\u6210\u5979\u7684\u8bdd\u53ef\u80fd\u8981\u7b49\u5230\u4e0b\u5468\u624d\u6709\u56de\u590d\u3002',
    options: [{ label: '\u7167\u539f\u6587\u53d1\uff0c\u63d0\u5230 Mia \u548c Theo', detail: '\u6211\u53d1\u5230\u7fa4\u91cc\u5e76\u8bfb\u56de\u786e\u8ba4', recommended: true }, { label: '\u628a Theo \u6362\u6210 Ana Lopez \u518d\u53d1', detail: '\u5176\u4f59\u6587\u5b57\u4e0d\u53d8' }, { label: '\u5148\u4e0d\u53d1\uff0c\u6211\u8981\u6539\u6587\u5b57', detail: '\u7b49\u4f60\u544a\u8bc9\u6211\u600e\u4e48\u6539' }],
  },
  {
    name: 'bakery app release: a long list with counts, a quoted review, place words and screen nouns all over its body',
    title: 'Bakery app 4.2: ship it to every customer today',
    ask: 'Ship bakery app 4.2 to every customer today at 5pm?',
    body: 'Background: 4.2 has been with 50 beta customers for a week. It holds 4 changes, each one below with what it is:\n1. Checkout fix (`checkout-crash-fix`): the crash on older phones when the cart held more than 10 items. It caused about 60 failed orders last week.\n2. Order button (`order-button-place`): the button goes back under the cake list, where it was before 4.1 moved it above the menu.\n3. Pickup times (`pickup-slots`): the pickup screen now shows half-hour slots instead of hour slots, as the owner asked in October.\n4. Sidebar text (`sidebar-copy`): the sidebar says Opening hours instead of Hours, and the Settings page drops a tab nobody used.\n\nWhat the beta showed: 0 crashes in 412 orders, against 23 crashes in the week before. One beta customer wrote, quoted as she wrote it:\n> Love the new pickup times. Where did the favourites tab go though? I used to put my usual order there.\nThat tab was the one dropped by mistake in change 4; it is back in the build I would ship (checked on two phones this morning).\n\nRisks: the payment provider changed nothing on their side; rolling back takes 15 minutes from the store console if anything goes wrong, and I watch the crash count for the first two hours.\n\nWho is affected: about 1,900 customers who order at least once a month; the shop\'s two staff were shown the new pickup screen yesterday.\n\nRecommended: ship today at 5pm, after the lunch rush, so the evening orders already use the fixed checkout.',
    options: [{ label: 'Ship 4.2 to everyone at 5pm today', detail: 'I release it and watch the crash count for two hours', recommended: true }, { label: 'Keep 4.2 in beta one more week', detail: 'Customers on older phones keep the checkout crash until then' }],
  },
]

const AT = '2026-12-01T10:00:00.000Z'
const KIND = { user_kind: 'user_own', user_kind_why: 'Only he can decide what goes out under his name' }
const LOOKS_OR_PLACE = /carries no picture|only you can see/
const opts = (c: FullCard) => c.options.map((o) => ({ label: o.label, detail: o.detail, ...(o.recommended ? { recommended: true } : {}) }))
const err = (f: () => unknown): string | null => { try { f(); return null } catch (e) { return (e as Error).message } }

/** Each door that runs the word checks, driven the way its callers drive it. A null is a card let through. */
const DOORS: Record<string, (c: FullCard) => string | null> = {
  // threads-model.ts openThread (thread_create, waiting on him).
  thread_create: (c) => err(() => openThread(emptyThreads('vp'), { title: c.title, ...(c.ask ? { ask: c.ask } : {}), reply: c.body, text: 'A request came in from the bakery.', from: 'task', state: 'needs', options: opts(c), ...KIND }, 'task:t1', AT)),
  // threads-model.ts updateThread handing an answered card to him.
  thread_update_hand: (c) => {
    const { file, thread } = openThread(emptyThreads('vp'), { title: c.title, text: 'A request came in from the bakery.', reply: 'Looked into it; a decision is coming.', from: 'task', state: 'answered' }, 'task:t1', AT)
    return err(() => updateThread(file, thread.id, { state: 'needs', ...(c.ask ? { ask: c.ask } : {}), reply: c.body, options: opts(c), ...KIND }, 'task:t1', AT))
  },
  // threads-model.ts updateThread rewording a card already waiting on him (the refused write of 2026-12-01).
  thread_update_reword: (c) => {
    const { file, thread } = openThread(emptyThreads('vp'), { title: c.title, ...(c.ask ? { ask: c.ask } : {}), reply: 'Background: a short first version of this card. Recommended: the first choice.', text: 'A request came in from the bakery.', from: 'task', state: 'needs', options: opts(c), ...KIND }, 'task:t1', AT)
    return err(() => updateThread(file, thread.id, { ...(c.ask ? { ask: c.ask } : {}), reply: c.body, options: opts(c), decision: 'same' }, 'task:t1', AT))
  },
  // report-set.ts reportOfChange (task_report_set): the ask and its ask_more.
  task_report_set: (c) => err(() => reportOfChange({ state: 'needs', ask: c.ask ?? c.title, ask_more: c.body, ask_kind: 'single', ask_options: opts(c), ...KIND }, 'task:lead', 'Lead', Date.parse(AT))),
  // user-kind-letter.ts admitUserKindLetter: the question is its subject and preview, the body is detail.
  decision_letter: (c) => {
    const v = userKindVerdict({ ...KIND, subject: [c.title, c.ask].filter(Boolean).join('\n'), detail: c.body, labels: c.options.map((o) => o.label), choices: opts(c) })
    return v.ok ? null : v.message
  },
  // unclear-ask.ts: a task's turn-end FOR_USER_ASK lines.
  turn_end_ask: (c) => turnEndAskRefusal({ state: 'needs', ask: c.ask ?? c.title, ask_more: c.body, ask_kind: 'single', ask_options: opts(c) }),
  // unclear-ask.ts: an AskUserQuestion prompt, the body in its first option's preview.
  ask_user_question: (c) => askUserQuestionRefusal({ questions: [{ question: c.ask ?? c.title, header: 'Bakery', options: c.options.map((o, i) => ({ label: o.label, description: o.detail, ...(i === 0 ? { preview: c.body } : {}) })) }] }),
  // choice-same-ask.ts: a new Board choice (its title and labels are all it has).
  board_choice: (c) => boardChoiceRefusal(c.ask ?? c.title, c.options.map((o) => o.label)),
}

describe('a long self-contained card goes through every door', () => {
  it('the table holds what it claims: long cards with place words, screen nouns and quotes in the body', () => {
    for (const c of FULL_CARDS) {
      const n = c.title.length + (c.ask?.length ?? 0) + c.body.length
      expect(n, c.name).toBeGreaterThanOrEqual(500)
      expect(n, c.name).toBeLessThanOrEqual(1_900)
    }
    // Each holds a place word and a screen noun in its body, which the looks rule once read as the question's.
    for (const c of FULL_CARDS) {
      expect(c.body, c.name).toMatch(/\b(?:where|position|place|put|move|above|below|here)\b|\u4f4d\u7f6e|\u653e\u8fd9\u91cc/i)
      expect(c.body, c.name).toMatch(/\b(?:button|tab|sidebar|screen|page)s?\b|\u6309\u94ae/i)
    }
  })

  for (const c of FULL_CARDS) {
    it(c.name, () => {
      for (const [door, run] of Object.entries(DOORS)) {
        const why = run(c)
        expect(why ?? '', `${door}: ${c.name}`).not.toMatch(LOOKS_OR_PLACE)
        expect(why, `${door}: ${c.name}`).toBeNull()
      }
    })
  }
})

describe('the place and looks rules read the question whole and as written, never the body', () => {
  it('a question about where something goes on screen is still refused, at every thread door', () => {
    const bare: FullCard = { name: 'export button', title: 'Export button for the bakery orders', ask: 'Where should the export button go on the orders page?', body: 'Background: the owner wants to export the week\'s orders to a spreadsheet every Friday; today she copies 80 rows by hand.', options: [{ label: 'Put the export under the list', detail: 'One tap after she scrolls the week', recommended: true }, { label: 'Keep it out for now', detail: 'She keeps copying rows by hand' }] }
    for (const door of ['thread_create', 'thread_update_hand', 'turn_end_ask', 'decision_letter']) expect(DOORS[door]!(bare), door).toMatch(/carries no picture/)
    // The same with a picture attached goes on to the review rule.
    expect(DOORS.turn_end_ask!({ ...bare, body: `${bare.body} Mockup: /home/user/shots/export.png small: only the label text changed` })).toBeNull()
  })

  it('the subject in the title and the place word in the ask are one question', () => {
    // Review 2026-12-01: read one sentence at a time, a question split over the title and the ask got through.
    const split: FullCard = { name: 'split', title: 'Export button for the bakery orders', ask: 'Where should it go?', body: 'Background: the owner wants to export the week\'s orders to a spreadsheet every Friday; today she copies 80 rows by hand.', options: [{ label: 'Under the list', detail: 'One tap after she scrolls the week', recommended: true }, { label: 'Leave it out', detail: 'She keeps copying rows by hand' }] }
    for (const door of ['thread_create', 'thread_update_hand', 'decision_letter']) expect(DOORS[door]!(split), door).toMatch(/carries no picture/)
    expect(askClarityRefusal('The export button is new. Where should it go?')).toMatch(/carries no picture/)
    expect(askClarityRefusal('Move the export button to the toolbar?')).toMatch(/carries no picture/)
    // Chinese: "Put the button on the left or the right?"
    expect(askClarityRefusal('\u6309\u94ae\u653e\u5728\u5de6\u8fb9\u8fd8\u662f\u53f3\u8fb9\uff1f')).toMatch(/carries no picture/)
    // No place word, no refusal: "moved" is not a question about where.
    expect(askClarityRefusal('Ship the export fix today? It moved the button.')).toBeNull()
  })

  it('a quote in the question is part of what is asked: quoting never gets a looks question through', () => {
    // Review 2026-12-01, each let through when quotes were taken off the question.
    expect(askClarityRefusal('Should the "Export" button go above the "Share" tab?')).toMatch(/carries no picture/)
    expect(askClarityRefusal('"Where should the export button go on the orders page?"')).toMatch(/carries no picture/)
    expect(askClarityRefusal('She asked "should the export button move above the cake list or stay?" What do you say?')).toMatch(/carries no picture/)
    expect(askClarityRefusal('> Where should the export button go on the orders page?')).toMatch(/carries no picture/)
    expect(askClarityRefusal('Flyers\n```\nMove the export button above the list?\n```')).toMatch(/carries no picture/)
    // The refusal says where a quoted message belongs.
    expect(askClarityRefusal('Send her reply "can you move the order button below the cake list" to the team?')).toMatch(/under the question/)
  })

  it('the same words in the body never count: a quoted message, a blockquote, a fenced block, another paragraph', () => {
    const base = { title: 'Reply to the bakery owner', ask: 'Send this reply to the bakery owner as written?', options: [{ label: 'Send it as written', detail: 'I post it on her ticket and read it back', recommended: true }, { label: 'Hold it, I will edit', detail: 'Nothing is sent until you say so' }] }
    const bodies = [
      'Background: she wrote in after the rush with 40 orders in an hour. Her message: "can you move the order button below the cake list so people pick first". I recommend sending the reply.',
      'Background: she wrote in after the rush with 40 orders in an hour.\n> can you move the order button below the cake list\nI recommend sending the reply as written.',
      'Background: she wrote in after the rush with 40 orders in an hour. The reply:\n```\nWe will put the button above the menu next week.\n```\nI recommend sending it.',
      'Background: she wrote in after the rush with 40 orders in an hour. The reply names where the fix goes.\n\nThe second paragraph is about the button she taps, and its position in the app.',
    ]
    for (const body of bodies) for (const door of Object.keys(DOORS)) expect(DOORS[door]!({ name: 'body', ...base, body }) ?? '', `${door}: ${body.slice(60, 100)}`).not.toMatch(LOOKS_OR_PLACE)
  })

  it('a pointing word in the body counts only in the sentence right under the question', () => {
    // The 2026-11-21 card: its question under the title was "Put it in this spot, ok?".
    expect(askClarityRefusal('Wi-Fi browser sign-in entry under All devices, ok?', 'Put it in this spot, ok?')).toMatch(/only you can see/)
    expect(askClarityRefusal('Ship the Wi-Fi sign-in entry under All devices?', 'It replaces the old Settings row for 3 weeks of feedback. Her note said: put it here, ok?')).toBeNull()
    // The sentence under the question only quotes the words: they are someone else's.
    expect(askClarityRefusal('Send her note to the team as written?', 'Her note: "put it here, ok?" and nothing more, sent on Tuesday after the 40 orders came in.')).toBeNull()
  })

  it('a thread card\'s question is its title and ask; with no ask, its title and first sentence', () => {
    expect(questionOfCard(threadCardShown({ title: 'Flyers', ask: 'Print 200?', summary: 'Move the button above. More.' }))).toBe('Flyers\nPrint 200?')
    expect(questionOfCard(threadCardShown({ title: 'Flyers', summary: 'Print 200 flyers? Move the button above.' }))).toBe('Flyers\nPrint 200 flyers?')
    expect(questionOfCard(threadCardShown({ title: 'Flyers', ask: '  ', opener: 'Print 200 flyers? Then more.' }))).toBe('Flyers\nPrint 200 flyers?')
  })
})

describe('class guard: every door that runs the word checks is in the table', () => {
  const SRC = path.resolve(__dirname, '../../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
  })
  const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), s: fs.readFileSync(f, 'utf8') }))
  // The checks' own files call each other; every other caller is a door.
  const OWN = new Set(['core/org/ask-clarity.ts', 'core/org/user-kind.ts'])
  const CHECKS = /(?<!function |import \{[^}]{0,200})\b(?:askClarityRefusal|turnEndAskRefusal|askUserQuestionRefusal|boardChoiceRefusal|userKindVerdict)\(/g
  const IN_TABLE: Record<string, string[]> = {
    'core/org/threads-model.ts': ['thread_create', 'thread_update_hand', 'thread_update_reword'],
    'core/sessions/report-set.ts': ['task_report_set'],
    'core/human-inbox/user-kind-letter.ts': ['decision_letter'],
    'core/sessions/unclear-ask.ts': ['turn_end_ask', 'ask_user_question'],
    'core/boards/choice-same-ask.ts': ['board_choice'],
  }

  it('the callers of the word checks are the doors the table drives', () => {
    const doors = all.filter(({ f, s }) => !OWN.has(f) && CHECKS.test(s.replace(/^import[^;]*;/gm, ''))).map((a) => a.f).sort()
    expect(doors, 'a new door runs the word checks: add it to the table above and name it here').toEqual(Object.keys(IN_TABLE).sort())
    for (const names of Object.values(IN_TABLE)) for (const n of names) expect(DOORS, n).toHaveProperty(n)
    // The letter door's question is its subject and preview, its body the detail, as the table drives it.
    expect(all.find((a) => a.f === 'core/human-inbox/user-kind-letter.ts')!.s).toMatch(/const subject = \[input\.subject, input\.text\][\s\S]{0,200}const detail = \[input\.markdown, input\.html\]/)
  })
})
