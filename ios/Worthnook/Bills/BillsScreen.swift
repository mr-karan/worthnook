import SwiftUI
import WorthnookKit

/// This month's fixed bills as the server summarised them in bootstrap; every figure and state is the server's.
struct BillsScreen: View {
    @Environment(AppModel.self) private var app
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
                        NavigationLink { CashFlowScreen() } label: {
                            Label("Cash flow", systemImage: "calendar")
                        }
                        .accessibilityIdentifier("bills.cashFlow")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Add bill", systemImage: "plus") { editing = BillEditorRoute(bill: nil) }
                            .disabled(app.accounts.isEmpty)
                            .accessibilityIdentifier("bills.add")
                    }
                }
                .refreshable { await app.refresh() }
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
            if summary.dueSoon.isEmpty && summary.upcoming.isEmpty && summary.paidThisMonth.isEmpty && summary.otherBills.isEmpty {
                EmptyStateView(symbol: "calendar.badge.plus", title: "No bills yet",
                               hint: app.accounts.isEmpty ? "Add an account first." : "Add rent or a subscription to see when it’s due.")
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
            if !summary.dueSoon.isEmpty {
                Section {
                    ForEach(summary.dueSoon, content: dueRow)
                } header: { ListSectionHeader(title: "Due soon", detail: app.money.format(summary.totals.overdueCents + summary.totals.dueSoonCents)) }
            }
            if !summary.upcoming.isEmpty {
                Section {
                    ForEach(summary.upcoming, content: dueRow)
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
                        .contentShape(Rectangle())
                        .onTapGesture { editing = BillEditorRoute(bill: paid.bill) }
                        .listRowSeparator(.hidden)
                    }
                } header: { ListSectionHeader(title: "Paid this month", detail: app.money.format(summary.totals.paidCents)) }
            }
            if !summary.otherBills.isEmpty {
                Section {
                    ForEach(summary.otherBills) { bill in
                        Button { editing = BillEditorRoute(bill: bill) } label: {
                            SummaryRow(bill.name, subtitle: scheduleLine(bill), chevron: true) {
                                RowFigure((bill.amountCents > 0 ? "+" : "") + app.money.format(abs(bill.amountCents)))
                            }
                        }
                        .buttonStyle(.plain)
                        .ledgerListRow()
                        .listRowSeparator(.hidden)
                        .opacity(bill.active ? 1 : 0.6)
                    }
                } header: { ListSectionHeader(title: "Other bills") }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .listRowSeparatorTint(Tokens.border)
    }

    private func dueRow(_ due: DueBill) -> some View {
        DueBillRow(due: due, paying: paying.contains(due.id)) { transactionId in
            Task { await markPaid(due, transactionId: transactionId) }
        }
        .ledgerListRow()
        .contentShape(Rectangle())
        .onTapGesture { editing = BillEditorRoute(bill: due.bill) }
    }

    private func scheduleLine(_ bill: Bill) -> String {
        guard bill.active else { return "Paused · \(bill.accountName)" }
        let next = "Next \(HumanDate.label(bill.nextDueDate, today: app.today, timezone: app.timezone))"
        return "\(bill.cadence.label) · \(next)\(bill.autopay ? " · Autopay" : "")"
    }

    private func markPaid(_ due: DueBill, transactionId: String?) async {
        guard !paying.contains(due.id) else { return }
        paying.insert(due.id)
        defer { paying.remove(due.id) }
        do {
            if let transactionId {
                _ = try await app.client.linkBillPayment(due.bill.id, dueDate: due.dueDate, transactionId: transactionId)
            } else {
                let key = retryKeys[due.id] ?? UUID()
                retryKeys[due.id] = key
                _ = try await app.client.markBillPaid(due.bill.id, dueDate: due.dueDate, retryKey: key)
            }
            retryKeys[due.id] = nil
            paidFeedback += 1
            await app.changed()
        } catch {
            if case APIError.conflict = error { await app.refresh() }
            self.error = AppModel.message(for: error)
        }
    }
}

struct BillEditorRoute: Identifiable {
    let id = UUID()
    let bill: Bill?
}

private struct BillsHero: View {
    @Environment(AppModel.self) private var app
    let summary: BillsSummary

    var body: some View {
        let totals = summary.totals
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Eyebrow("Left to pay · \(BudgetMonth.title(summary.month))", tint: Tokens.panelMuted)
            MoneyFigure(minor: totals.unpaidCents, size: .header, tint: Tokens.panelForeground, minorTint: Tokens.panelMuted)
            if totals.committedCents > 0 {
                ProgressView(value: Double(totals.paidCents), total: Double(totals.committedCents))
                    .tint(Tokens.panelForeground)
                    .padding(.vertical, Theme.Spacing.grid * 2)
                    .accessibilityHidden(true)
                Text("\(app.money.format(totals.paidCents)) paid of \(app.money.format(totals.committedCents))")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.panelMuted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("bills.unpaid")
        .padding(Theme.Spacing.gutter)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.panel, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}

private struct DueBillRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let due: DueBill
    let paying: Bool
    let markPaid: (String?) -> Void
    @State private var choosing = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            HStack(spacing: Theme.Spacing.cardInner) {
                if !typeSize.isAccessibilitySize {
                    VStack(spacing: 0) {
                        Text(due.dueDate.rawValue.suffix(2)).font(.title3.weight(.semibold)).monospacedDigit()
                        Text(HumanDate.monthLabel(due.dueDate))
                            .font(.caption)
                    }
                    .foregroundStyle(due.status == .overdue ? Tokens.destructive : Tokens.primary)
                    .frame(width: 42, height: 48)
                    .background(due.status == .overdue ? Tokens.moneyOutSoft : Tokens.moneyInSoft, in: .rect(cornerRadius: 12))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Due \(HumanDate.label(due.dueDate, today: app.today, timezone: app.timezone))")
                }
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
                if due.canMarkPaid {
                    let options = due.paymentOptions ?? []
                    Button {
                        if options.isEmpty { markPaid(nil) } else { choosing = true }
                    } label: {
                        HStack(spacing: Theme.Spacing.grid) {
                            if paying { ProgressView().controlSize(.small) } else { Image(systemName: "checkmark") }
                            Text(options.isEmpty ? "Mark paid" : "Review")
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
                    .confirmationDialog("Pay \(due.bill.name)", isPresented: $choosing, titleVisibility: .visible) {
                        ForEach(options) { option in
                            let when = HumanDate.label(option.date, today: app.today, timezone: app.timezone)
                            Button("Link \(app.money.format(-option.amountCents)) · \(when)") { markPaid(option.id) }
                        }
                        Button("Record new \(app.money.format(due.amountCents))") { markPaid(nil) }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("Choose an expense from \(due.accountName) you already logged or record a new one.")
                    }
                }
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
        default: typeSize.isAccessibilitySize ? "Due \(HumanDate.label(due.dueDate, today: app.today, timezone: app.timezone))" : "In \(due.daysUntilDue) days"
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
