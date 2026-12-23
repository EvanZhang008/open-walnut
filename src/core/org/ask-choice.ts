/**
 * A card that asks the user to choose carries its choices, and says what follows each pick and who does it
 * (2026-12-21, the CEO's reflection over five VPs: cards that asked him to choose had no buttons, or did not
 * say what happens once he picks, and still reached his Needs you; one team's reflection counted 8 of 19
 * such cards he could not answer). Read at every door a card reaches him through, with the card's other
 * clarity rules (ask-clarity.ts bareCardRefusal, standalone). Pure.
 */

/** A question that asks him to pick between things: "which", "pick", "A or B?", the Chinese equivalents. */
const CHOICE = /\b(?:which (?:one|of|way|option|week|day|time|plan|version|path|fix)|which\b[^\n?]{0,60}\?|pick (?:one|between|a|an|the)|choose (?:one|between|a|an|the)|select (?:one|a|an|the)|either\b[^\n?]{1,80}\bor\b)|[^\n?]{3,120}\bor\b[^\n?]{1,120}\?|\u9009\u54ea|\u9009\u54ea\u4e2a|\u9009\u54ea\u4e00|\u54ea\u4e00\u4e2a|\u54ea\u4e00\u6bb5|\u54ea\u4e00\u79cd|\u54ea\u4e00\u5957|\u54ea\u79cd|\u54ea\u6bb5|\u54ea\u5957|\u54ea\u6761|\u54ea\u5929|\u54ea\u5468|\u4e8c\u9009\u4e00|\u4e09\u9009\u4e00|\u9009\u4e00\u4e2a|\u9009\u4e00\u79cd|\u9009\u4e00\u6bb5|\u9009\u5176\u4e00|\u6311\u4e00\u4e2a|[^\n\uff1f?]{1,40}\u8fd8\u662f(?!\u6ca1|\u4e0d|\u4f1a|\u5728|\u8981|\u6709|\u4e00\u6837|\u8001\u6837\u5b50|\u90a3\u6837|\u8fd9\u6837)[^\n\uff1f?]{1,40}[\uff1f?]/i;

/** A yes or no question, asked in a sentence that ends in a question mark: "Should we ...?", "\u8981\u4e0d\u8981 ...?". */
const YES_NO = /^(?:should|shall|can|may) (?:i|we)\b|^do (?:you want|we)\b|^(?:would you like|want me to|shall we)\b|\bok to\b|\u662f\u5426|\u53ef\u4ee5\u5417|\u597d\u5417|\u884c\u5417|\u540c\u610f\u5417|\u8981\u5417/i;
/** A Chinese A-not-A ask ("open it or not"): a question in any line, its question mark or not. */
const A_NOT_A = /\u8981\u4e0d\u8981|\u505a\u4e0d\u505a|\u884c\u4e0d\u884c|\u597d\u4e0d\u597d|\u5f00\u4e0d\u5f00|\u53d1\u4e0d\u53d1|\u7528\u4e0d\u7528|\u88c5\u4e0d\u88c5|\u5173\u4e0d\u5173|\u6539\u4e0d\u6539|\u7559\u4e0d\u7559|\u5220\u4e0d\u5220|\u5408\u4e0d\u5408|\u4e0a\u4e0d\u4e0a|\u540c\u4e0d\u540c\u610f|\u6362\u4e0d\u6362|\u9000\u4e0d\u9000|\u4e70\u4e0d\u4e70|\u4f11\u4e0d\u4f11/;

/** The sentences of a text that ask something (end in a question mark), one a line: where a card's question may stand. */
export function questionsIn(text: string): string {
  return (text.slice(0, 8000).match(/[^\n.!?\u3002\uff01\uff1f]{1,300}[?\uff1f]/g) ?? []).map((s) => s.trim()).join('\n');
}

/** A line that offers choice A, or B: "A: ...", "- B (recommended): ...", "A) ...". */
const LETTER_A = /^[ \t]*(?:[-*\u2022][ \t]*)?(?:option |plan |\u65b9\u6848 ?)?A[ \t]*(?:[:\uff1a).\uff09]|[(\uff08][^)\uff09\n]{1,20}[)\uff09][ \t]*[:\uff1a])/im;
const LETTER_B = /^[ \t]*(?:[-*\u2022][ \t]*)?(?:option |plan |\u65b9\u6848 ?)?B[ \t]*(?:[:\uff1a).\uff09]|[(\uff08][^)\uff09\n]{1,20}[)\uff09][ \t]*[:\uff1a])/im;

/**
 * Whether the question asks him to choose: a pick between things anywhere in it, or a yes or no in one of its
 * sentences that ends in a question mark (review 2026-12-19: "I checked whether ..." in a statement is no ask).
 * A request for his hand ("Can you scan the code?") or a fact only he has ("Which number should the bank call?",
 * asked as text) is no pick: the caller passes those as `freeText`.
 */
export function asksChoice(question: string): boolean {
  const q = question.slice(0, 2000);
  if (CHOICE.test(q)) return true;
  if (A_NOT_A.test(q) || questionsIn(q).split('\n').some((s) => s && YES_NO.test(s))) return true;
  // A Chinese line ending in \u5417 asks yes or no, its question mark or not, unless it asks his hand or ability.
  return q.split('\n').some((l) => ZH_MA.test(l) && !ZH_HAND.test(l));
}

/** A Chinese yes or no question: a line ending in \u5417, with its question mark or none. */
const ZH_MA = /\u5417\s*[\uff1f?]?\s*$/;
/** A request for his hand or what he can do ("can you", "please", "help me"), not a pick. */
const ZH_HAND = /\u4f60\u80fd|\u4f60\u53ef\u4ee5|\u80fd\u4e0d\u80fd|\u80fd\u5426|\u9ebb\u70e6|\u8bf7\u4f60|\u5e2e\u6211|\u5e2e\u5fd9|\u8bf7\u5e2e/;

/**
 * Words that say what follows a pick and who does it, said of a time to come: "once you pick, I send ...", "then
 * the task opens ...", "nothing is sent", the Chinese equivalents ("after you pick", "I will send", "the task then",
 * "nothing goes out"). A plain "I" with a verb is no such word: "I read the logs" says what was done.
 */
const AFTER = /\b(?:once|after|when|if) you (?:pick|choose|select|answer|press|tap|click|say|approve|agree|decide|reply)\b|\bI(?:'ll| will| then| can then)\b|\bthen I\b|\b(?:the|this|its|that|a) (?:task|agent|assistant|team|subtask) (?:will|then)\b|\b(?:nothing|it|they|this|that) (?:will be|gets?|is then) (?:sent|posted|published|merged|deleted|shipped|filed|opened|run|started)\b|\bnothing (?:goes out|is sent|happens|changes)\b|\bwill (?:then )?(?:send|post|ship|land|run|open|start|merge|publish|delete|file|create|write|reply|book|buy|pay|cancel|stop|turn)\b|\u9009(?:\u4e86|\u5b8c|\u597d|\u5b9a)?(?:\u4e4b\u540e|\u4ee5\u540e|\u540e)|\u70b9(?:\u4e86|\u5b8c)?(?:\u4e4b\u540e|\u4ee5\u540e|\u540e)|\u6309(?:\u4e0b|\u4e86|\u5b8c)?(?:\u4e4b\u540e|\u4ee5\u540e|\u540e)|\u4f60(?:\u540c\u610f|\u70b9\u5934|\u786e\u8ba4|\u7b54\u590d|\u56de\u590d|\u9009|\u5b9a)(?:\u4e86)?(?:\u4e4b\u540e|\u4ee5\u540e|\u540e)|(?:\u53d1\u5e03|\u5408\u5e76|\u53d1\u51fa|\u63d0\u4ea4|\u4e0a\u7ebf|\u540c\u610f|\u6279\u51c6|\u9009\u5b9a|\u5b9a\u4e86|\u62ff\u5230|\u6536\u5230)(?:\u4e4b)?\u540e(?:\u7531|\u6211|\u5b83|\u4efb\u52a1|\u5b50\u4efb\u52a1|\u518d|\u5c31)|\u6211(?:\u5c31|\u4f1a|\u5c06|\u6765|\u518d|\u9a6c\u4e0a|\u7acb\u523b|\u7acb\u5373|\u968f\u540e|\u63a5\u7740|\u8fd9\u5c31)(?:\u53d1|\u505a|\u8dd1|\u6539|\u63d0\u4ea4|\u5f00|\u5efa|\u5173|\u5220|\u5408\u5e76|\u4e0a\u7ebf|\u53d1\u5e03|\u5b58|\u5199|\u8ddf\u8fdb|\u5b89\u6392|\u5904\u7406|\u6267\u884c|\u52a0|\u7ea6|\u4e70|\u4ed8|\u9000|\u505c|\u91cd\u542f|\u90e8\u7f72|\u56de\u590d|\u6838\u5bf9|\u901a\u77e5|\u51c6\u5907|\u4e0b\u5355|\u7533\u8bf7|\u8bbe|\u88c5|\u6d4b|\u53bb|\u628a|\u7ed9|\u5e2e)|\u6211(?:\u524d\u4e00\u5929|\u5f53\u5929|\u660e\u5929|\u4e4b\u540e|\u968f\u540e|\u5230\u65f6|\u7a0d\u540e|\u9a6c\u4e0a|\u7acb\u523b|\u8fd9\u5c31|\u4eca\u665a|\u4eca\u5929|\u56de\u5934|\u4e0b\u5468)[^\n\uff0c,\u3002\uff1b;]{0,4}(?:\u53d1|\u505a|\u8dd1|\u6539|\u63d0\u4ea4|\u5f00|\u5efa|\u5173|\u5220|\u5408\u5e76|\u4e0a\u7ebf|\u53d1\u5e03|\u5b58|\u5199|\u8ddf\u8fdb|\u5b89\u6392|\u5904\u7406|\u6267\u884c|\u52a0|\u7ea6|\u4e70|\u4ed8|\u9000|\u505c|\u91cd\u542f|\u90e8\u7f72|\u56de\u590d|\u6838\u5bf9|\u901a\u77e5|\u51c6\u5907|\u4e0b\u5355|\u7533\u8bf7|\u8bbe|\u88c5|\u6d4b)|\u7531[^\n\u3002]{1,30}(?:\u6765)?(?:\u53d1|\u505a|\u8dd1|\u6539|\u63d0\u4ea4|\u5f00|\u5efa|\u5173|\u5220|\u5408\u5e76|\u4e0a\u7ebf|\u53d1\u5e03|\u5b58|\u5199|\u8ddf\u8fdb|\u5b89\u6392|\u5904\u7406|\u6267\u884c|\u52a0|\u7ea6|\u4e70|\u4ed8|\u9000|\u505c|\u91cd\u542f|\u90e8\u7f72|\u56de\u590d|\u6838\u5bf9|\u901a\u77e5|\u51c6\u5907|\u4e0b\u5355|\u7533\u8bf7|\u8bbe|\u88c5|\u6d4b|\u8d1f\u8d23)|(?:\u5b50)?\u4efb\u52a1(?:\u4f1a|\u5c31|\u518d|\u968f\u540e|\u63a5\u7740|\u6765)(?:\u53d1|\u505a|\u8dd1|\u6539|\u63d0\u4ea4|\u5f00|\u5efa|\u5173|\u5220|\u5408\u5e76|\u4e0a\u7ebf|\u53d1\u5e03|\u5b58|\u5199|\u8ddf\u8fdb|\u5b89\u6392|\u5904\u7406|\u6267\u884c|\u52a0|\u7ea6|\u4e70|\u4ed8|\u9000|\u505c|\u91cd\u542f|\u90e8\u7f72|\u56de\u590d|\u6838\u5bf9|\u901a\u77e5|\u51c6\u5907|\u4e0b\u5355|\u7533\u8bf7|\u8bbe|\u88c5|\u6d4b)|(?:\u4e4b\u540e|\u7136\u540e|\u968f\u540e|\u63a5\u7740)(?:\u7531|\u6211|\u5b83|\u4efb\u52a1)|\u4e0d\u4f1a(?:\u53d1\u51fa|\u63d0\u4ea4|\u53d1\u9001|\u6267\u884c)|\u4ec0\u4e48(?:\u4e5f|\u90fd)\u4e0d(?:\u53d1|\u505a|\u52a8)|\u5c31(?:\u4f1a)?(?:\u53d1\u51fa|\u63d0\u4ea4|\u4e0a\u7ebf|\u5408\u5e76|\u5220\u9664|\u6267\u884c|\u5f00\u59cb|\u505c)/i;

/** The refusal of a choice asked with no buttons, by its words: a thread door answers it as needs_options. */
export const NO_BUTTONS_WORDS = 'it asks them to choose and has no buttons';

export interface PickedChoice { label: string; detail?: string }

/** A label that is only a name or a time: "Option B", "Plan A", "12/19-12/27", "Morning", a letter or number. */
const ONLY_A_NAME = /^(?:(?:option|plan|choice|variant|version|way|path|route|tier|level|draft)\s*[\w.-]{0,6}|[\w.-]{1,3}|[\d\s/:.,\u2013\u2014-]+(?:am|pm)?|morning|afternoon|evening|tonight|today|tomorrow|now|later)$/i;
/** The verb an English label starts with when it says what its tap does ("Delete the 3 clusters"). */
const EN_ACTION = /^(?:send|post|publish|delete|remove|keep|merge|ship|land|take|book|buy|order|pay|cancel|stop|start|run|open|close|use|switch|move|add|approve|reject|decline|accept|wait|hold|skip|retry|restart|turn|enable|disable|warn|set|leave|go|fix|file|create|reply|answer|ask|tell|show|write|install|upgrade|roll|revert|undo|pause|resume|try|test|deploy|release|schedule|sign|grant|revoke|rotate|reset|update|change|make|do|let|not|don't|no|drop|archive|forward|share|invite|mail|email|call|text|notify|remind|snooze|mark|pin|unpin|tag|assign|hand|give|sell|return|refund|renew|extend|join|leave|rename|replace|retire|split|combine|review|check|read|watch|ship|push|pull|build|clean|free|clear|mute|unmute|hide|plan|ignore|report|sync|back|restore|lock|unlock|log|pick|choose|stay|press|click|tap|scan|plug|charge|power|reboot|come|bring|print|upload|download|connect|disconnect|delay|postpone|confirm|deny|allow|block|cover|swap|trade|water|plant|mow|feed|fill|empty|compute)$/i;
/** A verb of any kind with its object after it: "Repaint it now", "Reuse the cracked ones". A number after it is no object:
 * "Bed 4" and "Motor 2" are names. */
const VERB_OBJECT = /^(?!(?:both|all|only|just|with|without|in|on|at|for|from|to|of|by|after|before|and|or|as|than|like|about|over|under|the|this|that|these|those|is|are|was|has|have|half|twice|some|any|every|each|either|neither|when|if|until|till|per|via|maybe|once)\b)[a-z][a-z-]{2,} (?:it|them|the|a|an|this|that|these|those|my|your|his|her|their|our|all|both|another)\b/i;
/** An action word in a Chinese label ("send", "delete", "keep", "take off", "not yet", ...). */
const ZH_ACTION = /\u53d1|\u505a|\u5220|\u7559|\u5f00|\u5173|\u6539|\u505c|\u4f11|\u9009|\u7b49|\u4fdd\u7559|\u53d6\u6d88|\u5408\u5e76|\u4e0a\u7ebf|\u53d1\u5e03|\u63d0\u4ea4|\u91cd\u542f|\u63d2|\u4e70|\u4ed8|\u9000|\u52a0|\u8bd5|\u8dd1|\u56de|\u7ea6|\u8ba2|\u6362|\u88c5|\u62cd|\u544a\u8bc9|\u5904\u7406|\u4fee|\u4ea4|\u7b7e|\u767b|\u626b|\u6309|\u70b9|\u63d0\u9192|\u7533\u8bf7|\u8f6c|\u653e|\u8df3\u8fc7|\u7ee7\u7eed|\u6682\u505c|\u6062\u590d|\u540c\u610f|\u62d2\u7edd|\u6279\u51c6|\u5173\u95ed|\u6253\u5f00|\u91cd\u5f00|\u4fdd\u6301|\u7ef4\u6301|\u64a4\u9500|\u52a8|\u642c|\u5b58|\u5199|\u6d4b|\u8bbe/;

/**
 * Whether a choice's label says what its tap does (an action and its object, in two words or more: "Delete the 3 clusters", "Take
 * 19-27 Dec off"), not only which thing it is ("Option B", "12/19-12/27"): what follows it, and that the
 * assistant does it, reads from the label itself.
 */
export function namesAnAction(label: string): boolean {
  const l = label.replace(/[(\uff08\u3010][^)\uff09\u3011]{0,20}[)\uff09\u3011]/g, ' ').replace(/[^\p{L}\p{N}\s/:.,\u2013\u2014-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!l || ONLY_A_NAME.test(l)) return false;
  if (VERB_OBJECT.test(l)) return true;
  if (/[\u3400-\u9fff]/.test(l)) return ZH_ACTION.test(l);
  const words = l.split(' ').filter((w) => /\p{L}/u.test(w));
  // Any word of it, its -s, -ed or -ing off: "I signed in again, push it now", "Stay on the free tier".
  return words.length >= 2 && words.some((w) => EN_ACTION.test(w) || (w.length > 5 && EN_ACTION.test(w.replace(/^re-?/i, ''))) || (w.length > 4 && (EN_ACTION.test(w.replace(/(?:ing|ed|s)$/i, '')) || EN_ACTION.test(w.replace(/(?:ing|ed)$/i, 'e')))));
}

/** A choice's own line says something beyond the mark that it is the pick ("Recommended", "My pick"). Pure. */
function saysMore(detail: string | undefined): boolean {
  return (detail ?? '').replace(/\b(?:recommended|recommend|my pick|your pick|default|pick)\b|\u63a8\u8350|\u5efa\u8bae|\u9ed8\u8ba4/gi, '').replace(/[^\p{L}\p{N}]+/gu, '').length > 0;
}

/**
 * Why a card that asks him to choose cannot be answered in one tap, or null: it asks a choice and has no
 * choices; or it has choices and neither the card, nor each choice's own line or label, says what follows a
 * pick and who does it. `question`: its title and ask; `text`: all he reads on it.
 */
export function choiceCardRefusal(question: string, text: string, choices: readonly PickedChoice[], opts: { freeText?: boolean } = {}): string | null {
  if (!choices.length) {
    // A fact only he has, answered in words (ask_kind text, user_kind user_info): no buttons to give.
    if (opts.freeText) return null;
    // A question that asks a pick, or lines that offer an A and a B (thread-options.ts reads the same with the
    // one-card setting on; this module imports nothing, so every door can load it).
    if (!asksChoice(question) && !(LETTER_A.test(text) && LETTER_B.test(text))) return null;
    return `Not sent to the user: ${NO_BUTTONS_WORDS}: pass them as options, each naming its result, `
      + 'your pick first and marked recommended, and say what happens after each pick and who does it '
      + '("Once you pick, I send the request and show you the reply"), so they answer in one tap.';
  }
  // One button on a card that asks no choice confirms a step of his own hand ("Done", "I am here"): nothing to pick.
  if (choices.length === 1 && !asksChoice(question)) return null;
  if (choices.every((c) => saysMore(c.detail) || namesAnAction(c.label))) return null;
  const all = [text, ...choices.map((c) => `${c.label}\n${c.detail ?? ''}`)].join('\n').slice(0, 8000);
  if (AFTER.test(all)) return null;
  return 'Not sent to the user: it does not say what happens after they pick, or who does it. Write it on the card '
    + '("Once you pick, I open the change request and land it; pick B and I stop here"), or give each choice a line '
    + 'of its own saying what follows it, so they know what their tap starts.';
}
