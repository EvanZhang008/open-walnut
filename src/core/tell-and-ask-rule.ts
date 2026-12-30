/**
 * How a session writes to the user and asks them: one paragraph, the charter bullet every role reads
 * (team-charter.ts), said nowhere else. Each part gives its reason, because a model that knows the reason
 * can judge by meaning; no code checks a reply's or a card's words against it.
 *
 * It has two halves:
 *   - what may be told as fact: scanning replies for words ("because", "live", "per your rule") would hold
 *     back an answer that only quotes what the user just said;
 *   - ask once, and only what is theirs: a question must not repeat what the user already answered where the
 *     matter lives, nor ask about a step that only finishes what they agreed to.
 * No check looks for words on a card (a place word, a count, a bare label, an "or"): such checks refuse valid
 * cards, and each fix adds more words. The doors keep only fields: the user's kind and why, buttons, a
 * summary, words of the user that are cited (org/user-kind.ts).
 *
 * "A yes covers one thing; a rule they state is their yes ahead in its words ...": a standing rule must not be
 * read as a yes to one step only, or the user is asked again for each later one. Saying only that their words
 * cover what they were about is not enough: a model reads that as "never a rule". After a compaction the rule
 * lives only in the task's note (hence the last clause). "(money, people, deletes only if named)" is there
 * because a looser wording, "for each step inside its words", lets a general rule on a small step cover a
 * change with much wider effects. With it, model trials on made-up cases still ask before a purchase, a
 * message in the user's name and a merge that deletes records.
 *
 * "where who acts differs, only the button says "agent" or "human" ...": given the buttons "print the shelf
 * labels, I do it" and "print the shelf labels, you do it yourself", a press of the first means the agent does
 * it, but the agent can read "I" as the user and wait. The misreading needs the card to be gone from the
 * conversation (a compaction); with the card in view it does not happen. A choice with no difference in who
 * acts stays plain, and an ordinary reply keeps "you" and "I". The clause is for the user who reads the card.
 * What makes a press safe to act on is the line it arrives with, the card's own buttons (pressed-button.ts),
 * whatever words the labels use.
 *
 * "(words sent in their name: in full, with link)" (the link of where they go): the user approves exact words,
 * so a summary of them is not enough. No second model reads the card for this: what takes judgement is asked
 * for here, once, and never judged after.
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
  + 'one line. To be answered at a glance, a question says what it is about and what they decide, shows '
  + 'what they need for it (words sent in their name: in full, with link), opens with your pick and the reason, and '
  + 'makes every answer a button that says what '
  + 'happens next; where who acts differs, only the button says "agent" or "human": pressed, its "I" would mean '
  + 'them. A maker misses its own faults, so a reviewer subagent on another model checks a design or '
  + 'picture first, its scores for function, experience and interface out of 10 in the page and reply (not for a '
  + 'text or colour change).';
