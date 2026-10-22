import SwiftUI
import WorthnookKit

/// Every figure is the server's (`/standing` and `/budget/plan`); the screen orders and labels them and adds nothing.
struct HomeScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    let openPlan: () -> Void
    let openLog: () -> Void
    let openImport: () -> Void
    @State private var standingState: LoadState<Standing> = .loading
    @State private var planState: LoadState<BudgetPlan> = .loading
    @State private var showingSettings = false

    // The system's month symbols depend on locale data and can come back as "M10".
    private static let monthNames = ["January", "February", "March", "April", "May", "June", "July",
                                     "August", "September", "October", "November", "December"]

    private static let categoryLimit = 5

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                    if let fetchedAt = [standingState.staleAt, planState.staleAt].compactMap({ $0 }).min() {
                        StaleBanner(fetchedAt: fetchedAt)
                    }
                    if let standing = standingState.value {
                        if !standing.setup.isComplete { firstRun(standing.setup) }
                        // With no account every figure is a zero that means nothing.
                        if standing.setup.hasAccount {
                            readyToAssign(standing)
                            needsYou(standing)
                            if let plan = planState.value { spending(plan) }
                            cardBills(standing)
                            position(standing)
                            NavigationLink(value: HomeRoute.spending) {
                                linkRow("Spending details")
                            }
                            .buttonStyle(.plain)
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
                .padding(.vertical, Theme.Spacing.cardInner)
            }
            .scrollContentBackground(.hidden)
            .scrollEdgeEffectStyle(.hard, for: .top)
            .background(DesignBackdrop())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gear") { showingSettings = true }
                }
            }
            .sheet(isPresented: $showingSettings) { SettingsScreen() }
            .navigationDestination(for: HomeRoute.self) { route in
                switch route {
                case .spending: OverviewScreen()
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

    private func firstRun(_ setup: Standing.Setup) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Text("First steps")
                    .font(Theme.Typography.sectionHeader)
                    .foregroundStyle(Tokens.foreground)
                    .accessibilityAddTraits(.isHeader)
                Text("Do these three steps. Then Home shows where your money stands.")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
            }
            .padding(.bottom, Theme.Spacing.cardInner)
            Rectangle().fill(Tokens.foreground.opacity(0.7)).frame(height: 1).accessibilityHidden(true)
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

    private func readyToAssign(_ standing: Standing) -> some View {
        let words: (hint: String, tint: Color) = switch standing.readyToAssign.state {
        case .unassigned: ("Give this money a job in Plan.", Tokens.foreground)
        case .assigned: ("All money has a job.", Tokens.foreground)
        case .overAssigned: ("Take money back from a category in Plan.", Tokens.destructive)
        }
        return Button(action: openPlan) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                Eyebrow(GlanceWording.readyToAssignLabel(standing.readyToAssign.state))
                MoneyFigure(minor: standing.readyToAssign.cents, tint: words.tint)
                Text(words.hint)
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens Plan")
        .accessibilityIdentifier("home.readyToAssign")
    }

    @ViewBuilder private func needsYou(_ standing: Standing) -> some View {
        let overspent = standing.actions.overspent
        if overspent.cents > 0 {
            VStack(alignment: .leading, spacing: 0) {
                Rule()
                Button(action: openPlan) {
                    statusRow(title: overspent.categories.count == 1
                                  ? overspent.categories[0].name : "\(overspent.categories.count) categories",
                              detail: "Overspent. Cover it in Plan.",
                              figure: app.money.format(overspent.cents))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("home.needsYou")
            }
        }
    }

    @ViewBuilder private func spending(_ plan: BudgetPlan) -> some View {
        // Each figure is the plan's own Available; nothing is summed here.
        let rows = plan.groups.flatMap(\.categories)
            .filter { !$0.isCreditCardPayment && $0.spendingCents > 0 }
            .sorted { $0.spendingCents > $1.spendingCents }
            .prefix(Self.categoryLimit)
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Left to spend", detail: nil)
                    .padding(.bottom, Theme.Spacing.grid * 2)
                ForEach(Array(rows)) { category in
                    Button(action: openPlan) { categoryRow(category) }
                        .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder private func cardBills(_ standing: Standing) -> some View {
        let bills = standing.actions.cardBills
        if !bills.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Card bills before payday", detail: nil)
                    .padding(.bottom, Theme.Spacing.grid * 2)
                ForEach(bills) { bill in billRow(bill, today: standing.today) }
            }
        }
    }

    private func position(_ standing: Standing) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            Rule()
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.gutter) {
                figure("Runway", standing.runway.months.map(runwayText) ?? "–")
                figure("Net position", app.money.format(standing.netPosition.netCents))
                if let days = standing.runway.ageOfMoneyDays { figure("Age of money", "\(days) days") }
            }
            .padding(.top, Theme.Spacing.grid)
        }
    }

    private func statusRow(title: String, detail: String, figure: String) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: Theme.Spacing.cardInner) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                    Text(detail).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                }
                Spacer(minLength: Theme.Spacing.grid)
                StatusPill(text: figure, tone: .over)
                Image(systemName: "chevron.right").font(Theme.Typography.helper)
                    .foregroundStyle(Tokens.mutedForeground).accessibilityHidden(true)
            }
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            Rule()
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func categoryRow(_ category: BudgetCategoryPlan) -> some View {
        return VStack(spacing: 0) {
            HStack(spacing: Theme.Spacing.cardInner) {
                Text(category.categoryName).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                Spacer(minLength: Theme.Spacing.grid)
                StatusPill(text: GlanceWording(money: app.money).left(category), tone: StatusTone(category))
            }
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            Rule()
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func billRow(_ bill: Standing.CardBill, today: LedgerDate) -> some View {
        let (word, tone): (String, StatusTone) = switch bill.state {
        case .overdue: ("Overdue", .over)
        case .short: ("Short", .behind)
        case .covered: ("Covered", .onTrack)
        case .notInPlan: ("Not in plan", .neutral)
        }
        let due = HumanDate.label(bill.dueDate, today: today, timezone: app.household?.timezone ?? "UTC")
        let detail = bill.state == .short
            ? "Due \(due) · \(app.money.format(bill.shortCents)) not set aside"
            : "Due \(due) · \(app.money.format(bill.owedCents))"
        return VStack(spacing: 0) {
            HStack(spacing: Theme.Spacing.cardInner) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(bill.name).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                    Text(detail)
                        .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                }
                Spacer(minLength: Theme.Spacing.grid)
                StatusPill(text: word, tone: tone)
            }
            .padding(.vertical, Theme.Spacing.grid * 2)
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            Rule()
        }
        .accessibilityElement(children: .combine)
    }

    private func figure(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Eyebrow(label)
            Text(value).font(Theme.Typography.rowAmount).foregroundStyle(Tokens.foreground)
        }
        .accessibilityElement(children: .combine)
    }

    private func linkRow(_ title: String) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(Theme.Typography.bodyEmphasis).foregroundStyle(Tokens.primary)
                Spacer()
                Image(systemName: "chevron.right").font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 48)
            Rule()
        }
        .contentShape(Rectangle())
    }

    private func runwayText(_ months: Double) -> String {
        months == 1 ? "1 month" : "\(months.formatted(.number.precision(.fractionLength(0...1)))) months"
    }

    private var placeholder: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.group) {
            Eyebrow("Ready to Assign")
            MoneyFigure(minor: 0).redacted(reason: .placeholder)
            ForEach(0..<4, id: \.self) { _ in
                Text("Category placeholder row").font(Theme.Typography.rowTitle).redacted(reason: .placeholder)
            }
        }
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
        _ = await (standing, plan)
    }
}

enum HomeRoute: Hashable {
    case spending
}
