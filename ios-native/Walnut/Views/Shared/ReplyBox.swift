import SwiftUI
import UIKit

/// The words box of a card that asks the user something (an ask card under a task's row, a
/// thread's Follow up on its card), the phone's twin of the web's `ReplyComposer`. Every
/// box of this kind is a full input box, where `@` works as well as `/`.
/// The letter reply's own field (`LetterReplyField`, which reads and clears the words
/// on screen), with the same `@` and `/` lists as every composer (`ComposerSuggestController`),
/// pictures from Photos, the camera or a paste (`ReplyPictureButton`), Walnut's mic when the
/// box names one (`voiceBox`), and a Send.
///
/// Each box keeps its own draft (`ComposerDrafts`, under `draftKey`), never a composer's, so
/// words typed here never show up in another box. A send that fails keeps its words and its
/// pictures: `onSend` answers true once they were taken. It never takes the keyboard by itself:
/// a page shows many of them.
struct ReplyBox: View {
    let placeholder: String
    /// This box's own draft.
    let draftKey: String
    /// Identifiers: `<idPrefix>.input`, `<idPrefix>.send`, `<idPrefix>.attach`, ...
    let idPrefix: String
    /// The task it answers for, and the session whose commands `/` lists.
    var scope = ComposerSuggestController.Scope()
    /// The answer takes pictures; when it does not, Paste with a picture pastes words only.
    var acceptsPictures = true
    /// What VoiceOver calls the field, when the placeholder alone does not say what it answers.
    var fieldLabel: String? = nil
    /// Walnut's mic beside the field: "voice-mic.<voiceBox>", "voice.<voiceBox>.*".
    var voiceBox: String? = nil
    /// A family of drafts kept by count (`ComposerDrafts.trimDrafts`): the newest `kept` stay.
    var draftFamily: (prefix: String, kept: Int)? = nil
    /// A send of this draft is on its way from another box (one closed and shown again).
    var busy = false
    /// The line under the box once a send failed (its words and pictures stay in it).
    var failureNote: String? = nil
    /// Words are the answer (an ask card): pictures go with them, never alone. A thread's
    /// Follow up takes a picture with no words, as the web's card does.
    var requiresWords = true
    /// Where the open `@` or `/` list shows. Above the field, floating over what is above it
    /// with no height of its own (a SwiftUI scroll, a thread card). A box in a `List` row (the
    /// board's ask card) opens it under the field in the row instead: a `List` row's cell takes
    /// no touch outside its own bounds, so a list floating above the row would pass its taps to
    /// the row above. Under the field the field and its caret still never move.
    var listOpensBelow = false
    /// The box is put away (its thread card greyed, acknowledged): it lets go of the keyboard if
    /// it holds it, and its mic stops a take (kept). Another box he is typing in keeps both.
    var letsGo = false
    /// One small line at rest (a thread card's box field, threads_box_input): its pictures key
    /// and Send show only while it has the focus or holds words or pictures; its mic always.
    var slim = false
    var edge = MessageBoxEdge.filled
    /// Drawn but put away (its box greyed): no keys, no touch; the owner hides it from VoiceOver.
    var inert = false
    /// Why the last send was refused, in the owner's words (a "Not sent: ..." line); else
    /// `failureNote`.
    var failureWords: String? = nil
    /// A new value asks for the focus (after a send, his new question's box): never by itself.
    var focusRequest = 0
    /// A new value turns its mic on (`VoiceDictationField.starts`), with no keyboard until the words are in.
    var micRequest = 0
    var micItself = false
    /// He is in the field.
    var onEnter: (() -> Void)? = nil
    /// Its mic was turned on, or off with nothing said (`VoiceDictationField.onMic`).
    var onMic: ((Bool) -> Void)? = nil
    /// He left the field (the keyboard went).
    var onLeave: (() -> Void)? = nil
    /// He left it with nothing in it, and nothing of its own (its picker, a take) had him leave: the owner may put it away.
    var onEmpty: (() -> Void)? = nil
    /// Beside options (`AnswerFields`): an option pressed takes this box's words with it.
    var answers: AnswerFields? = nil
    /// Words this box sent, while they still stand where he typed them (a card his answer greyed).
    var sent: String? = nil
    /// What stood before him as he begins, kept with his words (`ComposerDrafts.begins`): how far a thread's card went.
    var drew: (() -> String?)? = nil
    /// The height of the owner's line right under the box, kept over the keyboard with it.
    var roomBelow: CGFloat = 0
    /// The keys stand on a row of their own under a taller field, this first in it (a writing sheet's Close). Nil: beside the field.
    var under: AnyView? = nil
    /// His send while his words are still being made does not wait here: right before it, its owner gets what gives the words
    /// of that recording once they are heard, and how that ended.
    var handsOver: ((@escaping Spoken) -> Void)? = nil
    typealias Spoken = @MainActor () async -> DictationSendGate.Heard
    let onSend: (String, [SelectedImage]) async -> Bool

    @Environment(TasksStore.self) private var store: TasksStore?
    @State private var field = LetterReplyFieldController()
    @State private var suggest = ComposerSuggestController()
    @State private var drafts = ComposerDrafts.shared
    @State private var gate = DictationSendGate()
    @Environment(\.orgFeedHold) private var list
    @Environment(\.orgCardID) private var card
    @State private var fieldRow = OrgThreadFeedHold.fieldKey(UUID().uuidString)
    @State private var focused = false
    /// Its picture picker took the focus: it comes back with a picture, or with none.
    @State private var picking = false
    @State private var sending = false
    /// What was read and is on its way: it stays in the draft till the answer, and the field shows only what
    /// he writes after it (2026-12-25: a second after Send the same words stood on the card and here).
    @State private var onItsWay: OnItsWay?
    private struct OnItsWay { let words: String; let pictures: [UUID] }
    @State private var failed = false
    /// The words that went out while he kept writing: the box kept only what came after them.
    @State private var sentNote: String?
    @State private var pictureNotice: String?

    private func trim() {
        guard let draftFamily else { return }
        drafts.trimDrafts(prefix: draftFamily.prefix, keeping: draftKey, max: draftFamily.kept)
    }

    private var draft: Binding<String> {
        Binding(get: { Self.shown(drafts.draft(draftKey), onItsWay: onItsWay?.words) },
                set: { drafts.setDraft(Self.stored($0, onItsWay: onItsWay?.words, draft: drafts.draft(draftKey)), key: draftKey); trim() })
    }

    /// What the field shows of `draft` while `onItsWay` stands at its head: only what he wrote after it. A
    /// draft that no longer starts with those words is newer ones, shown whole. Pure.
    nonisolated static func shown(_ draft: String, onItsWay: String?) -> String {
        guard let sent = onItsWay, draft.hasPrefix(sent) else { return draft }
        return String(draft.dropFirst(sent.count))
    }
    /// The draft with `typed` in the field, the words on their way kept before it. Pure.
    nonisolated static func stored(_ typed: String, onItsWay: String?, draft: String) -> String {
        guard let sent = onItsWay, draft.hasPrefix(sent) else { return typed }
        return sent + typed
    }

    private var pictures: Binding<[SelectedImage]> {
        let gone = onItsWay?.pictures ?? []
        return Binding(get: { drafts.images(draftKey).filter { !gone.contains($0.id) } },
                       set: { new in drafts.setImages(drafts.images(draftKey).filter { gone.contains($0.id) } + new, key: draftKey); trim() })
    }

    private var blocked: Bool { sending || busy }

    /// The keys beside the field show (always, unless `slim`: only while it is in use).
    private var keysShown: Bool {
        guard !inert else { return false }
        guard slim else { return true }
        return focused || sending || failed || gate.isDictating || gate.isWaiting
            || !drafts.draft(draftKey).isEmpty || !drafts.images(draftKey).isEmpty
    }

    /// What a Send takes: words, or (`requiresWords` off) pictures alone.
    private func sendable(words: String, pictures: [SelectedImage]) -> Bool {
        !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (!requiresWords && !pictures.isEmpty)
    }

    /// While Walnut's mic records, Send waits for its words (`DictationSendGate`).
    private var canSend: Bool {
        guard !blocked else { return false }
        return gate.isDictating || gate.isWaiting
            || sendable(words: drafts.draft(draftKey), pictures: acceptsPictures ? drafts.images(draftKey) : [])
    }

    /// Its words go with an option pressed beside it, by this box's own send.
    private func joinAnswers(_ key: String) {
        answers?.add(key, owner: gate, .init(
            holds: { gate.isSpeaking || gate.isWaiting || !drafts.images(key).isEmpty
                || !drafts.draft(key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty },
            press: { option in
                gate.dropsIdleTakes()
                if handsOver != nil, gate.isDictating { return goesOn(option) }
                gate.sendInstead { waited in send(waited: waited, option: option) }
            },
            passes: { gate.dropsIdleTakes() }))
    }

    private func pressSend() {
        gate.dropsIdleTakes()
        if handsOver != nil, gate.isDictating { return goesOn() }
        gate.send { waited in send(waited: waited) }
    }

    /// The words that are typed go to the owner now, with his pictures; the spoken ones follow (`handsOver`).
    private func goesOn(_ option: AnswerFields.Send? = nil) {
        guard !sending else { return }
        sending = true
        Task { @MainActor in
            defer { sending = false }
            let typed = await field.commitAndRead(fallback: drafts.draft(draftKey)).trimmingCharacters(in: .whitespacesAndNewlines)
            if let landing = await gate.handsOver() {
                // The box may be gone by then: its draft is not.
                let drafts = drafts, key = draftKey
                handsOver? {
                    let heard = await landing.value
                    // They are the send's alone; his own Stop puts them in the box a moment after it says so.
                    if heard.inBox {
                        for _ in 0..<50 where !drafts.draft(key).hasSuffix(heard.words) { await Task.yield() }
                        drafts.setDraft(Self.without(heard.words, drafts.draft(key)), key: key)
                    }
                    return heard
                }
            }
            _ = await (option ?? onSend)(suggest.outgoing(typed), acceptsPictures ? drafts.images(draftKey) : [])
        }
    }

    /// `draft` without `words`, just added at its end (`VoiceDictationText.appending`). Pure.
    nonisolated static func without(_ words: String, _ draft: String) -> String {
        guard !words.isEmpty, draft.hasSuffix(words) else { return draft }
        let rest = draft.dropLast(words.count)
        return String(rest.last == " " ? rest.dropLast() : rest)
    }

    var body: some View {
        let _ = OrgThreadsPerf.count(.replyBox)
        VStack(alignment: .leading, spacing: 6) {
            if acceptsPictures {
                ReplyPictureStrip(images: pictures, notice: $pictureNotice, idPrefix: idPrefix, size: 44)
            }
            Group { if let under { fieldOverKeys(under) } else { fieldBesideKeys } }
            // The Threads list holds the screen by this row while he types in it.
            .modifier(OrgFieldRow(list: list, key: fieldRow))
            // The open list floats over what is above the field (drawn after it, so on top) and
            // takes no height: the field and its caret stay put, and the rows around never jump.
            .overlay(alignment: .top) {
                if !listOpensBelow, suggest.isOpen {
                    ComposerSuggestList(controller: suggest, onPick: pick, maxHeight: 200)
                        .fixedSize(horizontal: false, vertical: true)
                        .alignmentGuide(.top) { d in d[.bottom] + 6 }
                }
            }
            if listOpensBelow {
                ComposerSuggestList(controller: suggest, onPick: pick, maxHeight: 200)
            }
            // The owner's words for a refusal show also on a box drawn anew since (its own `failed` is gone).
            if failed || failureWords != nil, let failureNote = failureWords ?? failureNote {
                Text(failureNote)
                    .font(.footnote)
                    .foregroundStyle(Theme.needsText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(idPrefix).failed")
            } else if let returned = drafts.returnNote(draftKey) {
                // Words a held send gave back (`HeldSessionSends`), in the failure line's look.
                Text(returned)
                    .font(.footnote)
                    .foregroundStyle(Theme.needsText)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(idPrefix).returned")
            } else if let sentNote {
                Text(sentNote)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(idPrefix).sentPart")
            }
        }
        .dictationSendGate(gate)
        .onAppear {
            suggest.store = store
            suggest.scope = scope
            suggest.attach(draftKey: draftKey)
            joinAnswers(draftKey)
            if gate.isDictating { list?.dictates(gate, true) }
        }
        .onDisappear { answers?.remove(draftKey, owner: gate); list?.dictates(gate, false) }
        // Its card stays where it stands (`OrgThreadFeedHold.wrote`).
        .onChange(of: focused || gate.isDictating || gate.isWaiting, initial: true) { _, on in
            if on, let card { list?.writes(in: card, row: fieldRow) }
        }
        // Speaking into it is typing in it: a Threads list keeps still around it.
        .onChange(of: gate.isDictating) { _, on in
            guard !on else { list?.dictates(gate, true); return }
            // His words are in: the field takes the keyboard back a moment later, and then he is typing.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(400))
                if !gate.isDictating { list?.dictates(gate, false) }
            }
        }
        .onChange(of: scope) { _, next in suggest.scope = next }
        .onChange(of: draftKey) { old, next in
            suggest.attach(draftKey: next)
            answers?.remove(old, owner: gate)
            joinAnswers(next)
        }
        // The `/` list is read once the box is used, never for every card on a board.
        .onChange(of: !draft.wrappedValue.isEmpty || !pictures.wrappedValue.isEmpty) { _, holds in
            if holds, let drew { drafts.begins(draftKey, on: drew(), anew: onItsWay != nil) }
        }
        .onChange(of: focused) { _, isFocused in
            if isFocused { OrgThreadsPerf.tapped(); picking = false; suggest.prefetchCommands(); onEnter?() } else { onLeave?(); leftEmpty() }
        }
        .onChange(of: letsGo) { _, away in if away, focused { focused = false } }
        // The keyboard can go while his words are still on their way: the box he left is empty once they went.
        .onChange(of: sending) { _, on in if !on, !focused { leftEmpty() } }
        .onChange(of: focusRequest) { _, _ in if !letsGo, !inert { focused = true } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(idPrefix)
    }

    /// A moment later: a key of its own he pressed has said by then why the keyboard went.
    private func leftEmpty() {
        guard let onEmpty else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            guard !focused, !picking, !sending, !gate.isDictating, !gate.isWaiting,
                  drafts.draft(draftKey).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, drafts.images(draftKey).isEmpty else { return }
            onEmpty()
        }
    }

    private var fieldBesideKeys: some View {
        HStack(alignment: .bottom, spacing: 2) {
            // Slim at rest, the pictures key takes no room (the field runs the box's width), yet
            // stays in the tree: its picker stays up when the field lets go of the focus for it.
            if acceptsPictures {
                ReplyPictureButton(
                    images: pictures, notice: $pictureNotice, idPrefix: idPrefix,
                    disabled: blocked, onWillPresent: { picking = true; field.endEditing() }
                )
                .modifier(ReplyBoxKeyShown(shown: keysShown))
            }
            fieldWithMic
            if keysShown {
                LetterSendButton(
                    enabled: canSend || sending, waiting: sending || gate.isWaiting,
                    identifier: "\(idPrefix).send", action: pressSend
                )
            }
        }
    }

    @ViewBuilder
    private func fieldOverKeys(_ first: AnyView) -> some View {
        let keys = { (mic: AnyView?) in
            HStack(spacing: 8) {
                first
                Spacer(minLength: 0)
                if acceptsPictures {
                    ReplyPictureButton(images: pictures, notice: $pictureNotice, idPrefix: idPrefix, disabled: blocked, onWillPresent: { field.endEditing() })
                }
                if let mic { mic }
                Button(action: pressSend) {
                    // The word keeps its room under the wheel.
                    Text("Send").opacity(sending || gate.isWaiting ? 0 : 1).overlay { if sending || gate.isWaiting { ProgressView().controlSize(.small).tint(Color(uiColor: .systemBackground)) } }
                }
                .buttonStyle(.walnut(.ink))
                .disabled(!canSend && !sending)
                .accessibilityIdentifier("\(idPrefix).send")
            }
            .padding(.top, 8)
        }
        if let voiceBox {
            VoiceDictationField(text: draft, surface: draftKey, box: voiceBox, placement: .below, blocked: blocked,
                                refocus: { if !letsGo { focused = true } }, away: letsGo, keys: { AnyView(keys($0)) }) { replyField }
        } else {
            VStack(spacing: 0) { replyField; keys(nil) }
        }
    }

    @ViewBuilder
    private var fieldWithMic: some View {
        if let voiceBox {
            VoiceDictationField(
                text: draft, surface: draftKey, box: voiceBox, placement: .beside,
                blocked: blocked, refocus: { if !letsGo { focused = true } }, away: letsGo, micShown: !inert,
                onCancel: { if !focused { leftEmpty() } }, starts: micRequest, startsItself: micItself, onMic: onMic
            ) { replyField }
        } else {
            replyField
        }
    }

    private var replyField: some View {
        let text = sent.flatMap { draft.wrappedValue.isEmpty ? .constant($0) : nil } ?? draft
        return LetterReplyField(
            text: text, isFocused: $focused, controller: field, maxLines: 4,
            identifier: "\(idPrefix).input", accessibilityLabel: fieldLabel ?? placeholder,
            onPasteImages: acceptsPictures ? { (images: [UIImage]) in paste(images) } : nil,
            onCaretChange: { text, caret in suggest.update(text: text, caret: caret) },
            roomBelow: roomBelow
        )
        .frame(maxWidth: .infinity, minHeight: under == nil ? nil : 76, alignment: .top)
        .overlay(alignment: .topLeading) {
            Text(placeholder)
                .lineLimit(1)
                .foregroundStyle(text.wrappedValue.isEmpty ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.clear))
                .padding(.horizontal, 12)
                .padding(.vertical, LetterReplyField.verticalInset)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        // The one message box's corner (`MessageBox`), as every box he types in.
        .background {
            // Under the words, so a tap on the room a taller field keeps goes to it too.
            MessageBoxGround(edge: edge).onTapGesture { focused = true }.allowsHitTesting(under != nil)
        }
        .overlay { if under != nil, focused { MessageBox.shape.strokeBorder(Color(uiColor: .systemGray2), lineWidth: 1).allowsHitTesting(false) } }
    }

    private func pick(_ suggestion: ComposerSuggestion) {
        let current = draft.wrappedValue
        guard let result = suggest.pick(suggestion, currentText: current, caret: field.caret(in: current)) else { return }
        field.replace(with: result.text, caret: result.caret)
        if !focused { focused = true }
    }

    private func paste(_ images: [UIImage]) {
        Task { @MainActor in
            let outcome = ComposerBar.attach(await ReplyPictures.make(images), to: drafts.images(draftKey))
            drafts.setImages(outcome.images, key: draftKey)
            if let notice = outcome.notice { pictureNotice = notice }
            AppLog.info("composer", "reply box pictures pasted", ["box": idPrefix, "count": String(outcome.images.count)])
        }
    }

    /// Send what the field shows. `sending` holds from the tap (a dictation can make the read
    /// wait), so a second tap is the same send. The words stay in the box until the owner says
    /// they were taken; words typed while it sent stay too, and only what was sent leaves.
    /// `waited`: it ran after a wait for dictated words, whose field was redrawn meanwhile, so
    /// the stored draft (which the words were just added to) is what goes.
    /// `option`: he pressed an option beside it, which sends these words as part of its answer.
    private func send(waited: Bool, option: AnswerFields.Send? = nil) {
        guard !sending, option != nil || !busy else { return }
        sending = true
        failed = false
        sentNote = nil
        Task { @MainActor in
            defer { sending = false }
            let shown = waited ? drafts.draft(draftKey) : await field.commitAndRead(fallback: drafts.draft(draftKey))
            let words = shown.trimmingCharacters(in: .whitespacesAndNewlines)
            let images = acceptsPictures ? drafts.images(draftKey) : []
            guard option != nil || sendable(words: words, pictures: images) else { return }
            leaves(shown, images)
            let taken = await (option ?? onSend)(suggest.outgoing(words), images)
            if taken { drafts.taken(draftKey) } else { drafts.sends(draftKey, whenTaken: nil); onItsWay = nil }
            AppLog.info("composer", "reply box sent", ["box": idPrefix, "taken": String(taken), "images": String(images.count)])
            failed = !taken
        }
    }

    /// What went (`shown`, `images`) was taken: it leaves the draft, on disk too, and what he wrote since stays.
    private func settles(_ shown: String, _ images: [SelectedImage]) {
        // The field shows the draft again, what went with it, which leaves it next.
        field.expectsNoEcho()
        onItsWay = nil
        let kept = drafts.draft(draftKey)
        field.replace(with: kept, caret: (kept as NSString).length)
        let words = shown.trimmingCharacters(in: .whitespacesAndNewlines)
        drafts.setReturnNote(nil, key: draftKey)
        let after = Self.afterReceipt(
            sent: shown, sentPictures: images.map(\.id),
            draft: drafts.draft(draftKey), draftPictures: drafts.images(draftKey).map(\.id))
        if after.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, after.pictures.isEmpty {
            field.clear(sent: words)
            drafts.clear(draftKey)
            suggest.reset()
            return
        }
        if after.words != drafts.draft(draftKey) {
            field.replace(with: after.words, caret: (after.words as NSString).length)
        }
        // The references only the sent words held go; the ones still in the box stay.
        suggest.forgetRefs(notIn: after.words)
        drafts.setImages(drafts.images(draftKey).filter { after.pictures.contains($0.id) }, key: draftKey)
        drafts.setDraft(after.words, key: draftKey)
        drafts.persistNow()
        if after.remainder { sentNote = "Sent: \u{201C}\(Self.clip(words))\u{201D}. What you wrote after it is still here." }
    }

    /// What was just read goes out of sight till the answer (`onItsWay`). A composition's input session ends
    /// with it, as in the letter's field, or it writes the words back.
    private func leaves(_ words: String, _ images: [SelectedImage]) {
        suggest.attach(draftKey: draftKey)
        onItsWay = OnItsWay(words: words, pictures: images.map(\.id))
        // At the receipt where the send can say so, before the card reads anything again.
        drafts.sends(draftKey) { settles(words, images) }
        list?.hold(field: fieldRow)
        field.clear(sent: words)
        if field.committedComposition { field.endEditing() }
    }
    /// What the draft keeps once `sent` was taken: the words typed after it, never the part
    /// that went out. Words can be added while a send is on its way, and keeping the sent part
    /// would make the next Send send it a second time. Words that do not start with the sent
    /// ones are newer and stay whole; the pictures that went out leave the draft.
    /// `remainder`: the draft kept only what came after the sent words.
    nonisolated static func afterReceipt(sent: String, sentPictures: [UUID], draft: String, draftPictures: [UUID])
        -> (words: String, pictures: [UUID], remainder: Bool) {
        let pictures = draftPictures.filter { !sentPictures.contains($0) }
        guard !sent.isEmpty, draft.hasPrefix(sent) else { return (draft, pictures, false) }
        let rest = String(draft.dropFirst(sent.count))
        let trimmed = String(rest.drop { $0 == " " || $0 == "\n" || $0 == "\t" })
        return (trimmed, pictures, !trimmed.isEmpty)
    }

    /// The sent words the receipt quotes, never a code or a password (CredentialText).
    static func clip(_ words: String) -> String {
        let one = CredentialText.credentialFreeHead(words).trimmingCharacters(in: .whitespacesAndNewlines)
        return one.count > 60 ? String(one.prefix(60)) + "\u{2026}" : one
    }
}

/// A key beside the field, there or in the tree with no room: unseen, no touch, nothing for VoiceOver.
private struct ReplyBoxKeyShown: ViewModifier {
    let shown: Bool
    func body(content: Content) -> some View {
        content
            .frame(width: shown ? nil : 0, height: shown ? nil : 0)
            .clipped()
            .opacity(shown ? 1 : 0)
            .allowsHitTesting(shown)
            .accessibilityHidden(!shown)
    }
}

/// A field's row in the Threads list that keeps the screen still (`OrgThreadFeedHold`); nothing elsewhere.
private struct OrgFieldRow: ViewModifier {
    let list: OrgThreadFeedHold?
    let key: String

    func body(content: Content) -> some View {
        if let list { content.modifier(OrgThreadFeedRowMark(hold: list, key: key)) } else { content }
    }
}
