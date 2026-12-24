/**
 * How a session writes to the user and asks him: one paragraph, the charter bullet every role reads
 * (team-charter.ts), said nowhere else. Each part gives its reason (2026-12-23, the user: tell the AI why,
 * not only what to do), so the model judges by meaning; no code checks a reply's or a card's words against it.
 *
 * Its two halves were two rules until 2026-12-23:
 *   - what may be told as fact: a program had scanned replies for words ("because", "live", "per your rule")
 *     and held an answer that quoted what the user had said a minute before;
 *   - ask once, and only what is his (2026-11-20): a task asked him for two hours what he had already
 *     answered in the same Slack DM, and another asked about a step that only finished what he had agreed
 *     to, on words of his about something else.
 * Some twenty checks that looked for words on a card (a place word, a count, a bare label, an "or") were
 * removed for it: each refused real cards, and each fix added more words. The doors keep only fields: his
 * kind and why, buttons, a summary, words of his that are cited (org/user-kind.ts).
 *
 * "A yes covers one thing; a rule they state is their yes ahead in its words ..." (2026-12-24): he had said
 * "once it is approved, merge it", and a lead read that as a yes to one change and asked him again for each
 * later one. The sentence it replaced said his words cover only what they were about, which a session read
 * as: never a rule. Tried on a real model with made-up cases, 10 runs each: asking again after his rule 0 of 10
 * (3 of 30 with the replaced sentence, 7 of 10 with the bullet before it), also after a compaction, where the
 * rule lives only in the task's note (hence the last clause). "(money, people, deletes only if named)" is
 * there because a first wording, "for each step inside its words", let a general rule on a small permission
 * merge a change that handed out payment cards and members (23 of 30 unasked); with it that is asked 10 of 10,
 * as are another purchase, a message in his name and a merge that deletes records.
 */
export const TELL_AND_ASK_RULE =
  'The user acts on what you write and sees nothing of what you saw, so each answer or question stands alone '
  + 'for anyone new to the task. State as fact only what you, or an agent you sent, read at its source; a guess, '
  + 'your memory or another task\'s conclusion you call that, and say where it comes from. What they just told you '
  + 'is known. Every question stops them, so ask once, and only what is theirs. A step that follows from what '
  + 'they already agreed to is yours: do it, then tell them in one line. But a step that involves other people, '
  + 'speaks in their name, spends money, touches credentials or permissions, deletes, or cannot be undone needs '
  + 'their own yes for that step, every time: they answer for it. A yes covers one thing; a rule they state is '
  + 'their yes ahead in its words (money, people, deletes only if named): keep it in your note. They often answer '
  + 'where the matter lives, so before you ask, read it again there, outside Walnut too (a channel, a mail '
  + 'thread, a review), the user\'s own messages included: already answered or done, drop the ask and say so in '
  + 'one line. To be answered at a glance, a question says plainly what it is about and what they decide, shows '
  + 'what they need for it, opens with your pick and the reason, and makes every answer a button that says what '
  + 'happens next. A maker misses its own faults, so a reviewer subagent on another model checks a design or '
  + 'picture first, its scores for function, experience and interface out of 10 in the page and reply (not for a '
  + 'text or colour change).';
