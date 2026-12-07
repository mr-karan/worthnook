import Foundation
import Observation
import WorthnookKit

/// Every write returns the server's refreshed plan, which replaces this one whole; nothing is projected on the phone.
@MainActor @Observable final class PlanModel {
    private(set) var state: LoadState<BudgetPlan> = .loading
    private(set) var preview: AutoAssignPreview?
    private var previewMonth: String?
    private(set) var writing = false
    private(set) var writeCount = 0
    var error: String?
    var requestedMonth: String?

    var plan: BudgetPlan? { state.value }

    func load(_ client: APIClient) async {
        let month = requestedMonth
        await CachedLoader(client: client).load(
            path: "budget/plan", query: month.map { [URLQueryItem(name: "month", value: $0)] } ?? [],
            refresh: { try await client.budgetPlan(month: month) }
        ) { [weak self] next in
            guard let self else { return }
            self.state = self.state.replaced(by: next)
        }
        await loadPreview(client)
    }

    func step(by months: Int) {
        guard let month = plan?.month, let next = BudgetMonth.adding(months, to: month) else { return }
        requestedMonth = next
        // Another month's figures never stand in for this one's while it loads.
        state = .loading
    }

    @discardableResult
    func write(_ client: APIClient, _ action: @escaping @Sendable (APIClient) async throws -> BudgetPlan) async -> Bool {
        guard !writing else { return false }
        writing = true
        defer { writing = false }
        do {
            let fresh = try await action(client)
            state = .loaded(fresh, fetchedAt: Date(), stale: false)
            writeCount += 1
            await loadPreview(client)
            return true
        } catch {
            self.error = AppModel.message(for: error)
            return false
        }
    }

    private func loadPreview(_ client: APIClient) async {
        guard let month = plan?.month else { preview = nil; return }
        if previewMonth != month { preview = nil }
        let value = try? await client.autoAssignPreview(month: month)
        guard plan?.month == month else { return }
        preview = value
        previewMonth = month
    }
}
