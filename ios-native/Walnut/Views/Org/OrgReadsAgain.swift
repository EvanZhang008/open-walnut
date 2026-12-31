import SwiftUI

/// A page of Threads asks again for a read that failed while it is on screen (`wants`: it shows them now). A view
/// of its own, so a read that answered draws no page again (`ChangeWatch`).
struct OrgReadsAgain: View {
    let store: OrgThreadsStore
    var wants: @MainActor () -> Bool = { true }

    var body: some View {
        Color.clear
            .task(id: store.lastRead?.failed == true) {
                while wants(), store.lastRead?.failed == true, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(OrgThreadsStore.retrySeconds))
                    guard !Task.isCancelled, store.lastRead?.failed == true else { return }
                    if !store.loading { await store.load() }
                }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
