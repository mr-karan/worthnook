import SwiftUI
import WorthnookKit

/// Every account's balance as the server holds it. The screen adds nothing up: a total is the server's figure.
struct AccountsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<AccountList> = .loading
    @State private var editing: AccountEditorRoute?
    @State private var showArchived = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 36) {
                if let fetchedAt = state.staleAt { StaleBanner(fetchedAt: fetchedAt) }
                if let list = state.value {
                    content(list.accounts)
                } else if let failure = state.failure {
                    EmptyStateView(symbol: "exclamationmark.triangle", title: failure.message, action: { Task { await load() } })
                } else {
                    SummarySection("Accounts", explanation: "Loading balances.") {
                        ForEach(0..<3, id: \.self) { _ in SummaryRow("Account placeholder") { RowFigure(app.money.format(0)) } }
                    }
                    .redacted(reason: .placeholder)
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.grid)
            .padding(.bottom, Theme.Spacing.group)
        }
        .background { DesignBackdrop() }
        .navigationTitle("Accounts")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Reconcile", systemImage: "checkmark.seal") {
                    ForEach(app.accounts) { account in
                        NavigationLink(account.name) { AccountReviewScreen(account: account) }
                    }
                }
                .disabled(app.accounts.isEmpty)
                .accessibilityIdentifier("accounts.reconcile")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Add account", systemImage: "plus") { editing = AccountEditorRoute(account: nil) }
                    .accessibilityIdentifier("accounts.add")
            }
        }
        .refreshable { await load() }
        .task(id: app.revision) { await load() }
        .sheet(item: $editing) { route in AccountEditorSheet(account: route.account) }
    }

    @ViewBuilder private func content(_ accounts: [Account]) -> some View {
        let open = accounts.filter { !$0.archived }
        let archived = accounts.filter(\.archived)
        if open.isEmpty {
            EmptyStateView(symbol: "building.columns", title: "No accounts yet",
                           hint: "Add the bank accounts, cards and cash you spend from.",
                           action: { editing = AccountEditorRoute(account: nil) }, actionTitle: "Add an account")
        }
        ForEach(AccountSection.allCases, id: \.self) { section in
            let members = open.filter { section.holds($0.kind) }
            if !members.isEmpty {
                SummarySection(section.title, explanation: section.explanation) {
                    ForEach(members) { row($0) }
                }
            }
        }
        if !archived.isEmpty {
            DisclosureGroup(isExpanded: $showArchived) {
                VStack(spacing: 0) { ForEach(archived) { row($0) } }
            } label: {
                Eyebrow("Archived · \(archived.count)")
            }
            .tint(Tokens.mutedForeground)
        }
    }

    private func row(_ account: Account) -> some View {
        Button { editing = AccountEditorRoute(account: account) } label: {
            SummaryRow(account.name, subtitle: subtitle(account), chevron: true) {
                RowFigure(app.money.format(account.balanceCents))
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("accounts.row.\(account.name)")
    }

    private func subtitle(_ account: Account) -> String {
        var parts = [account.kind.label]
        if let last4 = account.last4 { parts.append("•••• \(last4)") }
        if account.kind == .creditCard, let due = account.paymentDueDay { parts.append("due the \(PlanWording.ordinal(due))") }
        if account.unclearedBalanceCents != 0 { parts.append("\(app.money.format(account.unclearedBalanceCents)) uncleared") }
        return parts.joined(separator: " · ")
    }

    private func load() async {
        let client = app.client
        await CachedLoader(client: client).load(path: "accounts", refresh: { AccountList(accounts: try await client.accounts()) }) { state = state.replaced(by: $0) }
    }
}

struct AccountEditorRoute: Identifiable {
    let id = UUID()
    let account: Account?
}

/// The `GET /accounts` envelope, so a cached response decodes the same as a fresh one.
private struct AccountList: Codable, Sendable { let accounts: [Account] }

private enum AccountSection: CaseIterable {
    case cash, cards

    func holds(_ kind: AccountKind) -> Bool { (kind == .creditCard) == (self == .cards) }

    var title: String { self == .cash ? "Cash" : "Cards" }
    var explanation: String { self == .cash ? "Bank, wallet and cash money." : "What each card owes now; a negative balance is debt." }
}
