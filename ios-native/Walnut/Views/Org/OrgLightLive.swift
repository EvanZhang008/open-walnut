import SwiftUI

/// The answer that is being written now, on its card of the lighter page: as an answer stands there, at the end of its Request and
/// over the box, with the room of its row of keys empty till it is saved. Nothing over it moves, then or when it is saved.
struct OrgLightLive: View {
    let live: OrgCardStreamLive.BoxLive
    let thread: String
    /// The row of his message it answers.
    var row: OrgLightCard.Row? = nil
    @OrgOpened private var his
    @Environment(\.orgLightPage) private var page
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            OrgCardLiveWords(slot: live.slot, sid: live.sid, font: .body)
            OrgLightAnswerRow(stacks: OrgThreadCardLayout.actionsStack(typeSize)) {} dots: {} keys: {}.accessibilityHidden(true)
        }
        .onAppear {
            page?.writes(live.his?.id ?? "", on: thread)
            // Saved, it takes this place whole, and his words over it stay as they stand: neither is cut in front of him.
            if let row { his.set([OrgLightCard.fullKey(row.box.key)] + row.box.messages.map { OrgLightCard.wordsKey(row.box.key, $0.id) }, open: true) }
        }
        .onDisappear { page?.writes(nil, on: thread) }
    }
}
