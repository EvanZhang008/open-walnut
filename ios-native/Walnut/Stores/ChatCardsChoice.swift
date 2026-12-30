import Foundation
import Observation

/// The tasks whose chat is drawn with thread cards in it: the `+` menu's Threads row, "On, as cards"
/// (experiment `threads_chat_cards`). How this phone draws a chat, so it is kept here per task, as the web
/// keeps its own per browser; a task never set draws its replies plain, and plain is never written.
@Observable
@MainActor
final class ChatCardsChoice {
    static let shared = ChatCardsChoice(defaults: AppPrefs.defaults)

    static let experimentID = "threads_chat_cards"
    static let key = "walnut.chat.threadCards"
    /// The newest choices kept.
    static let kept = 200

    private(set) var tasks: [String]
    private let defaults: UserDefaults

    init(defaults: UserDefaults) {
        self.defaults = defaults
        tasks = defaults.stringArray(forKey: Self.key) ?? []
    }

    func isOn(_ taskId: String) -> Bool { tasks.contains(taskId) }

    func set(_ taskId: String, _ on: Bool) {
        guard on != isOn(taskId) else { return }
        tasks = Array((tasks.filter { $0 != taskId } + (on ? [taskId] : [])).suffix(Self.kept))
        if tasks.isEmpty { defaults.removeObject(forKey: Self.key) } else { defaults.set(tasks, forKey: Self.key) }
    }

    /// A local-data reset: every choice goes.
    func eraseAll() {
        tasks = []
        defaults.removeObject(forKey: Self.key)
    }
}

/// One line of the `+` menu's Threads row: a mode, or On with the chat's cards. The web's `threadsPickEffect`.
enum ThreadsPick: String, CaseIterable, Identifiable {
    case off, on, cards, only

    var id: String { rawValue }

    /// The mode a pick saves on the task.
    var mode: ThreadsMode {
        switch self {
        case .off: return .off
        case .on, .cards: return .on
        case .only: return .only
        }
    }

    /// What the pick makes of the chat's cards; nil: the choice stays as it was, for when Threads are On again.
    var setsCards: Bool? {
        switch self {
        case .on: return false
        case .cards: return true
        case .off, .only: return nil
        }
    }

    var title: String { self == .cards ? "On, as cards" : mode.title }
    var hint: String { self == .cards ? "Chat and threads. A reply\u{2019}s part for a thread is drawn as that thread\u{2019}s card." : mode.hint }
    var valueLabel: String { self == .cards ? "Cards" : mode.valueLabel }

    /// The one in force.
    static func now(_ mode: ThreadsMode, cards: Bool) -> ThreadsPick {
        switch mode {
        case .off: return .off
        case .on: return cards ? .cards : .on
        case .only: return .only
        }
    }

    /// The lines the row offers. `modes`: the experiment `threads_modes`; `cards`: `threads_chat_cards`. Without
    /// the first, a task that keeps Threads picks only how its chat is drawn, and any other has no row.
    static func offered(modes: Bool, cards: Bool, mode: ThreadsMode) -> [ThreadsPick] {
        if modes { return cards ? allCases : [.off, .on, .only] }
        return cards && mode == .on ? [.on, .cards] : []
    }
}
