import ActivityKit
import SwiftUI
import WorthnookKit

@MainActor
enum ShoppingGlance {
    typealias Glance = Activity<ShoppingActivity>

    static func start(categoryId: String, app: AppModel) async throws {
        guard let session = app.session else { throw APIError.signedOut }
        let launch = try await app.client.bootstrap()
        guard let row = launch.budget.category(categoryId) else { throw APIError.notFound("This category is no longer available.") }
        await stop()
        guard !Task.isCancelled, app.session == session, !app.appLockEnabled else { return }
        let attributes = ShoppingActivity(categoryId: categoryId, generation: session.generation, month: launch.month)
        let state = ShoppingActivity.ContentState(row: row, money: launch.money, checked: .now)
        _ = try Glance.request(attributes: attributes, content: .init(state: state, staleDate: .now.addingTimeInterval(900)))
    }

    static func refresh(_ launch: Bootstrap, session: Session, checked: Date) async {
        for item in Glance.activities {
            let info = item.attributes
            guard info.generation == session.generation, info.month == launch.month,
                  let row = launch.budget.category(info.categoryId) else {
                await item.end(nil, dismissalPolicy: .immediate)
                continue
            }
            guard checked > item.content.state.checked else { continue }
            let state = ShoppingActivity.ContentState(row: row, money: launch.money, checked: checked)
            await item.update(.init(state: state, staleDate: checked.addingTimeInterval(900)))
        }
    }

    static func stop() async {
        for item in Glance.activities { await item.end(nil, dismissalPolicy: .immediate) }
    }
}

struct ShoppingButton: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @State private var active = false
    @State private var busy = false
    @State private var error: String?
    let categoryId: String

    var body: some View {
        if !app.appLockEnabled && ActivityAuthorizationInfo().areActivitiesEnabled {
            Button {
                guard !busy else { return }
                busy = true
                Task {
                    defer { busy = false; update() }
                    do {
                        if active { await ShoppingGlance.stop() }
                        else { try await ShoppingGlance.start(categoryId: categoryId, app: app) }
                        error = nil
                    } catch {
                        self.error = (error as? APIError)?.message ?? "Couldn’t start the Live Activity."
                    }
                }
            } label: {
                Label(active ? "Stop showing balance" : "Show balance on Lock Screen", systemImage: active ? "stop.circle" : "lock.rectangle")
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .disabled(busy)
            .accessibilityIdentifier("plan.shopping")
            .onChange(of: phase, initial: true) { update() }
            if let error { Text(error).foregroundStyle(Tokens.destructive) }
        }
    }

    private func update() {
        active = ShoppingGlance.Glance.activities.contains { $0.attributes.categoryId == categoryId }
    }
}
