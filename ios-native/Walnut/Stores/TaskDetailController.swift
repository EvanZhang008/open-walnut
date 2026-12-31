import Foundation
import Observation

/// Detail-plane state for one task — the FULL row from GET /v1/tasks/:id
/// (description/note readback the slim list omits) plus the Wave-1 actions:
/// star toggle, focus pin/unpin, delete (with the active-session force
/// ladder), and description/note editing. Kept out of TasksStore on purpose:
/// the list store stays a thin projection cache; this controller is scoped to
/// one open detail sheet.
///
/// Instant-first (2026-08): star and description/note writes apply to the
/// local `detail` snapshot synchronously, call the API behind, and revert
/// with an error line on failure (typed words are kept) — no spinner windows. `acting` still gates
/// only the destructive delete ladder.
@Observable
@MainActor
final class TaskDetailController {
    /// Injectable transport (WalnutTests) — production uses the live client.
    private let api: WalnutTaskTransport
    let taskId: String

    /// Full server row (nil until the first fetch lands).
    private(set) var detail: TaskDetail?
    private(set) var loading = false
    /// True while a destructive action (delete) runs — buttons disable.
    private(set) var acting = false
    var errorMessage: String?
    /// Delete hit 409 with active sessions — confirm, then force.
    var deleteNeedsForce: [String]?

    init(taskId: String, transport: WalnutTaskTransport? = nil, detail: TaskDetail? = nil) {
        self.taskId = taskId
        self.api = transport ?? WalnutAPI()
        self.detail = detail
    }

    func load() async {
        loading = true
        defer { loading = false }
        do {
            let loaded = try await api.taskDetail(id: taskId)
            detail = loaded
            // The detail is the ONLY place `session_ids` reaches the phone (the slim
            // list projection has no such field), so every read deposits it in the
            // store's ledger. That is what lets a BOARD row whose session is missing
            // from the session list still open that session instead of falling through
            // to a New Session draft — see TasksStore.sessionIdsByTask.
            TasksStore.shared?.noteSessionIds(taskId: taskId, ids: loaded.sessionIds ?? [])
        } catch let error as APIError where error.isCancelled {
            return
        } catch {
            // Detail is an enhancement layer — the sheet's projection data
            // still renders; only the extra sections show the error.
            errorMessage = Self.friendlyError(error)
        }
    }

    /// Rebuild the immutable TaskDetail with one changed field. Static + pure
    /// so WalnutTests can gate the optimistic projection directly.
    static func withField(
        _ d: TaskDetail, starred: Bool? = nil, description: String? = nil, note: String? = nil
    ) -> TaskDetail {
        TaskDetail(
            id: d.id, title: d.title, status: d.status, phase: d.phase,
            priority: d.priority, project: d.project,
            description: description ?? d.description,
            summary: d.summary, note: note ?? d.note, tags: d.tags,
            starred: starred ?? d.starred, pinned: d.pinned,
            dependsOn: d.dependsOn, isBlocked: d.isBlocked,
            resolvedDependencies: d.resolvedDependencies,
            dependents: d.dependents, children: d.children, parent: d.parent,
            sessionIds: d.sessionIds, dueDate: d.dueDate, startDate: d.startDate, endDate: d.endDate, unread: d.unread,
            createdAt: d.createdAt, updatedAt: d.updatedAt, completedAt: d.completedAt, links: d.links,
            startHost: d.startHost, startMove: d.startMove, cwd: d.cwd, cwdPlace: d.cwdPlace
        )
    }

    /// Toggle star — optimistic: the chip flips instantly; revert on failure.
    func toggleStar() async {
        let original = detail
        let next = !(detail?.starred == true)
        if let d = detail { detail = Self.withField(d, starred: next) }
        errorMessage = nil
        do {
            let confirmed = try await api.toggleTaskStar(id: taskId)
            // Adopt the server's answer if it disagrees (idempotency races).
            if let d = detail, d.starred != confirmed {
                detail = Self.withField(d, starred: confirmed)
            }
        } catch {
            detail = original
            errorMessage = Self.friendlyError(error)
        }
    }

    /// Pin/unpin via the focus endpoints — FALLBACK path for rows outside the
    /// list projection (TaskDetailExtras prefers TasksStore.setPinned, which
    /// is optimistic against the live row). Returns the new state, nil on
    /// failure.
    func setPinned(_ pinned: Bool) async -> Bool? {
        errorMessage = nil
        do {
            _ = pinned
                ? try await api.pinTask(id: taskId)
                : try await api.unpinTask(id: taskId)
            return pinned
        } catch {
            errorMessage = Self.friendlyError(error)
            return nil
        }
    }

    /// Words of a save that did not get to the server, and the text they were made from. They open
    /// again with the next Edit of the field.
    private(set) var unsaved: [TaskFieldEdit.Field: (text: String, from: String)] = [:]
    /// The version the server gave a text of ours (it can store another one: a masked secret).
    private var stored: [TaskFieldEdit.Field: (text: String, version: String)] = [:]
    /// Saves go one after the other: the second is made from the first.
    private(set) var lastSave: Task<Void, Never>?

    private func text(_ field: TaskFieldEdit.Field) -> String {
        (field == .description ? detail?.description : detail?.note) ?? ""
    }

    private func show(_ field: TaskFieldEdit.Field, _ text: String) {
        guard let d = detail else { return }
        detail = field == .description ? Self.withField(d, description: text) : Self.withField(d, note: text)
    }

    /// An edit of the field as it is now. Words a failed save left are in it: alone while the task's
    /// text is still the one they were made from, else with that text under them.
    func edit(_ field: TaskFieldEdit.Field) -> TaskFieldEdit {
        let now = text(field)
        guard let kept = unsaved[field] else { return TaskFieldEdit(field: field, text: now, from: now) }
        return TaskFieldEdit(field: field, text: kept.from == now ? kept.text : TextVersion.both(kept.text, now), from: now)
    }

    /// Replace the description or the whole note, made from the text `from`. Optimistic: the readback
    /// text swaps instantly and the editor closes. A failure puts the text back and keeps the words;
    /// a text changed elsewhere meanwhile is shown, never written over.
    func save(_ field: TaskFieldEdit.Field, _ content: String, from: String) {
        let original = text(field)
        show(field, content)
        errorMessage = nil
        unsaved[field] = nil
        let before = lastSave
        lastSave = Task {
            await before?.value
            let version = stored[field].flatMap { $0.text == from ? $0.version : nil } ?? TextVersion.of(from)
            do {
                let landed = try await api.setTaskField(id: taskId, field: field.rawValue, content: content, expectedHash: version)
                stored[field] = landed.map { (content, $0) }
                unsaved[field] = nil
            } catch {
                unsaved[field] = (content, from)
                if let theirs = TextVersion.theirs(error) {
                    show(field, theirs)
                    errorMessage = "Not saved: the \(field.rawValue) was changed elsewhere while you wrote. Your words are kept. Edit shows both texts."
                } else {
                    show(field, original)
                    errorMessage = "\(Self.friendlyError(error)) Your words are kept. Edit shows them."
                }
            }
        }
    }

    /// Delete. Returns true when the task is gone (caller dismisses). A 409
    /// with active sessions sets `deleteNeedsForce` for the confirm dialog.
    /// (TaskDetailExtras prefers TasksStore.deleteTask — optimistic against
    /// the live list; this stays as the out-of-projection fallback.)
    func delete(force: Bool = false) async -> Bool {
        guard !acting else { return false }
        acting = true
        errorMessage = nil
        defer { acting = false }
        do {
            try await api.deleteTask(id: taskId, force: force)
            return true
        } catch let error as APIError where error.isConflict {
            // The envelope's active_session_ids extra isn't decoded (frozen
            // decode path) — the message names the sessions; count is enough.
            deleteNeedsForce = [error.localizedDescription]
            return false
        } catch {
            errorMessage = Self.friendlyError(error)
            return false
        }
    }

    static func friendlyError(_ error: Error) -> String {
        guard let apiError = error as? APIError else { return error.localizedDescription }
        switch apiError.code {
        case "not_found": return "This task no longer exists on the server."
        case "conflict": return apiError.localizedDescription
        default: return apiError.localizedDescription
        }
    }
}
