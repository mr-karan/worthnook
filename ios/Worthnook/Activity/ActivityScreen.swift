import SwiftUI
import WorthnookKit

/// What narrows the list: all rows, the ones missing a category, or one account.
enum ActivityFilter: Hashable {
    case all, uncategorised, account(String)
}

struct ActivityScreen: View {
    @Environment(AppModel.self) private var app
    @State private var query = ""
    @State private var filter: ActivityFilter = .all
    @State private var rows: [WorthnookKit.Transaction] = []
    @State private var nextCursor: String?
    @State private var loadedKey: LoadKey?
    @State private var revision = 0
    @State private var deleteError: String?
    @State private var state: LoadState<Bool> = .loading
    @State private var editing: WorthnookKit.Transaction?
    @State private var showingSettings = false

    private struct LoadKey: Hashable { let query: String; let filter: ActivityFilter; let revision: Int }

    private var key: LoadKey { LoadKey(query: query, filter: filter, revision: app.revision) }

    var body: some View {
        NavigationStack {
            list
                .background { DesignBackdrop() }
                .navigationTitle("Activity")
                .navigationBarTitleDisplayMode(.inline)
                .searchable(text: $query, prompt: "Payee or note")
                .safeAreaBar(edge: .top) { filterBar }
                .task(id: key) {
                    if loadedKey?.query != query || loadedKey?.filter != filter {
                        rows = []
                        nextCursor = nil
                        state = .loading
                    }
                    // Typing settles before the server is asked.
                    if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
                    guard !Task.isCancelled else { return }
                    await load(reset: true)
                }
                .refreshable {
                    await app.refresh()
                    await load(reset: true)
                }
                .alert("Transaction not deleted", isPresented: Binding(get: { deleteError != nil }, set: { if !$0 { deleteError = nil } })) {
                    Button("OK", role: .cancel) { deleteError = nil }
                } message: { Text(deleteError ?? "") }
                .sheet(item: $editing) { row in TransactionEditorSheet(row: row, money: app.money) }
                .sheet(isPresented: $showingSettings) { SettingsScreen() }
        }
    }

    @ViewBuilder private var list: some View {
        if case .failed(let failure) = state, rows.isEmpty {
            ScrollView {
                if failure == .unreachable {
                    UnreachableState(host: app.serverHost, retry: { Task { await load(reset: true) } }, changeServer: { showingSettings = true })
                } else {
                    EmptyStateView(symbol: "exclamationmark.triangle", title: failure.message, action: { Task { await load(reset: true) } })
                }
            }
        } else if case .loading = state, rows.isEmpty {
            List {
                ForEach(0..<8, id: \.self) { _ in
                    LedgerRow(title: "Payee placeholder", subtitle: "Category · Account", minor: 123_456).ledgerListRow()
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .redacted(reason: .placeholder)
        } else if rows.isEmpty {
            ScrollView {
                EmptyStateView(symbol: query.isEmpty ? "tray" : "magnifyingglass",
                               title: query.isEmpty ? (filter == .uncategorised ? "Every row has a category." : "No transactions yet.") : "Nothing matches “\(query)”.",
                               hint: query.isEmpty && filter == .all ? "Log one from the bar below." : nil)
            }
        } else {
            List {
                ForEach(days, id: \.date) { day in
                    Section {
                        ForEach(day.rows) { row in
                            Button { editing = row } label: {
                                TransactionRow(row: row, categories: app.categories, groups: app.groups, accounts: app.accounts,
                                               detail: accountName(row.accountId))
                            }
                            .buttonStyle(.plain)
                            .ledgerListRow()
                            .accessibilityIdentifier("activity.row")
                            .swipeActions(edge: .trailing) {
                                Button("Delete", systemImage: "trash", role: .destructive) { Task { await delete(row) } }
                            }
                        }
                    } header: {
                        ListSectionHeader(title: HumanDate.label(day.date, today: app.today, timezone: app.timezone))
                    }
                }
                if let failure = state.failure {
                    Button("\(failure.message) Retry") { Task { await load(reset: nextCursor == nil) } }
                } else if let nextCursor {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                        .task(id: nextCursor) { await load(reset: false) }
                }
            }
            .listStyle(.plain)
            .listRowSeparatorTint(Tokens.border)
            .scrollContentBackground(.hidden)
        }
    }

    private var filterBar: some View {
        HStack {
            Menu {
                Picker("Show", selection: $filter) {
                    Text("All accounts").tag(ActivityFilter.all)
                    Text("Uncategorized").tag(ActivityFilter.uncategorised)
                    Section("Accounts") {
                        ForEach(app.accounts) { account in
                            Label(account.name, systemImage: account.kind.symbol).tag(ActivityFilter.account(account.id))
                        }
                    }
                }
            } label: {
                Label(filterTitle, systemImage: "line.3.horizontal.decrease.circle")
                    .font(Theme.Typography.bodyEmphasis)
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("activity.filter")
            Spacer()
            if filter != .all { Button("Clear") { filter = .all } }
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .background(Tokens.background)
        .sensoryFeedback(.selection, trigger: filter)
    }

    private var filterTitle: String {
        switch filter {
        case .all: "All accounts"
        case .uncategorised: "Uncategorized"
        case .account(let id): app.accounts.first { $0.id == id }?.name ?? "Choose account"
        }
    }

    private struct Day { let date: LedgerDate; var rows: [WorthnookKit.Transaction] }

    /// The server's order is newest first; consecutive rows of one date form a section.
    private var days: [Day] {
        var result: [Day] = []
        for row in rows {
            if result.last?.date == row.date { result[result.count - 1].rows.append(row) }
            else { result.append(Day(date: row.date, rows: [row])) }
        }
        return result
    }

    private func accountName(_ id: String) -> String { app.accounts.first { $0.id == id }?.name ?? "Closed account" }

    private func load(reset: Bool) async {
        var search = SearchQuery()
        search.query = query.trimmingCharacters(in: .whitespaces)
        search.limit = 50
        switch filter {
        case .all: break
        case .uncategorised: search.uncategorised = true
        case .account(let id): search.accountIds = [id]
        }
        if reset {
            revision += 1
            nextCursor = nil
            if rows.isEmpty { state = .loading }
        } else {
            guard let nextCursor, loadedKey == key else { return }
            search.cursor = nextCursor
        }
        let expected = key
        let request = revision
        do {
            let page = try await app.client.search(search)
            guard !Task.isCancelled, expected == key, revision == request, search.cursor == nextCursor else { return }
            loadedKey = expected
            if reset { rows = page.transactions } else { rows.append(contentsOf: page.transactions) }
            nextCursor = page.nextCursor
            state = .loaded(true, fetchedAt: Date(), stale: false)
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, expected == key, revision == request else { return }
            state = .failed((error as? APIError) ?? .unreachable)
        }
    }

    private func delete(_ row: WorthnookKit.Transaction) async {
        do {
            try await app.client.deleteTransaction(row.id)
            rows.removeAll { $0.id == row.id || ($0.transferGroupId != nil && $0.transferGroupId == row.transferGroupId) }
            await app.changed()
        } catch {
            deleteError = AppModel.message(for: error)
        }
    }
}
