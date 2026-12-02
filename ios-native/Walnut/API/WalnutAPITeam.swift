import Foundation

extension WalnutAPI {
    /// Release a worker from its leader (additive, 2026-10; server `src/web/routes/api-v1.ts`):
    /// PATCH `/tasks/:id` with `parent_task_id: ""`. The task keeps running on its own; its
    /// leader hears of it. Answers the updated row. The cloud companion answers 501
    /// `not_supported_cloud` (leaders and workers are set on the primary box only).
    func releaseFromLeader(id: String) async throws -> WalnutTask {
        struct Body: Encodable { let parent_task_id: String }
        let updated: TaskCreated = try await send("PATCH", "/tasks/\(escape(id))", body: Body(parent_task_id: ""))
        return updated.task
    }
}
