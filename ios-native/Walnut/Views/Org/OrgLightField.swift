import SwiftUI

/// An input box of the lighter page: under a Request, in the last row of a question, and at a card's foot. At rest it is a drawing of
/// the box with its microphone (`OrgBoxFieldStand`), for a page has many; the real field takes its very place once he touches it.
/// What he leaves in it stands in it, whatever happens to the card.
struct OrgLightField: View {
    /// What his words are kept as till they are sent.
    let draft: String
    var words = ""
    let label: String
    let id: String
    var edge = MessageBoxEdge.outlined
    /// The reply they are written on; nil: they go to the thread.
    let row: OrgLightCard.Row?
    let acts: OrgLightActs
    /// Beside choices: one he presses takes these words with it.
    var answers: AnswerFields? = nil

    /// The name it says under that he uses it (`OrgLightCard.usedKey`), which keeps it where it stands.
    var used: String? = nil

    @OrgOpened private var his
    @State private var writing = false
    /// What his press on the box at rest asks of the field: the keyboard, or its mic.
    @State private var ask = OrgFieldAsk()
    @State private var refused: String?
    /// What he began his words on: a reply that comes meanwhile takes none of them.
    @State private var aim: OrgLightWriting?

    var body: some View {
        let drafts = ComposerDrafts.shared
        Group {
            if writing || refused != nil || drafts.returnNote(draft) != nil || (answers != nil && OrgLight.hasWords(draft)) {
                ReplyBox(placeholder: words, draftKey: draft, idPrefix: id, scope: acts.scope, fieldLabel: label, voiceBox: "thread-card",
                         draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
                         busy: OrgThreadFollowUpSends.shared.inFlight.contains(acts.card),
                         failureNote: "Not sent. Your words and pictures are still here.", requiresWords: false, slim: true, edge: edge,
                         failureWords: refused, focusRequest: ask.focus, micRequest: ask.mic, onEnter: { acts.enters(row) }, onEmpty: { writing = false; aim = nil }, answers: answers, drew: acts.drew) { text, images in
                    begin()
                    refused = nil
                    let outcome = await acts.send(aim, draft, text, images)
                    if case .notSent(let why) = outcome { refused = why ?? "Not sent. Your words and pictures are still here." } else { aim = nil }
                    return outcome.went
                }
            } else {
                OrgLightStand(draft: draft, words: words, label: label, id: id, edge: edge) {
                    opens { ask.focus += 1 }
                } speak: {
                    begin()
                    opens { ask.mic += 1 }
                }
            }
        }
        .frame(maxWidth: .infinity)
        // His first word, or his mic, says what they are for. Words that stood here already have theirs, as those a send gave back.
        .onChange(of: OrgLight.hasWords(draft), initial: true) { was, holds in
            if holds { begin(anew: !was && drafts.returnNote(draft) == nil) } else { aim = nil }
        }
        .onChange(of: writing) { _, on in if let used { his.set([used], open: on) } }
        .onDisappear { if let used, his.isOpen([used]) { his.set([used], open: false) } }
    }

    /// The field takes the place of its drawing, and a moment later, when it is there, does what he asked.
    private func opens(_ then: @escaping @MainActor () -> Void) {
        writing = true
        Task { @MainActor in try? await Task.sleep(for: .milliseconds(30)); then() }
    }
    private func begin(anew: Bool = false) { if aim == nil { aim = acts.begins(row, draft, anew) } }
}

/// The box of a Request. It writes in the draft that holds his words already, else in its first reply's, and answers the last reply
/// that waits and that he has had on his screen, else the last there is. The one he is in stays, whatever comes to its Request.
struct OrgLightRequestField: View {
    let thread: String
    let request: OrgLightCard.Request
    let acts: OrgLightActs
    @OrgOpened private var his

    var body: some View {
        if let at = request.box(used: { his.isOpen([OrgLightCard.usedKey($0, own: $1)]) }, holds: { OrgLight.hasWords(acts.draft($0)) }) {
            OrgLightField(draft: acts.draft(at.box.key), label: "Reply to \(request.name)", id: "org.thread.box.reply", row: to, acts: acts,
                          used: OrgLightCard.usedKey(at.box.key, own: false))
                .id(at.box.key)
        }
    }

    private var to: OrgLightCard.Row? {
        let all = request.rows.filter { OrgThreadBoxes.ref($0.box) != nil || $0.box.named != nil }
        return all.last { r in if case .reads = r.state { return OrgHadOnScreen.shared.had(r.box, on: thread) }; return false } ?? all.last
    }
}
