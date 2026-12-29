import SwiftUI

/// The one writing sheet of the lighter Threads page (`OrgLight`), from the bottom: what he writes, on whose words, the field,
/// and Close, pictures, the microphone and Send. The page behind it scrolls on and takes no press meanwhile. Closed with words in
/// it, they are kept in the draft of what he was writing on.
private struct OrgLightWrite: View {
    let writing: OrgLightWriting
    let scope: ComposerSuggestController.Scope
    let drew: () -> String?
    let onClose: () -> Void
    let onSend: (String, [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome

    @State private var focus = 0
    @State private var refused: String?
    @State private var asks: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(writing.heading).font(.footnote).foregroundStyle(OrgLightLook.quiet).accessibilityIdentifier("org.thread.write.what")
            Text(MarkdownParser.inline(writing.title)).font(.headline).lineLimit(2).handlingFilePathLinks()
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("org.thread.write.title")
            if let question = writing.question {
                ScrollView {
                    Text(question).font(.subheadline).foregroundStyle(OrgLightLook.quiet).frame(maxWidth: .infinity, alignment: .leading)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { asks = $0 }
                }
                .frame(height: min(154, asks))
                .scrollBounceBehavior(.basedOnSize)
                .accessibilityIdentifier("org.thread.write.question")
            }
            ReplyBox(placeholder: writing.heading, draftKey: writing.draftKey, idPrefix: "org.thread.write", scope: scope,
                     fieldLabel: "\(writing.heading): \(writing.title)", voiceBox: "thread-write",
                     draftFamily: (OrgThreadFollowUpDraft.prefix, OrgThreadFollowUpDraft.kept),
                     failureNote: "Not sent. Your words and pictures are still here.", requiresWords: false, listOpensBelow: true,
                     failureWords: refused, focusRequest: focus, drew: drew,
                     under: AnyView(Button(action: onClose) { Text("Close").foregroundStyle(.primary) }.buttonStyle(.orgLight(.quiet)).padding(.leading, 6).accessibilityIdentifier("org.thread.write.close"))) { text, images in
                refused = nil
                let outcome = await onSend(text, images)
                if case .notSent(let words) = outcome { refused = words } else { onClose() }
                return outcome.went
            }
            .padding(.top, 8)
        }
        .padding(EdgeInsets(top: 16, leading: 16, bottom: 10, trailing: 16))
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { focus += 1 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("org.thread.write")
    }
}

/// The sheet over the page, as tall as what is in it.
struct OrgLightWriteSheet: ViewModifier {
    let page: OrgLightPage
    let scope: ComposerSuggestController.Scope
    /// How far the card he writes on goes now.
    let drew: (OrgLightWriting) -> String?
    let onSend: (OrgLightWriting, String, [SelectedImage]) async -> OrgThreadsStore.FollowUpOutcome
    @State private var height: CGFloat = 230

    func body(content: Content) -> some View {
        let look = page.look
        content
            .leavesTheKeyboard(look.writing != nil)
            .panel(item: Bindable(look).writing) { w in
                OrgLightWrite(writing: w, scope: scope, drew: { drew(w) }, onClose: { page.closes(w) }) { await onSend(w, $0, $1) }
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                    .frame(maxHeight: .infinity, alignment: .top)
                    .environment(\.orgFeedHold, nil)
                    .panelHeight(height)
                    .presentationDragIndicator(.hidden)
                    .presentationCornerRadius(24)
                    .presentationBackground(OrgLightLook.floating)
                    .presentationBackgroundInteraction(.enabled)
            }
    }
}

/// While he writes, a touch on the page scrolls it and presses nothing.
struct OrgLightUntouched: ViewModifier {
    let page: OrgLightPage?
    func body(content: Content) -> some View { content.allowsHitTesting(page?.look.writing == nil) }
}
