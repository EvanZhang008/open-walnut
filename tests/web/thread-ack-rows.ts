/**
 * Every row the Threads list and its cards draw on a condition (read from the source by
 * thread-ack-rows-scan.ts), by file, with what happens to it when his own acknowledge draws or takes
 * it away while the copy of what he acknowledged still holds its room (experiment threads_close_motion;
 * web/src/components/org/leave-own-rows.ts). The guard (thread-close-motion-guard.test.ts) fails on a
 * row drawn on a condition that is not here; leave-motion-own-rows.test.ts plays each one.
 *
 *  'card'   inside a card: drawn or taken away in the card of an answer he acknowledged alone, it
 *           waits (unseen, or as it stood) until the answer's copy leaves the flow
 *  'row'    a row of the list in no card: drawn after the copy of his card or answer, it waits unseen
 *           (taken away there, it stays as it stood) until the copy leaves the flow; with a card in
 *           it, it arrives as a card does
 *  'cards'  a card, or a list that holds cards: a card drawn is news or a look of the thread
 *           (drawnAs), never held; a card React takes out is a close of its own
 *  'view'   the view around the lists: drawn by his own click on the view (a fold, a filter) or by
 *           the page's loading, never by an acknowledge
 */
export type AckRowKind = 'card' | 'row' | 'cards' | 'view'

const card = (why: string) => ({ kind: 'card' as const, why })
const row = (why: string) => ({ kind: 'row' as const, why })
const cards = (why: string) => ({ kind: 'cards' as const, why })
const view = (why: string) => ({ kind: 'view' as const, why })

export const ACK_ROWS: Record<string, Record<string, { kind: AckRowKind; why: string }>> = {
  'web/src/components/org/OrgThreadsByState.tsx': {
    ThreadsEmpty: row('the empty line once his acknowledge took the last card: drawn beside the list\'s copy (adopt), it waits'),
    MoveNote: row('a move\'s line: his own leave draws none (thread-moves.ts), one drawn for it waits (keepsOwnLines); another card\'s line after his copy waits as a row'),
    'org-thread-group': row('a group that did not exist before (his acknowledge put the card in Acknowledged or Closed): folded, its head alone, it waits; open with a card in it, it arrives as cards do'),
    'org-thread-group-head': row('drawn with its group, folded or open'),
    ThreadGroupHead: row('a folding group\'s head with its count and dot (ThreadGroupHead.tsx): drawn with its group, folded or open'),
    Fragment: view('Watching or Pending triage in its place when every group folds (threads_fold_by_state): the order a switch picks, never drawn by an acknowledge'),
    'org-thread-list': cards('a group\'s cards: drawn with an open group, or when he opens its fold'),
    'org-thread-groups': view('the list\'s root: drawn unless every group is empty'),
  },
  'web/src/components/org/OrgThreads.tsx': {
    ThreadNews: card('the Time view\'s one dot at the top, out of the layout: his acknowledge moves nothing with it'),
    'ThreadLayersContext.Provider': view('the list\'s root, handed to the greyed set of its cards (useAckStay.tsx provide): drawn with the list, never by an acknowledge'),
    CardWriteFailure: card('the line saying his write was refused (thread-write-failure.tsx): drawn by the refusal after the copy is put back, never by an acknowledge going through'),
    'org-thread-exchange': card('a row of the open conversation: the answer he read alone goes into Earlier, drawn here when it is open'),
    Exchange: card('a row of the open conversation, one per exchange: the answer he read alone joins it'),
    Answer: card('inside a row of the conversation, or of the folded unread answers'),
    LiveRoom: card('the room of the card\'s Acknowledge while a reply is written onto it (threads_card_stream, card-live-words.tsx): drawn by the stream, never by his acknowledge'),
    LiveOwnRow: card('the reply being written on a card none of whose rows holds it, an asked, held or acknowledged one (threads_card_stream, thread-reply-entries.tsx): drawn by the stream, never by his acknowledge'),
    LiveLatestRoom: card('in the head: the room of the latest line while the card\'s answer is on its way (threads_card_stream, card-live-words.tsx): drawn by the turn, never by his acknowledge'),
    'org-thread-list-live': cards('the cards being written, lifted into sight (threads_card_stream): drawn by the stream, never by his acknowledge'),
    // The card itself (the `org-thread` li) under the context that hands its head line to its replies (thread-card-text.tsx CardHeadLine).
    'CardHeadLine.Provider': cards('the card itself (its folded line is the other look): drawn again it is news or a refusal, and the copy goes'),
    WatchGrip: card('a Watching copy\'s grip'),
    'org-thread-close': card('the card\'s x that folds it'),
    KeepReading: card('draws nothing: it keeps the box he reads in place as another task\'s write changes what is above it (keep-reading.tsx), never by his own press'),
    FoldStayHead: card('where the x was while his x greys the card (stay-label.tsx): drawn by his x, out of the flow, never by an acknowledge'),
    'org-thread-back-from-known': card('in the head: news since he acknowledged'),
    'org-thread-time': card('in the head: when, or when he acknowledged'),
    'org-thread-writer': card('in the head: the other task that wrote last'),
    ThreadLatest: card('in the head: the latest line'),
    SnoozedUntil: card('when it comes back from a snooze'),
    'p.org-thread-follows': card('"Follow-up to"'),
    'org-thread-moved-from': card('it came here from another node'),
    'org-thread-moved-to': card('it left for another node'),
    'org-thread-ack-line': card('what his acknowledge left it waiting on: drawn once the reply after it is read'),
    'org-thread-overdue': card('it sat too long with nothing from the node'),
    AskedIn: card('its decision is asked in a task'),
    'org-thread-held-ask': card('the task\'s own ask it holds'),
    AskCard: card('inside the held ask'),
    'org-thread-held-question': card('inside the held ask'),
    'org-thread-reply': card('the held ask\'s reply'),
    KnownBlock: card('acknowledged at work: where it went'),
    ThreadYouAsked: card('"You asked": his first message, drawn once the answer that held it is read alone'),
    ThreadReplyBody: card('the card\'s answers, or its description once none is left'),
    CardDecisionBoxes: card('the boxed card\'s body (threads_card_boxes; thread-card-decision.tsx: its boxes, with the decision as one box while it waits on his decision): drawn by the switch and its state, never by an acknowledge; what his Acknowledge of a box changes in it is held as rows of that answer\'s card'),
    CardBoxFootAck: card('a boxed card\'s own Acknowledge, drawn once no box has one: his Acknowledge of the last box with its own draws it, in that answer\'s card, so it waits until the copy leaves the flow'),
    CardAckAll: card('a boxed card\'s own "Acknowledge n replies", drawn while two or more open boxes carry their own: his Acknowledge of a box changes its count, and the card button keeps its room hidden when fewer are left, so nothing below moves'),
    'org-thread-summary-stale': card('the summary is older than his message'),
    p: card('"has not answered yet"'),
    AgentText: card('Walnut\'s own line in place of a summary'),
    'org-thread-stand-in': card('the note under Walnut\'s own line'),
    ThreadApprovals: card('an approval its work waits on'),
    'org-thread-unread-toggle': card('the new answers\' fold line'),
    'org-thread-unread': card('the new answers, unfolded'),
    'org-thread-opener': card('the node\'s first post among the new answers'),
    'org-thread-history': card('"Earlier · N messages": drawn when the first answer he read alone goes into Earlier (2026-12-05, 21 to 51 px)'),
    'org-thread-count-acked': card('", N acknowledged" in that line'),
    'org-thread-messages': card('the conversation, opened'),
    ThreadLetterAnswer: card('a letter\'s answer'),
    'org-thread-letter-card': card('a letter\'s ask card'),
    'org-thread-choice-card': card('a Board choice\'s ask card'),
    NeedsAnswer: card('the answer row of a card waiting on him'),
    'div.ask-card-answer': card('the actions row'),
    'org-thread-ack': card('the card\'s Acknowledge, "Acknowledge all · N"'),
    'org-thread-ack-every': card('with threads_ack_every_card, the card\'s key for the unread words it draws with no key of their own: drawn by those words, gone once they are read'),
    FollowUp: card('the Follow up box'),
    CardField: card('the card\'s one Follow up field at its end (threads_box_input, thread-card-field.tsx): drawn with the boxed card, never by an acknowledge; a greyed card keeps it in place and usable'),
    NoSessionReply: card('where the Follow up box would be, while its task has no session to take words: why, and the task to open'),
    CardIdWordsOf: cards('every kind of card (ThreadItem) inside it, its words without thread ids under the one-card switch (card-id-words.tsx): drawn with the card, never by an acknowledge'),
    MergedThreadRow: cards('a merged record, a kind of card (ThreadItem)'),
    'ThreadCardId.Provider': cards('a kind of card (ThreadItem)'),
    PoppedThreadCard: cards('a thread of a task below, a kind of card (ThreadItem)'),
    ThreadCard: cards('the node\'s own card (ThreadItem)'),
    ThreadSoon: cards('a card not drawn yet (cards-soon.tsx): its title, for the frame or two after the list opens, then the card'),
    OrgThreadsWatching: cards('Watching, the copies of watched cards, above every group'),
    ThreadTriageGroup: row('Pending triage: his acknowledge the AI has not placed yet goes there, folded (2026-12-05, 30 px about 0.8 s into the hold)'),
    'org-threads-error': view('the page could not read the threads'),
    LoadingState: view('loading'),
    ThreadOriginFilter: view('the filter by where a thread came from'),
    OrgThreadsByState: view('the list by state'),
    ConversationList: view('the Time view by conversation (ThreadTimeList.tsx): his own switch in the bar row draws it; an acknowledge there greys its item in place'),
    OrgThreadsFlat: view('the flat list (OrgThreadsFlat.tsx), drawn while the groups are off'),
  },
  'web/src/components/org/OrgThreadsFlat.tsx': {
    'org-threads-empty': row('the empty line of the flat list, drawn as the last open card goes'),
    ThreadsEmpty: row('the same, with nothing snoozed or at work'),
    'org-thread-list-snoozed': view('the snoozed cards, opened by his click'),
    'org-thread-list-hidden': view('the cards at work, opened by his click'),
    'org-thread-list-closed': view('the closed cards, opened by his click'),
    'org-thread-list': cards('the open cards of the flat list'),
    'org-threads-snoozed': row('the snoozed fold line of the flat list'),
    'org-threads-hidden': row('the at-work fold line of the flat list'),
    'org-threads-closed': row('"N closed this week": drawn once his acknowledge closed the first card of the week'),
  },
  'web/src/components/org/thread-reply-entries.tsx': {
    CardWriteFailure: card('the line saying his write was refused (thread-write-failure.tsx): drawn by the refusal after the copy is put back, never by an acknowledge going through'),
    'div.org-thread-via': card('a message\'s Follow up mark'),
    'org-thread-split': card('Split out on a message'),
    'org-thread-earlier-answers': card('"N earlier answers" above a chat: taken away as the answers drop to one'),
    HandedTo: card('who has a question handed on'),
    ThreadMessageRow: card('his messages in an answer or a holding row'),
    'div.org-thread-entry-ackline': card('a holding row\'s Acknowledge line'),
    'org-thread-entry-ack': card('an answer\'s own Acknowledge: taken away from the other answers when one is left, the card\'s own reading it then (2026-12-05: 4 px)'),
    'org-thread-entry': card('an answer: his own one leaves with its close; one drawn meanwhile waits'),
    'org-thread-entry-head': card('a node entry\'s head'),
    'span.org-thread-entry-by': card('an answer\'s time'),
    LiveRoom: card('the room of a row\'s Acknowledge while its answer is written (threads_card_stream, card-live-words.tsx): drawn by the stream, never by his acknowledge'),
  },
  // The conversation's exchange, moved out of OrgThreads.tsx with its rows (threads_card_boxes, file size).
  'web/src/components/org/thread-exchange.tsx': {
    'org-thread-exchange': card('the opener\'s row of the open conversation'),
    ThreadMessageRow: card('his messages in a row of the conversation'),
    AnswerIsDescription: card('inside a row of the conversation'),
    Answer: card('inside a row of the conversation'),
    'org-thread-unanswered': card('inside a row of the conversation'),
  },
  // Who has a question handed on, moved out of thread-reply-entries.tsx: drawn under an answer by both layouts.
  'web/src/components/org/thread-handed-to.tsx': {
    TaskChip: card('a task that has a question handed on'),
  },
  // The boxed card's body (threads_card_boxes): one box per follow-up of his, each with its own Acknowledge.
  'web/src/components/org/thread-card-boxes.tsx': {
    AnsweredWith: card('the link to the Request whose card shows this same answer, on a message that heads no Request: by where the answer is shown, never by an acknowledge'),
    MoreResponse: card('what he was answered before the decision asked him, over its question: by his message\'s stored replies, never by an acknowledge'),
    CardWriteFailure: card('the line saying his write was refused (thread-write-failure.tsx): drawn by the refusal after the copy is put back, never by an acknowledge going through'),
    'org-thread-entry-head': card('a box\'s label (the node\'s own words, an update): by the box\'s kind'),
    Bubble: card('his messages in a box'),
    LiveRoom: card('the room of a box\'s Acknowledge while its answer is written (threads_card_stream, card-live-words.tsx): by the stream, never by an acknowledge'),
    RowWords: card('a box\'s answer, stored or being written (card-live-words.tsx): by the box\'s answer, never by an acknowledge'),
    'org-thread-ack': card('the boxed card\'s own Acknowledge in its foot (CardBoxFootAck), or its room while a reply is written: by the card\'s answers and the stream'),
    'span.org-thread-entry-by': card('a box\'s time line, on every card; left out where the item\'s own head says the time (the Time view), which his acknowledge does not change'),
    LiveWhen: card('that line\'s words: with it or without it, never by his acknowledge'),
    'div.org-thread-box-handed': card('who has a question handed on, under its answer'),
    DecisionRow: card('the decision\'s one box (thread-decision-box.tsx), among the boxes by when it was asked: drawn while the card waits on his decision, by its state, never by an acknowledge (it has none)'),
    'org-thread-entry-ack': card('a box\'s own Acknowledge: his own box leaves whole with its close; the other boxes keep theirs, so it is drawn or taken away by an acknowledge only in his answer\'s card, held there'),
    'i.org-thread-box-last': card('the mark at the end of a box\'s words (threads_keys_below): with the switch, never by an acknowledge'),
    CardBoxMenu: card('a box\'s "...": by the chat beside, what splits out and, with threads_keys_below, whether its message can be snoozed: his Acknowledge of his own box takes that away in his answer\'s card, held there (its menu is a portal, not a row)'),
    ThreadDescriptionRow: card('the thread\'s Description row above the stack (threads_conversation_status, thread-description.ts): the summary he read, taken out of Earlier; his Acknowledge of the summary\'s own box puts it here instead of behind Earlier, one folded line in his answer\'s card, held as the Earlier row is'),
    'org-thread-earlier-answers': card('the compact card\'s one line that opens it whole ("N earlier answers", or "Earlier · N" while Earlier holds an unread update; compactLineOf): changes or goes as the open boxes drop to one and his Acknowledge reads that update, in his answer\'s card'),
    StayLabel: card('what he did on a decision he answered that the thread is past, in its last row (threads_keys_below, thread-decided.ts): by his answer, never by an acknowledge'),
    RequestAsked: card('his messages the decision answers, under their Request\'s name (threads_request_response): by the decision, never by an acknowledge'),
    BoxLine: card('a box, whole or as its one line: his own one leaves with its close (ENTRY_ROWS); one drawn or taken away meanwhile in its card waits'),
    ThreadCompactBox: card('several unread replies as one box in the place of the newest of them (threads_compact, ThreadCompactBox.tsx): a box like the others, with their data-entry and data-ack-id, so his Acknowledge of its replies takes it away with its close; one drawn or taken away meanwhile in its card waits'),
    'div.org-thread-boxes-earlier-row': card('"Earlier · N": drawn when his acknowledge puts the first box behind it; its count is a row per number, so a new count is a row drawn and the old one taken away, both held in his answer\'s card'),
    EarlierNew: card('the unread dot after the folded Earlier row\'s count (or on the compact card\'s line) one piece (thread-card-boxes.tsx EarlierNew), its meaning in its hover title, while the earlier update behind it is unread: inside the count\'s row (one row per pair of numbers), so his Acknowledge of its summary takes the old row away whole, held in his answer\'s card; opening the fold takes it away by his own click'),
    'org-thread-entry-unread': card('the unread dot on the head line of that earlier update inside the opened Earlier: his Acknowledge of its summary takes it away, in his answer\'s card, held'),
    'org-thread-earlier-boxes': card('the boxes behind Earlier, opened by his click: the box he acknowledged joins them there, in his answer\'s card, held'),
    ConversationWord: card('a box\'s conversation status word in its head row (threads_conversation_status, ConversationStatus.tsx): drawn with the switch on and request data stored, by the box, never by an acknowledge; his Acknowledge of its answer can change its word (For your information to Done) in place, inside the box his press greys, in his answer\'s card, held'),
  },
  // One Request with its Responses (threads_request_response): the boxes of one question as one box, his Acknowledge of it greying it in place.
  'web/src/components/org/RequestCard.tsx': {
    Asked: card('one time he asked, with its Response: by the boxes of the Request, all of them in one card, which greys in place'),
    RequestLine: card('the Request\'s head line, where it starts: by his messages'),
    'org-request-asks': card('what he asks, in the agent\'s plain line: by the message\'s stored words'),
    'span.org-request-meta': card('how often he asked, or the Request it builds on: by his messages'),
    'org-request-follows': card('the link to the Request it builds on: by the message\'s stored word'),
    'org-request-response': card('the Response of that time: by its answer, never by an acknowledge'),
    'span.org-request-when': card('when it was answered: by the answer'),
    MoreResponse: card('another answer the thread keeps for that time he asked: by its stored replies, never by an acknowledge'),
    AnsweredWith: card('the link to the Request whose card shows this same answer whole: by where the answer is shown, which looks at no read mark (request-one-answer.ts shownIn), never by an acknowledge'),
    EmptyState: card('"No response yet": while that time has no answer'),
    'div.org-thread-box-handed': card('who has a question handed on, under its answer'),
    LiveRoom: card('the room of its Acknowledge while the Response is written: by the stream'),
    CardWriteFailure: card('the line saying his write was refused: by the refusal, never by an acknowledge going through'),
    'org-thread-entry-ack': card('the Request\'s one Acknowledge: gone only on a card that still waits for an answer, whose row keeps its height'),
    CardBoxMenu: card('its "...": by the chat beside, what splits out and whether a Response of it can be snoozed: his Acknowledge takes that away in his answer\'s card, held there'),
  },
  // Several unread replies drawn as one box (threads_compact): a box of the boxed card, in the place of the newest of its replies.
  'web/src/components/org/ThreadCompactBox.tsx': {
    'i.org-thread-box-last': card('the mark at the end of its words (threads_keys_below): with the switch, never by an acknowledge'),
    Bubble: card('his messages those replies answered, once above the combined words, and a later reply\'s own question inside the opened fold: by the replies drawn in the box'),
    'org-thread-entry-head': card('its own status word in the head row every box has (threads_conversation_status): drawn when the server serves the five-status, by the box, never by an acknowledge; its word is held through his stay (useConversations)'),
    'org-thread-compact-parts': card('the replies inside the fold, opened by his click: never drawn by an acknowledge'),
    'org-thread-compact-part': card('one reply inside the opened fold: a reply he read leaves it for Earlier, in his answer\'s card, held'),
    'div.org-thread-box-handed': card('who has a question handed on: under that reply inside the fold, or under the shown words for the newest reply standing in and the replies that say only its words'),
    'org-thread-compact-fold': card('the fold\'s own key ("2 earlier replies"), drawn while it opens a reply: on a fallback card none is left when every other reply says only the shown words, a shape of the record and its replies, never of an acknowledge; his Acknowledge of a reply in it can take it away, in his answer\'s card, held'),
    'org-thread-compact-part-acked': card('the quiet "Acknowledged" after a reply\'s head line inside the opened fold, while his Acknowledge of the combined box (or of the card) keeps it greyed: drawn by his own press, inside the box or card that press greyed in place, held'),
    'org-thread-compact-ack': card('the combined box\'s own Acknowledge, drawn only while the card\'s own key does not read exactly its replies (compactOwnKey): his Acknowledge of another box can take it away, in his answer\'s card, held'),
  },
  'web/src/components/org/thread-fold.tsx': {
    ThreadState: card('a folded line\'s state: left out on the line of a card he acknowledged whole, whose label stands there'),
    FoldedStayLabel: card('"Acknowledged" with its Undo on the line of a card he acknowledged whole: drawn on that card\'s own line at his press'),
    'org-thread-folded-words': card('a folded line\'s subject and latest'),
    'org-thread-title': card('a folded line\'s subject'),
    'org-thread-folded-latest': card('a folded line\'s latest words, inside its words: left out where the line has none to say (a row of the Tree that names a task draws its words with the title alone)'),
    'org-thread-folded-unread': card('a folded line\'s words for a screen reader that a reply waits unread (its state mark is the red dot)'),
    'org-thread-folded-writing': card('a folded line\'s "Writing" mark while the session writes its words (threads_card_stream): the stream draws it, never his acknowledge'),
    'org-thread-tree-name': view('the Tree alone (thread-tree-row.ts): a named parent\'s name over its sub-threads; no card is acknowledged in the Tree'),
    'org-thread-from': view('the Tree alone: the task a row names, as its card does in the List; no card is acknowledged in the Tree'),
  },
  'web/src/components/org/thread-reply-body.tsx': {
    'org-thread-summary-stale': card('the description is older than his message'),
  },
  'web/src/components/org/ThreadTriageGroup.tsx': {
    'org-thread-list': row('his messages not filed yet, or the group\'s cards once he opened it: with a card in it, it arrives as cards do'),
    ThreadGroupHead: row('Pending triage\'s head and count, drawn with its first thread (or his first unfiled message when every group folds)'),
  },
  'web/src/components/org/ThreadGroupHead.tsx': {
    'org-thread-group-unread': row('a folded head\'s unread dot: inside the head\'s own line, it changes no height'),
    'org-thread-group-related': row('the Tree head\'s "+ N related" beside its count: inside the head\'s own line, it changes no height; an acknowledge that takes the last relative out of a group drops the words, never a line'),
  },
}
