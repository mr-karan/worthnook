import SwiftUI
import WorthnookKit

/// This month's fixed bills as the server summarised them in bootstrap; every figure and state is the server's.
struct BillsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var allBills: LoadState<BillList> = .loading
    @State private var editing: BillEditorRoute?
    @State private var paying: Set<String> = []
    /// One retry key per occurrence, kept until the server answers, so a lost reply never books a second payment.
    @State private var retryKeys: [String: UUID] = [:]
    @State private var error: String?
    @State private var paidFeedback = 0
    @State private var showingSettings = false

    var body: some View {
        NavigationStack {
            content
                .background { DesignBackdrop() }
                .navigationTitle("Bills")
                .navigationBarTitleDisplayMode(.large)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Add bill", systemImage: "plus") { editing = BillEditorRoute(bill: nil) }
                            .disabled(app.accounts.isEmpty)
                            .accessibilityIdentifier("bills.add")
                    }
                }
                .refreshable {
                    await app.refresh()
                    await loadAll()
                }
                .task(id: app.revision) { await loadAll() }
                .sheet(item: $editing) { route in BillEditorSheet(bill: route.bill) }
                .sheet(isPresented: $showingSettings) { SettingsScreen() }
                .sensoryFeedback(.success, trigger: paidFeedback)
                .alert("Bill not marked paid", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                    Button("OK", role: .cancel) { error = nil }
                } message: { Text(error ?? "") }
        }
    }

    @ViewBuilder private var content: some View {
        if let launch = app.bootstrap {
            list(launch.bills)
        } else if let failure = app.launch.failure {
            ScrollView {
                if failure == .unreachable {
                    UnreachableState(host: app.serverHost, retry: { Task { await app.refresh() } }, changeServer: { showingSettings = true })
                } else {
                    EmptyStateView(symbol: "exclamationmark.triangle", title: failure.message, action: { Task { await app.refresh() } })
                }
            }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func list(_ summary: BillsSummary) -> some View {
        List {
            if let fetchedAt = app.launch.staleAt {
                StaleBanner(fetchedAt: fetchedAt).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            }
            BillsHero(summary: summary)
                .listRowInsets(EdgeInsets(top: Theme.Spacing.grid, leading: Theme.Spacing.gutter, bottom: Theme.Spacing.cardInner, trailing: Theme.Spacing.gutter))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            if summary.dueSoon.isEmpty && summary.upcoming.isEmpty && summary.paidThisMonth.isEmpty && (allBills.value?.bills ?? []).isEmpty {
                EmptyStateView(symbol: "calendar.badge.plus", title: "No bills yet",
                               hint: "Add rent, subscriptions and EMIs to see what each month asks for and get a reminder before each is due.",
                               action: app.accounts.isEmpty ? nil : { editing = BillEditorRoute(bill: nil) }, actionTitle: "Add a bill")
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
            if !summary.dueSoon.isEmpty {
                Section {
                    ForEach(summary.dueSoon) { due in
                        DueBillRow(due: due, paying: paying.contains(due.id), markPaid: { Task { await markPaid(due) } })
                            .ledgerListRow()
                            .contentShape(Rectangle())
                            .onTapGesture { editing = BillEditorRoute(bill: due.bill) }
                    }
                } header: { ListSectionHeader(title: "Due soon", detail: app.money.format(summary.totals.overdueCents + summary.totals.dueSoonCents)) }
            }
            if !summary.upcoming.isEmpty {
                Section {
                    ForEach(summary.upcoming) { due in
                        DueBillRow(due: due, paying: paying.contains(due.id), markPaid: { Task { await markPaid(due) } })
                            .ledgerListRow()
                            .contentShape(Rectangle())
                            .onTapGesture { editing = BillEditorRoute(bill: due.bill) }
                    }
                } header: { ListSectionHeader(title: "Upcoming", detail: app.money.format(summary.totals.upcomingCents)) }
            }
            if !summary.paidThisMonth.isEmpty {
                Section {
                    ForEach(summary.paidThisMonth) { paid in
                        SummaryRow(paid.bill.name, subtitle: "Paid \(HumanDate.label(paid.paidDate, today: app.today, timezone: app.timezone)) · \(paid.accountName)") {
                            HStack(spacing: Theme.Spacing.grid * 2) {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(Tokens.positive).accessibilityHidden(true)
                                RowFigure(app.money.format(paid.paidAmountCents))
                            }
                        }
                        .ledgerListRow()
                        .listRowSeparator(.hidden)
                    }
                } header: { ListSectionHeader(title: "Paid this month", detail: app.money.format(summary.totals.paidCents)) }
            }
            if let bills = allBills.value?.bills, !bills.isEmpty {
                Section {
                    ForEach(bills) { bill in
                        Button { editing = BillEditorRoute(bill: bill) } label: {
                            SummaryRow(bill.name, subtitle: allBillsLine(bill), chevron: true) {
                                RowFigure(app.money.format(abs(bill.amountCents)))
                            }
                        }
                        .buttonStyle(.plain)
                        .ledgerListRow()
                        .listRowSeparator(.hidden)
                        .opacity(bill.active ? 1 : 0.6)
                    }
                } header: { ListSectionHeader(title: "All bills") }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .listRowSeparatorTint(Tokens.border)
    }

    private func allBillsLine(_ bill: Bill) -> String {
        guard bill.active else { return "Paused · \(bill.accountName)" }
        let next = "Next \(HumanDate.label(bill.nextDueDate, today: app.today, timezone: app.timezone))"
        return "\(bill.cadence.label) · \(next)\(bill.autopay ? " · Autopay" : "")"
    }

    private func loadAll() async {
        let client = app.client
        await CachedLoader(client: client).load(path: "bills", refresh: { BillList(bills: try await client.bills()) }) { state in
            allBills = allBills.replaced(by: state)
        }
    }

    private func markPaid(_ due: DueBill) async {
        guard !paying.contains(due.id) else { return }
        paying.insert(due.id)
        defer { paying.remove(due.id) }
        let key = retryKeys[due.id] ?? UUID()
        retryKeys[due.id] = key
        do {
            _ = try await app.client.markBillPaid(due.bill.id, retryKey: key)
            retryKeys[due.id] = nil
            paidFeedback += 1
            await app.changed()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}

struct BillEditorRoute: Identifiable {
    let id = UUID()
    let bill: Bill?
}

/// The `GET /bills` envelope, so a cached response decodes the same as a fresh one.
private struct BillList: Codable, Sendable { let bills: [Bill] }

/// The month's commitment in the deep teal panel, as Ready to Assign sits on Plan.
private struct BillsHero: View {
    @Environment(AppModel.self) private var app
    let summary: BillsSummary

    var body: some View {
        let owed = summary.totals.overdueCents + summary.totals.dueSoonCents + summary.totals.upcomingCents
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Eyebrow("Fixed bills · \(BudgetMonth.title(summary.month))", tint: Tokens.panelMuted)
                MoneyFigure(minor: summary.totals.committedCents, size: .header, tint: Tokens.panelForeground, minorTint: Tokens.panelMuted)
                Text(owed == 0 ? "Every bill this month is paid." : "\(app.money.format(owed)) still to pay this month.")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.panelMuted)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("bills.committed")
            if summary.totals.committedCents > 0 {
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Tokens.panelForeground.opacity(0.18))
                        Capsule().fill(Tokens.panelForeground)
                            .frame(width: proxy.size.width * CGFloat(summary.totals.paidCents) / CGFloat(summary.totals.committedCents))
                    }
                }
                .frame(height: 6)
                .accessibilityHidden(true)
                HStack {
                    figure("Paid", summary.totals.paidCents)
                    Spacer()
                    figure("Due soon", summary.totals.overdueCents + summary.totals.dueSoonCents)
                    Spacer()
                    figure("Later", summary.totals.upcomingCents)
                }
            }
        }
        .padding(Theme.Spacing.gutter)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.panel, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func figure(_ title: String, _ cents: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(Theme.Typography.helper).foregroundStyle(Tokens.panelMuted)
            Text(app.money.format(cents)).font(Theme.Typography.rowAmount).monospacedDigit().foregroundStyle(Tokens.panelForeground)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct DueBillRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let due: DueBill
    let paying: Bool
    let markPaid: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(due.bill.name).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                    Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(due.status == .overdue ? Tokens.destructive : Tokens.mutedForeground)
                }
                Spacer(minLength: Theme.Spacing.grid)
                RowFigure(app.money.format(due.amountCents))
            }
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid * 2))
                : AnyLayout(HStackLayout(spacing: Theme.Spacing.grid * 2))
            layout {
                coverage
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                Button(action: markPaid) {
                    HStack(spacing: Theme.Spacing.grid) {
                        if paying { ProgressView().controlSize(.small) } else { Image(systemName: "checkmark") }
                        Text("Mark paid")
                    }
                    .font(Theme.Typography.rowAmount)
                    .foregroundStyle(Tokens.primaryForeground)
                    .padding(.horizontal, Theme.Spacing.cardInner)
                    .frame(minHeight: 36)
                    .background(Tokens.primary, in: Capsule())
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(paying)
                .accessibilityIdentifier("bills.markPaid.\(due.bill.name)")
            }
        }
        .padding(.vertical, Theme.Spacing.grid * 2)
        .accessibilityElement(children: .contain)
    }

    private var subtitle: String {
        let when: String = switch due.daysUntilDue {
        case ..<(-1): "\(-due.daysUntilDue) days overdue"
        case -1: "1 day overdue"
        case 0: "Due today"
        case 1: "Due tomorrow"
        default: "Due \(HumanDate.label(due.dueDate, today: app.today, timezone: app.timezone))"
        }
        return "\(when) · \(due.accountName)\(due.bill.autopay ? " · Autopay" : "")"
    }

    @ViewBuilder private var coverage: some View {
        if due.bill.categoryId == nil {
            StatusPill(text: "No envelope", tone: .neutral)
        } else if due.covered {
            StatusPill(text: "Covered", tone: .onTrack, symbol: "checkmark")
                .accessibilityLabel("Covered by \(due.categoryName ?? "its category")")
        } else {
            StatusPill(text: "Short \(app.money.format(due.shortCents))", tone: due.status == .overdue ? .over : .behind)
                .accessibilityLabel("\(due.categoryName ?? "Its category") is short by \(app.money.format(due.shortCents))")
        }
    }
}
