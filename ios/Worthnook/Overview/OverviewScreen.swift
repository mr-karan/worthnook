import Charts
import SwiftUI
import WorthnookKit

struct OverviewScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showingSettings = false
    @State private var asOf: LedgerDate?
    @State private var overviewState: LoadState<Overview> = .loading
    @State private var reportState: LoadState<PeriodReport> = .loading
    @State private var previousState: LoadState<PeriodReport> = .loading
    @State private var historyState: LoadState<[HistoryMonth]> = .loading
    private var overview: Overview? { overviewState.value }
    private var report: PeriodReport? { reportState.value }
    private var previousReport: PeriodReport? { previousState.value }
    private var history: [HistoryMonth]? { historyState.value }
    private var reportError: String? { reportState.failure.map(AppModel.message) }
    private var historyError: String? { historyState.failure.map(AppModel.message) }
    @State private var displayedPeriodKey: String?
    @State private var displayedWindow: String?
    @State private var selectedDay: Int?
    @State private var selectionHaptic = 0

    var body: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: Self.sectionSpacing) {
                    if let fetchedAt = [overviewState.staleAt, reportState.staleAt,
                                        previousState.staleAt, historyState.staleAt].compactMap({ $0 }).min() {
                        StaleBanner(fetchedAt: fetchedAt)
                    }
                    if let overview {
                        periodControls
                        spendingHero
                        whereItWent(overview)
                        lastSixMonths
                        if let report {
                            payees(report)
                            cumulativeChart(report)
                        } else if let reportError {
                            EmptyStateView(symbol: "chart.xyaxis.line", title: reportError)
                        }
                        flows(overview)
                    } else if let failure = overviewState.failure {
                        // Only a network fault is "can't reach"; anything else says what went wrong.
                        if failure == .unreachable {
                            UnreachableState(host: app.serverURL?.host ?? "server",
                                             retry: { Task { await load() } },
                                             changeServer: { showingSettings = true })
                        } else {
                            EmptyStateView(symbol: "exclamationmark.triangle", title: AppModel.message(for: failure),
                                           action: { Task { await load() } })
                        }
                    } else {
                        periodControls
                        spendingHero
                        categoryPlaceholder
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
            .navigationTitle("Spending")
            .navigationBarTitleDisplayMode(.large)
            .sheet(isPresented: $showingSettings) { SettingsScreen() }
            .task(id: asOf?.rawValue ?? "current") { await load() }
            .refreshable { await load() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await load() } }
            }
            .sensoryFeedback(.selection, trigger: selectionHaptic)
    }

    private static let sectionSpacing: CGFloat = 36
    private var timezone: String { app.household?.timezone ?? "UTC" }

    // MARK: Month and figure

    private var spendingHero: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                MoneyFigure(minor: overview?.flows.spendingCents ?? 0)
                    .redacted(reason: overview == nil ? .placeholder : [])
                Text(spentCaption)
                    .font(Theme.Typography.heroCaption)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityIdentifier("overview.spending")
            .accessibilityLabel(overview.map { "Spending, \(app.money.format($0.flows.spendingCents))" } ?? "Spending loading")
            if let comparisonText {
                Text(comparisonText)
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                    .redacted(reason: overview == nil ? .placeholder : [])
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // A month is finished once the household's today is past its last day.
    private var spentCaption: String {
        guard let period = overview?.period, let today = period.today, let end = period.cycleEnd,
              today.rawValue > end.rawValue else { return "spent so far" }
        return "spent"
    }

    // The server's own comparison; the phone only words its delta.
    private var comparisonText: String? {
        guard let comparison = overview?.comparison else { return "Comparison loading" }
        guard comparison.available, let delta = comparison.deltaCents else { return comparison.reason }
        return delta == 0 ? "Same as last month." : "\(app.money.format(abs(delta))) \(delta < 0 ? "less" : "more") than last month."
    }

    private var periodControls: some View {
        GlassEffectContainer(spacing: Theme.Spacing.grid * 2) {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    periodLabel
                    HStack {
                        previousPeriodButton
                        Spacer(minLength: Theme.Spacing.grid)
                        nextPeriodButton
                    }
                }
            } else {
                HStack(spacing: Theme.Spacing.cardInner) {
                    previousPeriodButton
                    Spacer(minLength: Theme.Spacing.grid)
                    periodLabel
                    Spacer(minLength: Theme.Spacing.grid)
                    nextPeriodButton
                }
            }
        }
        .foregroundStyle(Tokens.foreground)
    }

    private var periodLabel: some View {
        VStack(spacing: Theme.Spacing.grid) {
            if let period = overview?.period {
                if let end = period.cycleEnd {
                    Text(HumanDate.range(period.startDate, end, timezone: timezone))
                        .font(Theme.Typography.sectionHeader)
                        .accessibilityIdentifier("overview.monthRange")
                } else {
                    Text("Month dates unavailable").font(Theme.Typography.sectionHeader)
                }
                Text("Through \(HumanDate.range(period.endDate, period.endDate, timezone: timezone))")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .accessibilityIdentifier("overview.throughDate")
            } else {
                Text("Month loading").font(Theme.Typography.sectionHeader)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var previousPeriodButton: some View {
        Button { asOf = overview?.period.previousAsOf; selectionHaptic += 1 } label: {
            Image(systemName: "chevron.left").frame(minWidth: 20, minHeight: 20)
        }
        .buttonStyle(SecondaryButtonStyle())
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityLabel("Previous month")
        .disabled(overview?.period.previousAsOf == nil)
    }

    private var nextPeriodButton: some View {
        Button { asOf = overview?.period.nextAsOf; selectionHaptic += 1 } label: {
            Image(systemName: "chevron.right").frame(minWidth: 20, minHeight: 20)
        }
        .buttonStyle(SecondaryButtonStyle())
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityLabel("Next month")
        .disabled(overview?.period.nextAsOf == nil)
    }

    // MARK: Where it went

    @ViewBuilder private func whereItWent(_ overview: Overview) -> some View {
        SummarySection("Where it went", explanation: "Spending by category. Open one to see its transactions.") {
            if let report {
                categoryRows(report, overview: overview)
            } else if reportError != nil {
                SummaryRow("Categories unavailable", subtitle: "Pull to try again.") { EmptyView() }
            } else {
                categoryPlaceholderRows
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("overview.categories")
    }

    @ViewBuilder private func categoryRows(_ value: PeriodReport, overview: Overview) -> some View {
        let listed = overview.categories
        let remaining = value.categories.filter { category in
            !listed.contains { $0.categoryId == category.categoryId }
        }
        if listed.isEmpty && overview.otherCategoryCents == 0 {
            Text("No category spending in this month.")
                .font(Theme.Typography.bodyCopy)
                .foregroundStyle(Tokens.mutedForeground)
                .frame(maxWidth: .infinity, minHeight: Theme.Spacing.rowMinHeight, alignment: .leading)
            Rule()
        }
        ForEach(Array(listed.enumerated()), id: \.offset) { _, category in
            categoryLink(category.name, cents: category.cents,
                         filter: RegisterFilter(startDate: value.startDate, endDate: value.endDate,
                         categoryId: category.categoryId, uncategorised: category.categoryId == nil, metric: "spending"))
        }
        if overview.otherCategoryCents != 0 {
            categoryLink("Other", cents: overview.otherCategoryCents, filter: otherFilter(value, remaining: remaining))
        }
    }

    private func otherFilter(_ value: PeriodReport, remaining: [ReportCategory]) -> RegisterFilter {
        var filter = RegisterFilter(startDate: value.startDate, endDate: value.endDate, metric: "spending")
        filter.categories = Set(remaining.compactMap(\.categoryId))
        if filter.categories.isEmpty { filter.uncategorised = remaining.contains { $0.categoryId == nil } }
        return filter
    }

    private func categoryLink(_ name: String, cents: Int, filter: RegisterFilter) -> some View {
        NavigationLink {
            RegisterView(initialFilter: filter)
        } label: {
            SummaryRow(name, chevron: true) { RowFigure(app.money.format(cents)) }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(name), \(app.money.format(cents)), show transactions")
    }

    private var categoryPlaceholder: some View {
        SummarySection("Where it went", explanation: "Spending by category. Open one to see its transactions.") {
            categoryPlaceholderRows
        }
    }

    private var categoryPlaceholderRows: some View {
        ForEach(0..<4, id: \.self) { _ in
            SummaryRow("Category placeholder", chevron: true) { RowFigure(app.money.format(0)) }
                .redacted(reason: .placeholder)
        }
    }

    // MARK: Last six months

    @ViewBuilder private var lastSixMonths: some View {
        SummarySection("Last six months", explanation: "Spending each month. The darker bar is the month above.") {
            if let history {
                if history.isEmpty {
                    EmptyStateView(symbol: "chart.bar", title: "History unavailable")
                } else {
                    historyChart(history)
                }
            } else if let historyError {
                EmptyStateView(symbol: "chart.bar", title: historyError)
            } else {
                RoundedRectangle(cornerRadius: 8).fill(Tokens.muted).frame(height: 190)
                    .padding(.top, Theme.Spacing.cardInner)
                    .redacted(reason: .placeholder)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("overview.history")
    }

    private func monthLabel(_ month: String) -> String {
        guard let value = Int(month.suffix(2)), (1...12).contains(value) else { return month }
        return Self.monthNames[value - 1]
    }

    // The system's month symbols depend on locale data and can come back as "M10".
    private static let monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    private func historyChart(_ months: [HistoryMonth]) -> some View {
        let shown = overview?.period.month
        return Chart {
            ForEach(months, id: \.month) { month in
                BarMark(x: .value("Month", monthLabel(month.month)), y: .value("Spending", month.spendingCents))
                    .foregroundStyle(month.month == shown ? Tokens.mutedForeground : Tokens.mutedForeground.opacity(0.35))
            }
        }
        .minimalCurrencyAxes(money: app.money)
        .frame(height: 190)
        .padding(.top, Theme.Spacing.cardInner)
        .transaction { $0.animation = nil }
        .accessibilityLabel("Spending in each of the last six months")
        .accessibilityValue(months.map { "\(monthLabel($0.month)) \(app.money.format($0.spendingCents))" }.joined(separator: ", "))
    }

    // MARK: Top payees

    private func payees(_ value: PeriodReport) -> some View {
        SummarySection("Top payees", explanation: "Who got the most of it.") {
            if value.payees.isEmpty {
                Text("No payee spending in this month.")
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.mutedForeground)
                    .frame(maxWidth: .infinity, minHeight: Theme.Spacing.rowMinHeight, alignment: .leading)
                Rule()
            }
            ForEach(Array(value.payees.prefix(5).enumerated()), id: \.offset) { _, payee in
                let count = "\(payee.count) \(payee.count == 1 ? "transaction" : "transactions")"
                if let name = payee.payeeName {
                    NavigationLink {
                        RegisterView(initialFilter: RegisterFilter(startDate: value.startDate, endDate: value.endDate, payee: name, metric: "spending"))
                    } label: {
                        SummaryRow(name, subtitle: count, chevron: true) { RowFigure(app.money.format(payee.spendingCents)) }
                    }
                    .buttonStyle(.plain)
                } else {
                    SummaryRow("Unnamed payee", subtitle: count) { RowFigure(app.money.format(payee.spendingCents)) }
                }
            }
        }
    }

    // MARK: Spending over time

    private struct PlotPoint: Identifiable {
        let id: Int
        let date: LedgerDate
        let daily: Int
        let cumulative: Int
    }

    // A running total of the server's complete daily series, for the line's shape only.
    private func points(_ days: [ReportDay]) -> [PlotPoint] {
        var cumulative = 0
        return days.enumerated().map { index, day in
            cumulative += day.spendingCents
            return PlotPoint(id: index, date: day.date, daily: day.spendingCents, cumulative: cumulative)
        }
    }

    private func cumulativeChart(_ value: PeriodReport) -> some View {
        let current = points(value.days)
        let prior = points(previousReport?.days ?? [])
        return SummarySection("Spending over time", explanation: "Day by day. The dashed line is last month, matched by day.") {
            if current.isEmpty {
                EmptyStateView(symbol: "chart.xyaxis.line", title: "No spending in this month")
            } else {
                Chart {
                    ForEach(current) { point in
                        LineMark(x: .value("Day", point.id), y: .value("Spending", Double(point.cumulative)),
                                 series: .value("Period", "This month"))
                            .foregroundStyle(Tokens.foreground)
                            .lineStyle(StrokeStyle(lineWidth: 2))
                    }
                    ForEach(prior) { point in
                        LineMark(x: .value("Day", point.id), y: .value("Previous", Double(point.cumulative)),
                                 series: .value("Period", "Last month"))
                            .foregroundStyle(Tokens.mutedForeground)
                            .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                    }
                    if let selectedDay, current.indices.contains(selectedDay) {
                        let point = current[selectedDay]
                        RuleMark(x: .value("Day", point.id))
                            .foregroundStyle(Tokens.border)
                            .annotation(position: .top, alignment: .center) {
                                CardSurface {
                                    Text("\(HumanDate.label(point.date, today: overview?.period.today, timezone: timezone)): \(app.money.format(point.daily))")
                                        .font(Theme.Typography.helper)
                                        .foregroundStyle(Tokens.foreground)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        PointMark(x: .value("Day", point.id), y: .value("Spending", point.cumulative))
                            .foregroundStyle(Tokens.foreground)
                            .symbolSize(60)
                    }
                }
                .chartYAxis {
                    AxisMarks(position: .leading) { axis in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                            .foregroundStyle(Tokens.mutedForeground.opacity(0.2))
                        AxisValueLabel {
                            if let amount = axis.as(Double.self) {
                                Text(ChartStyle.currencyLabel(Int(amount.rounded()), money: app.money))
                                    .foregroundStyle(Tokens.mutedForeground)
                            }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks(values: Array(Set([0, current.count / 2, current.count - 1])).sorted()) { axis in
                        AxisValueLabel {
                            if let index = axis.as(Int.self), current.indices.contains(index) {
                                Text(HumanDate.range(current[index].date, current[index].date, timezone: timezone))
                                    .foregroundStyle(Tokens.mutedForeground)
                            }
                        }
                    }
                }
                .chartXScale(domain: 0...max(1, current.count - 1))
                .chartXSelection(value: $selectedDay)
                .frame(height: 200)
                .chartPlotStyle { $0.clipped() }
                .padding(.top, Theme.Spacing.cardInner)
                .transaction { $0.animation = nil }
                .accessibilityLabel("Spending over time. This month \(app.money.format(value.spendingCents))")
            }
        }
    }

    // MARK: Money in and out

    private func flows(_ overview: Overview) -> some View {
        let flow = overview.flows
        return SummarySection("Money in and out", explanation: "Spending is gross spending less refunds.") {
            SummaryRow("Gross spending") { RowFigure(app.money.format(flow.grossCents)) }
            NavigationLink {
                RegisterView(initialFilter: RegisterFilter(startDate: overview.period.startDate,
                    endDate: overview.period.endDate, metric: "refunds"))
            } label: {
                SummaryRow("Refunds", chevron: true) { RowFigure(app.money.format(flow.refundsCents)) }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Refunds, \(app.money.format(flow.refundsCents)), show refunds")
            SummaryRow("Income") {
                AmountText(minor: flow.incomeCents, kind: .income).font(Theme.Typography.rowAmount)
            }
            if let report {
                SummaryRow("Net", subtitle: "Income minus spending.") { RowFigure(app.money.format(report.netCents)) }
            }
        }
    }

    private func load() async {
        let selectedDate = asOf
        let key = selectedDate?.rawValue ?? "current"
        if displayedPeriodKey != key {
            overviewState = .loading; reportState = .loading
            previousState = .loading; historyState = .loading
            displayedPeriodKey = key
            selectedDay = nil
        }
        let client = app.client
        let loader = CachedLoader(client: client)
        var query = [URLQueryItem(name: "period", value: "month")]
        if let selectedDate { query.append(URLQueryItem(name: "asOf", value: selectedDate.rawValue)) }
        var startedReports = false
        var startedHistory = false
        await loader.load(path: "overview", query: query,
                          refresh: { try await client.overview(asOf: selectedDate) }) { state in
            guard !Task.isCancelled, displayedPeriodKey == key else { return }
            overviewState = state
            if case .loaded(let value, _, _) = state {
                let window = "\(value.period.startDate.rawValue):\(value.period.endDate.rawValue)"
                if displayedWindow != window {
                    displayedWindow = window
                    reportState = .loading; previousState = .loading; historyState = .loading
                    startedReports = false; startedHistory = false
                }
                if !startedReports {
                    startedReports = true
                    Task { await loadReports(period: value.period, key: key, window: window) }
                }
                // A cached Overview may lack a month key, so History waits for the fresh response.
                if !startedHistory, let month = value.period.month {
                    startedHistory = true
                    Task { await loadHistory(endMonth: month, key: key, window: window) }
                }
            }
        }
    }

    private func loadReports(period: OverviewPeriod, key: String, window: String) async {
        let client = app.client
        let loader = CachedLoader(client: client)
        let start = period.startDate
        let end = period.endDate
        async let periodLoad: Void = loader.load(
            path: "reports/period",
            query: [URLQueryItem(name: "startDate", value: start.rawValue), URLQueryItem(name: "endDate", value: end.rawValue)],
            refresh: { try await client.periodReport(startDate: start, endDate: end) }
        ) { (state: LoadState<PeriodReport>) in
            guard !Task.isCancelled, displayedPeriodKey == key, displayedWindow == window else { return }
            reportState = state
        }
        if let previous = period.previousAsOf {
            async let priorLoad: Void = loadPrevious(previous, key: key, window: window, loader: loader, client: client)
            _ = await (periodLoad, priorLoad)
        } else {
            _ = await periodLoad
        }
    }

    private func loadHistory(endMonth: String, key: String, window: String) async {
        let client = app.client
        await CachedLoader(client: client).load(
            path: "reports/history",
            query: [URLQueryItem(name: "months", value: "6"), URLQueryItem(name: "endMonth", value: endMonth)],
            refresh: { try await client.history(months: 6, endMonth: endMonth) }
        ) { (state: LoadState<[HistoryMonth]>) in
            guard !Task.isCancelled, displayedPeriodKey == key, displayedWindow == window else { return }
            historyState = state
        }
    }

    private func loadPrevious(_ asOf: LedgerDate, key: String, window: String,
                              loader: CachedLoader, client: APIClient) async {
        guard let prior = try? await client.overview(asOf: asOf) else { return }
        guard displayedPeriodKey == key, displayedWindow == window else { return }
        let start = prior.period.startDate
        let end = prior.period.endDate
        await loader.load(path: "reports/period",
                          query: [URLQueryItem(name: "startDate", value: start.rawValue), URLQueryItem(name: "endDate", value: end.rawValue)],
                          refresh: { try await client.periodReport(startDate: start, endDate: end) }) { (state: LoadState<PeriodReport>) in
            guard !Task.isCancelled, displayedPeriodKey == key, displayedWindow == window else { return }
            previousState = state
        }
    }
}
