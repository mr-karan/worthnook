import SwiftUI
import WorthnookKit

/// Every open account's balance as `GET /accounts` holds it, grouped as `server/src/accounts/kinds.ts` groups them.
/// The screen adds nothing: native balances never sum across accounts, and net position is the server's figure.
struct AccountsScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    @State private var accountsState: LoadState<AccountList> = .loading
    @State private var standingState: LoadState<Standing> = .loading
    @State private var showingSettings = false

    private static let sectionSpacing: CGFloat = 36

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Self.sectionSpacing) {
                if let fetchedAt = [accountsState.staleAt, standingState.staleAt].compactMap({ $0 }).min() {
                    StaleBanner(fetchedAt: fetchedAt)
                }
                if let list = accountsState.value {
                    content(list.accounts.filter { !$0.archived })
                } else if let failure = accountsState.failure {
                    if failure == .unreachable {
                        UnreachableState(host: app.serverURL?.host ?? "server",
                                         retry: { Task { await load() } },
                                         changeServer: { showingSettings = true })
                    } else {
                        EmptyStateView(symbol: "exclamationmark.triangle", title: AppModel.message(for: failure),
                                       action: { Task { await load() } })
                    }
                } else {
                    placeholder
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.grid)
            .padding(.bottom, Theme.Spacing.group)
        }
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.hard, for: .top)
        .background(DesignBackdrop())
        .navigationTitle("Accounts")
        .navigationSubtitle("Balances as the server holds them.")
        .navigationBarTitleDisplayMode(.large)
        .sheet(isPresented: $showingSettings) { SettingsScreen() }
        .refreshable { await load() }
        .task { await load() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await load() } }
        }
    }

    @ViewBuilder private func content(_ open: [Account]) -> some View {
        if open.isEmpty {
            EmptyStateView(symbol: "building.columns", title: "No open accounts", hint: "Add accounts in the web app.")
        } else {
            ForEach(AccountGroup.allCases, id: \.self) { group in
                let members = open.filter { AccountGroup($0.kind) == group }
                if !members.isEmpty {
                    SummarySection(group.title, explanation: group.explanation) {
                        ForEach(members) { account in row(account) }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("accounts.\(group.rawValue)")
                }
            }
        }
        SummarySection("Overall", explanation: "All accounts together, in the plan currency.") {
            if let standing = standingState.value {
                SummaryRow("Net position", subtitle: "What you own minus what you owe, loans included.") {
                    RowFigure(app.money.format(standing.netPosition.netCents))
                }
                .accessibilityIdentifier("accounts.netPosition")
            } else if standingState.failure != nil {
                SummaryRow("Net position", subtitle: "Could not load it. Pull to try again.") { RowFigure("–") }
            } else {
                SummaryRow("Net position", subtitle: "What you own minus what you owe, loans included.") {
                    RowFigure(app.money.format(0))
                }
                .redacted(reason: .placeholder)
            }
        }
    }

    private func row(_ account: Account) -> some View {
        let balance = nativeBalance(account)
        return SummaryRow(account.name, subtitle: subtitle(account) ?? balance.note) {
            RowFigure(balance.text)
        }
    }

    // Each balance is in its account's own currency, at the scale the server published for it.
    private func nativeBalance(_ account: Account) -> (text: String, note: String?) {
        guard let cents = account.balanceCents else { return ("–", "Balance unavailable.") }
        let code = account.currencyCode ?? app.money.currencyCode
        guard let digits = app.household?.minorDigits(for: code) else {
            return ("–", "The server did not publish the decimal places of \(code).")
        }
        return (MoneyFormatter(currencyCode: code, minorDigits: digits).format(cents), nil)
    }

    private func subtitle(_ account: Account) -> String? {
        guard account.kind == "credit_card", let standing = standingState.value,
              let bill = standing.actions.cardBills.first(where: { $0.accountId == account.id }) else { return nil }
        return "Bill due \(HumanDate.label(bill.dueDate, today: standing.today, timezone: app.household?.timezone ?? "UTC"))"
    }

    private var placeholder: some View {
        SummarySection("Cash", explanation: AccountGroup.cash.explanation) {
            ForEach(0..<4, id: \.self) { _ in
                SummaryRow("Account placeholder") { RowFigure(app.money.format(0)) }
            }
        }
        .redacted(reason: .placeholder)
    }

    private func load() async {
        let client = app.client
        let app = app
        let loader = CachedLoader(client: client)
        async let accounts: Void = loader.load(path: "accounts", refresh: {
            AccountList(accounts: try await client.accounts())
        }) { state in
            accountsState = state
        }
        async let standing: Void = loader.load(path: "standing", refresh: {
            let fresh = try await client.standing()
            await app.standingArrived(fresh, from: client)
            return fresh
        }) { state in
            standingState = state
        }
        _ = await (accounts, standing)
    }
}

/// The `GET /accounts` envelope, so a cached response decodes the same as a fresh one.
private struct AccountList: Codable, Sendable { let accounts: [Account] }

/// Mirrors `accountGroup()` in `server/src/accounts/kinds.ts`; loans and tracking share one section here.
private enum AccountGroup: String, CaseIterable {
    case cash, cards, loansAndTracking

    init(_ kind: String) {
        switch kind {
        case "credit_card": self = .cards
        case "loan", "asset", "liability": self = .loansAndTracking
        // The server and the web read an unknown kind as cash.
        default: self = .cash
        }
    }

    var title: String {
        switch self {
        case .cash: "Cash"
        case .cards: "Cards"
        case .loansAndTracking: "Loans and tracking"
        }
    }

    var explanation: String {
        switch self {
        case .cash: "Bank, wallet and cash money."
        case .cards: "What each card owes now."
        case .loansAndTracking: "Loans, and balances you update by hand."
        }
    }
}
