import Foundation
import Observation
import WorthnookKit

/// Every write returns the server's refreshed plan, which replaces this one whole; nothing is projected on the phone.
@MainActor @Observable final class PlanModel {
    private(set) var state: LoadState<BudgetPlan> = .loading
    @ObservationIgnored private var loadID = 0
    private(set) var writing = false
    private(set) var writeCount = 0
    var error: String?
    var requestedMonth: String?

    var plan: BudgetPlan? { state.value }

    func load(_ app: AppModel) async {
        loadID += 1
        guard let month = requestedMonth, month != app.bootstrap?.month else {
            switch app.launch {
            case .loading: state = .loading
            case .failed(let error): state = .failed(error)
            case .loaded(let launch, let at, let stale): state = .loaded(launch.budget, fetchedAt: at, stale: stale)
            }
            return
        }
        let client = app.client
        let id = loadID
        await CachedLoader(client: client).load(
            path: "budget/plan", query: [URLQueryItem(name: "month", value: month)], showCached: plan == nil,
            refresh: { try await client.budgetPlan(month: month) }
        ) { [weak self] next in
            guard let self, self.loadID == id, self.requestedMonth == month else { return }
            self.state = self.state.replaced(by: next)
        }
    }

    func reload(_ app: AppModel) async {
        if requestedMonth == nil || requestedMonth == app.bootstrap?.month { await app.refresh() }
        else { await load(app) }
    }

    func step(by months: Int) {
        guard !writing, let month = plan?.month, let next = BudgetMonth.adding(months, to: month) else { return }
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
            loadID += 1
            if plan?.month == fresh.month { state = .loaded(fresh, fetchedAt: Date(), stale: false) }
            writeCount += 1
            return true
        } catch {
            self.error = AppModel.message(for: error)
            return false
        }
    }
}
