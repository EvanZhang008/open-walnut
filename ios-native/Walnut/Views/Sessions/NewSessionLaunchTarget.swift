import Foundation

extension NewSessionChatView {
    /// What one launch starts: a session in a folder, a fresh workspace from a project's code
    /// source, or a Quick chat (an ask of Walnut).
    enum LaunchTarget: Equatable {
        case folder(cwd: String, host: String, project: String)
        case project(ProjectStartPick)
        case quickChat

        var host: String {
            switch self {
            case .folder(_, let host, _): return host
            case .project(let pick): return pick.host
            case .quickChat: return ""
            }
        }

        /// The folder the session record shows until the server's own arrives.
        var cwd: String? {
            switch self {
            case .folder(let cwd, _, _): return cwd
            case .project, .quickChat: return nil
            }
        }

        /// It starts from the project's code source, whose folder the server names.
        var isProjectStart: Bool {
            if case .project = self { return true }
            return false
        }

        /// The project the new task is filed under; nil = the Inbox (or an ask's own).
        var project: String? {
            switch self {
            case .folder(_, _, let project): return project.isEmpty ? nil : project
            case .project(let pick): return pick.project
            case .quickChat: return nil
            }
        }
    }
}
