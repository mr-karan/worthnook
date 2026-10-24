import SwiftUI
import WorthnookKit

/// Home answers, in order: am I OK this month, what needs me, where did the money go, what did I spend, the big picture.
/// Every figure is the server's (`/standing`, `/budget/plan`, `/transactions/search`); the screen orders and words them and adds nothing.
struct HomeScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    let openPlan: () -> Void
    let openLog: () -> Void
    let openImport: () -> Void
    let openActivity: () -> Void
    let openBankMessages: () -> Void
    @State private var standingState: LoadState<Standing> = .loading
    @State private var planState: LoadState<BudgetPlan> = .loading
    /// Nil until the first read answers; empty hides the block.
    @State private var recent: [WorthnookKit.Transaction]?
    @State private var categories: [WorthnookKit.Category] = []
    @State private var groups: [CategoryGroup] = []
    @State private var accounts: [Account] = []
    @State private var showingSettings = false
    @State private var showingCaptureSetup = false
    // Buttons push routes: a NavigationLink around a combined row exposes no button to VoiceOver or UI tests.
    @State private var path: [HomeRoute] = []

    // The system's month symbols depend on locale data and can come back as "M10".
    private static let monthNames = ["January", "February", "March", "April", "May", "June", "July",
                                     "August", "September", "October", "November", "December"]
    private static let categoryLimit = 5
    private static let recentLimit = 5
    private static let sectionSpacing: CGFloat = 36

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: Self.sectionSpacing) {
                    if let fetchedAt = [standingState.staleAt, planState.staleAt].compactMap({ $0 }).min() {
                        StaleBanner(fetchedAt: fetchedAt)
                    }
                    if let standing = standingState.value {
                        if !standing.setup.isComplete { firstRun(standing.setup) }
                        // With no account every figure is a zero that means nothing.
                        if standing.setup.hasAccount {
                            thisMonth(standing)
                            attention(standing)
                            // Later blocks hold their place while they load, so a row never moves under a finger.
                            if let plan = planState.value { categorySection(plan) }
                            else if planState.failure == nil { placeholderSection("Left in your categories") }
                            if let recent { if !recent.isEmpty { recentSection(recent, today: standing.today) } }
                            else { placeholderSection("Recent") }
                            bigPicture(standing)
                        }
                    } else if let failure = standingState.failure {
                        EmptyStateView(symbol: "wifi.exclamationmark", title: AppModel.message(for: failure),
                                       action: { Task { await load() } })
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
            .navigationTitle(title)
            // Never empty: a subtitle that arrives later grows the title and pushes every row down.
            .navigationSubtitle(standingState.value.map(monthLine) ?? " ")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gear") { showingSettings = true }
                }
            }
            .sheet(isPresented: $showingSettings) { SettingsScreen() }
            .sheet(isPresented: $showingCaptureSetup) { SettingsScreen(startsOnCapture: true) }
            .navigationDestination(for: HomeRoute.self) { route in
                switch route {
                case .spending: OverviewScreen()
                case .accounts: AccountsScreen()
                case .transaction(let id): TransactionDetailView(transactionID: id)
                }
            }
            .refreshable { await load() }
            .task { await load() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await load() } }
            }
        }
    }

    private var title: String {
        guard let month = standingState.value?.month ?? planState.value?.month,
              let number = Int(month.suffix(2)), (1...12).contains(number) else { return "Home" }
        return Self.monthNames[number - 1]
    }

    private var timezone: String { app.household?.timezone ?? "UTC" }

    /// The day count waits for the plan; the line itself is there from the first figure.
    private func monthLine(_ standing: Standing) -> String {
        let next = HumanDate.label(standing.nextSalaryDate, today: standing.today, timezone: timezone)
        guard let period = planState.value?.period else { return "Next month starts \(next)." }
        return "Day \(period.elapsedDays) of \(period.totalDays). Next month starts \(next)."
    }

    // MARK: This month

    private func thisMonth(_ standing: Standing) -> some View {
        SummarySection("This month", explanation: "What your plan still lets you spend.") {
            Button(action: openPlan) {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                    MoneyFigure(minor: standing.spending.leftCents)
                    Text("left to spend. \(app.money.format(standing.spending.spentCents)) spent so far.")
                        .font(Theme.Typography.heroCaption)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.vertical, Theme.Spacing.cardInner)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Opens Plan")
            .accessibilityIdentifier("home.leftToSpend")
            Rule()
            readyToAssign(standing.readyToAssign)
        }
    }

    private func readyToAssign(_ ready: Standing.ReadyToAssign) -> some View {
        let (title, detail, tone): (String, String, StatusTone) = switch ready.state {
        case .unassigned: ("Ready to Assign", "Give this money a job in Plan.", .onTrack)
        case .assigned: ("All money has a job", "Nothing is waiting to be assigned.", .neutral)
        case .overAssigned: ("Assigned more than you have", "Take money back from a category in Plan.", .over)
        }
        return Button(action: openPlan) {
            SummaryRow(title, subtitle: detail, chevron: true) {
                StatusPill(text: app.money.format(ready.cents), tone: tone)
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home.readyToAssign")
    }

    // MARK: Needs your attention

    private func attention(_ standing: Standing) -> some View {
        let actions = standing.actions
        let captureOff = GlanceWording.captureAttention(standing.capture)
        let empty = actions.overspent.categories.isEmpty && actions.underfunded.count == 0
            && actions.cardBills.isEmpty && actions.bankMessages.count == 0 && captureOff == nil
        return SummarySection("Needs your attention", explanation: "Fix these before they cost you.") {
            if empty {
                Text("Nothing needs you now.")
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.mutedForeground)
                    .frame(maxWidth: .infinity, minHeight: Theme.Spacing.rowMinHeight, alignment: .leading)
                Rule()
            }
            if let captureOff {
                Button { showingCaptureSetup = true } label: {
                    SummaryRow(captureOff.title, subtitle: captureOff.detail, chevron: true) { EmptyView() }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("home.captureOff")
            }
            if actions.bankMessages.count > 0 { bankMessagesRow(actions.bankMessages.count) }
            overspentRows(actions.overspent)
            if actions.underfunded.count > 0 {
                Button(action: openPlan) {
                    SummaryRow(actions.underfunded.count == 1 ? "1 target needs money" : "\(actions.underfunded.count) targets need money",
                               subtitle: "Assign it in Plan to stay on track.", chevron: true) {
                        StatusPill(text: app.money.format(actions.underfunded.cents), tone: .behind)
                    }
                }
                .buttonStyle(.plain)
            }
            ForEach(actions.cardBills) { bill in billRow(bill, today: standing.today) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.needsYou")
    }

    private func bankMessagesRow(_ count: Int) -> some View {
        Button(action: openBankMessages) {
            SummaryRow(count == 1 ? "1 bank message to add" : "\(count) bank messages to add",
                       subtitle: count == 1 ? "Worthnook could not book it. Check it and add it." : "Worthnook could not book them. Check them and add them.",
                       chevron: true) { EmptyView() }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home.bankMessages")
    }

    @ViewBuilder private func overspentRows(_ overspent: Standing.Overspent) -> some View {
        if overspent.categories.count > 3 {
            Button(action: openPlan) {
                SummaryRow("\(overspent.categories.count) categories overspent", subtitle: "Cover them in Plan.", chevron: true) {
                    StatusPill(text: "\(app.money.format(overspent.cents)) over", tone: .over)
                }
            }
            .buttonStyle(.plain)
        } else {
            ForEach(overspent.categories, id: \.categoryId) { category in
                Button(action: openPlan) {
                    SummaryRow(category.name, subtitle: "Overspent. Cover it in Plan.", chevron: true) {
                        StatusPill(text: "\(app.money.format(-category.availableCents)) over", tone: .over)
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func billRow(_ bill: Standing.CardBill, today: LedgerDate) -> some View {
        let due = HumanDate.label(bill.dueDate, today: today, timezone: timezone)
        let (word, tone, detail): (String, StatusTone, String) = switch bill.state {
        case .overdue: ("Overdue", .over, "Was due \(due). \(app.money.format(bill.owedCents)) owed.")
        case .short: ("Short", .behind, "Due \(due). \(app.money.format(bill.shortCents)) of \(app.money.format(bill.owedCents)) not set aside.")
        case .covered: ("Covered", .onTrack, "Due \(due). \(app.money.format(bill.owedCents)) set aside.")
        case .notInPlan: ("Not in plan", .neutral, "Due \(due). \(app.money.format(bill.owedCents)) owed. This card is off budget.")
        }
        return SummaryRow("\(bill.name) bill", subtitle: detail) { StatusPill(text: word, tone: tone) }
    }

    // MARK: Left in your categories

    @ViewBuilder private func categorySection(_ plan: BudgetPlan) -> some View {
        // Each figure is the plan's own Available; nothing is summed here.
        let spent = plan.groups.flatMap(\.categories)
            .filter { !$0.isCreditCardPayment && $0.spendingCents > 0 }
            .sorted { $0.spendingCents > $1.spendingCents }
        // A category with nothing left is not a decision, so it gets one quiet line instead of a "0 left" pill.
        let rows = spent.filter { $0.availableCents != 0 }.prefix(Self.categoryLimit)
        let used = spent.filter { $0.availableCents == 0 }.map(\.categoryName)
        if !spent.isEmpty {
            SummarySection("Left in your categories", explanation: "Where you spent most this month, and what is left.") {
                ForEach(Array(rows)) { category in
                    Button(action: openPlan) {
                        SummaryRow(category.categoryName, subtitle: PlanWording(money: app.money).spendLine(category)
                                   ?? "\(app.money.format(category.spendingCents)) spent", spend: category.spend) {
                            StatusPill(text: GlanceWording(money: app.money).left(category), tone: StatusTone(category))
                        }
                    }
                    .buttonStyle(.plain)
                }
                if !used.isEmpty {
                    Text("Nothing left: \(ListFormatter.localizedString(byJoining: used)).")
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, Theme.Spacing.cardInner)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Rule()
                }
                linkRow("Open Plan", action: openPlan)
            }
        }
    }

    // MARK: Recent

    private func recentSection(_ recent: [WorthnookKit.Transaction], today: LedgerDate) -> some View {
        SummarySection("Recent", explanation: "Your latest transactions, newest first.") {
            ForEach(recent) { row in
                Button { path.append(.transaction(row.id)) } label: {
                    VStack(spacing: 0) {
                        TransactionRow(row: row, categories: categories, groups: groups, accounts: accounts,
                                       detail: HumanDate.label(row.date, today: today, timezone: timezone))
                            .padding(.vertical, Theme.Spacing.grid)
                        Rule()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            linkRow("See all activity", action: openActivity)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.recent")
    }

    // MARK: Big picture

    private func bigPicture(_ standing: Standing) -> some View {
        let runway = standing.runway
        return SummarySection("Big picture", explanation: "How long your money lasts, and what you own.") {
            if let months = runway.months {
                SummaryRow("Cash lasts", subtitle: runway.averageMonthlySpendingCents.map {
                    "Bank and cash money, at your average spending of \(app.money.format($0)) a month."
                }) { RowFigure(runwayText(months)) }
            } else {
                SummaryRow("Cash lasts", subtitle: "Shows after one full month of spending.") { RowFigure("–") }
            }
            Button { path.append(.accounts) } label: {
                SummaryRow("Net position", subtitle: "What you own minus what you owe, loans included.", chevron: true) {
                    RowFigure(app.money.format(standing.netPosition.netCents))
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens your accounts")
            .accessibilityIdentifier("home.accounts")
            if let days = runway.ageOfMoneyDays {
                SummaryRow("Age of money", subtitle: "How long money waits between arriving and being spent.") {
                    RowFigure(days == 1 ? "1 day" : "\(days) days")
                }
            }
            Button { path.append(.spending) } label: {
                SummaryRow("Spending details", subtitle: "Where the money went, by category and month.", chevron: true) { EmptyView() }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home.spendingDetails")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.bigPicture")
    }

    // MARK: First run

    private func firstRun(_ setup: Standing.Setup) -> some View {
        SummarySection("First steps", explanation: "Do these three steps. Then Home shows where your money stands.") {
            ForEach(Standing.Setup.Step.allCases, id: \.self) { step in
                firstRunStep(step, done: setup.isDone(step), current: setup.currentStep == step)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.firstRun")
    }

    private func firstRunStep(_ step: Standing.Setup.Step, done: Bool, current: Bool) -> some View {
        let (title, detail): (String, String) = switch step {
        case .addAccounts: ("Add your accounts", "Add each bank, cash and card account with its balance today.")
        case .assignMoney: ("Give your money a job", "In Plan, assign your money to categories until Ready to Assign is zero.")
        case .logSpend: ("Log a spend or upload a statement", "Record one expense, or import a bank statement for an account.")
        }
        return VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
                Group {
                    if done {
                        Image(systemName: "checkmark").accessibilityLabel("Done")
                    } else {
                        Text("\(step.rawValue)").monospacedDigit().accessibilityHidden(true)
                    }
                }
                .font(Theme.Typography.bodyEmphasis)
                .foregroundStyle(Tokens.mutedForeground)
                .frame(width: 20, alignment: .leading)
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    Text(title).font(Theme.Typography.rowTitle)
                        .foregroundStyle(done ? Tokens.mutedForeground : Tokens.foreground)
                    Text(detail).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                    if !done { firstRunActions(step, current: current).padding(.top, Theme.Spacing.grid * 2) }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, Theme.Spacing.cardInner)
            Rule()
        }
    }

    @ViewBuilder private func firstRunActions(_ step: Standing.Setup.Step, current: Bool) -> some View {
        switch step {
        case .addAccounts:
            // The app has no add-account flow; accounts are a web task.
            VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                Text("Accounts are added in the web app.")
                    .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.foreground)
                if let url = app.serverURL {
                    firstRunButton(current: current) {
                        Link(destination: url.appendingPathComponent("app/accounts")) {
                            Label("Open the web app", systemImage: "arrow.up.right.square")
                        }
                    }
                }
            }
        case .assignMoney:
            firstRunButton(current: current) { Button("Open Plan", action: openPlan) }
        case .logSpend:
            HStack(spacing: Theme.Spacing.grid * 2) {
                firstRunButton(current: current) { Button("Log expense", action: openLog) }
                Button("Upload statement", action: openImport).buttonStyle(SecondaryButtonStyle())
            }
        }
    }

    @ViewBuilder private func firstRunButton<Content: View>(current: Bool, @ViewBuilder _ content: () -> Content) -> some View {
        if current { content().buttonStyle(PrimaryButtonStyle()) } else { content().buttonStyle(SecondaryButtonStyle()) }
    }

    // MARK: Pieces

    private func linkRow(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title).font(Theme.Typography.bodyEmphasis).foregroundStyle(Tokens.primary)
                Spacer()
                Image(systemName: "chevron.right").font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func runwayText(_ months: Double) -> String {
        months == 1 ? "1 month" : "\(months.formatted(.number.precision(.fractionLength(0...1)))) months"
    }

    private func placeholderSection(_ title: String) -> some View {
        SummarySection(title, explanation: "Loading.") {
            ForEach(0..<Self.categoryLimit, id: \.self) { _ in
                SummaryRow("Category placeholder", subtitle: "₹00,000.00 spent") { RowFigure("₹00,000.00 left") }
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityHidden(true)
    }

    /// The first two blocks at their real size, so Home does not reflow when the figures arrive.
    private var placeholder: some View {
        VStack(alignment: .leading, spacing: Self.sectionSpacing) {
            SummarySection("This month", explanation: "What your plan still lets you spend.") {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                    MoneyFigure(minor: 0)
                    Text("left to spend. ₹0,00,000.00 spent so far.").font(Theme.Typography.heroCaption)
                }
                .padding(.vertical, Theme.Spacing.cardInner)
                Rule()
                SummaryRow("Ready to Assign", subtitle: "Give this money a job in Plan.", chevron: true) { RowFigure("₹0,00,000.00") }
            }
            SummarySection("Needs your attention", explanation: "Fix these before they cost you.") {
                SummaryRow("Placeholder row", subtitle: "Placeholder subtitle") { RowFigure("₹00,000.00") }
                SummaryRow("Placeholder row", subtitle: "Placeholder subtitle") { RowFigure("₹00,000.00") }
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityHidden(true)
    }

    private func load() async {
        let client = app.client
        let app = app
        let loader = CachedLoader(client: client)
        // A fresh read, never a cached one, reschedules reminders and Spotlight.
        async let standing: Void = loader.load(path: "standing", refresh: {
            let fresh = try await client.standing()
            await app.standingArrived(fresh, from: client)
            return fresh
        }) { state in
            standingState = state
        }
        async let plan: Void = loader.load(path: "budget/plan", refresh: {
            let fresh = try await client.budgetPlan()
            await app.planArrived(fresh, from: client)
            return fresh
        }) { state in
            planState = state
        }
        async let latest: Void = loadRecent()
        _ = await (standing, plan, latest)
    }

    private func loadRecent() async {
        var query = SearchQuery()
        query.limit = Self.recentLimit
        do {
            async let page = app.client.search(query)
            async let categoryList = app.client.categories()
            async let groupList = app.client.categoryGroups()
            async let accountList = app.client.accounts()
            let (rows, names, kinds, owned) = try await (page, categoryList, groupList, accountList)
            categories = names; groups = kinds; accounts = owned; recent = rows.transactions
        } catch {
            // Recent is a convenience: a failed read hides the block rather than holding a placeholder.
            if recent == nil { recent = [] }
        }
    }
}

enum HomeRoute: Hashable {
    case spending
    case accounts
    case transaction(String)
}
